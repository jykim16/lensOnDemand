import {
  applyOp, CANVAS, drawLensPage, fillParams, glyph, hintVerb, HINT_ORDER, LENS_GREEN, LENS_TYPE, renderPage, withDefaults,
  type Action, type Gesture, type GlyphName, type SavedWidget, type Widget,
} from '@lod/widget-spec';
import { HttpError, LivePoll, type LiveState } from './live.js';

/**
 * Telegram Mini App studio: Library, Create and Connections. Every request
 * carries Telegram's signed initData; the Worker checks it and only lets the
 * owner in.
 *
 * Shell: a segmented control switches screens, one screen title above it, the
 * single primary action per screen goes in Telegram's MainButton, and light
 * haptics mark tab changes (LENS-6 section 3). Create previews the drafted
 * widget with the shared lens renderer and lets the user play it before saving.
 */

const tg = window.Telegram?.WebApp;
tg?.ready();
tg?.expand();

// The header and the page sit on secondary_bg, the same token the CSS uses.
tg?.setHeaderColor?.('secondary_bg_color');
tg?.setBackgroundColor?.('secondary_bg_color');

// The lens greens have one source, packages/widget-spec/lens-style.ts, measured
// off the glass. CSS reads them here so the skeleton frame draws the real ones.
for (const level of [1, 2, 3, 4] as const) {
  document.documentElement.style.setProperty(`--lens-ink-${level}`, LENS_GREEN[level]);
}

const app = document.getElementById('app')!;
const titleEl = document.getElementById('screen-title')!;
const tabsEl = document.getElementById('tabs')!;
const pill = document.getElementById('tab-pill')!;

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

const haptic = {
  tab: () => tg?.HapticFeedback.impactOccurred('light'),
  success: () => tg?.HapticFeedback.notificationOccurred('success'),
  error: () => tg?.HapticFeedback.notificationOccurred('error'),
};

/** What to tell the user when a request fails: what happened and what to do. */
function why(e: unknown, action: string): string {
  const text = e instanceof Error ? e.message : String(e);
  if (/initData|open the studio/i.test(text)) return 'Sign in from the Telegram bot, then try again.';
  if (/not the owner/i.test(text)) return 'This studio belongs to another Telegram account.';
  return `Couldn't ${action}. Try again in a moment.`;
}

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`/studio/api${path}`, {
    ...init,
    headers: { authorization: `tma ${tg?.initData ?? ''}`, 'content-type': 'application/json', ...init.headers },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new HttpError(res.status, (body as { error?: string }).error ?? `HTTP ${res.status}`);
  return body as T;
}

/** Telegram's own confirmation sheet, with window.confirm as the fallback outside it. */
function confirmInTelegram(message: string): Promise<boolean> {
  if (!tg?.showConfirm) return Promise.resolve(window.confirm(message));
  return new Promise((resolve) => tg.showConfirm(message, (ok) => resolve(Boolean(ok))));
}

// One MainButton handler at a time; every screen change clears the last one.
let mainHandler: (() => void) | null = null;

function showMain(text: string, onClick: () => void) {
  const mb = tg?.MainButton;
  if (!mb) return;
  if (mainHandler) mb.offClick(mainHandler);
  mainHandler = onClick;
  mb.setParams({ text, is_visible: true, is_active: true });
  mb.hideProgress();
  mb.onClick(onClick);
  mb.show();
}

function hideMain() {
  if (mainHandler) tg?.MainButton?.offClick(mainHandler);
  mainHandler = null;
  tg?.MainButton?.hide();
}

const skeleton = (cards = 2) =>
  Array.from({ length: cards }, () => '<div class="card skeleton"><span></span><span></span></div>').join('');

function errorCard(message: string, retry: () => void) {
  app.innerHTML = `<div class="card"><h2>Something went wrong</h2><p class="meta">${esc(message)}</p>
    <div class="actions"><button class="btn primary" data-retry>Try again</button></div></div>`;
  app.querySelector('[data-retry]')!.addEventListener('click', retry);
}

