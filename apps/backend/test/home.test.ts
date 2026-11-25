import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WidgetSchema, withDefaults, type Widget } from '@lod/widget-spec';
import type { ActionInput } from '../src/actions.js';
import { DeviceObject, HOME_ROWS_MAX, LAUNCH_WINDOW_MS } from '../src/device.js';
import { signInitData } from '../src/telegram.js';
import { DeviceRegistry } from '../src/registry.js';
import { sqlStorage } from './sql.js';

/**
 * The home page's saved-widget rows and launching one from them: the real Hono app
 * over a real DeviceObject and a real SQLite library, with only the lens's bearer
 * token standing in for the glasses. An empty library is an empty list, a launch is
 * the same send the studio does (payload and socket push included), a row whose
 * widget is gone is a 404 rather than a silent no-op, and pressing a row twice in
 * quick succession lands on one widget.
 */

const TOKEN = 'device-token';
const KEY = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));

const ENV = {
  OPENAI_API_KEY: 'test', OPENAI_MODEL: 'test', DEEPGRAM_API_KEY: 'test', DEEPGRAM_MODEL: 'test',
  GOOGLE_CLIENT_ID: 'client', GOOGLE_CLIENT_SECRET: 'secret', TELEGRAM_BOT_TOKEN: '1:test',
  TELEGRAM_OWNER_ID: '1', DEVICE_TOKEN: TOKEN, CONNECTIONS_KEY: KEY, PUBLIC_BASE_URL: 'http://localhost:8787',
};

/** index.ts imports the same device.js, so the app drives the object this harness holds. */
const { default: app } = await import('../src/index.js');

type Device = {
  getCurrent(): Promise<{ widget: Widget | null }>;
  saveWidget(input: Record<string, unknown>): { id: string; name: string };
  setCurrent(w: Widget | null): Widget | null;
  listSaved(): unknown[];
  home(): { widgets: { id: string; name: string }[]; total: number };
  action(widgetId: string, input: ActionInput): Promise<{ widget: Widget | null }>;
  resetCurrent(): { widget: Widget | null };
};

function harness() {
  const db = new DatabaseSync(':memory:');
  const sql = sqlStorage(db);
  const device = new DeviceObject({ storage: { sql } } as never, ENV as never) as unknown as Device;
  // One control object for the whole harness: the studio's door reads its users table.
  const registry = new DeviceRegistry(
    { storage: { sql: sqlStorage(new DatabaseSync(':memory:')) } } as never, ENV as never);

  const env = {
    ...ENV,
    DEVICE: { idFromName: (n: string) => n, get: () => device },
    CONTROL: { idFromName: (n: string) => n, get: () => registry },
  };
  /** The lens's socket, so a push can be read instead of assumed. */
  const send = vi.fn<(message: string) => void>();
  (device as unknown as { sockets: Set<WebSocket> }).sockets.add({ send } as unknown as WebSocket);
  return {
    db,
    device,
    /** A lens request: the device token is what the glasses carry. */
    call: (path: string, init: RequestInit = {}) =>
      app.request(
        path,
        { ...init, headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', ...init.headers } },
        env as never,
      ),
    current: () => device.getCurrent(),
    saved: () => device.listSaved(),
    pushes: () => send.mock.calls.map((c) => JSON.parse(String(c[0])) as { type: string; widget: Widget | null }),
  };
}
type Harness = ReturnType<typeof harness>;

/** The studio's own credential: the owner's Telegram initData, signed with the test bot. */
const initData = () =>
  signInitData(
    { auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: 1, first_name: 'J' }) },
    ENV.TELEGRAM_BOT_TOKEN,
  );

const home = (h: Harness) => h.call('/api/lens/home');
const launch = (h: Harness, id: string) => h.call(`/api/lens/saved/${id}/send`, { method: 'POST' });

/** A saved widget with nothing but a line of text, saved straight into the library. */
const save = (h: Harness, name: string, body = 'ready') =>
  h.device.saveWidget({
    name, triggers: [], description: '', params: [],
    spec: { type: 'text', title: name, body, bindings: {} },
  });

