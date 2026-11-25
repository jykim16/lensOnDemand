import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWidget, SELECTED_COUNTER, WidgetSchema, withDefaults, type Widget } from '@lod/widget-spec';
import gmail from '@lod/plugin-gmail';
import { DeviceObject } from '../src/device.js';
import { seal } from '../src/crypto.js';
import { sqlStorage, type TestSql } from './sql.js';

/**
 * The studio's interactive test, driven through the real device object: the same
 * resolveAction/applyOp/findTool/bindSelected the lens press uses, over a real
 * SQLite so "it wrote nothing" is something the test can look at rather than
 * something the code says about itself.
 */

const KEY = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));

const archiveAction = {
  op: 'plugin.call', plugin: 'gmail', tool: 'archive', args: { id: '$selected.ref' }, confirm: true,
} as const;

/** A four-player scorer as the agent builds it: one row per player, press adds a point. */
const scoreboard = (): Widget =>
  WidgetSchema.parse({
    id: 'w-score',
    type: 'list',
    title: 'four players',
    bindings: { press: { op: 'item.add', delta: 1 }, doublePress: { op: 'item.add', delta: -1 } },
    items: [
      { id: 'i0', label: 'Sam', value: 3 },
      { id: 'i1', label: 'Priya', value: 0 },
      { id: 'i2', label: 'Ada', value: 7 },
      { id: 'i3', label: 'Bo', value: 1 },
    ],
    selected: 0,
  });

const players = (): Widget =>
  withDefaults(
    WidgetSchema.parse({
      id: 'w-players',
      type: 'counter',
      title: 'game night',
      bindings: {},
      counters: [
        { id: 'c0', label: 'Sam', value: 0 },
        { id: 'c1', label: 'Priya', value: 0 },
        { id: 'c2', label: 'Ada', value: 0 },
        { id: 'c3', label: 'Bo', value: 0 },
      ],
    }),
  );

const flashcards = (): Widget =>
  withDefaults(
    WidgetSchema.parse({
      id: 'w-cards',
      type: 'reader',
      title: 'maths',
      pages: ['Q: 7 × 8', 'A: 56', 'Q: 12 + 19', 'A: 31'],
      page: 0,
      bindings: {},
    }),
  );

const timer = (): Widget =>
  withDefaults(
    WidgetSchema.parse({
      id: 'w-timer',
      type: 'countdown',
      title: 'pasta',
      countdown: { durationSec: 600, endsAt: new Date(Date.now() + 600_000).toISOString() },
      bindings: {},
    }),
  );

/** A Gmail list as the agent builds it, with an Archive menu item and a press that opens a row. */
const inbox = (): Widget =>
  withDefaults(
    WidgetSchema.parse({
      id: 'w-inbox',
      type: 'list',
      title: 'Inbox',
      bindings: {},
      items: [
        { id: 'i0', label: 'priya · invoice', ref: 'm1' },
        { id: 'i1', label: 'sam · lunch', ref: 'm2' },
      ],
      source: { plugin: 'gmail', tool: 'search', args: { query: 'in:inbox', max: 5 } },
      menu: [
        { label: 'Archive', action: archiveAction },
        { label: 'Star', action: { op: 'plugin.call', plugin: 'gmail', tool: 'star', args: { id: '$selected.ref' }, confirm: false } },
      ],
    }),
  );

type Device = {
  draftAction(draft: unknown, input: Record<string, unknown>): Promise<{
    widget: Widget | null;
    needsConfirm?: boolean;
    dryRun?: boolean;
    closed?: boolean;
    wouldSave?: boolean;
    wouldCall?: { plugin: string; tool: string; args: Record<string, unknown>; destructive?: boolean; issue?: string };
    error?: string;
    badMenu?: string;
  }>;
  refine(draft: unknown, instruction: string): Promise<{ widget?: Widget; triggers?: string[]; description?: string | null; error?: string }>;
  getCurrent(): Promise<{ widget: Widget | null; serverNow: number }>;
};

