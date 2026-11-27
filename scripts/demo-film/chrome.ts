/**
 * A minimal Chrome DevTools Protocol client: launch a headless chromium, evaluate in the
 * page, type into it, click, and take screenshots. The demo film and the studio capture
 * both drive a real browser through this, so every picture in the film comes from the
 * product running, not from a drawing of it.
 *
 * Deliberately small: no dependencies, one websocket, request/response by id.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const CHROME = process.env.CHROME ?? [
  '/usr/local/bin/chromium', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/local/bin/google-chrome',
].find((path) => existsSync(path));

type Message = { id?: number; result?: any; error?: { message: string } };

export type Browser = {
  send(method: string, params?: Record<string, unknown>): Promise<any>;
  /** Evaluate an expression in the page and return its value. */
  eval<T = unknown>(expression: string): Promise<T>;
  screenshot(): Promise<Buffer>;
  insertText(text: string): Promise<void>;
  viewport(width: number, height: number, deviceScaleFactor?: number): Promise<void>;
  /** Subscribe to a CDP event (Fetch.requestPaused and friends). */
  on(event: string, handler: (params: any) => void): void;
  close(): Promise<void>;
};

export async function launchBrowser(opts: { userDataDir?: string } = {}): Promise<Browser> {
  if (!CHROME) throw new Error('no chromium: set CHROME=/path/to/chromium');
  const port = 9400 + Math.floor(Math.random() * 500);
  const proc: ChildProcess = spawn(CHROME, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars',
    '--force-color-profile=srgb', '--font-render-hinting=none',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${opts.userDataDir ?? `/tmp/demo-film-chrome-${process.pid}-${port}`}`,
    'about:blank',
  ], { stdio: 'ignore' });

  const until = Date.now() + 20_000;
  let target: { webSocketDebuggerUrl: string } | undefined;
  while (Date.now() < until && !target) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json() as { type: string; webSocketDebuggerUrl: string }[];
      target = list.find((entry) => entry.type === 'page');
    } catch { /* still starting */ }
    if (!target) await sleep(150);
  }
  if (!target) throw new Error('chromium did not expose a page target');

  const socket = new WebSocket(target.webSocketDebuggerUrl);
  const pending = new Map<number, (message: Message) => void>();
  let next = 0;
  const listeners = new Map<string, (params: any) => void>();
  socket.onmessage = (event: MessageEvent) => {
    const message = JSON.parse(String(event.data)) as Message & { method?: string; params?: any };
    if (message.id !== undefined) pending.get(message.id)?.(message);
    else if (message.method) listeners.get(message.method)?.(message.params);
  };
  await new Promise<void>((resolve, reject) => { socket.onopen = () => resolve(); socket.onerror = (e) => reject(e); });

  const send = (method: string, params: Record<string, unknown> = {}): Promise<any> => new Promise((resolve, reject) => {
    const id = ++next;
    pending.set(id, (message) => {
      pending.delete(id);
      if (message.error) reject(new Error(`${method}: ${message.error.message}`));
      else resolve(message.result);
    });
    socket.send(JSON.stringify({ id, method, params }));
  });

  await send('Page.enable');
  await send('Runtime.enable');

  return {
    send,
    async eval<T>(expression: string): Promise<T> {
      const result = await send('Runtime.evaluate', {
        expression, returnByValue: true, awaitPromise: true,
      });
      if (result.exceptionDetails) {
        throw new Error(`eval failed: ${result.exceptionDetails.exception?.description ?? result.exceptionDetails.text}`);
      }
      return result.result.value as T;
    },
    async screenshot(): Promise<Buffer> {
      const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      return Buffer.from(shot.data, 'base64');
    },
    async insertText(text: string): Promise<void> {
      await send('Input.insertText', { text });
    },
    async viewport(width: number, height: number, deviceScaleFactor = 1): Promise<void> {
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor, mobile: width < 500 });
    },
    on(event: string, handler: (params: any) => void): void {
      listeners.set(event, handler);
    },
    async close(): Promise<void> {
      try { socket.close(); } catch { /* already gone */ }
      proc.kill('SIGKILL');
    },
  };
}

/** Navigate and wait for the page's own readiness signal. */
export async function goto(browser: Browser, url: string, ready: string, timeoutMs = 60_000): Promise<void> {
  await browser.send('Page.navigate', { url });
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const ok = await browser.eval<boolean>(`!!(${ready})`).catch(() => false);
    if (ok) return;
    await sleep(120);
  }
  throw new Error(`page never became ready: ${ready}`);
}
