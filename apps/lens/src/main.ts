import {
  anchorHome, applyOp, bodyText, bootPage, BRIGHTNESS, diffPage, figureExpired, figureLive, figureReading, figureRunning,
  fitWords, hintBand, hintVerb, homeAskBody,
  homeBorderRow, homeHintBand, homeOrderIds, homePage, IDS, INNER_W, isLifecycle, LIFECYCLE_REPORT_MS, minuteFrame,
  PAIRING, PAIRING_FAILURE, PAIRING_PHONE, PAIRING_PHONE_RESULT, pulseBrightness, renderPage, rowsHost, rowToItem,
  peekOf, SAVE_REFUSAL, SIDEBAR_RESULT, sidebarOf, sidebarRows, TIMES_UP_PULSE,
  stateIndicator, titleText,
  type Action, type Frame, type MenuRow, type PageOptions, type Widget,
} from '@lod/widget-spec';
import { EvenDisplay, IMAGE_BUDGET_MS, PreviewDisplay, type Display, type LensInput } from './display.js';
import { ERROR_MS, HINTS, HintChannel, IDLE_EXAMPLES, IDLE_ROTATE_MS, TRANSIENT_MS, type Hint } from './hints.js';
import { LibraryPayloadError, loadHome, moveBorder, openBordered, rowFor, type Opened } from './library.js';
import { GestureHold } from './hold.js';
import {
  api, ApiError, deviceToken, ignoredUrlToken, LensSocket, onUnauthorized, pair, storeToken,
  type Down, type WidgetResponse,
} from './net.js';
import { enteredCode, pairingPage } from './pairing.js';
import { pageFor } from './selection.js';
import { freshSession, resetForToken as resetSession } from './session.js';
import { cardPress, gestureAction, liveConfirm, menuId, menuPick, takesFrame } from './ui.js';
import { matchVoice } from './voice.js';

/**
 * The glasses app: renders what the backend says is current and turns gestures and
 * speech into actions. Timers and state live on the backend; this page only draws,
 * applies the built-in ops and the three lifecycle rows at once for feel, and resyncs
 * on foreground.
 *
 * Exactly one UI is loaded (glasses-interaction.md §1): `lens.widget` is that UI, and
 * `null` is the home page — a screen of its own with its own hint, not the absence of
 * a widget. With no token at all, home is the pairing state and there is nothing to
 * launch. There is no stack and no back: Close returns home, and the lens app never
 * exits itself.
 *
 * Nothing transient ever replaces the title: states are hint-band layers (see
 * hints.ts), so the widget stays readable while the lens listens, thinks, fails or
 * loses its connection. `selected` is an index into widget.items, never a display
 * row — the renderer decides which row an item is drawn on.
 */

const statusEl = document.getElementById('status')!;
const status = (text: string) => { statusEl.textContent = text; };

let display: Display;
let hints: HintChannel;
let socket: LensSocket;
/**
 * Everything the current identity put on glass, in one object so a token change can
 * replace all of it at once (session.ts).
 */
const lens = freshSession();
/** Is the glass showing the pairing state of home? There is then no token and nothing to fetch. */
let pairing = false;
/** Gestures made while a widget change is on its way, delivered to the widget that lands. */
const held = new GestureHold();
/** Whether the lens believed it was online, so a socket drop is worth asking the API about. */
let online = true;
/** The countdown's hero digits are an image the glass paints slowly; `?digits=text` opts out. */
let imageDigits = new URLSearchParams(location.search).get('digits') !== 'text';
/** How long a +1m echo holds the status slot, so the press is visible on glass. */
const ECHO_MS = 1500;
/** How long the boot mark holds the panel before the home page draws over it. */
const BOOT_MS = 700;
/**
 * How long the band holds the transcript of a spoken turn before its result replaces
 * it, so the wearer reads what was heard and then what happened (§4).
 */
const ECHO_BEAT_MS = 700;
let echoTimer: number | undefined;
/** The `paired` indicator's beat, so a swap settles into ordinary home on its own. */
let pairTimer: number | undefined;
let probing = false;

/** One tick: the seconds line, the minute image, and the time's-up pulse. */
const TICK_MS = 500;

/**
 * The empty home rotates its example sentence in place. It is centred in both
 * directions by measurement, which the renderer's prose path (it trims and reflows
 * a body) would flatten, so the line is painted here rather than rebuilt.
 */
async function paintAsk() {
  if (pairing || lens.widget || lens.home.rows.length) return;
  await display.setText(IDS.body, homeAskBody(lens.home.ask ?? ''));
}

function setOnline(up: boolean) {
  if (up === online) return;
  online = up;
  // Nothing is arriving with the socket down: a swipe held for a widget that is not
  // coming should not reappear minutes later against something else.
  if (!up) held.clear();
  status(up ? 'ready' : 'offline: retrying');
  if (up) hints.release(); else hints.hold(HINTS.offline());
  lens.home = { ...lens.home, status: up ? undefined : 'offline' };
  if (!lens.widget) void drawHome();
}

/** Tell the backend which row the border is on after a rebuild, without running a binding. */
function reportBorderRow(id: string, row: number): void {
  void api.action(id, { op: { op: 'selection.move', delta: 0 }, selected: row }).catch(() => {});
}

/**
 * The item under the selection: the wearer acts on that row, not on our anchor. A row in
 * the text host carries our own border rather than the firmware's, so the widget's own
 * selection is what the wearer is on; a firmware list's border is the row it reports.
 */
function onGlass(): number {
  if (!lens.page) return 0;
  if (rowsHost(lens.page) === 'text') return lens.page.selected ?? 0;
  return rowToItem(lens.page, lens.row);
}

/** What the renderer is allowed to draw for what is on screen right now. */
function pageOptions(): PageOptions {
  const confirm = currentConfirm();
  return {
    status: liveEcho(),
    ...(confirm?.label ? { confirm: confirm.label } : {}),
    ...(imageDigits ? {} : { digits: 'text' as const }),
    // Home is not a widget, so it gets no menu: a menu press there does nothing.
    menu: !!lens.widget,
    // The panel is open when the wearer opened it, and it is also open whenever prose is in it:
    // a peek arriving is the panel arriving, whichever route delivered it — a press the server
    // resolved, or a card's own rows read on glass. Storing the prose without this is how the
    // panel region comes out empty at every threshold.
    sidebar: lens.sidebarOpen || !!lens.peek || !!lens.widget?.peek,
    sidebarPeek: lens.peek?.region === 'sidebar' ? lens.peek.widget : null,
    bodyPeek: lens.peek?.region === 'body' ? lens.peek.widget : null,
  };
}