/** A widget already on glass, so a save can be checked against what the lens holds. */
const card = (title = 'Receipt'): Widget =>
  withDefaults(WidgetSchema.parse({ id: 'w-card', type: 'text', title, body: 'paid', bindings: {} }));

/** A saved reader of three short pages, so a page turn is one integer away. */
const saveReader = (h: Harness, name: string) =>
  h.device.saveWidget({
    name, triggers: [], description: '', params: [],
    spec: { type: 'reader', title: name, pages: ['page one', 'page two', 'page three'], bindings: {} },
  });

describe('a reader launched from the library', () => {
  it('comes back to the page the wearer left, per widget', async () => {
    const h = harness();
    const brief = saveReader(h, 'brief');
    const other = saveReader(h, 'minutes');

    const opened = (await (await launch(h, brief.id)).json()) as { widget: Widget };
    expect(opened.widget.page ?? 0).toBe(0);
    // Two presses turn two pages: the press is the reader's page turn.
    await h.device.action(opened.widget.id, { gesture: 'press' });
    const paged = await h.device.action(opened.widget.id, { gesture: 'press' });
    expect(paged.widget?.page).toBe(2);

    // Close, and the widget that carried the page is gone; the library row is not.
    await h.device.action(opened.widget.id, { op: { op: 'widget.close' } });
    expect((await h.current()).widget).toBeNull();

    const again = (await (await launch(h, brief.id)).json()) as { widget: Widget };
    expect(again.widget.page).toBe(2);

    // The position is per widget: the other reader is still at its first page.
    const fresh = (await (await launch(h, other.id)).json()) as { widget: Widget };
    expect(fresh.widget.page ?? 0).toBe(0);
  });

  it('starts over after Reset, which is destructive to the position too', async () => {
    const h = harness();
    const brief = saveReader(h, 'brief');
    const opened = (await (await launch(h, brief.id)).json()) as { widget: Widget };
    await h.device.action(opened.widget.id, { gesture: 'press' });

    expect(h.device.resetCurrent().widget?.page).toBe(0);
    await h.device.action(opened.widget.id, { op: { op: 'widget.close' } });

    const again = (await (await launch(h, brief.id)).json()) as { widget: Widget };
    expect(again.widget.page ?? 0).toBe(0);
  });
});

