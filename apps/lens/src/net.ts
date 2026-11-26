import type { Action, Gesture, SaveRefusal, Widget } from '@lod/widget-spec';

/**
 * The lens's credential: one token in one localStorage key, with one marker beside it
 * saying where it came from. `paired` means a person redeemed a pairing code for it, so
 * it is the wearer's own identity; a `?t=` in the URL is the dev/QR convenience and is
 * adopted only while nothing has been paired. That way a stale link cannot hand a paired
 * lens to another identity, which under multi-user would show the previous wearer's
 * widget and library to the next one.
 */
const TOKEN_KEY = 'lod.token';
const PAIRED_KEY = 'lod.token.paired';

export type TokenSource = 'paired' | 'legacy' | 'none';
export type StoredToken = { token: string; source: TokenSource };

/** What is stored now, without adopting anything from the URL. */
export function storedToken(): StoredToken {
  try {
    const token = localStorage.getItem(TOKEN_KEY) ?? '';
    if (!token) return { token: '', source: 'none' };
    return { token, source: localStorage.getItem(PAIRED_KEY) === '1' ? 'paired' : 'legacy' };
  } catch {
    return { token: '', source: 'none' };
  }
}

/**
 * Write the credential deliberately. Pairing redemption and the one reset path call
 * this; nothing writes the key on the way past. An empty token clears it, which is how
 * a revoked lens forgets an identity that no longer resolves.
 */
export function storeToken(token: string, source: 'paired' | 'legacy' = 'paired'): void {
  try {
    if (!token) {
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(PAIRED_KEY);
      return;
    }
    localStorage.setItem(TOKEN_KEY, token);
    if (source === 'paired') localStorage.setItem(PAIRED_KEY, '1');
    else localStorage.removeItem(PAIRED_KEY);
  } catch {
    // No storage: the ?t= path still carries this load, and pairing starts over next time.
  }
}

const urlToken = () => new URLSearchParams(location.search).get('t') ?? '';

/**
 * The token every request carries. A paired token is the answer outright; `?t=` is
 * adopted only while nothing is paired, which is the legacy dev/QR flow exactly as it
 * was (`pnpm qr` opens the lens with the token in the URL and it persists).
 */
export function deviceToken(): string {
  const stored = storedToken();
  if (stored.source === 'paired') return stored.token;
  const fromUrl = urlToken();
  if (fromUrl) {
    storeToken(fromUrl, 'legacy');
    return fromUrl;
  }
  return stored.token;
}

/** A `?t=` the lens is ignoring because a paired token is in use, so a dev knows why. */
export function ignoredUrlToken(): string {
  return storedToken().source === 'paired' ? urlToken() : '';
}

/** Backend origin. Same origin by default (the Worker serves this page); ?api= overrides for a packed .ehpk. */
export function apiBase(): string {
  const fromUrl = new URLSearchParams(location.search).get('api');
  return (fromUrl ?? import.meta.env.VITE_API_BASE ?? location.origin).replace(/\/$/, '');
}

export type WidgetResponse = {
  widget: Widget | null;
  serverNow: number;
  needsConfirm?: boolean;
  /**
   * The prose a sidebar row opened, and the region the server says to draw it in. Nothing
   * about the widget changed: a peek is drawn for this press and never stored.
   */
  peek?: { widget: Widget; region: 'sidebar' | 'body' };
};

/**
 * A route answered with a status the lens acts on rather than only reports: a 404
 * from Send means the row the wearer pressed is no longer in the library, and a 401
 * means the token no longer resolves to an owner — which is not the same fact as
 * being offline.
 */
export class ApiError extends Error {
  constructor(readonly path: string, readonly status: number, readonly reason: string | undefined) {
    super(`${path}: ${status}${reason ? ` ${reason}` : ''}`);
  }
  /** A credential the registry no longer resolves: revoked, or never paired here. */
  get revoked() { return this.status === 401; }
}

/**
 * One handler for a rejected credential, installed by the lens. Every route funnels
 * through it, so a revocation takes the wearer to pairing on the next request whether
 * it was a fetch or the socket that noticed first.
 */