async function draw(w: Widget | null) {
  const previous = lens.widget;
  lens.widget = w;
  if (!w) {
    // One UI: a widget page has just become home, so home is rebuilt in full, its
    // border anchored on the widget the wearer left, and its library re-read.
    // Nothing of the widget's page is on glass any more, so the next page is planned
    // against nothing rather than against a frame that has been replaced by home.
    lens.shown = null;
    lens.shownId = '';
    const at = previous ? rowFor(previous, lens.launchedFrom) : null;
    if (at) lens.home = anchorHome(lens.home, at);
    lens.homeKey = '';
    await drawHome();
    if (previous) void reloadLibrary(at);
    return;
  }
  // Prose a row put on the page rather than in the panel (§4.7, `target: 'body'`): the page *is*
  // the prose, and the widget's state is what the double click returns to.
  if (peekOf(w)?.region === 'body' || lens.peek?.region === 'body') return void drawPeekBody(w);
  const shown = w;
  // The selection handoff: our item survives every rebuild of the same widget, and
  // goes into the page so the renderer can draw it on the row the border comes back
  // to. A new widget starts on a fresh page (selection.ts).
  const drawn = pageFor(previous, shown, lens.selected);
  // DEV channel: the selection handoff, so a rebuild's anchor can be read off the console
  // (`/api/console` in the simulator) rather than inferred from the wearer's row.
  if (import.meta.env.DEV) console.debug(`draw ${previous?.id ?? 'none'} -> ${shown.id}: anchor ${lens.selected} -> ${drawn.page.selected}`);
  // The published state is the server's memory of the last input, and a pop never reaches it
  // (§4.7b). The page is where the border is, so the lens says so: otherwise the studio's
  // mirror keeps claiming the card the wearer read while the glass shows the first one, and
  // the next press reports a row nothing on glass agrees with.
  if (shown.selected != null && shown.selected !== drawn.page.selected) void reportBorderRow(shown.id, drawn.page.selected ?? 0);
  lens.page = drawn.page;
  lens.selected = drawn.page.selected ?? 0;
  lens.row = drawn.row;
  const now = Date.now();
  const opts = pageOptions();
  const rendered = renderPage(lens.page, now, lens.clockOffset, opts);
  const digits = !!rendered.imageObject?.length;
  // A figure's hero number, and whether its clock is on the panel at all. A paused one is
  // drawn from what is already there, so nothing below it has to move to say so.
  const reading = figureReading(shown, now, lens.clockOffset);
  lens.expiredOnGlass = figureExpired(shown, now, lens.clockOffset);
  // What the page needs on glass, decided by the renderer's frame plan rather than by a
  // key the lens invents: as long as the containers are the same, their text is replaced
  // in place and nothing rebuilds. That is what keeps a value row still — a rebuild would
  // return the firmware's border to row 1, and the rows would have to move with it.
  const plan: Frame = lens.shown && lens.shownId === shown.id
    ? diffPage(lens.shown, rendered)
    : { rebuild: true, text: [], reason: 'a different widget' };
  lens.shown = rendered;
  lens.shownId = shown.id;
  if (plan.rebuild) {
    // The lens is a black box once it is on glass, so a dev build says what page it
    // pushed: the menu the wearer can pick from, exactly as the firmware got it.
    if (import.meta.env.DEV) console.debug(`page ${w ? 'widget' : 'home'} (${plan.reason}): menu [${rendered.menuObject?.menuItems.map((m) => m.itemName).join(', ') ?? ''}]`);
    // A rebuild clears every image container, and this page's pixels are pushed in the
    // same frame (display.ts), so the digits cannot blink on a page that had to rebuild.
    const painted = await display.show(rendered);
    if (!painted && digits) return fallBackToText();
    lens.pageHasDigits = digits;
    lens.shownHero = digits ? reading.number : null;
    lens.shownBody = bodyText(lens.page, now, lens.clockOffset, opts);
  } else {
    // The hint band is the state channel's (hints.refresh below), so the page's copy of it
    // is never pushed over a transient line the wearer is reading.
    for (const t of plan.text) {
      if (t.containerID === IDS.hint) continue;
      if (import.meta.env.DEV) console.debug(`text upgrade: ${t.containerName}`);
      await display.setText(t.containerID, t.content, t.textColor);
    }
    // An upgrade leaves the image alone, so a hero number that moved with it — a timer
    // paused on a minute boundary, say — is re-pushed here rather than left disagreeing
    // with the line under it.
    lens.shownBody = bodyText(lens.page, now, lens.clockOffset, opts);
    if (!(await syncDigits(shown, now))) return;
  }
  hints.refresh();
  restartTicker();
}

/**
 * Home's page: the library rows, or the ask sentence when nothing is saved, in the
 * same three bands a widget has. It has no menu and no bindings, because home is not
 * a widget and must not acquire one's lifecycle.
 */
async function drawHome() {
  // A widget on glass owns it; the pairing state is home with nothing to launch and
  // draws itself from its own page.
  if (lens.widget || pairing) return;
  const key = `home:${lens.home.rows.map((r) => r.id).join(',')}`;
  const rebuild = key !== lens.homeKey;
  if (rebuild) {
    // A rebuilt list comes back with its border on row 1, so the rows are re-anchored.
    lens.homeKey = key;
    lens.home = anchorHome(lens.home, lens.home.border);
    // The lens is a black box once it is on glass, so a dev build says what home pushed.
    if (import.meta.env.DEV) console.debug(`page home: ${lens.home.rows.length} rows [${homeOrderIds(lens.home).join(', ')}]`);
  }
  const built = homePage(lens.home);
  if (rebuild) await display.show(built);
  else {
    // The rows are already on glass; only the bands' text can have changed.
    const title = built.textObject.find((t) => t.containerID === IDS.title);
    if (title) await display.setText(IDS.title, title.content);
  }
  hints.refresh();
  void paintAsk();
  restartTicker();
}

/**
 * Re-read the library. A route that did not answer leaves the rows the wearer has
 * working; a route that answered something unmappable says so, because an empty home
 * would look like a wearer with nothing saved.
 */
async function reloadLibrary(remember?: string | null) {
  try {
    lens.home = await loadHome(api, lens.home, remember);
    await drawHome(); // no-op while a widget is on glass
  } catch (e) {
    if (revoked(e)) return; // revoke() owns a lost credential, and the band must not say offline
    status(`library: ${e instanceof Error ? e.message : e}`);
    if (e instanceof LibraryPayloadError && !lens.widget) hints.flash(HINTS.unreadable(), ERROR_MS);
  }
}

/**
 * A press on home's bordered row: launch that widget, no model call, no confirm
 * (glasses-interaction.md §3). A widget the library no longer has is a 404: the row
 * goes, the list is refreshed, and the band names what vanished.
 */
