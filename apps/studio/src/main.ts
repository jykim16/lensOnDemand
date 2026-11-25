import {
  CANVAS, drawLensPage, fillParams, LENS_GREEN, renderPage, type SavedWidget, type Widget,
} from '@lod/widget-spec';
import { create, type CreateScreen } from './create.js';
import { editSavedWidget, type EditScreen } from './edit.js';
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

/**
 * The header carries the mark's icon form — the artwork on its own rounded square, the
 * same icon the favicon is — because a 2:1 lockup at 20 px has no interior left. It is
 * brand, not chrome: the ink keeps the artwork's own green and only the plate follows the
 * theme (bright on a dark plate, #0b7a2f on a light one). Telegram's colorScheme is the
 * truth inside the app; a plain browser falls back to the system preference.
 */
const markEl = document.getElementById('brand-mark') as HTMLImageElement | null;
function paintMark() {
  if (!markEl) return;
  const scheme = tg?.colorScheme ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  markEl.src = scheme === 'dark' ? '/logo/favicon.svg' : '/logo/favicon-light.svg';
}
paintMark();
tg?.onEvent?.('themeChanged', paintMark);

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

function showMain(text: string, onClick: () => void, active = true) {
  const mb = tg?.MainButton;
  if (!mb) return;
  if (mainHandler) mb.offClick(mainHandler);
  mainHandler = active ? onClick : null;
  mb.setParams({ text, is_visible: true, is_active: active });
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
            <button class="card-name" type="button" data-open="${esc(s.id)}">${esc(s.name)}</button>
            <span class="menu-wrap">
              <button class="more" data-more aria-label="More actions for ${esc(s.name)}" aria-haspopup="true">⋯</button>
              <span class="menu" role="menu" hidden><button role="menuitem" data-delete="${esc(s.id)}">Delete</button></span>
            </span>
          </div>
          <p class="meta">${esc(s.description)}</p>
        </div>
      </div>
      ${say.length ? `<div class="say"><span class="say-label">Say</span>${say.map((t) => `<span class="chip">${esc(t)}</span>`).join('')}</div>` : ''}
      <div class="actions">
        <button class="btn" data-open="${esc(s.id)}">Edit</button>
        <button class="btn primary" data-send="${esc(s.id)}">Send to glasses</button>
      </div>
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
    app.querySelectorAll<HTMLElement>('[data-open]').forEach((b) => b.addEventListener('click', () => {
      closeMenus();
      openEditor(b.dataset.open!);
    }));
    app.querySelectorAll<HTMLButtonElement>('[data-delete]').forEach((b) => b.addEventListener('click', async () => {
      const card = b.closest('.card')!;
      const name = card.querySelector('.card-name')?.textContent ?? 'this widget';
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

// ---------- Edit ----------
/** Runs while a saved widget is open in the editor. */
let editScreen: EditScreen | null = null;

/**
 * Edit sits under Library, not in the tab bar: one saved widget, opened from its card,
 * with the tab pill left where the person came from so Back lands there.
 */
function openEditor(id: string) {
  if (editScreen) {
    editScreen.destroy();
    editScreen = null;
  }
  createScreen?.destroy();
  createScreen = null;
  hideMain();
  pauseLive();
  current = null;
  titleEl.textContent = 'Edit widget';
  window.scrollTo(0, 0);
  editScreen = editSavedWidget({
    api,
    why,
    haptic,
    showMain,
    hasMainButton: Boolean(tg?.MainButton),
    id,
    onSaved: (savedId) => {
      justSaved = savedId;
      show('library');
    },
    onClose: () => show('library'),
  });
}

// ---------- Create ----------
/** The saved widget the library should call attention to after a save. */
let justSaved: string | null = null;
/** Runs when Create is left: stops the draft's clock and drops its listeners. */
let createScreen: CreateScreen | null = null;

function openCreate(example: string) {
  show('create');
  const box = document.getElementById('desc') as HTMLTextAreaElement | null;
  if (box) { box.value = example; box.focus(); }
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
  create: { title: 'Create a widget', render: createTab },
  connections: { title: 'Connections', render: connections },
};

/** Create is its own module: the draft, its phrases, its rehearsal and its refine box. */
function createTab() {
  createScreen = create({
    api,
    why,
    haptic,
    showMain,
    hideMain,
    // Telegram's MainButton carries Draft and Save; in a browser the screen draws its own.
    hasMainButton: Boolean(tg?.MainButton),
    onSaved: (id) => {
      justSaved = id;
      show('library');
    },
  });
}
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
  if (createScreen) {
    createScreen.destroy();
    createScreen = null;
  }
  if (editScreen) {
    editScreen.destroy();
    editScreen = null;
  }
  hideMain();
  pauseLive();
  window.scrollTo(0, 0);
  void TABS[id].render();
  if (id === 'live' && document.visibilityState === 'visible') resumeLive();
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