// ---------- Live ----------
/**
 * What is on the glasses right now. The Worker owns the clock a countdown runs
 * on, so each answer's serverNow becomes an offset and the page is redrawn on
 * the local clock with it; polling exists only while this screen is up.
 */
const live = new LivePoll({
  fetchFrame: () => api<{ widget: Widget | null; serverNow: number }>('/current'),
  onChange: () => paintLive(),
});
let ticker: number | undefined;
let shownKey = ''; // what was last drawn: a countdown changes every tick, nothing else does

function liveScreen() {
  shownKey = '';
  app.innerHTML = `
    <div class="mirror" id="mirror" hidden></div>
    <div class="card empty" id="live-empty" hidden>
      <h2>Nothing on the glasses yet</h2>
      <p class="meta">Long-press the touchpad and say what you want, like “12-minute pasta timer”, or send a widget from Library.</p>
    </div>
    <p class="live-note" id="live-note" hidden></p>`;
  paintLive();
}

function paintLive() {
  const host = document.getElementById('mirror');
  const empty = document.getElementById('live-empty');
  const note = document.getElementById('live-note');
  if (!host || !empty || !note) return;
  const { status, widget } = live.state;
  host.hidden = !widget;
  empty.hidden = status !== 'empty';
  note.hidden = status === 'live';
  note.textContent = status === 'reconnecting' ? 'Reconnecting to the glasses…'
    : status === 'stale' ? 'Telegram’s session has expired. Close the studio and open it again to keep watching.'
    : status === 'loading' ? 'Looking at the glasses…'
    : '';
  drawMirror();
}

function drawMirror() {
  const host = document.getElementById('mirror');
  const w = live.state.widget;
  if (!host || !w || !host.clientWidth) return;
  const scale = host.clientWidth / CANVAS.width;
  const key = [
    w.id, w.type, w.page ?? 0, w.selected ?? 0, w.body ?? '', scale,
    (w.items ?? []).map((it) => `${it.label}${it.done ? ' x' : ''}`).join('|'),
    (w.counters ?? []).map((c) => `${c.label}${c.value}`).join('|'),
  ].join(':');
  // A countdown's digits move every second; nothing else on this page does.
  if (key === shownKey && w.type !== 'countdown') return;
  shownKey = key;
  drawLensPage(renderPage(w, Date.now(), live.state.offsetMs), host, scale, w.selected ?? 0);
}

function resumeLive() {
  live.start();
  // The countdown is local once the offset is in: redraw at the lens's own pace.
  ticker ??= window.setInterval(drawMirror, 500);
  drawMirror();
}

function pauseLive() {
  live.stop();
  clearInterval(ticker);
  ticker = undefined;
}

// ---------- Library ----------
/** The phrases worth showing: the widget's name is how you reach it anyway. */
function sayPhrases(s: SavedWidget): string[] {
  const name = s.name.trim().toLowerCase();
  return [...new Set(s.triggers.map((t) => t.trim()).filter(Boolean))].filter((t) => t.toLowerCase() !== name);
}

function widgetCard(s: SavedWidget, index: number, isNew: boolean): string {
  const say = sayPhrases(s);
  return `
    <div class="card"${isNew ? ' data-new' : ''}>
      <div class="head">
        <div class="thumb" data-thumb="${index}"></div>
        <div class="head-main">
          <div class="card-head">
            <h2>${esc(s.name)}</h2>
            <span class="menu-wrap">
              <button class="more" data-more aria-label="More actions for ${esc(s.name)}" aria-haspopup="true">⋯</button>
              <span class="menu" role="menu" hidden><button role="menuitem" data-delete="${esc(s.id)}">Delete</button></span>
            </span>
          </div>
          <p class="meta">${esc(s.description)}</p>
        </div>
      </div>
      ${say.length ? `<div class="say"><span class="say-label">Say</span>${say.map((t) => `<span class="chip">${esc(t)}</span>`).join('')}</div>` : ''}
      <div class="actions"><button class="btn primary" data-send="${esc(s.id)}">Send to glasses</button></div>
      <p class="err" hidden></p>
    </div>`;
}