async function launchBordered() {
  if (!lens.home.rows.length) return;
  hints.hold(HINTS.thinking());
  let opened: Opened;
  try {
    opened = await openBordered(api, lens.home);
  } catch {
    return; // only a 401 gets here, and revoke() is already taking the glass to pairing
  }
  switch (opened.kind) {
    case 'open':
      // The row is remembered before the page lands, because the widget does not
      // carry it: home's border comes back to this row when the widget closes.
      lens.launchedFrom = { widgetId: opened.widget.id, rowId: opened.from };
      lens.closedId = null; // the widget the wearer reopens is welcome back
      await accept({ widget: opened.widget, serverNow: opened.serverNow });
      return setOnline(true);
    case 'gone':
      lens.home = opened.home;
      lens.homeKey = '';
      await drawHome();
      return hints.flash(HINTS.gone(opened.name), LIFECYCLE_REPORT_MS.refused);
    case 'failed':
      hints.release();
      status(`open failed: ${opened.reason}`);
      return hints.flash(HINTS.error('couldn\'t open that'), ERROR_MS);
  }
}

/**
 * Home's inputs: the border moves, a press opens the bordered row, nothing else is
 * bound. A press carries the row it was made on (the firmware's own index), and a
 * scroll arrives as an absolute row or as the swipe that moved it, depending on the
 * firmware, so all three are routed here.
 */
function homeInput(i: LensInput) {
  if (i.kind === 'select') {
    lens.home = moveBorder(lens.home, i.selected);
    return hints.refresh();
  }
  if (i.kind === 'gesture' && (i.gesture === 'swipeUp' || i.gesture === 'swipeDown')) {
    lens.home = moveBorder(lens.home, homeBorderRow(lens.home) + (i.gesture === 'swipeUp' ? -1 : 1));
    return hints.refresh();
  }
  if (i.kind === 'gesture' && i.gesture === 'press') {
    if (i.selected != null) lens.home = moveBorder(lens.home, i.selected);
    return void launchBordered();
  }
}

/** The status a live +1m echo puts in the title's right slot, or nothing. */
function liveEcho(): string | undefined {
  return lens.echo && lens.echo.until > Date.now() ? lens.echo.status : undefined;
}

/** Echo a value-changing action ("+1m") in the status slot, then let the widget's own state back in. */
function echoStatus(action: Action) {
  if (!lens.widget) return;
  lens.echo = { status: hintVerb(action, lens.page ?? lens.widget), until: Date.now() + ECHO_MS };
  clearTimeout(echoTimer);
  echoTimer = window.setTimeout(() => {
    lens.echo = null;
    void draw(lens.widget);
  }, ECHO_MS);
}

function clearEcho() {
  clearTimeout(echoTimer);
  lens.echo = null;
}

/** The glasses would not take an image, or took too long: draw the text timer from here on. */
async function fallBackToText() {
  if (!imageDigits) return;
  imageDigits = false;
  status('text timer: the glasses did not take the image digits');
  await draw(lens.widget);
}

/**
 * The ticker is one async chain per draw: each step reschedules, and a new draw
 * retires the old chain at its next step. That way a slow image update can hold
 * the seconds back instead of racing them. Every figure ticks — a countdown, a
 * stopwatch and a clock are the same component with a different mode.
 */
function restartTicker() {
  lens.tickGeneration++;
  lens.pulses = 0;
  if (!lens.widget || lens.widget.type !== 'countdown') return;
  void tickLoop(lens.tickGeneration);
}

async function tickLoop(generation: number) {
  while (generation === lens.tickGeneration) {
    await tick();
    if (generation !== lens.tickGeneration) return;
    await new Promise<void>((resolve) => setTimeout(resolve, TICK_MS));
  }
}

/**
 * The hero number, re-pushed only when it changed. An image takes about 800 ms on the
 * glass, so a caller awaits it before the seconds under it are written: the cells and
 * the line beneath them never disagree. Resolves false when the glasses would not take
 * the image, which is the lens's cue to fall back to text.
 */
async function syncDigits(w: Widget, now: number): Promise<boolean> {
  if (!lens.pageHasDigits) return true;
  const hero = figureReading(w, now, lens.clockOffset).number;
  if (hero === lens.shownHero) return true;
  if (!(await display.setImage(IDS.digits, minuteFrame(hero), IMAGE_BUDGET_MS))) {
    await fallBackToText();
    return false;
  }
  lens.shownHero = hero;
  return true;
}

/**
 * One tick: the hero number if it moved, and the line under it. A figure that is not
 * running, or whose source has not confirmed what is on glass, is already drawn right —
 * a paused clock's seconds and a stale one's must not advance.
 */
async function tick() {
  const w = lens.widget;
  if (!w || w.type !== 'countdown') return;
  const now = Date.now();
  if (figureExpired(w, now, lens.clockOffset)) return expiry(w, now);
  if (!figureRunning(w, now, lens.clockOffset) || !figureLive(w, now)) return;
  const body = bodyText(w, now, lens.clockOffset, pageOptions());
  if (!lens.pageHasDigits) {
    if (body !== lens.shownBody) {
      await display.setText(IDS.body, body);
      lens.shownBody = body;
    }
    return;
  }
  if (!(await syncDigits(w, now))) return;
  if (body !== lens.shownBody) {
    await display.setText(IDS.body, body);
    lens.shownBody = body;
  }
}

/**
 * Time's up: the first tick after zero repaints the page, so the title says so and
 * the hero digits settle at 00 with the seconds under them; the pulse then only
 * moves the brightness of that text, because G2 has no speaker or haptics. The
 * repaint is a text upgrade while the containers hold, so the digits never blink.
 */
async function expiry(w: Widget, now: number) {
  if (!lens.expiredOnGlass) return void draw(w);
  lens.pulses++;
  const elapsed = lens.pulses * TICK_MS;
  const pulsing = elapsed <= TIMES_UP_PULSE.durationMs;
  const level = pulsing ? pulseBrightness(Math.floor(elapsed / TIMES_UP_PULSE.periodMs)) : TIMES_UP_PULSE.settle;
  await display.setText(IDS.body, bodyText(w, now, lens.clockOffset, pageOptions()), level);
  if (!pulsing) { lens.pulses = 0; lens.tickGeneration++; } // steady at full brightness; nothing left to tick
}

async function accept(r: WidgetResponse) {
  lens.clockOffset = r.serverNow - Date.now();
  // A frame for the widget the wearer just closed is not theirs any more: Close is
  // instant, and a backend that has not cleared its current widget yet must not pull
  // it back onto the lens.
  if (!takesFrame(lens.widget, r.widget, lens.closedId)) return;
  // A confirm prompt and an open panel belong to the widget that had them: a new one on
  // glass must not inherit "tap again to reset", and the overlay closes with it.
  const changed = r.widget?.id !== lens.widget?.id;
  if (changed) { clearEcho(); lens.closedId = null; lens.pendingConfirm = null; closeSidebarState(); }
  // The page is drawn before the band is touched, so the state channel never paints the
  // page being replaced: a held state ends with the work it described, and a flash about
  // this widget stays readable when the answer arrives a beat later (an error frame and
  // the action's own response race each other).
  await draw(r.widget);
  if (changed) hints.clear(); else hints.release();
  // The page for the new widget is on glass, so a gesture made while it was on its way
  // can be delivered now: routed afresh against the widget the wearer can see.
  held.deliver((gesture) => void onInput({ kind: 'gesture', gesture }));
}

