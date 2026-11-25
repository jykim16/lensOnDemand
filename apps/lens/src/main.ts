import {
  applyOp, bodyText, BRIGHTNESS, digitMinutes, hintText, hintVerb, IDS, minuteFrame, pulseBrightness, remainingSec,
  renderPage, rowToItem, TIMES_UP_PULSE, titleStatus, titleText, usesListBody, type Action,
  type PageOptions, type Widget,
} from '@lod/widget-spec';
import { EvenDisplay, IMAGE_BUDGET_MS, PreviewDisplay, type Display, type LensInput } from './display.js';
import {
  ERROR_MS, HINTS, HintChannel, IDLE_EXAMPLES, IDLE_ROTATE_MS, idleBody, idleWidget, IDLE_TITLE,
  type Hint,
} from './hints.js';
import { GestureHold } from './hold.js';
import { api, deviceToken, LensSocket, type Down, type WidgetResponse } from './net.js';
import { pageFor } from './selection.js';

/**
 * The glasses app: renders the backend's current widget and turns gestures into
 * actions. Timers and state live on the backend; this page only draws, applies
 * built-in ops at once for feel, and resyncs on foreground.
 *
 * Nothing transient ever replaces the title: states are hint-band layers (see
 * hints.ts), so the widget stays readable while the lens listens, thinks, fails
 * or loses its connection. `selected` is an index into widget.items, never a
 * display row — the renderer decides which row an item is drawn on.
 */

const statusEl = document.getElementById('status')!;
const status = (s: string) => { statusEl.textContent = s; };

let display: Display;
let hints: HintChannel;
let socket: LensSocket;
let widget: Widget | null = null;
let shownKey = ''; // widget id + structure; a change means rebuild, else text upgrade
let clockOffset = 0; // serverNow - Date.now() at the last fetch
let selected = 0;
/** The display row the firmware's selection border is on; the wearer acts there. */
let row = 0;
/** The widget as drawn, selection anchor included: its row order is what is on glass. */
let page: Widget | null = null;
let listening = false;
let online = true;
/** Gestures made while a widget change is on its way, delivered to the widget that lands. */
const held = new GestureHold();
let idleIndex = 0;
let pendingConfirm: { gesture?: 'press' | 'doublePress' | 'swipeUp' | 'swipeDown'; menuItemId?: number; label?: string } | null = null;
/** The countdown's hero digits are an image the glass paints slowly; `?digits=text` opts out. */
let imageDigits = new URLSearchParams(location.search).get('digits') !== 'text';
/** What the page on the glasses is: image digits, or the 27 px text timer. */
let pageHasDigits = false;
/** The minute currently painted in the image, so it is only pushed when it changes. */
let shownMinute: number | null = null;
/** Whether the page on glass already carries the time's-up title, so the ticker repaints it once. */
let expiredOnGlass = false;
let tickGeneration = 0;
let pulses = 0;
/** How long a +1m echo holds the status slot, so the press is visible on glass. */
const ECHO_MS = 1500;
let echo: { status: string; until: number } | null = null;
let echoTimer: number | undefined;

/** One tick: the seconds line, the minute image, and the time's-up pulse. */
const TICK_MS = 500;

/**
 * Idle carries its own status, because no widget is there to own the title band,
 * and its example is centred in both directions, which the renderer's prose path
 * (it trims and reflows a body) would flatten. Both writes are flicker-free.
 */
async function paintIdle() {
  if (widget) return;
  await display.setText(IDS.title, titleText(IDLE_TITLE, online ? 'ready' : 'offline'));
  await display.setText(IDS.body, idleBody(idleIndex));
}

function setOnline(up: boolean) {
  if (up === online) return;
  online = up;
  // Nothing is arriving with the socket down: a swipe held for a widget that is not
  // coming should not reappear minutes later against something else.
  if (!up) held.clear();
  status(up ? 'ready' : 'offline: retrying');
  if (up) hints.release(); else hints.hold(HINTS.offline());
  void paintIdle();
}

/** The item under the firmware's selection border: the wearer acts on that row, not on our anchor. */
function onGlass(): number {
  return page ? rowToItem(page, row) : 0;
}

/** What the renderer is allowed to draw for the widget on screen right now. */
function pageOptions(): PageOptions {
  return {
    status: liveEcho(),
    ...(pendingConfirm?.label ? { confirm: pendingConfirm.label } : {}),
    ...(imageDigits ? {} : { digits: 'text' as const }),
  };
}