/** Each card leads with the lens itself, drawn by the shared preview at thumbnail size. */
const THUMB_SCALE = 0.2;

async function library() {
  const isNew = justSaved;
  justSaved = null;
  app.innerHTML = skeleton(2);
  try {
    const saved = await api<SavedWidget[]>('/saved');
    if (!saved.length) {
      app.innerHTML = `
        <div class="card empty">
          <h2>No widgets yet</h2>
          <p class="meta">Save a widget here and your glasses open it by name, without waiting.</p>
          <div class="example"><p>“12-minute pasta timer”</p></div>
        </div>`;
      showMain('Try this example', () => openCreate('12-minute pasta timer'));
      return;
    }
    app.innerHTML = saved.map((s, i) => widgetCard(s, i, s.id === isNew)).join('');
    app.querySelectorAll<HTMLElement>('[data-thumb]').forEach((el) => {
      const s = saved[Number(el.dataset.thumb)];
      if (!s) return;
      try {
        drawLensPage(renderPage(fillParams(s, s.id)), el, THUMB_SCALE);
      } catch {
        el.remove();
      }
    });
    app.querySelectorAll<HTMLButtonElement>('[data-send]').forEach((b) => b.addEventListener('click', async () => {
      const err = b.closest('.card')!.querySelector<HTMLElement>('.err')!;
      b.disabled = true;
      b.textContent = 'Sending…';
      err.hidden = true;
      try {
        await api(`/saved/${b.dataset.send}/send`, { method: 'POST' });
        haptic.success();
        b.dataset.state = 'sent';
        b.textContent = 'Sent to glasses';
        window.setTimeout(() => {
          b.disabled = false;
          delete b.dataset.state;
          b.textContent = 'Send to glasses';
        }, 2400);
      } catch (e) {
        haptic.error();
        b.disabled = false;
        b.textContent = 'Send to glasses';
        err.textContent = why(e, 'send it to the glasses');
        err.hidden = false;
      }
    }));
    app.querySelectorAll<HTMLButtonElement>('[data-delete]').forEach((b) => b.addEventListener('click', async () => {
      const card = b.closest('.card')!;
      const name = card.querySelector('h2')!.textContent ?? 'this widget';
      closeMenus();
      if (!(await confirmInTelegram(`Delete “${name}”? This can't be undone.`))) return;
      try {
        await api(`/saved/${b.dataset.delete}`, { method: 'DELETE' });
        haptic.success();
        void library();
      } catch (e) {
        haptic.error();
        const err = card.querySelector<HTMLElement>('.err')!;
        err.textContent = why(e, 'delete it');
        err.hidden = false;
      }
    }));
  } catch (e) {
    errorCard(why(e, 'load your widgets'), () => void library());
  }
}

// ---------- Create ----------
type DraftResponse = { widget: Widget; error?: string };

/** Ops applyOp can run on the phone; item.open and plugin.call only run on the backend. */
const LOCAL_OPS = new Set<Action['op']>([
  'timer.pause', 'timer.resume', 'timer.cancel', 'timer.add',
  'item.toggle', 'counter.add', 'counter.undo', 'page.next', 'page.prev',
]);

const GESTURE_GLYPH: Record<Gesture, GlyphName> = {
  press: 'press', swipeUp: 'swipeUp', swipeDown: 'swipeDown', doublePress: 'doublePress',
};

/** The saved widget the library should call attention to after a save. */
let justSaved: string | null = null;
/** Runs when Create is left: clears its clock and its resize listener. */
let createCleanup: (() => void) | null = null;

/** A name in the words the person used, not the widget's title lowercased. */
function spokenName(description: string): string {
  const first = description.split(/[,.;\n]/)[0]!.trim();
  let cut = first.length > 40 ? first.slice(0, 40).replace(/\s+\S*$/, '') : first;
  // Don't leave a dangling "the" or "for" where the name was cut.
  cut = cut.replace(/\s+(the|a|an|of|for|to|and|in|on|with|my|that|at)$/i, '');
  return cut.charAt(0).toUpperCase() + cut.slice(1);
}

