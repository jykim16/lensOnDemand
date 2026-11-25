import { renderPage, type SavedWidget, type Widget } from '@lod/widget-spec';

/**
 * Telegram Mini App studio: Library, Create and Connections. Every request
 * carries Telegram's signed initData; the Worker checks it and only lets the
 * owner in. The Edit form and the lens-size preview are stretch goals; the
 * preview here is a rough sketch drawn from the same renderer as the lens.
 *
 * Shell: a segmented control switches screens, one screen title above it, the
 * single primary action per screen goes in Telegram's MainButton, and light
 * haptics mark tab changes (LENS-6 section 3).
 */

const tg = window.Telegram?.WebApp;
tg?.ready();
tg?.expand();

// The header and the page sit on secondary_bg, the same token the CSS uses.
tg?.setHeaderColor?.('secondary_bg_color');
tg?.setBackgroundColor?.('secondary_bg_color');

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
  if (!res.ok) throw new Error((body as { error?: string }).error ?? `HTTP ${res.status}`);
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
  mb.setParams({ text, is_visible: true });
  mb.onClick(onClick);
  mb.show();
}

function hideMain() {
  if (mainHandler) tg?.MainButton.offClick(mainHandler);
  mainHandler = null;
  tg?.MainButton.hide();
}

const skeleton = (cards = 2) =>
  Array.from({ length: cards }, () => '<div class="card skeleton"><span></span><span></span></div>').join('');

function errorCard(message: string, retry: () => void) {
  app.innerHTML = `<div class="card"><h2>Something went wrong</h2><p class="meta">${esc(message)}</p>
    <div class="actions"><button class="btn primary" data-retry>Try again</button></div></div>`;
  app.querySelector('[data-retry]')!.addEventListener('click', retry);
}

function lensSketch(w: Widget): string {
  const p = renderPage(w);
  const boxes = [
    ...p.textObject.map((t) => `<div style="top:${t.yPosition / 2}px;height:${t.height / 2}px">${esc(t.content)}</div>`),
    ...(p.listObject ?? []).map((l) => `<div style="top:${l.yPosition / 2}px;height:${l.height / 2}px">${l.itemContainer.itemName.map(esc).join('\n')}</div>`),
  ];
  return `<div class="lens">${boxes.join('')}</div>`;
}

// ---------- Library ----------
/** The phrases worth showing: the widget's name is how you reach it anyway. */
function sayPhrases(s: SavedWidget): string[] {
  const name = s.name.trim().toLowerCase();
  return [...new Set(s.triggers.map((t) => t.trim()).filter(Boolean))].filter((t) => t.toLowerCase() !== name);
}

function widgetCard(s: SavedWidget): string {
  const say = sayPhrases(s);
  return `
    <div class="card">
      <div class="card-head">
        <h2>${esc(s.name)}</h2>
        <span class="menu-wrap">
          <button class="more" data-more aria-label="More actions for ${esc(s.name)}" aria-haspopup="true">⋯</button>
          <span class="menu" role="menu" hidden><button role="menuitem" data-delete="${esc(s.id)}">Delete</button></span>
        </span>
      </div>
      ${say.length ? `<div class="say"><span class="say-label">Say</span>${say.map((t) => `<span class="chip">${esc(t)}</span>`).join('')}</div>` : ''}
      <p class="meta">${esc(s.description)}</p>
      <div class="actions"><button class="btn primary" data-send="${esc(s.id)}">Send to glasses</button></div>
      <p class="err" hidden></p>
    </div>`;
}

async function library() {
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
    app.innerHTML = saved.map(widgetCard).join('');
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
function create() {
  app.innerHTML = `
    <p>Describe the widget. The same agent drafts it, with room for longer lists and custom gestures.</p>
    <textarea id="desc" rows="4" placeholder="game night scorer, 4 players, first to 10 wins"></textarea>
    <button id="draft">Draft it</button>
    <div id="result"></div>`;
  document.getElementById('draft')!.addEventListener('click', async () => {
    const description = (document.getElementById('desc') as HTMLTextAreaElement).value.trim();
    if (!description) return;
    const out = document.getElementById('result')!;
    out.innerHTML = '<p class="muted">Drafting...</p>';
    try {
      const { widget, error } = await api<{ widget: Widget; error?: string }>('/draft', { method: 'POST', body: JSON.stringify({ description }) });
      out.innerHTML = `
        ${error ? `<p class="muted">The agent couldn't build that (${esc(error)}).</p>` : ''}
        <p>${lensSketch(widget)}</p>
        <label>Name <input id="name" value="${esc(widget.title.toLowerCase())}" /></label>
        <label>Trigger phrases, comma separated <input id="triggers" placeholder="start game night" /></label>
        <button id="save">Save</button>
        <details><summary class="muted">Spec</summary><pre>${esc(JSON.stringify(widget, null, 2))}</pre></details>`;
      document.getElementById('save')!.addEventListener('click', async () => {
        const { id: _id, ...spec } = widget;
        const name = (document.getElementById('name') as HTMLInputElement).value.trim();
        const triggers = (document.getElementById('triggers') as HTMLInputElement).value.split(',').map((t) => t.trim()).filter(Boolean);
        try {
          await api('/saved', { method: 'POST', body: JSON.stringify({ name, triggers, description, params: [], spec }) });
          haptic.success();
          void library();
        } catch (e) {
          errorCard(why(e, 'save it'), () => void create());
        }
      });
    } catch (e) {
      out.innerHTML = `<p class="err">${esc(why(e, 'draft the widget'))}</p>`;
    }
  });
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
type TabId = 'library' | 'create' | 'connections';
const TABS: Record<TabId, { title: string; render: () => void | Promise<void> }> = {
  library: { title: 'Your widgets', render: library },
  create: { title: 'Create a widget', render: create },
  connections: { title: 'Connections', render: connections },
};
const ORDER: TabId[] = ['library', 'create', 'connections'];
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
  hideMain();
  window.scrollTo(0, 0);
  void TABS[id].render();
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

// Coming back from Google's consent page in the browser: refresh the status.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && current === 'connections') void connections();
});

show('library');