async function draw(w: Widget | null) {
  const previous = widget;
  widget = w;
  const shown = w ?? idleWidget(idleIndex);
  // The selection handoff: our item survives every rebuild of the same widget, and
  // goes into the page so the renderer can draw it on the row the border comes back
  // to. A new widget starts on a fresh page (selection.ts).
  const drawn = pageFor(previous, shown, selected);
  page = drawn.page;
  selected = drawn.page.selected ?? 0;
  row = drawn.row;
  const now = Date.now();
  const opts = pageOptions();
  const rendered = renderPage(page, now, clockOffset, opts);
  const digits = !!rendered.imageObject?.length;
  expiredOnGlass = shown.type === 'countdown' && !shown.countdown?.paused
    && remainingSec(shown, now, clockOffset) <= 0.5;
  // The status slot and the timer's digits are part of the page's identity: a pause,
  // a page turn or a +1m echo changes what the title says without changing the
  // widget's shape, and a timer that starts or stops drawing digits (time's up, a
  // fallback) needs a rebuild rather than a text upgrade.
  const key = `${shown.id}:${shown.type}:${shown.items?.length ?? 0}:${shown.page ?? 0}:${shown.menu?.length ?? 0}:`
    + `${opts.status ?? titleStatus(page, now, clockOffset)}:${digits ? 'img' : 'txt'}`;
  if (key !== shownKey || usesListBody(shown)) {
    shownKey = key;
    const painted = await display.show(rendered);
    if (!painted && digits) return fallBackToText();
    pageHasDigits = digits;
    shownMinute = digits ? digitMinutes(remainingSec(shown, now, clockOffset)) : null;
  } else {
    await display.setText(IDS.body, bodyText(page, now, clockOffset, opts));
  }
  hints.refresh();
  void paintIdle();
  restartTicker();
}

/** The status a live +1m echo puts in the title's right slot, or nothing. */
function liveEcho(): string | undefined {
  return echo && echo.until > Date.now() ? echo.status : undefined;
}

/** Echo a value-changing action ("+1m") in the status slot, then let the widget's own state back in. */
function echoStatus(action: Action) {
  if (!widget) return;
  echo = { status: hintVerb(action, page ?? widget), until: Date.now() + ECHO_MS };
  clearTimeout(echoTimer);
  echoTimer = window.setTimeout(() => {
    echo = null;
    void draw(widget);
  }, ECHO_MS);
}

function clearEcho() {
  clearTimeout(echoTimer);
  echo = null;
}

/** The glasses would not take an image, or took too long: draw the text timer from here on. */
async function fallBackToText() {
  if (!imageDigits) return;
  imageDigits = false;
  status('text timer: the glasses did not take the image digits');
  await draw(widget);
}

/**
 * The ticker is one async chain per draw: each step reschedules, and a new draw
 * retires the old chain at its next step. That way a slow image update can hold
 * the seconds back instead of racing them.
 */
function restartTicker() {
  tickGeneration++;
  pulses = 0;
  if (widget?.type !== 'countdown') return;
  void tickLoop(tickGeneration);
}

async function tickLoop(generation: number) {
  while (generation === tickGeneration) {
    await tick();
    if (generation !== tickGeneration) return;
    await new Promise<void>((resolve) => setTimeout(resolve, TICK_MS));
  }
}

async function tick() {
  const w = widget;
  if (!w || w.type !== 'countdown') return;
  const now = Date.now();
  const left = remainingSec(w, now, clockOffset);
  if (left <= 0 && !w.countdown?.paused) return expiry(w, now);
  // Paused: what is on the glasses is already the remaining time, digits and all.
  if (w.countdown?.paused) return;
  if (!pageHasDigits) {
    await display.setText(IDS.body, bodyText(w, now, clockOffset, pageOptions()));
    return;
  }
  const minute = digitMinutes(left);
  if (minute !== shownMinute) {
    // An image takes about 800 ms on the glass. Push it and hold the seconds until
    // it lands, so the big minutes and the seconds under them never disagree.
    if (!(await display.setImage(IDS.digits, minuteFrame(minute), IMAGE_BUDGET_MS))) return fallBackToText();
    shownMinute = minute;
  }
  await display.setText(IDS.body, bodyText(w, now, clockOffset, pageOptions()));
}