describe('GET /api/lens/home', () => {
  afterEach(() => vi.useRealTimers());

  it('needs the device token', async () => {
    const h = harness();

    const res = await h.call('/api/lens/home', { headers: { authorization: '' } });

    expect(res.status).toBe(401);
  });

  it('answers an empty library with an empty list, not an error', async () => {
    const h = harness();

    const res = await home(h);
    const body = (await res.json()) as { widgets: unknown[]; total: number; serverNow: number };

    expect(res.status).toBe(200);
    expect(body.widgets).toEqual([]);
    expect(body.total).toBe(0);
    expect(typeof body.serverNow).toBe('number');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('lists the library newest first as id and name only', async () => {
    const h = harness();
    // A second apart, because two saves in the same millisecond are a tie on purpose.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-25T08:00:00.000Z'));
    const first = save(h, 'Pasta timer');
    vi.setSystemTime(new Date(Date.now() + 1_000));
    const second = save(h, 'Groceries');
    vi.useRealTimers();

    const body = (await (await home(h)).json()) as {
      widgets: { id: string; name: string }[]; total: number;
    };

    expect(body.widgets).toEqual([
      { id: second.id, name: 'Groceries' },
      { id: first.id, name: 'Pasta timer' },
    ]);
    expect(body.total).toBe(2);
  });

  it('caps the rows at what a lens list can draw and says how many there are', async () => {
    const h = harness();
    for (let i = 0; i < HOME_ROWS_MAX + 2; i++) save(h, `widget ${i}`);

    const body = (await (await home(h)).json()) as { widgets: unknown[]; total: number };

    expect(HOME_ROWS_MAX).toBe(20);
    expect(body.widgets).toHaveLength(HOME_ROWS_MAX);
    expect(body.total).toBe(HOME_ROWS_MAX + 2);
  });

  it('breaks a tie on the timestamp by id, so two reads agree', async () => {
    const h = harness();
    // Two saves inside the same millisecond, which is what a scripted import looks like.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-25T08:00:00.000Z'));
    const a = save(h, 'alpha');
    const b = save(h, 'beta');
    vi.useRealTimers();

    const body = (await (await home(h)).json()) as { widgets: { id: string }[] };
    const expected = [a.id, b.id].sort();

    expect(body.widgets.map((w) => w.id)).toEqual(expected);
    const again = (await (await home(h)).json()) as { widgets: { id: string }[] };
    expect(again.widgets.map((w) => w.id)).toEqual(expected);
  });

  it('puts the widget the wearer just opened first', async () => {
    const h = harness();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-25T08:00:00.000Z'));
    const first = save(h, 'Pasta timer');
    vi.setSystemTime(new Date(Date.now() + 1_000));
    save(h, 'Groceries');

    vi.setSystemTime(new Date(Date.now() + 1_000));
    await launch(h, first.id);
    vi.useRealTimers();
    const body = (await (await home(h)).json()) as { widgets: { id: string; name: string }[] };

    expect(body.widgets[0]).toEqual({ id: first.id, name: 'Pasta timer' });
  });
});

describe('a library saved before launches existed', () => {
  it('adds the use-time column and keeps the older rows in its order', async () => {
    const h = harness();
    // The schema as objects deployed before this change hold it, then a row in it.
    const old = new DatabaseSync(':memory:');
    old.exec(`CREATE TABLE saved_widgets (
      id TEXT PRIMARY KEY, owner TEXT NOT NULL, name TEXT NOT NULL, triggers TEXT NOT NULL,
      description TEXT NOT NULL, params TEXT NOT NULL, spec TEXT NOT NULL, version INTEGER NOT NULL,
      created INTEGER NOT NULL, updated INTEGER NOT NULL)`);
    old.prepare("INSERT INTO saved_widgets VALUES ('old1', 'owner', 'Old timer', '[]', '', '[]', ?, 1, 1, 5)")
      .run(JSON.stringify({ type: 'text', title: 'Old timer', body: '5 minutes', bindings: {} }));
    const upgraded = new DeviceObject({ storage: { sql: sqlStorage(old) } } as never, ENV as never) as unknown as Device;

    expect(upgraded.listSaved()).toHaveLength(1);
    const fresh = upgraded.saveWidget({
      name: 'New one', triggers: [], description: '', params: [], spec: { type: 'text', title: 'New one', body: 'x', bindings: {} },
    });

    expect(upgraded.home().widgets.map((w) => w.id)).toEqual([fresh.id, 'old1']);
  });
});

describe('POST /api/lens/saved/:id/send', () => {
  afterEach(() => vi.useRealTimers());

  it('opens the saved widget, pushes it and answers like a request', async () => {
    const h = harness();
    const saved = save(h, 'Pasta timer', '9 minutes');
    h.device.setCurrent(card());

    const res = await launch(h, saved.id);
    const body = (await res.json()) as { widget: Widget; already: boolean; serverNow: number };

    expect(res.status).toBe(200);
    expect(body.already).toBe(false);
    expect(typeof body.serverNow).toBe('number');
    expect(body.widget.id).not.toBe('w-card');
    expect(body.widget.savedFrom).toBe(saved.id);
    expect(body.widget.title).toBe('Pasta timer');
    expect(body.widget.body).toBe('9 minutes');

    // The widget on glass is the one the route answered, and the socket got it, exactly
    // as it would from /api/lens/request.
    expect((await h.current()).widget?.id).toBe(body.widget.id);
    expect(h.pushes().at(-1)).toEqual({ type: 'widget', widget: body.widget, serverNow: expect.any(Number) });
  });

  it('opens a fresh widget each time the same row is pressed well apart', async () => {
    const h = harness();
    const saved = save(h, 'Pasta timer');

    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-25T08:00:00.000Z'));
    const first = (await (await launch(h, saved.id)).json()) as { widget: Widget };
    vi.setSystemTime(new Date(Date.now() + LAUNCH_WINDOW_MS + 1_000));
    const second = (await (await launch(h, saved.id)).json()) as { widget: Widget; already: boolean };

    expect(second.already).toBe(false);
    expect(second.widget.id).not.toBe(first.widget.id);
  });

  it('lands a double press on one widget, not two sends', async () => {
    const h = harness();
    const saved = save(h, 'Pasta timer');
    const before = h.pushes().length;

    const first = (await (await launch(h, saved.id)).json()) as { widget: Widget; already: boolean };
    const second = (await (await launch(h, saved.id)).json()) as { widget: Widget; already: boolean };

    expect(first.already).toBe(false);
    expect(second.already).toBe(true);
    expect(second.widget.id).toBe(first.widget.id);
    // One push, one widget: the second press changed nothing.
    expect(h.pushes()).toHaveLength(before + 1);
    expect((await h.current()).widget?.id).toBe(first.widget.id);
  });

  it('opens the row pressed second inside the launch window, not the one already on glass', async () => {
    const h = harness();
    const first = save(h, 'Pasta timer');
    const second = save(h, 'Groceries');

    const a = (await (await launch(h, first.id)).json()) as { widget: Widget; already: boolean };
    const b = (await (await launch(h, second.id)).json()) as { widget: Widget; already: boolean };

    // The guard is per row: the record says the last row opened was the other one.
    expect(b.already).toBe(false);
    expect(b.widget.id).not.toBe(a.widget.id);
    expect(b.widget.savedFrom).toBe(second.id);
    expect(b.widget.title).toBe('Groceries');
    expect((await h.current()).widget?.id).toBe(b.widget.id);
  });

  it('saves a launched widget back into the entry it came from', async () => {
    const h = harness();
    // The entry's name and the widget's own title differ on purpose: only the row the
    // launch recorded can say which entry this widget belongs to, so a Save that lands
    // on this entry proves the record, and a Save that matched on title would add a twin.
    const saved = h.device.saveWidget({
      name: 'Pasta timer', triggers: [], description: '', params: [],
      spec: { type: 'text', title: 'Timer', body: '9 minutes', bindings: {} },
    });

    const opened = (await (await launch(h, saved.id)).json()) as { widget: Widget };
    expect(opened.widget.savedFrom).toBe(saved.id);

    const res = await h.call('/api/lens/widget/save', { method: 'POST' });
    const body = (await res.json()) as {
      widget: Widget; saved: { id: string; version: number }; again: boolean;
    };

    expect(res.status).toBe(200);
    expect(body.saved.id).toBe(saved.id);
    expect(body.saved.version).toBe(2);
    expect(body.again).toBe(true);
    expect(body.widget.savedFrom).toBe(saved.id);
    expect(h.saved()).toHaveLength(1);
  });

  it('answers 404 with a reason when the row names a widget that is gone', async () => {
    const h = harness();
    const saved = save(h, 'Pasta timer');
    h.device.setCurrent(card());
    const before = h.pushes().length;

    // Deleted where the person would delete it, in the studio, after the lens fetched home.
    await h.call(`/studio/api/saved/${saved.id}`, { method: 'DELETE', headers: { authorization: `tma ${await initData()}` } });
    const res = await launch(h, saved.id);
    const body = (await res.json()) as { error: string; reason: string };

    expect(res.status).toBe(404);
    expect(body.reason).toBe('missing_saved');
    expect(body.error).toMatch(/library/);
    // Nothing was sent and nothing was replaced: the wearer's screen still holds what it did.
    expect(await h.current().then((s) => s.widget?.id)).toBe('w-card');
    expect(h.pushes()).toHaveLength(before);
    expect(h.saved()).toEqual([]);
  });

  it('needs the device token', async () => {
    const h = harness();
    const saved = save(h, 'Pasta timer');

    const res = await h.call(`/api/lens/saved/${saved.id}/send`, {
      method: 'POST', headers: { authorization: '' },
    });

    expect(res.status).toBe(401);
    expect((await h.current()).widget).toBeNull();
  });
});