async function refetch(): Promise<boolean> {
  // A foreground is a resync, not a resume: the panel is where the wearer left it only
  // within a turn, so the widget comes back and the overlay does not.
  closeSidebarState();
  try {
    await accept(await api.current());
    setOnline(true);
    status('ready');
    return true;
  } catch (e) {
    if (revoked(e)) return false;
    status(`offline: ${e instanceof Error ? e.message : e}`);
    setOnline(false);
    return false;
  }
}

// ---------- identity: pairing, and the one token lifecycle ----------

/**
 * A 401 is a lost credential, not a lost connection. `revoke()` owns that fact, and
 * every catch that would otherwise call it offline checks here first: the wearer's
 * next move is a new code, not patience.
 */
const revoked = (e: unknown) => e instanceof ApiError && e.revoked;

/**
 * The one path a token changes. It writes the token, retires the socket, replaces every
 * piece of state the last identity put on glass (session.ts), and boots again from the
 * library. A swap therefore cannot leave the previous wearer's widget, page, library
 * names, border or prompt behind.
 */
async function resetForToken(token: string) {
  pairing = false;
  window.clearTimeout(pairTimer);
  const previous = socket;
  resetSession(lens, token, { store: storeToken, closeSocket: () => previous.dispose() });
  held.clear();
  clearEcho();
  hints.clear();
  socket = openSocket();
  if (!token) {
    await drawPairing();
    return;
  }
  showPairForm(false);
  await boot();
}

/**
 * Draw the startup mark, home, and the socket's first fetch: what a lens does once it
 * has a token. Recovery after a swap is this same sequence, not a different one.
 *
 * The startup page is the mark, alone on the panel while the socket and the library
 * arrive. A page rebuild clears every image container, so the display re-pushes a page's
 * images after both a create and a rebuild (display.ts); when the glasses will not take
 * the image at all, the beat is skipped and the plain home page draws, rather than
 * holding a blank frame. The startup page must exist before the mic can open, and this
 * one does.
 */
async function boot() {
  if (await display.show(bootPage())) await beat(BOOT_MS);
  await draw(null);
  socket.connect();
  await refetch();
  void reloadLibrary();
}

function openSocket(): LensSocket {
  return new LensSocket(onDown, {
    onOpen: () => setOnline(true),
    // Asked before the glass says `offline`, so a drop caused by a revoked credential is
    // only ever drawn as the pairing state: the two facts need opposite responses.
    onClose: () => void socketDropped(),
  });
}

async function socketDropped() {
  if (await probeToken()) return; // a 401, and revoke() has already taken the glass
  setOnline(false);
}

/**
 * A dropped socket cannot say why it dropped: the browser hides the status of a failed
 * handshake, so a 401 on the WebSocket arrives as an ordinary close. A drop while the
 * lens believed it was online therefore asks the API, and only a 401 — a token the
 * registry no longer resolves — is treated as a revocation. An offline phone fails the
 * same fetch with a network error and stays offline.
 */
async function probeToken(): Promise<boolean> {
  if (probing || pairing || !deviceToken()) return false;
  probing = true;
  try {
    await api.current();
    return false;
  } catch (e) {
    // A 401 has already routed to revoke(); anything else is the network, which offline covers.
    return revoked(e);
  } finally {
    probing = false;
  }
}

/**
 * The token no longer resolves — revoked, or never paired with this identity. The glass
 * is showing someone's state that is no longer theirs, so it goes at once and the lens
 * returns to the pairing state of home with a plain line. This is never drawn as
 * offline: the two need opposite things from the wearer.
 */
async function revoke() {
  if (pairing) return;
  await resetForToken('');
  pairNote(PAIRING_PHONE_RESULT.unpaired);
  hints.flash(HINTS.error(PAIRING_FAILURE.unpaired), ERROR_MS);
}

/** The pairing state of home: nothing to launch, and the hint says what it waits on. */
async function drawPairing() {
  pairing = true;
  await display.show(pairingPage());
  showPairForm(true);
  hints.refresh();
  status('no token: waiting for a pairing code');
}

// ---------- the phone's side of the same screen ----------

const pairField = () => document.getElementById('code') as HTMLInputElement | null;
const pairRow = () => document.querySelector('#pair .row') as HTMLElement | null;
const pairPart = (id: 'pair-sub' | 'pair-label') => document.getElementById(id);

function pairNote(line: string) {
  const el = document.getElementById('pair-note');
  if (el) el.textContent = line;
}

/** While a redemption runs, the label is the progress and the field takes no typing. */
function pairBusy(busy: boolean) {
  const field = pairField();
  const submit = document.querySelector('#pair button') as HTMLButtonElement | null;
  if (field) field.disabled = busy;
  if (submit) {
    submit.textContent = busy ? PAIRING_PHONE.busy : PAIRING_PHONE.submit;
    submit.disabled = busy;
  }
}

/** Show the field, or take the whole surface away when the lens has nothing to ask for. */
function showPairForm(shown: boolean) {
  const form = document.getElementById('pair');
  if (!form) return;
  form.hidden = !shown;
  if (!shown) return;
  const row = pairRow();
  if (row) row.hidden = false;
  for (const part of ['pair-sub', 'pair-label'] as const) {
    const el = pairPart(part);
    if (el) el.hidden = false;
  }
  pairBusy(false);
  pairNote('');
  // Focus on arrival: the first keystroke a wearer types belongs in this field.
  pairField()?.focus();
}

/** A redemption landed. The field has nothing left to do, so the phone says where to look. */
function pairSettled() {
  const form = document.getElementById('pair');
  if (!form) return;
  form.hidden = false;
  const row = pairRow();
  if (row) row.hidden = true;
  for (const part of ['pair-sub', 'pair-label'] as const) {
    const el = pairPart(part);
    if (el) el.hidden = true;
  }
  pairNote(PAIRING_PHONE.success);
}

/**
 * Redeem a code from the studio. Success is the only path that writes a token, and it
 * goes through resetForToken; each refusal puts its own line under the field and the
 * hint band's own line on glass, so 404, 409 and 410 never read alike.
 */
async function redeem(code: string) {
  const typed = enteredCode(code);
  if (!typed) return;
  pairNote('');
  pairBusy(true);
  status('pairing...');
  const r = await pair(typed);
  pairBusy(false);
  if (r.ok) return pairedUp(r.token);
  status(`pairing failed: ${r.line || r.reason}`);
  pairNote(PAIRING_PHONE_RESULT[r.reason]);
  hints.flash(HINTS.error(PAIRING_FAILURE[r.reason]), ERROR_MS);
}

/** A redemption landed: the new identity boots, and its state slot says `paired` for a beat. */
async function pairedUp(token: string) {
  await resetForToken(token);
  pairSettled();
  lens.home = { ...lens.home, status: PAIRING.paired };
  await drawHome();
  window.clearTimeout(pairTimer);
  pairTimer = window.setTimeout(() => {
    lens.home = { ...lens.home, status: undefined };
    void drawHome();
    showPairForm(false);
  }, TRANSIENT_MS);
}

