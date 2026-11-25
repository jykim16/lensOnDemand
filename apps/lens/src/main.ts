import { applyOp, bodyText, hintText, IDS, remainingSec, renderPage, type Widget } from '@lod/widget-spec';
import { EvenDisplay, PreviewDisplay, type Display, type LensInput } from './display.js';
import { api, deviceToken, LensSocket, type Down, type WidgetResponse } from './net.js';

/**
 * The glasses app: renders the backend's current widget and turns gestures into
 * actions. Timers and state live on the backend; this page only draws, applies
 * built-in ops at once for feel, and resyncs on foreground.
 */

const statusEl = document.getElementById('status')!;
const status = (s: string) => { statusEl.textContent = s; };

let display: Display;
let widget: Widget | null = null;
let shownKey = ''; // widget id + structure; a change means rebuild, else text upgrade
let clockOffset = 0; // serverNow - Date.now() at the last fetch
let selected = 0;
let listening = false;
let pendingConfirm: { gesture?: 'press'; menuItemId?: number } | null = null;
let ticker: number | undefined;
let flash = 0;

const IDLE: Widget = { id: 'idle', type: 'text', title: 'Lens on Demand', body: '\n\n   Hold the touchpad and ask for a tool.', bindings: {} };

async function draw(w: Widget | null) {
  widget = w;
  const shown = w ?? IDLE;
  const key = `${shown.id}:${shown.type}:${shown.items?.length ?? 0}:${shown.page ?? 0}:${shown.menu?.length ?? 0}`;
  if (key !== shownKey || shown.type === 'checklist' || shown.type === 'list') {
    selected = Math.min(selected, Math.max(0, (shown.items?.length ?? 1) - 1));
    if (key !== shownKey) selected = shown.selected ?? 0;
    shownKey = key;
    await display.show(renderPage(shown, Date.now(), clockOffset));
  } else {
    await display.setText(IDS.body, bodyText(shown, Date.now(), clockOffset));
    await display.setText(IDS.hint, pendingConfirm ? 'press to confirm · double press cancel' : hintText(shown));
  }
  restartTicker();
}

function restartTicker() {
  clearInterval(ticker);
  if (widget?.type !== 'countdown') return;
  ticker = window.setInterval(async () => {
    if (!widget || widget.type !== 'countdown') return clearInterval(ticker);
    const left = remainingSec(widget, Date.now(), clockOffset);
    if (left <= 0 && !widget.countdown?.paused) {
      // No speaker or haptics on G2: flash the digits for ten seconds instead.
      flash++;
      await display.setText(IDS.body, bodyText(widget, Date.now(), clockOffset), flash % 2 ? 4 : 0);
      if (flash > 20) { flash = 0; clearInterval(ticker); await display.setText(IDS.body, bodyText(widget), 4); }
      return;
    }
    await display.setText(IDS.body, bodyText(widget, Date.now(), clockOffset));
  }, 500);
}

function accept(r: WidgetResponse) {
  clockOffset = r.serverNow - Date.now();
  return draw(r.widget);
}

async function refetch() {
  try {
    await accept(await api.current());
    status('ready');
  } catch (e) {
    status(`offline: ${e instanceof Error ? e.message : e}`);
  }
}

async function onInput(i: LensInput) {
  if (i.kind === 'foreground') return refetch();
  if (i.kind === 'select') { selected = i.selected; return; }
  if (i.kind === 'listenStart') return startListening();
  if (i.kind === 'listenEnd') return stopListening();
  if (!widget) return;

  if (i.kind === 'menu') {
    const entry = renderPage(widget).menuMap[i.itemId];
    if (entry == null) return;
    return send({ menuItemId: i.itemId });
  }

  const gesture = i.gesture;
  if (i.selected != null) selected = i.selected;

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

async function send(body: { gesture?: 'press' | 'doublePress' | 'swipeUp' | 'swipeDown'; menuItemId?: number; confirmed?: boolean }) {
  if (!widget) return;
  try {
    const r = await api.action(widget.id, { ...body, selected });
    if (r.needsConfirm) {
      pendingConfirm = body.menuItemId != null ? { menuItemId: body.menuItemId } : { gesture: 'press' };
      await display.setText(IDS.hint, 'press to confirm · double press cancel');
      return;
    }
    await accept(r);
  } catch (e) {
    status(`action failed: ${e instanceof Error ? e.message : e}`);
    await refetch();
  }
}

async function startListening() {
  if (listening) return;
  listening = true;
  await display.setText(IDS.title, 'listening...');
  if (display.typedAsk) return; // browser preview: ask on release
  socket.sendJson({ type: 'listen.start' });
  await display.mic(true);
}

async function stopListening() {
  if (!listening) return;
  listening = false;
  if (display.typedAsk) {
    const text = display.typedAsk();
    if (text) { await display.setText(IDS.title, 'thinking...'); await accept(await api.request(text)); }
    else await draw(widget);
    return;
  }
  await display.mic(false);
  socket.sendJson({ type: 'listen.end' });
  await display.setText(IDS.title, 'thinking...');
}

function onDown(m: Down) {
  switch (m.type) {
    case 'widget': clockOffset = m.serverNow - Date.now(); void draw(m.widget); break;
    case 'transcript': void display.setText(IDS.title, `"${m.text}"`.slice(0, 40)); break;
    case 'state': if (m.text !== 'pong') void display.setText(IDS.title, m.text); break;
    case 'error': status(`error: ${m.message}`); break;
  }
}

const socket = new LensSocket(onDown);

async function main() {
  if (!deviceToken()) status('no device token: open the URL from `pnpm qr` (it carries ?t=...)');
  const even = await EvenDisplay.connect();
  display = even ?? new PreviewDisplay();
  status(even ? 'connected to glasses' : 'browser preview (not inside the Even app)');
  display.onInput((i) => void onInput(i));
  display.onAudio((pcm) => { if (listening) socket.sendAudio(pcm); });
  await draw(null); // the startup page must exist before the glasses mic can open
  socket.connect();
  await refetch();
}

void main();