/**
 * Other ways to ask for this widget. The name already routes to it, and the
 * library shows this list under "Say", so the name and its duplicates stay out.
 */
function suggestTriggers(w: Widget, name: string): string[] {
  const taken = new Set([name.toLowerCase(), w.title.trim().toLowerCase()]);
  const out: string[] = [];
  const add = (phrase: string) => {
    const key = phrase.trim().toLowerCase();
    if (!key || taken.has(key) || out.some((p) => p.toLowerCase() === key)) return;
    out.push(phrase.trim());
  };
  const byType: Record<Widget['type'], string[]> = {
    countdown: ['start the timer'],
    checklist: ['show my checklist', 'what’s left to do'],
    list: ['show my list', 'what’s on my list'],
    counter: ['keep score', 'new game'],
    reader: ['show it again'],
    text: ['show it again'],
  };
  const sec = w.countdown?.durationSec ?? 0;
  if (w.type === 'countdown' && sec > 0) add(sec % 60 === 0 ? `${sec / 60} minute timer` : `${sec} second timer`);
  byType[w.type].forEach(add);
  return out.slice(0, 4);
}

/** What went wrong, in plain words a person can act on. */
function draftReason(error: string): string {
  if (/rate|quota|429|too many/i.test(error)) return 'Too many drafts at once. Wait a minute, then try again.';
  if (/timeout|timed out|abort/i.test(error)) return 'The draft took too long and gave up.';
  if (/fetch|network|HTTP 5/i.test(error)) return "The studio couldn't reach the drafter.";
  return "It didn't come back as something your glasses can show.";
}

/** A lens frame with nothing in it yet, in the glass's own greens. */
const lensSkeleton = () => `
  <div class="card preview">
    <div class="lens-frame skeleton-lens" role="img" aria-label="Drafting">
      <i style="top:9%;width:46%"></i><i style="top:36%;width:60%"></i>
      <i style="top:52%;width:48%"></i><i style="top:68%;width:54%"></i>
      <i style="bottom:11%;width:32%"></i>
    </div>
  </div>`;

