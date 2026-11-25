import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SELECTED_COUNTER, WidgetSchema, withDefaults, type Widget } from '@lod/widget-spec';
import gmail from '@lod/plugin-gmail';
import type { ActionInput } from '../src/actions.js';
import { DeviceObject } from '../src/device.js';
import { seal } from '../src/crypto.js';
import { sqlStorage } from './sql.js';

/**
 * The write path, driven through the real device object: a gmail connection row in a
 * real SQLite, the real action()/callTool(), and only the plugin's network tool stubbed.
 * These are the live failures from JON-67: a refused archive that looked like a
 * success, a ZodError that became a 500, and a confirm dropped for a stale widget id.
 */

const KEY = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));

const archiveAction = {
  op: 'plugin.call', plugin: 'gmail', tool: 'archive', args: { id: '$selected.ref' }, confirm: true,
} as const;
const starAction = {
  op: 'plugin.call', plugin: 'gmail', tool: 'star', args: {}, confirm: false,
} as const;

/** A Gmail list as the agent builds it: two messages and an Archive menu item. */
const inbox = (): Widget =>
  WidgetSchema.parse({
    id: 'w-inbox',
    type: 'list',
    title: 'Inbox',
    bindings: {},
    items: [
      { id: 'i0', label: 'priya · invoice', ref: 'm1' },
      { id: 'i1', label: 'sam · lunch', ref: 'm2' },
    ],
    menu: [{ label: 'Archive', action: archiveAction }],
  });


/**
 * A game-night scoreboard as the agent builds it for four people: no bindings, so
 * the widget takes the list mapping from defaults (tap adds to the selected row).
 */
const scoreboard = (players: string[]): Widget =>
  withDefaults(
    WidgetSchema.parse({
      id: 'w-score',
      type: 'counter',
      title: 'game night',
      bindings: {},
      counters: players.map((label, i) => ({ id: `c${i}`, label, value: 0 })),
    }),
  );

const emptyCard = (): Widget =>
  WidgetSchema.parse({
    id: 'w-empty',
    type: 'text',
    title: 'Nothing left here.',
    body: '',
    bindings: {},
    menu: [{ label: 'Archive', action: archiveAction }],
  });

/** The DO surface these tests drive; setCurrent is private on the class but reachable at runtime. */
type Device = {
  action(widgetId: string, input: ActionInput): Promise<{ widget: Widget | null; needsConfirm?: boolean; badMenu?: string }>;
  getCurrent(): Promise<{ widget: Widget | null; serverNow: number }>;
  setCurrent(w: Widget | null, opts?: { push?: boolean }): Widget | null;
};

async function makeDevice(opts: { status?: 'connected' | 'needs_reconnecting' | null } = {}): Promise<Device> {
  const db = new DatabaseSync(':memory:');
  const sql = sqlStorage(db);
  const device = new DeviceObject({ storage: { sql } } as never, {
    OPENAI_API_KEY: 'test', OPENAI_MODEL: 'test', DEEPGRAM_API_KEY: 'test', DEEPGRAM_MODEL: 'test',
    GOOGLE_CLIENT_ID: 'client', GOOGLE_CLIENT_SECRET: 'secret', TELEGRAM_BOT_TOKEN: 'test',
    TELEGRAM_OWNER_ID: '1', DEVICE_TOKEN: 'test', CONNECTIONS_KEY: KEY, PUBLIC_BASE_URL: 'http://localhost:8787',
  } as never) as unknown as Device;
  const status = opts.status === undefined ? 'connected' : opts.status;
  if (status) {
    sql.exec(
      `INSERT INTO connections (key, kind, scopes, secret, status, last_ok, updated)
       VALUES ('google', 'oauth', '[]', ?, ?, 0, 0)`,
      await seal('refresh-token', KEY),
      status,
    );
    // A live access token, so a connected device never reaches Google for one.
    (device as unknown as { accessCache: Map<string, { token: string; until: number }> }).accessCache
      .set('google', { token: 'access-token', until: Date.now() + 60_000 });
  }
  return device;
}

const archiveTool = gmail.tools.find((t) => t.name === 'archive')!;
const starTool = gmail.tools.find((t) => t.name === 'star')!;
const originalArchive = archiveTool.run;
const originalStar = starTool.run;

afterEach(() => {
  archiveTool.run = originalArchive;
  starTool.run = originalStar;
});