function wirePairForm() {
  const form = document.getElementById('pair') as HTMLFormElement | null;
  const field = pairField();
  if (!form || !field) return;
  const set = (id: string, text: string) => {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  };
  set('pair-ask', PAIRING_PHONE.heading);
  set('pair-sub', PAIRING_PHONE.sub);
  set('pair-label', PAIRING_PHONE.label);
  const submit = form.querySelector('button');
  if (submit) submit.textContent = PAIRING_PHONE.submit;
  field.placeholder = PAIRING_PHONE.placeholder;
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    void redeem(field.value);
  });
  // The separators go as they arrive, so a code read off a screen and pasted whole is
  // the same string as one typed out; the route ignores them either way.
  field.addEventListener('input', () => {
    const clean = enteredCode(field.value);
    if (clean !== field.value) field.value = clean;
    // Typing again makes the last refusal stale: the new attempt gets its own answer.
    pairNote('');
  });
}

// ---------- the sidebar: the widget's own actions, over the body on the right ----------

/**
 * The widget's second surface (glasses-interaction.md §2). A double click opens it and
 * the same double click closes it, on every widget that has one; the panel is fixed
 * geometry, so a wearer who has opened one knows where the next one will be. It is an
 * overlay, not a second UI: the widget underneath is the one UI, and closing puts the
 * wearer back exactly where they were.
 */
function closeSidebarState() {
  lens.sidebarOpen = false;
  lens.sidebarSel = 0;
  // The prose a press opened goes with the panel it was drawn in: it was never state.
  lens.peek = null;
}

/** Open or close the panel, repainting so the band describes what is on glass. */
async function toggleSidebar() {
  if (lens.sidebarOpen) return closeSidebar();
  // The panel follows the border: a deck's cards each bring their own rows (§4.7), so a card
  // with rows is a panel even when the widget declares none.
  if (!lens.widget || !sidebarOf(lens.widget)) return;
  lens.sidebarOpen = true;
  lens.sidebarSel = 0;
  await draw(lens.widget);
}

async function closeSidebar() {
  const w = lens.widget;
  closeSidebarState();
  // The peek is state, so closing the panel drops it: a panel that re-opened onto prose the
  // wearer already closed would be a lie about where they are.
  const cleared = w?.peek ? applyOp(w, { op: 'view.close', target: 'sidebar' }).widget : w;
  await draw(cleared ?? w);
}

/**
 * Run the bordered row. `sidebar.more` is the one op that runs nothing on the backend:
 * the app cannot open the firmware menu (§2, SDK 0.0.16 has no call for it), so it
 * closes the panel and says where the complete list is rather than pretending to open
 * something it cannot.
 */
async function runSidebarRow(at: number) {
  const w = lens.widget;
  if (!w) return;
  const picked = sidebarRows(w)[at];
  if (!picked) return;
  if (picked.action?.op === 'sidebar.more') {
    await closeSidebar();
    return hints.flash(HINTS.result(SIDEBAR_RESULT.more), LIFECYCLE_REPORT_MS.done);
  }
  // The row goes to the server as the row it is, and the server says what it means: a
  // field to point (stored like any other change), prose to open (drawn for this press and
  // never stored), or an action that runs through the same path a gesture does. The lens
  // draws the answer instead of keeping a second idea of what the press did.
  return send({ sidebarRow: at });
}

/**
 * The page a `region: 'body'` row replaced: prose in the three bands, and nothing else. The
 * prose is the server's answer when a press just earned one, and the widget's own stored
 * peek when a payload carried it, so both routes to a body peek draw the same way.
 */
async function drawPeekBody(w: Widget | null = lens.widget) {
  const prose = lens.peek?.region === 'body' ? lens.peek.widget : w ? peekOf(w)?.widget : null;
  if (!prose) return;

  const now = Date.now();
  const rendered = renderPage(prose, now, lens.clockOffset, pageOptions());
  lens.shown = rendered;
  lens.shownId = prose.id;
  lens.shownBody = bodyText(prose, now, lens.clockOffset, pageOptions());
  await display.show(rendered);
  hints.refresh();
}

/**
 * One level in, one level out (§4.7): the double click pops the prose back to where it
 * came from — the page first, then the panel's rows — and only then closes the panel.
 * There is no third level, so nothing else can be popped.
 */
async function popPeek(): Promise<void> {
  const w = lens.widget;
  if (lens.peek) {
    lens.peek = null;
  } else {
    if (!w?.peek) return;
    const next = applyOp(w, { op: 'view.close', target: 'sidebar' }, Date.now() + lens.clockOffset);
    await draw(next.widget ?? w);
  }
  // Popping the prose lands on the panel's rows — unless the panel was the prose itself, which
  // is a deck's card: it has no rows behind it, so the panel closes instead of staying open
  // over nothing.
  if (!w) return;
  if (!sidebarOf(w) && !w.peek && cardPress(w, onGlass())?.from !== 'rows') lens.sidebarOpen = false;
  await draw(w);
}

/** Turn a page of hosted prose: the directional pair is all a peek advertises. */
async function turnPeek(direction: 'up' | 'down'): Promise<void> {
  const peek = lens.peek;
  if (peek) {
    const prose = peek.widget;
    if (!prose.pages?.length) return; // short prose is one panel: nothing to turn
    const at = Math.min(prose.pages.length - 1, Math.max(0, (prose.page ?? 0) + (direction === 'down' ? 1 : -1)));
    lens.peek = { ...peek, widget: { ...prose, page: at } };
    return peek.region === 'sidebar' ? draw(lens.widget) : drawPeekBody();
  }
  const w = lens.widget;
  if (!w?.peek) return;
  const next = applyOp(w, { op: direction === 'down' ? 'page.next' : 'page.prev' }, Date.now() + lens.clockOffset);
  await draw(next.widget ?? w);
}

// ---------- the menu: plugin rows first, then Save, Reset, Close ----------

/**
 * One menu row, picked or said. Save, Reset and Close are the lens's own lifecycle
 * rows, and every other row is the widget's own command, which the backend runs.
 * The menu is data (render.ts menuRows), so a pick needs no special cases here.
 */
async function runRow(row: MenuRow, itemId: number) {
  if (!lens.widget) return;
  if (!isLifecycle(row.action)) return send({ menuItemId: itemId });
  switch (row.action.op) {
    case 'widget.save': return saveNow();
    case 'widget.reset':
      // Reset destroys what the wearer has done, so it confirms first, and the prompt
      // names its own action (render.ts confirmHint: "tap again to reset · 2× cancel").
      lens.pendingConfirm = { widgetId: lens.widget.id, menuItemId: itemId, label: row.label, reset: true };
      return hints.refresh();
    case 'widget.close': return closeNow(itemId);
  }
}

