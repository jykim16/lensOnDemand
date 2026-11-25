import {
  applyOp, bodyText, BRIGHTNESS, hintVerb, IDS, pulseBrightness, remainingSec, renderPage, rowToItem,
  TIMES_UP_PULSE, titleText, type Widget,
} from '@lod/widget-spec';
import { EvenDisplay, PreviewDisplay, type Display, type LensInput } from './display.js';
import {
  baseHint, ERROR_MS, HINTS, HintChannel, IDLE_EXAMPLES, IDLE_ROTATE_MS, idleBody, idleWidget, IDLE_TITLE,
  type Hint,
} from './hints.js';
import { api, deviceToken, LensSocket, type Down, type WidgetResponse } from './net.js';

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
let listening = false;
let online = true;
let idleIndex = 0;
let pendingConfirm: { gesture?: 'press' | 'doublePress' | 'swipeUp' | 'swipeDown'; menuItemId?: number; label?: string } | null = null;
let ticker: number | undefined;
let pulses = 0;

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
  status(up ? 'ready' : 'offline: retrying');
  if (up) hints.release(); else hints.hold(HINTS.offline());
  void paintIdle();
}

function clampRow(item: number, items = 0): number {
  return Math.max(0, Math.min(item, Math.max(0, items - 1)));
}

async function draw(w: Widget | null) {
  const previous = widget;
  widget = w;
  const shown = w ?? idleWidget(idleIndex);
  const key = `${shown.id}:${shown.type}:${shown.items?.length ?? 0}:${shown.page ?? 0}:${shown.menu?.length ?? 0}`;
  // The selection handoff: our item survives every rebuild of the same widget, and
  // goes into the page so the renderer can put it back on a row.
  selected = clampRow(previous?.id === shown.id ? selected : shown.selected ?? 0, shown.items?.length);
  const page = { ...shown, selected };
  if (key !== shownKey || shown.type === 'checklist' || shown.type === 'list') {
    shownKey = key;
    await display.show(renderPage(page, Date.now(), clockOffset, { confirm: pendingConfirm?.label ?? null }));
  } else {
    await display.setText(IDS.body, bodyText(page, Date.now(), clockOffset));
  }
  hints.refresh();
  void paintIdle();
  restartTicker();
}

function restartTicker() {
  clearInterval(ticker);
  pulses = 0;
  if (widget?.type !== 'countdown') return;
  ticker = window.setInterval(async () => {
    if (!widget || widget.type !== 'countdown') return clearInterval(ticker);
    const left = remainingSec(widget, Date.now(), clockOffset);
    if (left <= 0 && !widget.countdown?.paused) {
      // No speaker or haptics on G2: pulse the digits at 1 Hz, never all the way off.
      pulses++;
      const elapsed = pulses * 500;
      const pulsing = elapsed <= TIMES_UP_PULSE.durationMs;
      const level = pulsing ? pulseBrightness(Math.floor(elapsed / TIMES_UP_PULSE.periodMs)) : TIMES_UP_PULSE.settle;
      await display.setText(IDS.body, bodyText(widget, Date.now(), clockOffset), level);
      if (!pulsing) { pulses = 0; clearInterval(ticker); }
      return;
    }
    await display.setText(IDS.body, bodyText(widget, Date.now(), clockOffset));
  }, 500);
}

async function accept(r: WidgetResponse) {
  clockOffset = r.serverNow - Date.now();
  // A held state ends with the work it described; a flash about this widget stays
  // readable even when the answer arrives a beat later (an error frame and the
  // action's own response race each other).
  if (r.widget?.id !== widget?.id) hints.clear(); else hints.release();
  await draw(r.widget);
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
  if (i.kind === 'select') { selected = rowToItem(widget, i.selected); return; }

  if (i.kind === 'menu') {
    if (renderPage(widget).menuMap[i.itemId] == null) return;
    return send({ menuItemId: i.itemId });
  }

  const gesture = i.gesture;
  if (i.selected != null) selected = rowToItem(widget, i.selected);

  if (pendingConfirm) {
    const p = pendingConfirm;
    pendingConfirm = null;
    if (gesture === 'press') return send({ ...p, confirmed: true });
    return draw(widget); // any other gesture cancels
  }

  // Built-in ops apply at once; the backend's answer replaces the result.
  const action = widget.bindings[gesture];
  if (action && action.op !== 'plugin.call' && action.op !== 'item.open' && action.op !== 'timer.cancel') {
    const local = applyOp({ ...widget, selected }, action, Date.now() + clockOffset);
    if (local.widget) void draw(local.widget);
  }
  return send({ gesture });
}

type SendBody = { gesture?: 'press' | 'doublePress' | 'swipeUp' | 'swipeDown'; menuItemId?: number; confirmed?: boolean };

/** The name a confirm prompt uses: the menu label, else the bound tool or op. */
function confirmLabel(body: SendBody): string | undefined {
  const menu = body.menuItemId != null ? widget?.menu?.[body.menuItemId - 1]?.label : undefined;
  if (menu) return menu;
  const action = body.gesture ? widget?.bindings[body.gesture] : undefined;
  if (!action) return undefined;
  return action.op === 'plugin.call' ? action.tool.replace(/[_-]+/g, ' ') : hintVerb(action);
}

async function send(body: SendBody) {
  if (!widget) return;
  try {
    const r = await api.action(widget.id, { ...body, selected });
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
  socket.sendJson({ type: 'listen.end' });
  hints.hold(HINTS.thinking());
}

/** Backend state frames are the lens's only source of error reasons: map each to its band state. */
function onState(text: string) {
  if (text === 'pong') return;
  if (text.startsWith('listening')) return hints.hold(HINTS.listening());
  if (text.startsWith('thinking')) return hints.hold(HINTS.thinking());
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
    () => baseHint(widget ?? idleWidget(idleIndex), pendingConfirm?.label ?? null),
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