async function makeDevice(): Promise<{ device: Device; sql: TestSql }> {
  const db = new DatabaseSync(':memory:');
  const sql = sqlStorage(db);
  const device = new DeviceObject({ storage: { sql } } as never, {
    OPENAI_API_KEY: 'test', OPENAI_MODEL: 'test', DEEPGRAM_API_KEY: 'test', DEEPGRAM_MODEL: 'test',
    GOOGLE_CLIENT_ID: 'client', GOOGLE_CLIENT_SECRET: 'secret', TELEGRAM_BOT_TOKEN: 'test',
    TELEGRAM_OWNER_ID: '1', DEVICE_TOKEN: 'test', CONNECTIONS_KEY: KEY, PUBLIC_BASE_URL: 'http://localhost:8787',
  } as never) as unknown as Device;
  sql.exec(
    `INSERT INTO connections (key, kind, scopes, secret, status, last_ok, updated)
     VALUES ('google', 'oauth', '[]', ?, 'connected', 0, 0)`,
    await seal('refresh-token', KEY),
  );
  (device as unknown as { accessCache: Map<string, { token: string; until: number }> }).accessCache
    .set('google', { token: 'access-token', until: Date.now() + 60_000 });
  return { device, sql };
}

const tool = (name: string) => gmail.tools.find((t) => t.name === name)!;
const originals = { archive: tool('archive').run, star: tool('star').run, read: tool('read').run };

afterEach(() => {
  tool('archive').run = originals.archive;
  tool('star').run = originals.star;
  tool('read').run = originals.read;
  vi.restoreAllMocks();
});