/**
 * Save persists the widget as it stands, under its own title: the glasses have no
 * text input, so Save never asks for a name. The band answers at once, and the
 * backend's answer — did it already have this widget — is the record.
 */
async function saveNow() {
  const w = lens.widget;
  if (!w) return;
  hints.flash(w.savedFrom ? HINTS.savedAgain(w.title) : HINTS.saved(w.title), LIFECYCLE_REPORT_MS.done);
  try {
    const r = await api.save();
    if ('refused' in r) return hints.flash(HINTS.refusal(SAVE_REFUSAL[r.refused]), LIFECYCLE_REPORT_MS.refused);
    await accept({ widget: r.widget, serverNow: r.serverNow ?? Date.now() });
    // The library changed: re-read it, so the widget is on the list when the wearer closes it.
    void reloadLibrary(r.widget.id);
    hints.flash(r.again ? HINTS.savedAgain(w.title) : HINTS.saved(w.title), LIFECYCLE_REPORT_MS.done);
  } catch (e) {
    if (revoked(e)) return;
    status(`save failed: ${e instanceof Error ? e.message : e}`);
  }
}

/**
 * Reset puts the widget back to its creation state, keeping it on glass. The lens
 * applies the same op the backend does, at once, so the state the wearer sees is the
 * state that is restored; the backend's answer is then the record. Every widget was
 * constructed with that snapshot, so Reset never refuses (glasses-interaction.md §5).
 */
async function resetNow() {
  const w = lens.widget;
  if (!w) return;
  // Reset always has something to put back, so it never refuses and never reports itself:
  // the widget returning to its creation state is the whole feedback (glasses-interaction.md §5).
  const local = applyOp(w, { op: 'widget.reset' }, Date.now() + lens.clockOffset);
  if (local.widget) void draw(local.widget);
  try {
    const r = await api.reset();
    await accept({ widget: r.widget, serverNow: r.serverNow ?? Date.now() });
  } catch (e) {
    if (revoked(e)) return;
    status(`reset failed: ${e instanceof Error ? e.message : e}`);
  }
}

/**
 * Close returns to the home page, at once and without a word: the home page appearing
 * is the feedback. The backend is told so its current widget clears with it, but a
 * frame still carrying that widget cannot reopen it (ui.ts takesFrame).
 */
async function closeNow(itemId: number) {
  const w = lens.widget;
  if (!w) return;
  lens.closedId = w.id;
  lens.pendingConfirm = null;
  closeSidebarState();
  clearEcho();
  hints.clear();
  await draw(null);
  try {
    await api.action(w.id, { menuItemId: itemId });
  } catch (e) {
    status(`close failed: ${e instanceof Error ? e.message : e}`);
  }
}

// ---------- voice: hold always listens, and what follows depends on the UI ----------

/** One beat of the band, so the transcript reads before its result replaces it. */
const beat = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * One spoken turn (glasses-interaction.md §4). On home it builds; with a widget open
 * it is scoped to that widget and never silently becomes a different one, except
 * where the wearer asks for one in so many words.
 */
async function onVoice(text: string) {
  const turn = matchVoice(text, lens.widget, { confirming: !!currentConfirm() });
  hints.flash(HINTS.heard(text)); // what was heard, before what happened
  await beat(ECHO_BEAT_MS);
  switch (turn.kind) {
    case 'create': return create(text);
    case 'row': {
      const w = lens.widget;
      const at = w ? menuId(w, turn.row) : 0;
      return w && at ? runRow(turn.row, at) : create(text);
    }
    case 'sidebar':
      // Named a row: the border goes there first, so the wearer sees what the utterance
      // chose before it runs.
      lens.sidebarSel = turn.at;
      return runSidebarRow(turn.at);
    case 'op': return sayOp(turn.action);
    case 'confirm':
      hints.release();
      return answerConfirm(turn.answer);
    case 'none':
      // A widget that is open stays exactly as it is: nothing here acts on that.
      return hints.flash(HINTS.noMatch(), LIFECYCLE_REPORT_MS.refused);
  }
}

/**
 * Build what was said. With a widget open this is the one escape from it: an explicit
 * create intent closes first, so the wearer sees home and then the new tool.
 */
async function create(text: string) {
  if (lens.widget) {
    lens.closedId = lens.widget.id;
    closeSidebarState();
    clearEcho();
    hints.clear();
    await draw(null);
  }
  // A widget is on its way: a gesture made in the gap waits for the page it belongs to.
  held.expect();
  hints.hold(HINTS.thinking());
  try {
    await accept(await api.request(text));
  } catch (e) {
    status(`request failed: ${e instanceof Error ? e.message : e}`);
    if (await refetch()) hints.flash(HINTS.error('couldn\'t reach the agent'), ERROR_MS);
  }
}

/** A spoken number on a countdown: applied at once, then the backend's answer is the record. */
async function sayOp(action: Action) {
  const w = lens.widget;
  if (!w) return;
  const local = applyOp({ ...w, selected: onGlass() }, action, Date.now() + lens.clockOffset);
  echoStatus(action);
  if (local.widget) void draw(local.widget);
  return send({ op: action });
}

/** Answer the confirm prompt on glass the way a click does. */
async function answerConfirm(confirmed: boolean) {
  const p = currentConfirm();
  lens.pendingConfirm = null;
  if (!p) return;
  if (!confirmed) return draw(lens.widget);
  if (p.reset) return resetNow();
  const body: SendBody = p.menuItemId != null
    ? { menuItemId: p.menuItemId }
    : p.sidebarRow != null ? { sidebarRow: p.sidebarRow }
    : p.op ? { op: p.op } : { gesture: p.gesture ?? 'press' };
  return send({ ...body, confirmed: true });
}