function create() {
  app.innerHTML = `
    <p class="lead">Say what you want on your glasses. You'll see it working before you save it.</p>
    <textarea id="desc" rows="3" placeholder="Game night scorer, 4 players, first to 10 wins"></textarea>
    <div id="result"></div>`;
  const desc = document.getElementById('desc') as HTMLTextAreaElement;
  const out = document.getElementById('result')!;
  let widget: Widget | null = null;
  let draftWidget: Widget | null = null;
  let description = '';
  let selected = 0;
  let tick: number | undefined;
  let saving = false;

  const stopTick = () => {
    if (tick !== undefined) window.clearInterval(tick);
    tick = undefined;
  };

  function draw() {
    const host = app.querySelector<HTMLElement>('#lens-host');
    if (!host || !widget) return;
    drawLensPage(renderPage(widget), host, host.clientWidth / CANVAS.width, selected);
  }

  /** A key in the lens's own gesture vocabulary, naming what it does to this widget. */
  function keyLabel(g: Gesture, action: Action, w: Widget): string {
    const mark = esc(glyph(GESTURE_GLYPH[g]));
    if (action.op === 'counter.add') {
      const counter = w.counters?.find((c) => c.id === action.counterId);
      if (counter) {
        const label = counter.label.length > 18 ? `${counter.label.slice(0, 18)}…` : counter.label;
        return `${mark} ${esc(label)} ${action.delta > 0 ? '+' : ''}${action.delta}`;
      }
    }
    const verb = action.op === 'timer.pause' && w.countdown?.paused ? 'resume' : hintVerb(action);
    return `${mark} ${esc(verb)}`;
  }

  /** The gesture row and what to say about gestures this preview can't run. */
  function metaHtml(w: Widget): string {
    const bound = withDefaults(w).bindings;
    const buttons = HINT_ORDER.map((g) => {
      const action = bound[g];
      if (!action || !LOCAL_OPS.has(action.op)) return '';
      return `<button class="key" data-gesture="${g}">${keyLabel(g, action, w)}</button>`;
    }).join('');
    const rows = w.type === 'checklist' || w.type === 'list' ? '<p class="hint">Tap a row to move the highlight.</p>' : '';
    const none = buttons ? '' : '<p class="hint">This one just shows what you asked for.</p>';
    return `${buttons ? `<div class="gestures">${buttons}</div>` : ''}${none}${rows}`;
  }

  function refreshMeta() {
    const meta = document.getElementById('lens-meta');
    if (meta && widget) meta.innerHTML = metaHtml(widget);
  }

  /** Put the new card under the sticky header, so the lens is what the person sees. */
  function reveal(card: Element | null) {
    if (!card) return;
    const quiet = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: card.getBoundingClientRect().top + window.scrollY - 96, behavior: quiet ? 'auto' : 'smooth' });
  }

  function showResult(drafted: Widget, text: string) {
    draftWidget = withDefaults(drafted);
    widget = draftWidget;
    selected = widget.selected ?? 0;
    const name = spokenName(text);
    const phrases = suggestTriggers(widget, name);
    out.innerHTML = `
      <div class="card preview">
        <div class="lens-frame" role="img" aria-label="How ${esc(widget.title)} looks on your glasses"><div id="lens-host"></div></div>
        <div id="lens-meta">${metaHtml(widget)}</div>
      </div>
      <div class="card form">
        <label class="field" for="name">
          <span class="field-label">Name</span>
          <input id="name" maxlength="40" autocomplete="off" value="${esc(name)}" />
        </label>
        ${phrases.length ? `<div class="field">
          <span class="field-label">Say</span>
          <div class="chips">${phrases.map((p) => `<button class="chip" type="button" data-phrase="${esc(p)}" aria-pressed="true">${esc(p)}</button>`).join('')}</div>
          <p class="hint">Tap a phrase to leave it out.</p>
        </div>` : ''}
        <div class="actions"><button class="btn" type="button" data-restart>Start over</button></div>
        <p class="saved" id="saved" role="status" hidden></p>
        <p class="err" id="save-err" hidden></p>
      </div>
      <details class="spec"><summary>JSON</summary><pre>${esc(JSON.stringify(widget, null, 2))}</pre></details>`;
    draw();
    stopTick();
    if (widget.type === 'countdown') tick = window.setInterval(draw, 1000);

    const nameInput = document.getElementById('name') as HTMLInputElement;
    const label = () => {
      const n = nameInput.value.trim();
      const short = n.length > 26 ? `${n.slice(0, 26).trimEnd()}…` : n;
      tg?.MainButton.setParams({ text: n ? `Save as ${short}` : 'Save', is_active: Boolean(n) });
    };
    nameInput.addEventListener('input', label);
    showMain('Save', () => void save());
    label();
    reveal(out.querySelector('.card'));
  }

  function showFailure(reason: string) {
    widget = null;
    draftWidget = null;
    stopTick();
    haptic.error();
    out.innerHTML = `
      <div class="card">
        <h2>Couldn't build that</h2>
        <p class="meta">${esc(reason)}</p>
        <p class="hint">Try rephrasing it: one job, said the way you'd say it out loud.</p>
      </div>`;
    showMain('Draft it', () => void run());
    reveal(out.querySelector('.card'));
  }

  async function run() {
    const text = desc.value.trim();
    if (!text) {
      haptic.error();
      desc.focus();
      return;
    }
    description = text;
    widget = null;
    stopTick();
    out.innerHTML = lensSkeleton();
    hideMain();
    const stop = new AbortController();
    const giveUp = window.setTimeout(() => stop.abort(), 45_000);
    try {
      const { widget: drafted, error } = await api<DraftResponse>('/draft', {
        method: 'POST',
        body: JSON.stringify({ description: text }),
        signal: stop.signal,
      });
      // The backend hands back a placeholder titled "Couldn't build that" when it
      // fails; that must never reach the screen as a widget someone can save.
      if (error || !drafted || /^couldn't build that/i.test(drafted.title)) {
        showFailure(draftReason(error ?? 'no widget'));
        return;
      }
      showResult(drafted, text);
    } catch (e) {
      showFailure(stop.signal.aborted ? 'The draft took too long and gave up.' : why(e, 'draft the widget'));
    } finally {
      window.clearTimeout(giveUp);
    }
  }

  async function save() {
    if (!widget || saving) return;
    const nameInput = document.getElementById('name') as HTMLInputElement;
    const name = nameInput.value.trim();
    if (!name) {
      haptic.error();
      nameInput.focus();
      return;
    }
    const triggers = [...app.querySelectorAll<HTMLButtonElement>('[data-phrase][aria-pressed="true"]')].map((b) => b.dataset.phrase!);
    const { id: _id, ...spec } = widget;
    saving = true;
    tg?.MainButton.showProgress();
    try {
      const saved = await api<SavedWidget>('/saved', { method: 'POST', body: JSON.stringify({ name, triggers, description, params: [], spec }) });
      haptic.success();
      justSaved = saved.id;
      const note = document.getElementById('saved');
      if (note) {
        note.textContent = 'Saved. Opening your widgets…';
        note.hidden = false;
      }
      tg?.MainButton.setParams({ text: 'Saved', is_active: false });
      window.setTimeout(() => show('library'), 900);
    } catch (e) {
      saving = false;
      tg?.MainButton.hideProgress();
      haptic.error();
      const err = document.getElementById('save-err');
      if (err) {
        err.textContent = why(e, 'save it');
        err.hidden = false;
      }
    }
  }

  // One delegated handler: the gesture row is redrawn as the widget changes state.
  function onGesture(e: Event) {
    const canvas = (e.target as HTMLElement).closest<HTMLCanvasElement>('#lens-host canvas');
    if (canvas && (widget?.type === 'checklist' || widget?.type === 'list')) {
      const list = renderPage(widget).listObject?.[0];
      const rows = list?.itemContainer.itemName.length ?? 0;
      if (!list || !rows) return;
      const rect = canvas.getBoundingClientRect();
      const y = ((e as MouseEvent).clientY - rect.top) / (rect.height / CANVAS.height);
      const top = list.yPosition + Math.max(0, (list.height - rows * LENS_TYPE.rowHeight) / 2);
      const row = Math.floor((y - top) / LENS_TYPE.rowHeight);
      if (row < 0 || row >= rows) return;
      selected = row;
      widget = { ...widget, selected: row };
      draw();
      return;
    }
    const chip = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-phrase]');
    if (chip) {
      chip.setAttribute('aria-pressed', chip.getAttribute('aria-pressed') === 'true' ? 'false' : 'true');
      return;
    }
    if ((e.target as HTMLElement).closest('[data-restart]')) {
      widget = null;
      draftWidget = null;
      stopTick();
      out.innerHTML = '';
      showMain('Draft it', () => void run());
      desc.focus();
      return;
    }
    const button = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-gesture]');
    if (!button || !widget) return;
    const action = withDefaults(widget).bindings[button.dataset.gesture as Gesture];
    if (!action) return;
    const result = applyOp(widget, action);
    if (result.closed || !result.widget) {
      // Cancelling closes the widget on the glasses; start the preview over.
      widget = draftWidget;
      selected = 0;
      draw();
      refreshMeta();
      document.getElementById('lens-meta')?.insertAdjacentHTML(
        'beforeend',
        '<p class="hint">That closes it on your glasses, so the preview started over.</p>',
      );
      return;
    }
    widget = result.widget;
    selected = widget.selected ?? selected;
    draw();
    refreshMeta();
  }
  app.addEventListener('click', onGesture);

  const redraw = () => draw();
  window.addEventListener('resize', redraw);
  createCleanup = () => {
    stopTick();
    app.removeEventListener('click', onGesture);
    window.removeEventListener('resize', redraw);
  };

  showMain('Draft it', () => void run());
  desc.focus();
}

