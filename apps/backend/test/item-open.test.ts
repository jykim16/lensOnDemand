import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { WidgetSchema, type Widget } from '@lod/widget-spec';
import type { ActionInput } from '../src/actions.js';
import { DeviceObject } from '../src/device.js';
import { seal } from '../src/crypto.js';
import app from '../src/index.js';
import { sqlStorage } from './sql.js';

/**
 * The deck's press (widget-types.md §4.7): a card whose own `open` carries the answer. The
 * prose is in the card, so a press on it is the same answer a press on a panel row gives —
 * the prose, in the region the card asked for — and the reply is where the lens reads it
 * from. Before this, the op recorded the peek on the widget and the reply carried nothing,
 * so the panel drew nothing.
 */

const KEY = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));

type Device = {
  action(widgetId: string, input: ActionInput): Promise<{
    widget: Widget | null; needsConfirm?: boolean; badMenu?: string; badSidebar?: string;
    peek?: { widget: Widget; region: 'sidebar' | 'body' };
  }>;
  getCurrent(): Promise<{ widget: Widget | null; serverNow: number }>;
  setCurrent(w: Widget | null, opts?: { push?: boolean }): Widget | null;
};

async function makeDevice(): Promise<{ device: Device }> {
  const db = new DatabaseSync(':memory:');
  const sql = sqlStorage(db);
  const object = new DeviceObject({ storage: { sql } } as never, {
    OPENAI_API_KEY: 'test', OPENAI_MODEL: 'test', DEEPGRAM_API_KEY: 'test', DEEPGRAM_MODEL: 'test',
    GOOGLE_CLIENT_ID: 'client', GOOGLE_CLIENT_SECRET: 'secret', TELEGRAM_BOT_TOKEN: 'test',
    TELEGRAM_OWNER_ID: '1', DEVICE_TOKEN: 'test', CONNECTIONS_KEY: KEY, PUBLIC_BASE_URL: 'http://localhost:8787',
  } as never);
  sql.exec(
    `INSERT INTO connections (key, kind, scopes, secret, status, last_ok, updated)
     VALUES ('google', 'oauth', '[]', ?, 'connected', 0, 0)`,
    await seal('refresh-token', KEY),
  );
  return { device: object as unknown as Device };
}

const CARDS = [
  { q: 'what is 7 × 8', a: '56' },
  { q: 'what is 12 + 19', a: '31' },
];

/** A deck: the cards are the rows and each card's own `open` is its answer, in the panel. */
const deck = (): Widget =>
  WidgetSchema.parse({
    id: 'w-deck',
    type: 'list',
    title: 'maths',
    bindings: {},
    selected: 0,
    items: CARDS.map((c, i) => ({ id: `i${i}`, label: c.q, open: { title: 'Answer', body: c.a, target: 'sidebar' } })),
  });

/** The same deck, whose answers replace the page instead of the panel. */
const paged = (): Widget =>
  WidgetSchema.parse({
    id: 'w-paged',
    type: 'list',
    title: 'maths',
    bindings: {},
    selected: 0,
    items: CARDS.map((c, i) => ({ id: `i${i}`, label: c.q, open: { title: 'Answer', body: c.a, target: 'body' } })),
  });

/** A list with nothing behind its rows: an honest press must not invent prose. */
const bare = (): Widget =>
  WidgetSchema.parse({
    id: 'w-bare',
    type: 'list',
    title: 'maths',
    bindings: {},
    selected: 0,
    items: CARDS.map((c, i) => ({ id: `i${i}`, label: c.q })),
  });