async function onInput(i: LensInput) {
  // The pairing state of home binds nothing (§3): no menu, no sidebar, no widget, and
  // not reachable by voice. Only the phone can move it on.
  if (pairing) return;
  if (i.kind === 'foreground') return void refetch();
  if (i.kind === 'listenStart') return startListening();
  if (i.kind === 'listenEnd') return stopListening();

  if (i.kind === 'menu') {
    // One of the two is always what a menu press produces (§2): an open sidebar closes
    // as the menu opens, so the wearer never sees both at once.
    closeSidebarState();
    // Home has no menu, so a menu press there does nothing and says nothing.
    const picked = menuPick(lens.widget, i.itemId);
    if (!picked) return;
    // A menu pick is about the bordered row, the same as a press.
    lens.selected = onGlass();
    return runRow(picked, i.itemId);
  }

  if (!lens.widget) return homeInput(i); // home: the library's own inputs, nothing bound
  if (lens.sidebarOpen) {
    // Inside a peek the panel has no border to move: the swipe turns the prose, the press
    // is a working alias for the same turn (the directional pairs already name it), and
    // the double click goes back one level rather than closing.
    // A peek is prose in the panel whether a press just opened it (the server's answer) or a
    // payload carried the widget's own stored peek, so both are the panel's prose gestures.
    if (lens.peek || lens.widget.peek) {
      if (i.kind === 'select') return; // prose has no border to move
      if (i.gesture === 'doublePress') return popPeek();
      if (i.gesture === 'swipeDown' || i.gesture === 'press') return turnPeek('down');
      if (i.gesture === 'swipeUp') return turnPeek('up');
      return;
    }
    // The panel's own border moves with up and down, exactly as a list's does; the
    // firmware reports it as a selection, and the widget behind it is not touched.
    if (i.kind === 'select') { lens.sidebarSel = i.selected; return; }
    if (i.gesture === 'doublePress') return toggleSidebar();
    if (i.gesture === 'press') {
      // The firmware names the row its border is on, which is the one the wearer sees.
      if (i.selected != null) lens.sidebarSel = i.selected;
      return runSidebarRow(lens.sidebarSel);
    }
    return; // a swipe belongs to the list the border is in, not to the widget underneath
  }
  if (i.kind === 'select') {
    // Scrolling moves the border, not the anchor: the order on glass must not shuffle
    // under the wearer, but both bands name whatever row the border is on now — the
    // hint its verbs, the title its state indicator — so they cannot disagree about
    // which row the wearer is on.
    lens.row = i.selected;
    void refreshBands();
    return;
  }

  const gesture = i.gesture;
  if (i.selected != null) lens.row = i.selected;

  // A page a row opened owns the gestures it advertises: the double click pops it and the
  // directional pair turns its prose, so neither reaches the widget behind it.
  if (lens.peek?.region === 'body') {
    if (gesture === 'doublePress') return popPeek();
    if (gesture === 'swipeDown' || gesture === 'press') return turnPeek('down');
    if (gesture === 'swipeUp') return turnPeek('up');
    return;
  }

  // Fixed behaviour, not a binding: a widget with a panel gives it the double click (schema), so
  // the wearer's way in cannot be spent on something else.
  if (gesture === 'doublePress' && sidebarOf(lens.widget)) return toggleSidebar();

  // A card that carries its own rows reads on its press: the panel opens on the card's rows, and a
  // card whose one row is its answer has it on glass at once (§4.7) — a hand presses a flashcard,
  // it does not open a panel first.
  if (gesture === 'press') {
    const w = lens.widget;
    const press = cardPress(w, onGlass());
    if (press) {
      lens.sidebarOpen = true;
      lens.sidebarSel = 0;
      // The pressed card is the deck's selection from here on: the page the panel leaves behind
      // is rebuilt against this anchor, so the wearer's row is the one it re-anchors on. The
      // firmware's border itself is the firmware's (see the LENS-4 finding on the pop), not
      // something this lens can set.
      lens.selected = onGlass();
      lens.row = i.selected ?? lens.row;
      // A card whose panel is its prose answers from the server, which sends the prose back
      // without storing a peek: a stored one would hand the widget the peek's bindings and turn
      // the next card press into a page turn instead of reading that card's answer.
      if (press.from === 'item') {
        const card = lens.widget.items?.[onGlass()];
        if (!card) return;
        return send({ op: { op: 'view.open', itemId: card.id, target: 'sidebar' } });
      }
      // A card whose panel is its own rows opens them locally: there is no prose to fetch, and
      // the panel's border is the card's own first row.
      const read = press.answer
        ? applyOp({ ...lens.widget, selected: onGlass() }, { op: 'view.open', row: 0 }, Date.now() + lens.clockOffset).widget
        : null;
      return void draw(read ?? lens.widget);
    }
  }

  if (currentConfirm()) {
    if (gesture === 'press') return answerConfirm(true);
    return answerConfirm(false); // any other gesture cancels
  }

  // A new widget is on its way and the backend would discard an action for the one being
  // replaced: wait for the page, then deliver this gesture to it.
  if (held.offer(gesture)) return;

  // A text host has no list container, so the firmware has no border to move: up and down
  // are the widget's own selection, moved through the transition set (§4.2) and painted
  // in place, so the rows do not reorder and nothing rebuilds.
  if ((gesture === 'swipeUp' || gesture === 'swipeDown') && rowsHost(lens.widget) === 'text'
    && !gestureAction(lens.widget, gesture)) {
    return void moveSelection(gesture === 'swipeUp' ? -1 : 1);
  }

  // The press acts on the bordered item, and the page re-anchors on it when the
  // answer lands. The target is read once, before the optimistic redraw can move the
  // rows underneath it. Built-in ops apply at once; the backend's answer replaces it.
  const at = onGlass();
  lens.selected = at;
  const w = lens.widget!;
  // A scoreboard goes out as the row its player is drawn on, which the shared layer
  // resolves back to that player; every other widget sends the item index.
  const wire = w.type === 'counter' ? lens.row : at;
  const action = gestureAction(w, gesture);
  if (action?.op === 'timer.add') echoStatus(action);
  if (action && action.op !== 'plugin.call' && action.op !== 'item.open' && action.op !== 'timer.cancel') {
    const local = applyOp({ ...w, selected: at }, action, Date.now() + lens.clockOffset);
    if (local.widget) void draw(local.widget);
  }
  return send({ gesture }, wire);
}

type SendBody = {
  gesture?: 'press' | 'doublePress' | 'swipeUp' | 'swipeDown';
  menuItemId?: number;
  /** A row of the sidebar the wearer pressed, addressed from 0: the server says what it means. */
  sidebarRow?: number;
  confirmed?: boolean;
  /** A widget op the lens resolved itself, such as a countdown number said aloud. */
  op?: Action;
};

/** The action a press, a menu pick or a spoken op runs on the widget that is on glass now. */
function sentAction(body: SendBody): Action | undefined {
  if (body.op) return body.op;
  if (body.menuItemId != null) {
    const picked = menuPick(lens.widget, body.menuItemId);
    return picked && !isLifecycle(picked.action) ? picked.action : undefined;
  }
  return body.gesture ? lens.widget?.bindings[body.gesture] : undefined;
}

/** The name a confirm prompt uses: the menu label, else the bound tool or op. */
function confirmLabel(body: SendBody): string | undefined {
  const row = body.sidebarRow != null ? sidebarRows(lens.widget!)[body.sidebarRow]?.label : undefined;
  if (row) return row;
  const menu = body.menuItemId != null ? menuPick(lens.widget, body.menuItemId)?.label : undefined;
  if (menu) return menu;
  const action = sentAction(body);
  if (!action) return undefined;
  return action.op === 'plugin.call' ? action.tool.replace(/[_-]+/g, ' ') : hintVerb(action, lens.page ?? lens.widget ?? undefined);
}