describe('a draft action changes the draft and nothing else', () => {
  it('adds a point to the selected player, not the first one', async () => {
    const { device } = await makeDevice();
    const draft = scoreboard();

    const r = await device.draftAction(draft, { gesture: 'press', selected: 2 });

    expect(r.widget?.items?.map((i) => i.value)).toEqual([3, 0, 8, 1]);
    expect(r.widget?.selected).toBe(2);
    expect(draft.items?.map((i) => i.value)).toEqual([3, 0, 7, 1]); // the caller's object is not mutated
    expect(r.dryRun).toBeUndefined();
  });

  it('moves a $selected counter by the player the caller selected', async () => {
    const { device } = await makeDevice();
    const r = await device.draftAction(players(), { gesture: 'press', selected: 3 });
    expect(r.widget?.counters?.map((c) => c.value)).toEqual([0, 0, 0, 1]);
    expect(r.widget?.bindings.press).toEqual({ op: 'counter.add', counterId: SELECTED_COUNTER, delta: 1 });
  });

  it('turns a flashcard and stops at the last one', async () => {
    const { device } = await makeDevice();
    const next = await device.draftAction(flashcards(), { gesture: 'swipeDown' });
    expect(next.widget?.page).toBe(1);
    const back = await device.draftAction(next.widget, { gesture: 'swipeUp' });
    expect(back.widget?.page).toBe(0);
  });

  it('reports a close instead of putting anything on the glasses', async () => {
    const { device } = await makeDevice();
    // Close is the menu's last lifecycle row (LIFECYCLE_ROWS), not a reserved id: the
    // flashcards have no rows of their own, so Close is row 3.
    expect((await device.draftAction(flashcards(), { menuItemId: 3 })).closed).toBe(true);
    // A binding that names the close op closes it too: the default double click on a
    // countdown is Reset now, so the fixture asks for cancel outright.
    const cancelled = await device.draftAction(
      { ...timer(), bindings: { ...timer().bindings, doublePress: { op: 'timer.cancel' } } },
      { gesture: 'doublePress' },
    );
    expect(cancelled.closed).toBe(true);
    expect(cancelled.widget?.id).toBe('w-timer'); // the draft survives its own test
    // A widget with two rows of its own puts Close at row 5.
    expect((await device.draftAction(inbox(), { menuItemId: 5 })).closed).toBe(true);
  });

  it('reports Save rather than storing a draft', async () => {
    const { device, sql } = await makeDevice();
    const draft = scoreboard();

    // A widget with no menu of its own has exactly the three lifecycle rows: Save 1, Reset 2, Close 3.
    const save = await device.draftAction(draft, { menuItemId: 1 });
    expect(save.wouldSave).toBe(true);
    expect(save.widget).toEqual(draft);
    expect(sql.exec('SELECT * FROM saved_widgets').toArray()).toEqual([]);
  });

  it('resets a draft that carries the state it opened in', async () => {
    const { device } = await makeDevice();
    const opened = createWidget(scoreboard());
    const scored = (await device.draftAction(opened, { gesture: 'press', selected: 1 })).widget!;
    expect(scored.items?.[1]?.value).toBe(1);

    const reset = await device.draftAction(scored, { menuItemId: 2 });

    expect(reset.widget).toEqual(opened);
  });

  it('gives a draft sent without a snapshot one, so its Reset row always works', async () => {
    const { device } = await makeDevice();
    // A draft from an older Worker, which did not record a creation state.
    const legacy = { ...scoreboard() } as Widget & { start?: unknown };
    delete legacy.start;

    const reset = await device.draftAction({ ...legacy, selected: 2 }, { menuItemId: 2 });

    expect(reset.widget?.start).toEqual({ items: legacy.items, selected: 2 });
    expect(reset.widget?.selected).toBe(2);
  });

  it('never writes the current widget, the back stack or the widget table', async () => {
    const { device, sql } = await makeDevice();
    for (const input of [
      { gesture: 'press', selected: 1 }, { menuItemId: 1 }, { menuItemId: 1, confirmed: true },
      { menuItemId: 3 }, { menuItemId: 4 }, { menuItemId: 5 },
    ]) {
      await device.draftAction(inbox(), input);
    }
    await device.draftAction(flashcards(), { gesture: 'swipeDown' });

    expect(await device.getCurrent()).toEqual({ widget: null, serverNow: expect.any(Number) });
    expect(sql.exec('SELECT * FROM kv').toArray()).toEqual([]);
    expect(sql.exec('SELECT * FROM widgets').toArray()).toEqual([]);
  });

  it('names the menu id it does not have', async () => {
    const { device } = await makeDevice();
    const r = await device.draftAction(inbox(), { menuItemId: 9 });
    expect(r.badMenu).toBe('menuItemId 9 is not on this widget: its menu has 5 rows, addressed 1 to 5');
  });

  it('says so when the caller sends something that is not a widget', async () => {
    const { device } = await makeDevice();
    const r = await device.draftAction({ type: 'list' }, { gesture: 'press' });
    expect(r.widget).toBeNull();
    expect(r.error).toMatch(/that widget isn't valid/);
  });
});

describe('a plugin.call is rehearsed, not performed', () => {
  it('reports the archive a confirm would run and calls nothing', async () => {
    const archive = vi.fn(originals.archive);
    tool('archive').run = archive;
    const { device } = await makeDevice();

    const r = await device.draftAction(inbox(), { menuItemId: 1 });

    expect(r.needsConfirm).toBe(true);
    expect(r.dryRun).toBe(true);
    expect(r.wouldCall).toEqual({ plugin: 'gmail', tool: 'archive', args: { id: 'm1' }, destructive: true });
    expect(r.widget).toEqual(inbox());
    expect(archive).not.toHaveBeenCalled();
  });

  it('still calls nothing when the caller confirms the rehearsal', async () => {
    const archive = vi.fn(originals.archive);
    tool('archive').run = archive;
    const { device } = await makeDevice();

    const r = await device.draftAction(inbox(), { menuItemId: 1, confirmed: true });

    expect(r.needsConfirm).toBeUndefined();
    expect(r.dryRun).toBe(true);
    expect(r.wouldCall).toEqual({ plugin: 'gmail', tool: 'archive', args: { id: 'm1' }, destructive: true });
    expect(archive).not.toHaveBeenCalled();
  });

  it('rehearses a non-destructive call without asking for a confirm', async () => {
    const star = vi.fn(async () => ({ ok: true, id: 'm2' }));
    tool('star').run = star;
    const { device } = await makeDevice();

    const r = await device.draftAction(inbox(), { menuItemId: 2, selected: 1 });

    expect(r.needsConfirm).toBeUndefined();
    expect(r.dryRun).toBe(true);
    expect(r.wouldCall).toEqual({ plugin: 'gmail', tool: 'star', args: { id: 'm2' }, destructive: false });
    expect(star).not.toHaveBeenCalled();
  });

  it('only performs the call when the caller turns the dry run off', async () => {
    const star = vi.fn(async () => ({ ok: true, id: 'm1' }));
    tool('star').run = star;
    const { device } = await makeDevice();

    const r = await device.draftAction(inbox(), { menuItemId: 2, dryRun: false });

    expect(r.dryRun).toBe(false);
    expect(r.wouldCall?.tool).toBe('star');
    expect(star).toHaveBeenCalledTimes(1);
    expect(await device.getCurrent()).toEqual({ widget: null, serverNow: expect.any(Number) });
  });

  it('reports a tool no plugin provides instead of running something else', async () => {
    const archive = vi.fn(originals.archive);
    tool('archive').run = archive;
    const { device } = await makeDevice();
    const draft = withDefaults(
      WidgetSchema.parse({
        id: 'w-odd',
        type: 'text',
        title: 'note',
        bindings: {},
        menu: [{ label: 'Do', action: { op: 'plugin.call', plugin: 'slack', tool: 'post', args: {}, confirm: false } }],
      }),
    );

    const r = await device.draftAction(draft, { menuItemId: 1, dryRun: false });

    expect(r.error).toBe('that action is not available');
    expect(r.dryRun).toBe(true);
    expect(archive).not.toHaveBeenCalled();
  });

  it('reports arguments the tool would reject, and does not run them', async () => {
    const archive = vi.fn(originals.archive);
    tool('archive').run = archive;
    const { device } = await makeDevice();
    const draft = withDefaults(
      WidgetSchema.parse({
        id: 'w-badargs',
        type: 'text',
        title: 'note',
        bindings: {},
        menu: [{ label: 'Archive', action: { op: 'plugin.call', plugin: 'gmail', tool: 'archive', args: { id: 7 }, confirm: false } }],
      }),
    );

    const rehearsal = await device.draftAction(draft, { menuItemId: 1 });
    expect(rehearsal.dryRun).toBe(true);
    expect(rehearsal.wouldCall?.issue).toMatch(/^id /);

    const attempted = await device.draftAction(draft, { menuItemId: 1, confirmed: true, dryRun: false });
    expect(attempted.error).toMatch(/bad arguments/);
    expect(archive).not.toHaveBeenCalled();
  });

  it('says nothing is selected when the call needs a row this draft has none of', async () => {
    const archive = vi.fn(originals.archive);
    tool('archive').run = archive;
    const { device } = await makeDevice();
    const draft = withDefaults(
      WidgetSchema.parse({
        id: 'w-noselect',
        type: 'list',
        title: 'unlinked',
        bindings: {},
        items: [{ id: 'i0', label: 'priya · invoice' }],
        menu: [{ label: 'Archive', action: archiveAction }],
      }),
    );

    const r = await device.draftAction(draft, { menuItemId: 1, confirmed: true, dryRun: false });

    expect(r.error).toBe('nothing is selected on this widget');
    expect(archive).not.toHaveBeenCalled();
  });
});

describe('an item.open press', () => {
  it('rehearses the read that would open the row', async () => {
    const read = vi.fn(originals.read);
    tool('read').run = read;
    const { device } = await makeDevice();

    const r = await device.draftAction(inbox(), { gesture: 'press', selected: 1 });

    expect(r.dryRun).toBe(true);
    expect(r.wouldCall).toEqual({ plugin: 'gmail', tool: 'read', args: { id: 'm2' } });
    expect(read).not.toHaveBeenCalled();
  });

  it('opens the row into a reader when the caller turns the dry run off', async () => {
    tool('read').run = async (args) => ({
      id: String(args.id), from: 'Priya', subject: 'Invoice', text: 'Attached is the invoice for March.',
    });
    const { device } = await makeDevice();

    const r = await device.draftAction(inbox(), { gesture: 'press', dryRun: false });

    expect(r.dryRun).toBe(false);
    expect(r.widget?.type).toBe('reader');
    expect(r.widget?.title).toBe('Invoice');
    expect(r.widget?.pages?.join(' ')).toMatch(/Attached is the invoice/);
    expect(await device.getCurrent()).toEqual({ widget: null, serverNow: expect.any(Number) });
  });

  it('says a list it cannot open has nothing behind it', async () => {
    const { device } = await makeDevice();
    const invented = withDefaults(
      WidgetSchema.parse({
        id: 'w-invented',
        type: 'list',
        title: 'packing',
        bindings: {},
        items: [{ id: 'i0', label: 'socks' }, { id: 'i1', label: 'charger' }],
      }),
    );

    const r = await device.draftAction(invented, { gesture: 'press' });

    expect(r.error).toBe('Nothing to open');
    expect(r.dryRun).toBe(true);
    expect(r.widget?.type).toBe('list'); // the rehearsal hands the list back, it does not build a card
  });
});

describe('refining a draft', () => {
  it('refuses a widget that is not one, without spending an agent run', async () => {
    const { device } = await makeDevice();
    const r = await device.refine({ type: 'list' }, 'make the timer ten minutes');
    expect(r.widget).toBeUndefined();
    expect(r.error).toMatch(/that widget isn't valid/);
  });
});