describe('a card that carries its own answer', () => {
  it('answers a press on the card with its prose in the panel', async () => {
    const { device } = await makeDevice();
    const w = deck();
    device.setCurrent(w);

    const r = await device.action(w.id, { gesture: 'press', selected: 1 });

    expect(r.peek?.region).toBe('sidebar');
    expect(r.peek?.widget.type).toBe('reader');
    expect(r.peek?.widget.title).toBe('Answer');
    expect(r.peek?.widget.body).toBe('31');
    // The panel's prose is the press's own moment, like a row's: the peek is not kept, so the
    // next press on a card is still the card's and not a page turn of a peek left behind. The
    // border the press moved to is state.
    const after = await device.getCurrent();
    expect(after.widget).not.toHaveProperty('peek');
    expect(after.widget?.selected).toBe(1);
  });

  it('answers a card that asked for the page with prose in the body region', async () => {
    const { device } = await makeDevice();
    const w = paged();
    device.setCurrent(w);

    const r = await device.action(w.id, { gesture: 'press', selected: 0 });

    expect(r.peek?.region).toBe('body');
    expect(r.peek?.widget.body).toBe('56');
    const after = await device.getCurrent();
    expect(after.widget?.child).toEqual({ itemId: 'i0', page: 0 });
  });

  it('invents no prose for a list whose rows carry no open', async () => {
    const { device } = await makeDevice();
    const w = bare();
    device.setCurrent(w);

    const r = await device.action(w.id, { gesture: 'press', selected: 1 });

    expect(r.peek).toBeUndefined();
    const after = await device.getCurrent();
    expect(after.widget).not.toHaveProperty('peek');
    expect(after.widget).not.toHaveProperty('child');
  });

  it('leaves a widget-level peek row answering from the row', async () => {
    const { device } = await makeDevice();
    const w = WidgetSchema.parse({
      ...deck(),
      id: 'w-row',
      sidebar: { rows: [{ label: 'read', open: { title: 'Row', body: 'the panel’s row said this' } }] },
    });
    device.setCurrent(w);

    const r = await device.action(w.id, { sidebarRow: 0, selected: 0 });

    expect(r.peek?.region).toBe('sidebar');
    expect(r.peek?.widget.body).toBe('the panel’s row said this');
    const after = await device.getCurrent();
    expect(after.widget).not.toHaveProperty('peek');
  });
});

describe('an item-addressed open, the way the lens sends it', () => {
  it('answers with the prose of the card the op names', async () => {
    const { device } = await makeDevice();
    const w = deck();
    device.setCurrent(w);

    const second = await device.action(w.id, { op: { op: 'view.open', itemId: 'i1', target: 'sidebar' } });
    expect(second.peek?.region).toBe('sidebar');
    expect(second.peek?.widget.body).toBe('31');

    const first = await device.action(w.id, { op: { op: 'view.open', itemId: 'i0', target: 'sidebar' } });
    expect(first.peek?.widget.body).toBe('56');
    expect((await device.getCurrent()).widget).not.toHaveProperty('peek');
  });

  it('answers a card that asked for the page in the body region', async () => {
    const { device } = await makeDevice();
    const w = paged();
    device.setCurrent(w);

    const r = await device.action(w.id, { op: { op: 'view.open', itemId: 'i1', target: 'body' } });

    expect(r.peek?.region).toBe('body');
    expect(r.peek?.widget.body).toBe('31');
  });
});

describe('POST /api/lens/widgets/:id/action on a card press', () => {
  async function call(device: Device, id: string, body: Record<string, unknown>) {
    const env = {
      DEVICE_TOKEN: 'test',
      DEVICE: { idFromName: () => 'owner', get: () => device },
      ASSETS: { fetch: () => new Response('') },
      OPENAI_MODEL: 'test',
    };
    return app.request(`/api/lens/widgets/${id}/action`, {
      method: 'POST',
      headers: { authorization: 'Bearer test', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }, env as never);
  }

  it('puts the prose on the wire, so the lens can draw the panel', async () => {
    const { device } = await makeDevice();
    const w = deck();
    device.setCurrent(w);

    const res = await call(device, w.id, { gesture: 'press', selected: 0 });

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      widget: Widget; needsConfirm: boolean; peek?: { widget: Widget; region: 'sidebar' | 'body' };
    };
    expect(body.peek?.region).toBe('sidebar');
    expect(body.peek?.widget.body).toBe('56');
    expect(body.needsConfirm).toBe(false);
  });
});