// ---------- Connections ----------
type ConnStatus = 'connected' | 'not_connected' | 'needs_reconnecting';
type Conn = { plugin: string; title: string; kind: 'oauth' | 'apiKey'; status: ConnStatus; last4?: string };

const STATUS: Record<ConnStatus, string> = {
  connected: 'Connected',
  not_connected: 'Not connected',
  needs_reconnecting: 'Needs reconnect',
};
const dotState = (s: ConnStatus) => (s === 'needs_reconnecting' ? 'needs_reconnect' : s);

function serviceRow(c: Conn): string {
  const action =
    c.status === 'connected'
      ? `<button class="btn" data-off="${esc(c.plugin)}">Disconnect</button>`
      : c.status === 'needs_reconnecting'
        ? `<button class="btn danger" data-google>Reconnect</button>`
        : '';
  return `
    <div class="service">
      <span class="dot" data-state="${dotState(c.status)}"></span>
      <span class="service-main">
        <span class="service-name">${esc(c.title)}</span>
        <span class="service-status" data-state="${dotState(c.status)}">${STATUS[c.status]}</span>
      </span>
      ${action}
    </div>`;
}

/** Gmail and Google Tasks share one consent, so they share one row group. */
function googleCard(services: Conn[]): string {
  const needsSignIn = services.some((s) => s.status !== 'connected');
  return `
    <div class="card">
      <div class="card-head">
        <h2>Google</h2>
        ${needsSignIn ? '<button class="btn primary" data-google>Connect Google</button>' : ''}
      </div>
      <p class="meta">One sign-in covers ${services.length === 2 ? 'both' : 'all of them'}.</p>
      ${services.map(serviceRow).join('')}
    </div>`;
}

