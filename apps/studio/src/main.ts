import { renderPage, type SavedWidget, type Widget } from '@lod/widget-spec';

/**
 * Telegram Mini App studio: Library, Create and Connections. Every request
 * carries Telegram's signed initData; the Worker checks it and only lets the
 * owner in. The Edit form and the lens-size preview are stretch goals; the
 * preview here is a rough sketch drawn from the same renderer as the lens.
 */

const tg = window.Telegram?.WebApp;
tg?.ready();
tg?.expand();

const app = document.getElementById('app')!;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`/studio/api${path}`, {
    ...init,
    headers: { authorization: `tma ${tg?.initData ?? ''}`, 'content-type': 'application/json', ...init.headers },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error ?? `HTTP ${res.status}`);
  return body as T;
}

function notify(msg: string) {
  if (tg?.showAlert) tg.showAlert(msg);
  else alert(msg);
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
async function library() {
  app.innerHTML = '<p class="muted">Loading library...</p>';
  try {
    const saved = await api<SavedWidget[]>('/saved');
    if (!saved.length) {
      app.innerHTML = '<p>No saved widgets yet. Make one in Create.</p>';
      return;
    }
    app.innerHTML = saved.map((s) => `
      <div class="card">
        <b>${esc(s.name)}</b> <span class="muted">${esc(String(s.spec.type ?? ''))} · v${s.version}</span>
        <div class="muted">Say: ${esc([s.name, ...s.triggers].join(', '))}</div>
        <p>${esc(s.description)}</p>
        <button data-send="${esc(s.id)}">Send to lens</button>
        <button class="secondary" data-del="${esc(s.id)}">Delete</button>
      </div>`).join('');
    app.querySelectorAll<HTMLButtonElement>('[data-send]').forEach((b) => b.addEventListener('click', async () => {
      await api(`/saved/${b.dataset.send}/send`, { method: 'POST' });
      notify('Sent. It shows on the lens now, or the next time the app opens.');
    }));
    app.querySelectorAll<HTMLButtonElement>('[data-del]').forEach((b) => b.addEventListener('click', async () => {
      await api(`/saved/${b.dataset.del}`, { method: 'DELETE' });
      void library();
    }));
  } catch (e) {
    app.innerHTML = `<p>${esc(String(e instanceof Error ? e.message : e))}</p>`;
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
          notify(`Saved. Say "${name}" to the lens.`);
          void library();
        } catch (e) {
          notify(`Couldn't save: ${e instanceof Error ? e.message : e}`);
        }
      });
    } catch (e) {
      out.innerHTML = `<p>${esc(String(e instanceof Error ? e.message : e))}</p>`;
    }
  });
}

// ---------- Connections ----------
type Conn = { plugin: string; title: string; kind: 'oauth' | 'apiKey'; status: string; last4?: string };

async function connections() {
  app.innerHTML = '<p class="muted">Loading connections...</p>';
  try {
    const list = await api<Conn[]>('/connections');
    app.innerHTML = list.map((c) => `
      <div class="card">
        <b>${esc(c.title)}</b> <span class="muted">${esc(c.status.replace(/_/g, ' '))}${c.last4 ? ` · ends ${esc(c.last4)}` : ''}</span><br />
        ${c.status === 'connected'
          ? `<button class="secondary" data-off="${esc(c.plugin)}">Disconnect</button>`
          : c.kind === 'oauth'
            ? `<button data-google>Connect with Google</button>`
            : `<input type="password" id="key-${esc(c.plugin)}" placeholder="API key" /><button data-key="${esc(c.plugin)}">Save key</button>`}
      </div>`).join('');
    app.querySelectorAll<HTMLButtonElement>('[data-google]').forEach((b) => b.addEventListener('click', async () => {
      const { url } = await api<{ url: string }>('/connections/google/start', { method: 'POST' });
      // Leaves Telegram for the phone's browser; Google refuses sign-in in embedded web views.
      if (tg?.openLink) tg.openLink(url); else window.open(url, '_blank');
    }));
    app.querySelectorAll<HTMLButtonElement>('[data-key]').forEach((b) => b.addEventListener('click', async () => {
      const input = document.getElementById(`key-${b.dataset.key}`) as HTMLInputElement;
      const r = await api<{ ok: boolean; reason?: string }>(`/connections/${b.dataset.key}/key`, { method: 'POST', body: JSON.stringify({ key: input.value }) });
      input.value = '';
      if (!r.ok) notify(`Not saved: ${r.reason}`);
      void connections();
    }));
    app.querySelectorAll<HTMLButtonElement>('[data-off]').forEach((b) => b.addEventListener('click', async () => {
      await api(`/connections/${b.dataset.off}`, { method: 'DELETE' });
      void connections();
    }));
  } catch (e) {
    app.innerHTML = `<p>${esc(String(e instanceof Error ? e.message : e))}</p>`;
  }
}

const tabs: Record<string, () => void> = { library, create, connections };
document.querySelectorAll<HTMLButtonElement>('nav button').forEach((b) =>
  b.addEventListener('click', () => tabs[b.dataset.tab!]?.()),
);
// Coming back from Google's consent page in the browser: refresh the status.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && app.querySelector('[data-google],[data-off]')) void connections();
});
void library();
