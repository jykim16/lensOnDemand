import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { connectWidget, WidgetSchema, type Widget } from '@lod/widget-spec';
import type { ActionInput } from '../src/actions.js';
import { DeviceObject } from '../src/device.js';
import { seal } from '../src/crypto.js';
import { sqlStorage } from './sql.js';

/**
 * The press an unconnected widget has (widget-types.md §2). The row is the connection, so the
 * press opens it, and both answers are honest ones: a connection made since the widget was drawn
 * is read, and one that has not been made says where it is made. What it never does is answer
 * nothing while the band says `tap connect` — the wall's inbox tile promised `tap open` over
 * three rows that opened silence.
 */

const KEY = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));

type Device = {
  action(widgetId: string, input: ActionInput): Promise<{ widget: Widget | null; needsConfirm?: boolean }>;
  getCurrent(): Promise<{ widget: Widget | null; serverNow: number }>;
  setCurrent(w: Widget | null, opts?: { push?: boolean }): Widget | null;
};

/** A device whose owner has connected nothing: no connections row at all. */
async function coldDevice(): Promise<{ device: Device; sql: ReturnType<typeof sqlStorage> }> {
  const db = new DatabaseSync(':memory:');
  const sql = sqlStorage(db);
  const object = new DeviceObject({ storage: { sql } } as never, {
    OPENAI_API_KEY: 'test', OPENAI_MODEL: 'test', DEEPGRAM_API_KEY: 'test', DEEPGRAM_MODEL: 'test',
    GOOGLE_CLIENT_ID: 'client', GOOGLE_CLIENT_SECRET: 'secret', TELEGRAM_BOT_TOKEN: 'test',
    TELEGRAM_OWNER_ID: '1', DEVICE_TOKEN: 'test', CONNECTIONS_KEY: KEY, PUBLIC_BASE_URL: 'http://localhost:8787',
  } as never);
  return { device: object as unknown as Device, sql };
}

/**
 * The wall's shipped tile as the drafter at 51d67bd answered it: three rows labelled
 * `Unread message 1..3`, no refs, `tap open` in the band. `connectWidget` is what the backend
 * makes of it once the connection row says gmail is not connected.
 */
const inbox = (): Widget => connectWidget(WidgetSchema.parse({
  id: 'w-inbox',
  type: 'list',
  title: 'inbox with three unread messages',
  bindings: { press: { op: 'item.open' } },
  items: [1, 2, 3].map((n) => ({ id: `i${n}`, label: `Unread message ${n}` })),
  source: { plugin: 'gmail', tool: 'search', args: { query: 'is:unread', max: 3 } },
}));

afterEach(() => vi.unstubAllGlobals());

describe('the connect row of an unconnected widget', () => {
  it('is one row, and a press on it says where the connection is made', async () => {
    const { device } = await coldDevice();
    const w = inbox();
    device.setCurrent(w);

    const r = await device.action(w.id, { gesture: 'press' });

    // A card, not the same connect row again: a press that answers nothing is the defect.
    expect(r.widget?.type).toBe('text');
    expect(r.widget?.title).toBe('connect gmail');
    expect(r.widget?.body).toContain('studio app, Connections');
    // The connection drawing is still underneath, so the way back is the way in.
    expect((await device.getCurrent()).widget?.dataState).toBeUndefined();
  });

  it('reads the source once the connection has been made', async () => {
    const { device, sql } = await coldDevice();
    sql.exec(
      `INSERT INTO connections (key, kind, scopes, secret, status, last_ok, updated)
       VALUES ('google', 'oauth', '[]', ?, 'connected', 0, 0)`,
      await seal('refresh-token', KEY),
    );
    vi.stubGlobal('fetch', async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('oauth2') || url.includes('token')) {
        return new Response(JSON.stringify({ access_token: 'access', expires_in: 3600 }), { status: 200 });
      }
      if (url.includes('/messages?')) {
        return new Response(JSON.stringify({ messages: [{ id: 'm1' }, { id: 'm2' }] }), { status: 200 });
      }
      const id = url.includes('m2') ? 2 : 1;
      return new Response(JSON.stringify({
        id: `m${id}`,
        payload: { headers: [{ name: 'From', value: `Sender ${id} <s${id}@example.com>` }, { name: 'Subject', value: `subject ${id}` }] },
      }), { status: 200 });
    });
    const w = inbox();
    device.setCurrent(w);

    const r = await device.action(w.id, { gesture: 'press' });

    // The widget the connection was for: two real rows, refs and all, and a press that opens one.
    expect(r.widget?.items?.map((i) => i.label)).toEqual(['Sender 1 · subject 1', 'Sender 2 · subject 2']);
    expect(r.widget?.items?.map((i) => i.ref)).toEqual(['m1', 'm2']);
    expect(r.widget?.dataState?.state).toBe('ready');
    expect(r.widget?.bindings.press).toEqual({ op: 'item.open' });
    expect(r.widget?.source).toEqual(w.source);
  });

  it('names no connection for a service that does not exist', async () => {
    const { device } = await coldDevice();
    const w = WidgetSchema.parse({
      ...inbox(),
      items: [{ id: 'connect', label: 'connect weather', action: { op: 'plugin.connect', plugin: 'weather' } }],
      bindings: { press: { op: 'plugin.connect', plugin: 'weather' } },
      source: { plugin: 'weather', tool: 'forecast', args: {} },
    });
    device.setCurrent(w);

    const r = await device.action(w.id, { gesture: 'press' });

    expect(r.widget?.title).toBe('connect weather');
    expect(r.widget?.body).toBe('there is no such service to connect');
  });
});