function keyCard(c: Conn): string {
  const saved = c.status === 'connected' && c.last4 ? `•••• ${esc(c.last4)}` : STATUS[c.status];
  return `
    <div class="card">
      <div class="card-head"><h2>${esc(c.title)}</h2>
        ${c.status === 'connected' ? `<button class="btn" data-off="${esc(c.plugin)}">Disconnect</button>` : ''}
      </div>
      <div class="key-row"><span class="key-value">${saved}</span></div>
      <div class="key-row">
        <input type="password" id="key-${esc(c.plugin)}" autocomplete="off"
          placeholder="${c.status === 'connected' ? 'Paste a new key to replace it' : 'Paste your key'}" />
        <button class="btn primary" data-key="${esc(c.plugin)}">Save key</button>
      </div>
      <p class="err" hidden></p>
    </div>`;
}

async function connections() {
  app.innerHTML = skeleton(1);
  try {
    const list = await api<Conn[]>('/connections');
    if (!list.length) {
      app.innerHTML = '<div class="card empty"><h2>Nothing to connect yet</h2><p class="meta">Widgets that read your mail or tasks ask for it here.</p></div>';
      return;
    }
    const google = list.filter((c) => c.kind === 'oauth');
    const keys = list.filter((c) => c.kind === 'apiKey');
    app.innerHTML = [google.length ? googleCard(google) : '', ...keys.map(keyCard)].join('');

    app.querySelectorAll<HTMLButtonElement>('[data-google]').forEach((b) => b.addEventListener('click', async () => {
      try {
        const { url } = await api<{ url: string }>('/connections/google/start', { method: 'POST' });
        // Leaves Telegram for the phone's browser; Google refuses sign-in in embedded web views.
        if (tg?.openLink) tg.openLink(url); else window.open(url, '_blank');
      } catch (e) {
        haptic.error();
        errorCard(why(e, 'open Google'), () => void connections());
      }
    }));
    app.querySelectorAll<HTMLButtonElement>('[data-key]').forEach((b) => b.addEventListener('click', async () => {
      const input = document.getElementById(`key-${b.dataset.key}`) as HTMLInputElement;
      const err = b.closest('.card')!.querySelector<HTMLElement>('.err')!;
      if (!input.value.trim()) { err.textContent = 'Paste the key first.'; err.hidden = false; return; }
      b.disabled = true;
      const key = input.value;
      try {
        const r = await api<{ ok: boolean; reason?: string }>(`/connections/${b.dataset.key}/key`, { method: 'POST', body: JSON.stringify({ key }) });
        if (!r.ok) throw new Error(r.reason);
        input.value = '';
        haptic.success();
        void connections();
      } catch (e) {
        haptic.error();
        b.disabled = false;
        err.textContent = 'That key didn’t work. Check it and paste it again.';
        err.hidden = false;
      } finally {
        input.value = '';
      }
    }));
    app.querySelectorAll<HTMLButtonElement>('[data-off]').forEach((b) => b.addEventListener('click', async () => {
      try {
        await api(`/connections/${b.dataset.off}`, { method: 'DELETE' });
        haptic.success();
        void connections();
      } catch (e) {
        haptic.error();
        errorCard(why(e, 'disconnect it'), () => void connections());
      }
    }));
  } catch (e) {
    errorCard(why(e, 'load your connections'), () => void connections());
  }
}