describe('a write tool that fails', () => {
  it('puts the plugin message on a card instead of returning a refreshed list', async () => {
    archiveTool.run = async () => {
      throw new Error('Gmail needs reconnecting in the Telegram studio.');
    };
    const device = await makeDevice();
    const w = inbox();
    device.setCurrent(w);

    const r = await device.action(w.id, { menuItemId: 1, confirmed: true });

    expect(r.needsConfirm).toBeUndefined();
    expect(r.widget?.type).toBe('text');
    expect(r.widget?.title).toBe("Couldn't archive");
    expect(r.widget?.body).toMatch(/Gmail needs reconnecting in the Telegram studio/);
    // The list is still behind the card, so double press gets the wearer back to it.
    expect((await device.getCurrent()).widget?.id).toBe(r.widget?.id);
  });

  it('says to reconnect when the stored connection is not connected, and leaves the read path alone', async () => {
    const device = await makeDevice({ status: 'needs_reconnecting' });
    const w = inbox();
    device.setCurrent(w);

    const r = await device.action(w.id, { menuItemId: 1, confirmed: true });

    expect(r.widget?.title).toBe("Couldn't archive");
    expect(r.widget?.body).toBe('Gmail needs reconnecting in the Telegram studio.');
  });

  it('says to connect when there is no connection row at all', async () => {
    const device = await makeDevice({ status: null });
    const w = inbox();
    device.setCurrent(w);

    const r = await device.action(w.id, { menuItemId: 1, confirmed: true });

    expect(r.widget?.body).toBe('Gmail is not connected. Connect it in the Telegram studio.');
  });

  it('reports a tool whose args fail its own schema instead of raising a ZodError', async () => {
    const star = vi.fn();
    starTool.run = star as never;
    const device = await makeDevice();
    // star needs an id and the action carries none, which used to parse-throw inside the DO.
    const w = WidgetSchema.parse({
      id: 'w-star', type: 'text', title: 'Receipt', body: '', bindings: {},
      menu: [{ label: 'Star', action: starAction }],
    });
    device.setCurrent(w);

    const r = await device.action(w.id, { menuItemId: 1 });

    expect(star).not.toHaveBeenCalled();
    expect(r.widget?.title).toBe("Couldn't star");
    expect(r.widget?.body).toMatch(/got bad arguments: id/);
  });

  it('shows a failing read after a write succeeded, where it used to go quiet', async () => {
    const search = gmail.tools.find((t) => t.name === 'search')!;
    const originalSearch = search.run;
    archiveTool.run = async () => ({ ok: true, id: 'm1' });
    search.run = async () => {
      throw new Error('Gmail needs reconnecting in the Telegram studio.');
    };
    const sent: { type?: string; text?: string }[] = [];
    const device = await makeDevice();
    (device as unknown as { sockets: Set<{ send: (m: string) => void }> }).sockets.add({
      send: (m: string) => sent.push(JSON.parse(m) as { type?: string; text?: string }),
    });
    const w = WidgetSchema.parse({
      ...inbox(),
      source: { plugin: 'gmail', tool: 'search', args: { query: 'in:inbox', max: 5 } },
    });
    device.setCurrent(w);

    try {
      await device.action(w.id, { menuItemId: 1, confirmed: true });
    } finally {
      search.run = originalSearch;
    }

    expect(sent.filter((m) => m.type === 'state').map((m) => m.text)).toContain(
      'Gmail needs reconnecting in the Telegram studio.',
    );
  });
});