/**
 * Time's up: the first tick after zero repaints the page, so the title says so and
 * the hero digits settle at 00 with the seconds under them; the pulse then only
 * moves the brightness of that text, because G2 has no speaker or haptics.
 */
async function expiry(w: Widget, now: number) {
  if (!expiredOnGlass) return void draw(w); // that rebuild restarts the ticker
  pulses++;
  const elapsed = pulses * TICK_MS;
  const pulsing = elapsed <= TIMES_UP_PULSE.durationMs;
  const level = pulsing ? pulseBrightness(Math.floor(elapsed / TIMES_UP_PULSE.periodMs)) : TIMES_UP_PULSE.settle;
  await display.setText(IDS.body, bodyText(w, now, clockOffset, pageOptions()), level);
  if (!pulsing) { pulses = 0; tickGeneration++; } // steady at full brightness; nothing left to tick
}

async function accept(r: WidgetResponse) {
  clockOffset = r.serverNow - Date.now();
  // A held state ends with the work it described; a flash about this widget stays
  // readable even when the answer arrives a beat later (an error frame and the
  // action's own response race each other).
  if (r.widget?.id !== widget?.id) { hints.clear(); clearEcho(); } else hints.release();
  await draw(r.widget);
  // The page for the new widget is on glass, so a gesture made while it was on its way
  // can be delivered now: routed afresh against the widget the wearer can see.
  held.deliver((gesture) => void onInput({ kind: 'gesture', gesture }));
}

async function refetch(): Promise<boolean> {
  try {
    await accept(await api.current());
    setOnline(true);
    status('ready');
    return true;
  } catch (e) {
    status(`offline: ${e instanceof Error ? e.message : e}`);
    setOnline(false);
    return false;
  }
}

async function onInput(i: LensInput) {
  if (i.kind === 'foreground') return void refetch();
  if (i.kind === 'listenStart') return startListening();
  if (i.kind === 'listenEnd') return stopListening();
  if (!widget) return;
  if (i.kind === 'select') {
    // Scrolling moves the border, not the anchor: the order on glass must not shuffle
    // under the wearer, but the hint names whatever row the border is on now.
    row = i.selected;
    hints.refresh();
    return;
  }

  if (i.kind === 'menu') {
    if (renderPage(widget).menuMap[i.itemId] == null) return;
    // A menu pick is about the bordered row, the same as a press.
    selected = onGlass();
    return send({ menuItemId: i.itemId });
  }

  const gesture = i.gesture;
  if (i.selected != null) row = i.selected;

  if (pendingConfirm) {
    const p = pendingConfirm;
    pendingConfirm = null;
    if (gesture === 'press') return send({ ...p, confirmed: true });
    return draw(widget); // any other gesture cancels
  }

  // A new widget is on its way and the backend would discard an action for the one being
  // replaced: wait for the page, then deliver this gesture to it.
  if (held.offer(gesture)) return;

  // The press acts on the bordered item, and the page re-anchors on it when the
  // answer lands. The target is read once, before the optimistic redraw can move the
  // rows underneath it. Built-in ops apply at once; the backend's answer replaces it.
  const at = onGlass();
  selected = at;
  // A scoreboard goes out as the row its player is drawn on, which the shared layer
  // resolves back to that player; every other widget sends the item index.
  const wire = widget.type === 'counter' ? row : at;
  const action = widget.bindings[gesture];
  if (action?.op === 'timer.add') echoStatus(action);
  if (action && action.op !== 'plugin.call' && action.op !== 'item.open' && action.op !== 'timer.cancel') {
    const local = applyOp({ ...widget, selected: at }, action, Date.now() + clockOffset);
    if (local.widget) void draw(local.widget);
  }
  return send({ gesture }, wire);
}

type SendBody = { gesture?: 'press' | 'doublePress' | 'swipeUp' | 'swipeDown'; menuItemId?: number; confirmed?: boolean };

/** The action a press or menu pick runs on the widget that is on glass now. */
function sentAction(body: SendBody): Action | undefined {
  if (body.menuItemId != null) return widget?.menu?.[body.menuItemId - 1]?.action;
  return body.gesture ? widget?.bindings[body.gesture] : undefined;
}

/** The name a confirm prompt uses: the menu label, else the bound tool or op. */
function confirmLabel(body: SendBody): string | undefined {
  const menu = body.menuItemId != null ? widget?.menu?.[body.menuItemId - 1]?.label : undefined;
  if (menu) return menu;
  const action = sentAction(body);
  if (!action) return undefined;
  return action.op === 'plugin.call' ? action.tool.replace(/[_-]+/g, ' ') : hintVerb(action, page ?? widget ?? undefined);
}

