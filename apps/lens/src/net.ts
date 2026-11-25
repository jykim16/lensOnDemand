import type { Action, Gesture, SaveRefusal, Widget } from '@lod/widget-spec';

/** Device token: from the QR dev URL (?t=...) on first load, then from localStorage. */
export function deviceToken(): string {
  const fromUrl = new URLSearchParams(location.search).get('t');
  try {
    if (fromUrl) localStorage.setItem('lod.token', fromUrl);
    return fromUrl ?? localStorage.getItem('lod.token') ?? '';
  } catch {
    return fromUrl ?? '';
  }
}

/** Backend origin. Same origin by default (the Worker serves this page); ?api= overrides for a packed .ehpk. */
export function apiBase(): string {
  const fromUrl = new URLSearchParams(location.search).get('api');
  return (fromUrl ?? import.meta.env.VITE_API_BASE ?? location.origin).replace(/\/$/, '');
}

export type WidgetResponse = { widget: Widget | null; serverNow: number; needsConfirm?: boolean };

/**
 * A route answered with a status the lens acts on rather than only reports: a 404
 * from Send means the row the wearer pressed is no longer in the library.
 */
export class ApiError extends Error {
  constructor(readonly path: string, readonly status: number, readonly reason: string | undefined) {
    super(`${path}: ${status}${reason ? ` ${reason}` : ''}`);
  }
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${apiBase()}/api/lens${path}`, {
    ...init,
    headers: { authorization: `Bearer ${deviceToken()}`, 'content-type': 'application/json', ...init.headers },
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({})) as { reason?: string; error?: string };
    throw new ApiError(path, res.status, body.reason ?? body.error);
  }
  return res.json() as Promise<T>;
}

/**
 * Save's route answers its refusal in the body with a 409, so it is not the `call`
 * path. The refusal is a code, and the lens renders the line lens-style.ts gives it.
 */
export type SaveAnswer =
  | { widget: Widget; saved: { id: string; name: string }; again: boolean; serverNow?: number }
  | { refused: SaveRefusal };

/** Reset's answer is always the widget, put back to its creation state (or null on home). It never refuses (§5). */
export type ResetAnswer = { widget: Widget | null; serverNow?: number };

async function post<T>(path: string): Promise<{ ok: true; body: T } | { ok: false; body: { error?: string; reason?: string } }> {
  const res = await fetch(`${apiBase()}/api/lens${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${deviceToken()}`, 'content-type': 'application/json' },
  });
  const body = await res.json().catch(() => ({}));
  return res.ok ? { ok: true, body: body as T } : { ok: false, body: body as { error?: string; reason?: string } };
}

export const api = {
  current: () => call<WidgetResponse>('/widget'),
  /** The home payload: `{ widgets: { id, name }[], total }`, capped by the backend at 20 rows. */
  home: () => call<unknown>('/home'),
  /** Launch a saved widget with no model call; a deleted id answers 404 with a reason. */
  send: (id: string) => call<WidgetResponse>(`/saved/${encodeURIComponent(id)}/send`, { method: 'POST' }),
  request: (text: string) => call<WidgetResponse>('/request', { method: 'POST', body: JSON.stringify({ text }) }),
  action: (id: string, body: { gesture?: Gesture; menuItemId?: number; selected?: number; confirmed?: boolean; op?: Action }) =>
    call<WidgetResponse>(`/widgets/${encodeURIComponent(id)}/action`, { method: 'POST', body: JSON.stringify(body) }),
  /** The reconcile path of a Menu Save: the backend keeps it and answers what it is now. */
  save: async (): Promise<SaveAnswer> => {
    const r = await post<{ widget: Widget; saved: { id: string; name: string }; again: boolean; serverNow: number }>('/widget/save');
    if (r.ok) return r.body;
    // An unknown code is still a refusal: the band names it rather than going quiet.
    return { refused: (r.body.reason ?? 'nothing_to_save') as SaveRefusal };
  },
  /** The reconcile path of a Menu Reset: the backend restores the stored definition or defaults. */
  reset: async (): Promise<ResetAnswer> => {
    const r = await post<ResetAnswer>('/widget/reset');
    if (!r.ok) throw new Error(r.body.error ?? 'reset failed');
    return r.body;
  },
};

export type Down =
  | { type: 'state'; text: string }
  | { type: 'transcript'; text: string }
  | { type: 'widget'; widget: Widget | null; serverNow: number }
  | { type: 'error'; message: string };

/** One WebSocket: PCM frames up, widget updates down. Reconnects with backoff. */
export class LensSocket {
  private ws: WebSocket | null = null;
  private retry = 500;
  /** onClose fires on every dropped connection, so the lens can say it is offline on glass. */
  constructor(
    private onMessage: (m: Down) => void,
    private hooks: { onOpen?: () => void; onClose?: () => void } = {},
  ) {}

  connect() {
    const url = new URL(`${apiBase()}/api/lens/ws`);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.searchParams.set('t', deviceToken());
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => { this.retry = 500; this.hooks.onOpen?.(); };
    ws.onmessage = (ev) => { try { this.onMessage(JSON.parse(ev.data)); } catch { /* ignore */ } };
    ws.onclose = () => {
      this.ws = null;
      this.hooks.onClose?.();
      setTimeout(() => this.connect(), this.retry);
      this.retry = Math.min(this.retry * 2, 10_000);
    };
    this.ws = ws;
  }
  get open() { return this.ws?.readyState === WebSocket.OPEN; }
  sendJson(m: unknown) { if (this.open) this.ws!.send(JSON.stringify(m)); }
  sendAudio(pcm: Uint8Array) { if (this.open) this.ws!.send(pcm as Uint8Array<ArrayBuffer>); }
}