describe('confirm round trip', () => {
  it('archives the selected message once, after the widget id has changed', async () => {
    const archive = vi.fn(async (args: { id: string }) => ({ ok: true, id: args.id }));
    archiveTool.run = archive as never;
    const device = await makeDevice();
    const w = inbox();
    device.setCurrent(w);

    expect(await device.action(w.id, { menuItemId: 1 })).toMatchObject({ needsConfirm: true, widget: { id: 'w-inbox' } });
    expect(archive).not.toHaveBeenCalled();

    // The id drifts in the round trip (a rebuilt object, a refresh, a studio send), which
    // used to make the confirming press land on "stale widget id" and do nothing.
    device.setCurrent(WidgetSchema.parse({ id: 'w-newer', type: 'text', title: 'newer card', bindings: {} }));

    const r = await device.action(w.id, { menuItemId: 1, confirmed: true });

    expect(archive).toHaveBeenCalledTimes(1);
    expect(archive.mock.calls[0]![0]).toEqual({ id: 'm1' });
    expect(r.widget?.id).toBe('w-newer');

    // One confirm, one write: a repeat of the same press does nothing.
    const again = await device.action(w.id, { menuItemId: 1, confirmed: true });
    expect(archive).toHaveBeenCalledTimes(1);
    expect(again.widget?.id).toBe('w-newer');
  });

  it('archives and keeps the list when the widget id still matches', async () => {
    const archive = vi.fn(async (args: { id: string }) => ({ ok: true, id: args.id }));
    archiveTool.run = archive as never;
    const device = await makeDevice();
    const w = inbox();
    device.setCurrent(w);

    await device.action(w.id, { menuItemId: 1 });
    const r = await device.action(w.id, { menuItemId: 1, confirmed: true });

    expect(archive.mock.calls[0]![0]).toEqual({ id: 'm1' });
    expect(r.widget?.id).toBe('w-inbox');
  });

  it('drops a confirm for a widget it never asked about', async () => {
    const archive = vi.fn(async (args: { id: string }) => ({ ok: true, id: args.id }));
    archiveTool.run = archive as never;
    const device = await makeDevice();
    const w = inbox();
    device.setCurrent(w);
    await device.action(w.id, { menuItemId: 1 });

    const r = await device.action('w-other', { menuItemId: 1, confirmed: true });

    expect(archive).not.toHaveBeenCalled();
    expect(r.widget?.id).toBe('w-inbox');
  });
});

describe('a scored list', () => {
  /** What the agent builds for "a scorekeeper for 4 players". */
  const scoreboard = (): Widget =>
    WidgetSchema.parse({
      id: 'w-score', type: 'list', title: 'Scores',
      bindings: {
        press: { op: 'item.add', delta: 1 },
        doublePress: { op: 'item.add', delta: -1 },
      },
      items: ['Ana', 'Ben', 'Cleo', 'Dev'].map((label, i) => ({ id: `i${i}`, label, value: 0 })),
      selected: 0,
    });

  it('scores the row the lens has selected, and keeps it when the press omits selected', async () => {
    const device = await makeDevice({ status: null });
    const w = scoreboard();
    device.setCurrent(w);

    const r = await device.action(w.id, { gesture: 'press', selected: 2 });
    expect(r.widget?.items?.map((it) => it.value)).toEqual([0, 0, 1, 0]);
    expect(r.widget?.selected).toBe(2);

    // The lens sends selected with every gesture; a press without it stays where the list was.
    const again = await device.action(w.id, { gesture: 'press' });
    expect(again.widget?.items?.map((it) => it.value)).toEqual([0, 0, 2, 0]);

    const back = await device.action(w.id, { gesture: 'doublePress', selected: 3 });
    expect(back.widget?.items?.map((it) => it.value)).toEqual([0, 0, 2, -1]);
    expect((await device.getCurrent()).widget?.items?.[2]?.value).toBe(2);
  });
});

describe('an action with nothing selected', () => {
  it('calls no tool and shows a card, where the empty ref used to become a ZodError', async () => {
    const archive = vi.fn();
    archiveTool.run = archive as never;
    const device = await makeDevice();
    const w = emptyCard();
    device.setCurrent(w);

    // The cause: an unbound "$selected.ref" reaches the tool as undefined and its schema throws.
    expect(() => archiveTool.input.parse({ id: undefined })).toThrow();

    const r = await device.action(w.id, { menuItemId: 1, confirmed: true });

    expect(archive).not.toHaveBeenCalled();
    expect(r.widget?.title).toBe("Couldn't archive");
    expect(r.widget?.body).toBe('nothing is selected on this widget');
  });
});