async function send(body: SendBody, at = selected) {
  if (!widget) return;
  // A saved timer's menu pick changes its time the same way a swipe does.
  const action = sentAction(body);
  if (body.menuItemId != null && action?.op === 'timer.add') echoStatus(action);
  try {
    const r = await api.action(widget.id, { ...body, selected: at });
    setOnline(true);
    if (r.needsConfirm) {
      // A confirmation re-runs the action that asked for it, not whatever a bare
      // press is bound to.
      pendingConfirm = { ...(body.menuItemId != null ? { menuItemId: body.menuItemId } : { gesture: body.gesture ?? 'press' }), label: confirmLabel(body) };
      hints.refresh();
      return;
    }
    await accept(r);
  } catch (e) {
    status(`action failed: ${e instanceof Error ? e.message : e}`);
    // The echo claimed something the backend did not do.
    clearEcho();
    if (await refetch()) hints.flash(HINTS.error('couldn\'t do that'), ERROR_MS);
  }
}

async function startListening() {
  if (listening) return;
  listening = true;
  hints.hold(HINTS.listening());
  if (display.typedAsk) return; // browser preview: ask on release
  socket.sendJson({ type: 'listen.start' });
  await display.mic(true);
}

async function stopListening() {
  if (!listening) return;
  listening = false;
  if (display.typedAsk) {
    const text = display.typedAsk();
    if (!text) return hints.release();
    held.expect();
    hints.hold(HINTS.thinking());
    try {
      await accept(await api.request(text));
    } catch (e) {
      status(`request failed: ${e instanceof Error ? e.message : e}`);
      if (!(await refetch())) return;
      hints.flash(HINTS.error('couldn\'t reach the agent'), ERROR_MS);
    }
    return;
  }
  await display.mic(false);
  held.expect();
  socket.sendJson({ type: 'listen.end' });
  hints.hold(HINTS.thinking());
}

/** Backend state frames are the lens's only source of error reasons: map each to its band state. */
function onState(text: string) {
  if (text === 'pong') return;
  if (text.startsWith('listening')) return hints.hold(HINTS.listening());
  if (text.startsWith('thinking')) {
    held.expect();
    return hints.hold(HINTS.thinking());
  }
  if (/catch that|reconnect|not connected|not available/i.test(text)) return hints.flash(HINTS.error(text), ERROR_MS);
  hints.flash({ text, color: BRIGHTNESS.chrome });
}

function onDown(m: Down) {
  switch (m.type) {
    case 'widget': return void accept({ widget: m.widget, serverNow: m.serverNow });
    case 'transcript': return hints.flash(HINTS.heard(m.text));
    case 'state': return onState(m.text);
    case 'error':
      status(`error: ${m.message}`);
      return hints.flash(HINTS.error(m.message), ERROR_MS);
  }
}

async function main() {
  if (!deviceToken()) status('no device token: open the URL from `pnpm qr` (it carries ?t=...)');
  const even = await EvenDisplay.connect();
  display = even ?? new PreviewDisplay();
  hints = new HintChannel(
    (hint: Hint) => void display.setText(IDS.hint, hint.text, hint.color),
    // The verb follows the state on glass: the bordered row decides whether a press
    // checks or unchecks, and paused decides pause vs resume.
    () => hintText(
      widget ? { ...widget, selected: onGlass() } : idleWidget(idleIndex),
      { confirm: pendingConfirm?.label ?? null },
      Date.now(), clockOffset,
    ),
  );
  socket = new LensSocket(onDown, { onOpen: () => setOnline(true), onClose: () => setOnline(false) });
  status(even ? 'connected to glasses' : 'browser preview (not inside the Even app)');
  display.onInput((i) => void onInput(i));
  display.onAudio((pcm) => { if (listening) socket.sendAudio(pcm); });
  await draw(null); // the startup page must exist before the glasses mic can open
  socket.connect();
  await refetch();
  // Idle teaches by example: the sentences rotate while nothing else is on the lens.
  window.setInterval(() => {
    if (widget || listening) return;
    idleIndex = (idleIndex + 1) % IDLE_EXAMPLES.length;
    void display.setText(IDS.body, idleBody(idleIndex));
  }, IDLE_ROTATE_MS);
}

void main();