// ---------- Shell ----------
type TabId = 'live' | 'library' | 'create' | 'connections';
const TABS: Record<TabId, { title: string; render: () => void | Promise<void> }> = {
  live: { title: 'On your glasses', render: liveScreen },
  library: { title: 'Your widgets', render: library },
  create: { title: 'Create a widget', render: create },
  connections: { title: 'Connections', render: connections },
};
const ORDER: TabId[] = ['live', 'library', 'create', 'connections'];
let current: TabId | null = null;

function show(id: TabId) {
  if (id === current) return;
  const first = current === null;
  current = id;
  const index = ORDER.indexOf(id);
  titleEl.textContent = TABS[id].title;
  pill.style.transform = `translateX(${index * 100}%)`;
  for (const b of tabsEl.querySelectorAll<HTMLButtonElement>('[data-tab]')) {
    const on = b.dataset.tab === id;
    b.setAttribute('aria-selected', String(on));
    b.tabIndex = on ? 0 : -1;
  }
  if (!first) haptic.tab();
  if (createCleanup) {
    createCleanup();
    createCleanup = null;
  }
  hideMain();
  pauseLive();
  window.scrollTo(0, 0);
  void TABS[id].render();
  if (id === 'live' && document.visibilityState === 'visible') resumeLive();
}

function openCreate(example: string) {
  show('create');
  const box = document.getElementById('desc') as HTMLTextAreaElement | null;
  if (box) { box.value = example; box.focus(); }
}

function closeMenus() {
  app.querySelectorAll<HTMLElement>('.menu').forEach((m) => (m.hidden = true));
}

tabsEl.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-tab]');
  if (b) show(b.dataset.tab as TabId);
});
tabsEl.addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
  const last = ORDER.length - 1;
  const next: TabId = (current && ORDER[(ORDER.indexOf(current) + (e.key === 'ArrowRight' ? 1 : last)) % ORDER.length]) || 'library';
  show(next);
  tabsEl.querySelector<HTMLButtonElement>(`[data-tab="${next}"]`)?.focus();
  e.preventDefault();
});

app.addEventListener('click', (e) => {
  const more = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-more]');
  if (!more) { closeMenus(); return; }
  const menu = more.parentElement!.querySelector<HTMLElement>('.menu')!;
  const opening = menu.hidden;
  closeMenus();
  menu.hidden = !opening;
});
// A tap anywhere else, including one that scrolls the page, dismisses the menu.
window.addEventListener('scroll', closeMenus, { passive: true });

// Polling is for a page you can see: hiding the studio stops it and coming back
// resumes at once. Coming back from Google's consent page also refreshes status.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') { pauseLive(); return; }
  if (current === 'live') resumeLive();
  if (current === 'connections') void connections();
});
window.addEventListener('resize', drawMirror);

show('live');