describe('a scoreboard for three or four players', () => {
  it('gives the point to the player the lens has selected', async () => {
    const device = await makeDevice();
    const w = scoreboard(['jonathan', 'sam', 'priya', 'alex']);
    expect(w.bindings.press).toEqual({ op: 'counter.add', counterId: SELECTED_COUNTER, delta: 1 });
    device.setCurrent(w);

    const r = await device.action(w.id, { gesture: 'press', selected: 2 });

    expect(r.widget?.counters?.map((c) => c.value)).toEqual([0, 0, 1, 0]);
    expect(r.widget?.selected).toBe(2);
    // The next tap lands on the same player, because the selection came back with the widget.
    const again = await device.action(w.id, { gesture: 'press' });
    expect(again.widget?.counters?.map((c) => c.value)).toEqual([0, 0, 2, 0]);
  });

  it('takes the point back off the player who got it, and clamps a row that does not exist', async () => {
    const device = await makeDevice();
    const w = scoreboard(['jonathan', 'sam', 'priya', 'alex']);
    device.setCurrent(w);

    await device.action(w.id, { gesture: 'press', selected: 3 });
    const undone = await device.action(w.id, { gesture: 'doublePress' });
    expect(undone.widget?.counters?.map((c) => c.value)).toEqual([0, 0, 0, 0]);

    // A row past the end clamps to the last one drawn, which after Alex moved to the
    // top is Priya's row: the lens's rows are display positions, not player numbers.
    const past = await device.action(w.id, { gesture: 'press', selected: 9 });
    expect(past.widget?.selected).toBe(2);
    expect(past.widget?.counters?.map((c) => c.value)).toEqual([0, 0, 1, 0]);
  });

  it('leaves a two-player board on its up/down swipes', async () => {
    const device = await makeDevice();
    const w = scoreboard(['jonathan', 'sam']);
    device.setCurrent(w);

    expect((await device.action(w.id, { gesture: 'swipeDown' })).widget?.counters?.map((c) => c.value)).toEqual([0, 1]);
    expect((await device.action(w.id, { gesture: 'swipeUp', selected: 1 })).widget?.counters?.map((c) => c.value)).toEqual([1, 1]);
  });
});

describe('a list that cannot open its rows', () => {
  /** What the model built for "make math flashcards": questions only, no refs, no source. */
  const flashcards = (): Widget =>
    WidgetSchema.parse({
      id: 'w-cards', type: 'list', title: 'Math flashcards',
      bindings: { press: { op: 'item.open' } },
      items: ['What is 7 × 8?', 'What is 12 + 19?'].map((label, i) => ({ id: `i${i}`, label })),
      selected: 0,
    });

  it('drops a press it cannot honour, so the hint band stops promising "open"', async () => {
    const device = await makeDevice({ status: null });
    device.setCurrent(flashcards());

    const w = (await device.getCurrent()).widget!;

    expect(w.items).toHaveLength(2);
    expect(w.bindings.press).toBeUndefined();
  });

  it('says why nothing opens, where the identical list used to come back', async () => {
    const readTool = gmail.tools.find((t) => t.name === 'read')!;
    const read = vi.fn();
    const originalRead = readTool.run;
    readTool.run = read as never;
    const device = await makeDevice();
    const w = WidgetSchema.parse({
      ...flashcards(),
      bindings: {},
      menu: [{ label: 'Open', action: { op: 'item.open' } }],
    });
    device.setCurrent(w);

    try {
      const r = await device.action(w.id, { menuItemId: 1 });

      expect(read).not.toHaveBeenCalled();
      expect(r.widget?.type).toBe('text');
      expect(r.widget?.title).toBe('Nothing to open');
      expect(r.widget?.body).toMatch(/nothing behind them/);
    } finally {
      readTool.run = originalRead;
    }
  });
});

describe('a plugin-backed list', () => {
  it('still opens the selected row as a reader, and pages through it', async () => {
    const readTool = gmail.tools.find((t) => t.name === 'read')!;
    const originalRead = readTool.run;
    const read = vi.fn(async () => ({ id: 'm2', from: 'Sam', subject: 'Lunch', text: 'line\n'.repeat(40) }));
    readTool.run = read as never;
    const device = await makeDevice();
    // As the agent builds a sourced list: the default press = item.open is filled in.
    const w = withDefaults(WidgetSchema.parse({
      ...inbox(),
      source: { plugin: 'gmail', tool: 'search', args: { query: 'in:inbox', max: 5 } },
    }));
    device.setCurrent(w);

    try {
      // The real hint has an onOpen route, so its press survives and stays advertised.
      expect((await device.getCurrent()).widget?.bindings.press).toEqual({ op: 'item.open' });

      const r = await device.action(w.id, { gesture: 'press', selected: 1 });

      expect(read).toHaveBeenCalledWith({ id: 'm2' }, expect.anything());
      expect(r.widget?.type).toBe('reader');
      expect(r.widget?.title).toBe('Lunch');
      expect(r.widget?.pages?.length ?? 0).toBeGreaterThan(1);
      expect(r.widget?.bindings).toEqual({
        press: { op: 'page.next' },
        doublePress: { op: 'page.prev' },
        swipeDown: { op: 'page.next' },
        swipeUp: { op: 'page.prev' },
      });

      const next = await device.action(r.widget!.id, { gesture: 'swipeDown' });
      expect(next.widget?.page).toBe(1);
    } finally {
      readTool.run = originalRead;
    }
  });
});
