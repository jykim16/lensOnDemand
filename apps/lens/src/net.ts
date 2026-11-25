import type { Gesture, Widget } from '@lod/widget-spec';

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

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${apiBase()}/api/lens${path}`, {
    ...init,
    headers: { authorization: `Bearer ${deviceToken()}`, 'content-type': 'application/json', ...init.headers },
  });
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  return res.json() as Promise<T>;
}

export const api = {
  current: () => call<WidgetResponse>('/widget'),
  request: (text: string) => call<WidgetResponse>('/request', { method: 'POST', body: JSON.stringify({ text }) }),
  action: (id: string, body: { gesture?: Gesture; menuItemId?: number; selected?: number; confirmed?: boolean }) =>
    call<WidgetResponse>(`/widgets/${encodeURIComponent(id)}/action`, { method: 'POST', body: JSON.stringify(body) }),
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