let unauthorized: (() => void) | null = null;
export function onUnauthorized(handler: () => void): void { unauthorized = handler; }

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${apiBase()}/api/lens${path}`, {
    ...init,
    headers: { authorization: `Bearer ${deviceToken()}`, 'content-type': 'application/json', ...init.headers },
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({})) as { reason?: string; error?: string };
    if (res.status === 401) unauthorized?.();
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
  if (!res.ok && res.status === 401) unauthorized?.();
  return res.ok ? { ok: true, body: body as T } : { ok: false, body: body as { error?: string; reason?: string } };
}

/**
 * What a pair redemption answers. The three refusals carry a reason the lens names, and
 * `line` is the route's own sentence for the phone to show under the field; `failed`
 * is a route or a network the lens could not read, which is never dressed up as one of
 * the three.
 */
export type PairFailure = 'unknown' | 'used' | 'expired' | 'failed';
export type PairResult =
  | { ok: true; token: string; deviceId: string; serverNow: number }
  | { ok: false; reason: PairFailure; line: string };

/**
 * Pairing, step two (design.md, "Multi-user isolation"): the code alone decides whose
 * lens this becomes, so this is the one route the lens calls without a token.
 */
export async function pair(code: string): Promise<PairResult> {
  try {
    const res = await fetch(`${apiBase()}/api/lens/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code }),
    });
    const body = await res.json().catch(() => ({})) as {
      token?: unknown; deviceId?: unknown; serverNow?: unknown; reason?: unknown; error?: unknown;
    };
    const line = typeof body.error === 'string' ? body.error : '';
    if (!res.ok || typeof body.token !== 'string') {
      const reason = body.reason === 'unknown' || body.reason === 'used' || body.reason === 'expired'
        ? body.reason
        : 'failed';
      return { ok: false, reason, line };
    }
    return {
      ok: true,
      token: body.token,
      deviceId: typeof body.deviceId === 'string' ? body.deviceId : '',
      serverNow: typeof body.serverNow === 'number' ? body.serverNow : Date.now(),
    };
  } catch {
    return { ok: false, reason: 'failed', line: '' };
  }
}

export const api = {
  current: () => call<WidgetResponse>('/widget'),
  /** The home payload: `{ widgets: { id, name }[], total }`, capped by the backend at 20 rows. */
  home: () => call<unknown>('/home'),
  /** Launch a saved widget with no model call; a deleted id answers 404 with a reason. */
  send: (id: string) => call<WidgetResponse>(`/saved/${encodeURIComponent(id)}/send`, { method: 'POST' }),
  request: (text: string) => call<WidgetResponse>('/request', { method: 'POST', body: JSON.stringify({ text }) }),
  action: (id: string, body: { gesture?: Gesture; menuItemId?: number; sidebarRow?: number; selected?: number; confirmed?: boolean; op?: Action }) =>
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
  private disposed = false;
  /** onClose fires on every dropped connection, so the lens can say it is offline on glass. */
  constructor(
    private onMessage: (m: Down) => void,
    private hooks: { onOpen?: () => void; onClose?: () => void } = {},
  ) {}

  connect() {
    if (this.disposed) return;
    const url = new URL(`${apiBase()}/api/lens/ws`);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.searchParams.set('t', deviceToken());
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => { this.retry = 500; this.hooks.onOpen?.(); };
    ws.onmessage = (ev) => { try { this.onMessage(JSON.parse(ev.data)); } catch { /* ignore */ } };
    ws.onclose = () => {
      this.ws = null;
      if (this.disposed) return;
      this.hooks.onClose?.();
      setTimeout(() => this.connect(), this.retry);
      this.retry = Math.min(this.retry * 2, 10_000);
    };
    this.ws = ws;
  }
  get open() { return this.ws?.readyState === WebSocket.OPEN; }
  sendJson(m: unknown) { if (this.open) this.ws!.send(JSON.stringify(m)); }
  sendAudio(pcm: Uint8Array) { if (this.open) this.ws!.send(pcm as Uint8Array<ArrayBuffer>); }
  /**
   * A new identity: stop reconnecting and detach, so a close caused by the swap cannot
   * report the old credential as offline and nothing from the old socket arrives.
   */
  dispose() {
    this.disposed = true;
    const ws = this.ws;
    this.ws = null;
    if (!ws) return;
    ws.onopen = null;
    ws.onmessage = null;
    ws.onclose = null;
    ws.close();
  }
}