async function send(body: SendBody, at = lens.selected) {
  const w = lens.widget;
  if (!w) return;
  // A saved timer's menu pick changes its time the same way a swipe does.
  const action = sentAction(body);
  if (body.menuItemId != null && action?.op === 'timer.add') echoStatus(action);
  try {
    const r = await api.action(w.id, { ...body, selected: at });
    setOnline(true);
    if (r.needsConfirm) {
      // A confirmation re-runs the action that asked for it, not whatever a bare
      // press is bound to.
      lens.pendingConfirm = body.menuItemId != null
        ? { widgetId: w.id, menuItemId: body.menuItemId, label: confirmLabel(body) }
        : body.sidebarRow != null ? { widgetId: w.id, sidebarRow: body.sidebarRow, label: confirmLabel(body) }
        : body.op ? { widgetId: w.id, op: body.op, label: confirmLabel(body) }
        : { widgetId: w.id, gesture: body.gesture ?? 'press', label: confirmLabel(body) };
      hints.refresh();
      return;
    }
    if (r.peek) {
      // The server resolved the row to prose: draw it in the region it named, over a widget
      // nothing touched. A body peek replaces the page, so the panel goes with it.
      lens.peek = r.peek;
      if (r.peek.region === 'body') closeSidebarState();
      hints.release();
      return r.peek.region === 'body' ? drawPeekBody() : draw(w);
    }
    await accept(r);
  } catch (e) {
    status(`action failed: ${e instanceof Error ? e.message : e}`);
    // The echo claimed something the backend did not do.
    clearEcho();
    if (await refetch()) hints.flash(HINTS.error('couldn\'t do that'), ERROR_MS);
  }
}

/**
 * Move the border in a text host. The widget owns the selection there (§4.5: our own mark
 * rather than the firmware's), so the border moves in state and the page is upgraded in
 * place. Nothing goes to the backend: the next press carries the row it is on with it.
 */
async function moveSelection(delta: 1 | -1) {
  const w = lens.widget;
  if (!w) return;
  const local = applyOp({ ...w, selected: onGlass() }, { op: 'selection.move', delta }, Date.now() + lens.clockOffset);
  if (!local.widget) return;
  lens.selected = local.widget.selected ?? lens.selected;
  await draw(local.widget);
}

/**
 * Repaint both bands for the row the border is on, without rebuilding the page: the
 * hint its verbs and the title its one state indicator (glasses-interaction.md §1).
 */
async function refreshBands() {
  if (!lens.widget) return;
  const at = { ...lens.widget, selected: onGlass() };
  const title = titleText(at.title, stateIndicator(at, Date.now(), lens.clockOffset));
  if (import.meta.env.DEV) console.debug(`band: row ${lens.row} onGlass ${onGlass()} -> "${title.trim()}"`);
  await display.setText(IDS.title, title);
  hints.refresh();
}

async function startListening() {
  if (lens.listening) return;
  lens.listening = true;
  hints.hold(HINTS.listening());
  if (display.typedAsk) return; // browser preview: ask on release
  socket.sendJson({ type: 'listen.start' });
  await display.mic(true);
}

async function stopListening() {
  if (!lens.listening) return;
  lens.listening = false;
  if (display.typedAsk) {
    const text = display.typedAsk();
    if (!text) return hints.release();
    // The preview has no mic, so the typed answer is the transcript: the lens owns
    // the turn from here, exactly as it does for a transcript from the backend. That
    // also means it is the lens that expects a widget change, in onVoice's create.
    return onVoice(text);
  }
  await display.mic(false);
  // A widget that is open owns the transcript: the backend transcribes it and hands
  // it back rather than building something, because a widget open never silently
  // becomes a different widget. Home has no vocabulary to match, so the backend
  // builds what it heard, and a gesture made in that gap waits for the new page.
  const scoped = !!lens.widget;
  if (!scoped) held.expect();
  socket.sendJson({ type: 'listen.end', ...(scoped ? { scoped: true } : {}) });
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
  // A lifecycle result the backend reports itself is shown as it arrives, for the
  // time the spec gives it: a done result for 3 s, a refusal for 4.
  const refusal = text.startsWith('×') || /^can't/.test(text);
  hints.flash(
    { text: fitWords(text, INNER_W), color: refusal ? BRIGHTNESS.content : BRIGHTNESS.chrome },
    refusal ? LIFECYCLE_REPORT_MS.refused : LIFECYCLE_REPORT_MS.done,
  );
}

function onDown(m: Down) {
  switch (m.type) {
    case 'widget': return void accept({ widget: m.widget, serverNow: m.serverNow });
    case 'transcript':
      // On home the backend is already building what it heard; with a widget open the
      // transcript is the lens's to match against that widget's vocabulary.
      if (!lens.widget) return hints.flash(HINTS.heard(m.text));
      return void onVoice(m.text);
    case 'state': return onState(m.text);
    case 'error':
      status(`error: ${m.message}`);
      return hints.flash(HINTS.error(m.message), ERROR_MS);
  }
}

/** The prompt the wearer can still answer: the one the widget on glass asked for. */
function currentConfirm() {
  return liveConfirm(lens.pendingConfirm, lens.widget);
}

async function main() {
  const even = await EvenDisplay.connect();
  display = even ?? new PreviewDisplay();
  hints = new HintChannel(
    (hint: Hint) => {
      if (import.meta.env.DEV) console.debug(`hint: ${hint.text}`);
      void display.setText(IDS.hint, hint.text, hint.color);
    },
    // The verb follows the state on glass: the bordered row decides whether a press
    // checks or unchecks, and paused decides pause vs resume. Home has its own hint,
    // the only one that names menu press; the pairing state says what it waits on.
    () => (pairing
      ? fitWords(PAIRING.hint, INNER_W)
      : lens.widget
        // The band is drawn from the same options the page is: it has to know the panel is
        // open and the prompt is waiting, or it describes a screen the wearer is not on.
        ? hintBand({ ...lens.widget, selected: onGlass() }, pageOptions(), Date.now(), lens.clockOffset)
        : homeHintBand(lens.home)),
  );
  socket = openSocket();
  onUnauthorized(() => void revoke());
  wirePairForm();
  status(even ? 'connected to glasses' : 'browser preview (not inside the Even app)');
  display.onInput((i) => void onInput(i));
  display.onAudio((pcm) => { if (lens.listening) socket.sendAudio(pcm); });
  // Idle teaches by example: the sentences rotate while nothing else is on the lens.
  // Registered before the token check, because pairing lands here without returning to main().
  window.setInterval(() => {
    if (pairing || lens.widget || lens.listening || lens.home.rows.length) return;
    lens.idleIndex = (lens.idleIndex + 1) % IDLE_EXAMPLES.length;
    lens.home = { ...lens.home, ask: IDLE_EXAMPLES[lens.idleIndex] };
    void paintAsk();
  }, IDLE_ROTATE_MS);
  // With no token there is nothing to fetch and nothing to draw but the way in: the
  // pairing state of home, and the phone's field under it.
  if (!deviceToken()) return drawPairing();
  if (ignoredUrlToken()) status('paired token in use: the ?t= in this URL is ignored');
  await boot();
}

void main();
