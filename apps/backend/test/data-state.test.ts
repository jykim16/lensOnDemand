import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { dataStateLabel, figureReading, WidgetSchema, type Widget } from '@lod/widget-spec';
import gmail from '@lod/plugin-gmail';
import tasks from '@lod/plugin-tasks';
import type { ActionInput } from '../src/actions.js';
import { DeviceObject } from '../src/device.js';
import { seal } from '../src/crypto.js';
import { sqlStorage } from './sql.js';

/**
 * The data states, driven through the real device object (widget-types.md §2): a mocked
 * plugin that succeeds, fails and hangs, and the four drawings that come out of it.
 *
 * The drawing half already exists in `render/`; what these tests pin is the half that did
 * not — that a plugin fetch puts `loading` over start-state rows before any data exists,
 * that a refresh in flight touches nothing but the slot, and that a failure keeps the rows
 * and dates them from the last time the source answered.
 */

const KEY = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));

const search = gmail.tools.find((t) => t.name === 'search')!;
const listTasks = tasks.tools.find((t) => t.name === 'list_tasks')!;
const originalSearch = search.run;
const originalTasks = listTasks.run;

afterEach(() => {
  search.run = originalSearch;
  listTasks.run = originalTasks;
});

/** A promise the test resolves by hand, so a fetch can be held in flight. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

/** A saved Gmail inbox as the library holds it: the labels and refs a definition knows. */
const inboxSpec = () => ({
  type: 'list',
  title: 'Inbox',
  bindings: {},
  items: [
    { id: 'i0', label: 'priya · invoice', ref: 'm1' },
    { id: 'i1', label: 'sam · lunch', ref: 'm2' },
  ],
  menu: [{ label: 'Archive', action: { op: 'plugin.call', plugin: 'gmail', tool: 'archive', args: { id: '$selected.ref' }, confirm: true } }],
  source: { plugin: 'gmail', tool: 'search', args: { query: 'in:inbox newer_than:1d', max: 5 }, ttlSec: 60 },
});

/** A saved Groceries checklist, whose ticks are the values a first load has to blank. */
const tasksSpec = () => ({
  type: 'checklist' as const,
  title: 'Groceries',
  bindings: {},
  items: [
    { id: 'i0', label: 'milk', ref: 't1', done: true },
    { id: 'i1', label: 'bread', ref: 't2' },
  ],
  source: { plugin: 'tasks', tool: 'list_tasks', args: { list: 'L1' }, ttlSec: 120 },
});

type Device = {
  getCurrent(): Promise<{ widget: Widget | null; serverNow: number }>;
  action(widgetId: string, input: ActionInput): Promise<{ widget: Widget | null; needsConfirm?: boolean }>;
  launchSaved(id: string): Promise<{ widget: Widget; already: boolean } | { missing: true }>;
  saveWidget(input: { name: string; triggers: string[]; description: string; params: never[]; spec: Record<string, unknown> }): { id: string };
  listSaved(): { id: string; spec: Record<string, unknown> }[];
  saveCurrent(): { widget: Widget; saved: { id: string } };
  setCurrent(w: Widget | null, opts?: { push?: boolean }): Widget | null;
};

async function makeDevice(): Promise<{ device: Device; frames: { type?: string; text?: string; widget?: Widget }[] }> {
  const sql = sqlStorage(new DatabaseSync(':memory:'));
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
  // A live access token, so the mocked tools are the only thing that ever answers.
  (device as unknown as { accessCache: Map<string, { token: string; until: number }> }).accessCache
    .set('google', { token: 'access-token', until: Date.now() + 60_000 });
  const frames: { type?: string; text?: string; widget?: Widget }[] = [];
  (device as unknown as { sockets: Set<{ send: (m: string) => void }> }).sockets.add({
    send: (m: string) => frames.push(JSON.parse(m) as { type?: string; text?: string; widget?: Widget }),
  });
  return { device, frames };
}

const save = (device: Device, name: string, spec: Record<string, unknown>) =>
  device.saveWidget({ name, triggers: [], description: '', params: [], spec }).id;

const states = (frames: { type?: string; widget?: Widget }[]) =>
  frames.filter((f) => f.type === 'widget').map((f) => f.widget?.dataState?.state);

describe('a first load draws start-state data, never an empty panel', () => {
  it('puts the definition rows on glass under `loading` before any data exists', async () => {
    const gate = deferred<unknown[]>();
    search.run = (() => gate.promise) as never;
    const { device, frames } = await makeDevice();
    const id = save(device, 'inbox', inboxSpec());

    const opening = device.launchSaved(id);
    await tick();

    const shown = (await device.getCurrent()).widget!;
    expect(shown.dataState).toEqual({ state: 'loading' });
    // The rows the definition knows, in order, and no values: the structure is the data.
    expect(shown.items?.map((it) => it.label)).toEqual(['priya · invoice', 'sam · lunch']);
    expect(shown.items?.map((it) => it.value)).toEqual([undefined, undefined]);
    // The frame the lens got first is the loading one, so nothing was ever blank on glass.
    expect(states(frames)).toEqual(['loading']);

    gate.resolve([
      { id: 'm1', from: 'priya', subject: 'invoice' },
      { id: 'm2', from: 'sam', subject: 'lunch' },
    ]);
    const landed = await opening;

    expect(landed).toMatchObject({ already: false });
    if ('missing' in landed) throw new Error('the widget vanished from the library');
    expect(landed.widget.dataState?.state).toBe('ready');
    expect(Number.isFinite(Date.parse(landed.widget.dataState!.asOf!))).toBe(true);
    expect(landed.widget.items?.map((it) => it.ref)).toEqual(['m1', 'm2']);
  });

  it('blanks a checklist’s ticks as well as its values', async () => {
    const gate = deferred<unknown[]>();
    listTasks.run = (() => gate.promise) as never;
    const { device } = await makeDevice();
    const id = save(device, 'groceries', tasksSpec());

    const opening = device.launchSaved(id);
    await tick();

    const shown = (await device.getCurrent()).widget!;
    expect(shown.items?.map((it) => [it.label, it.done])).toEqual([['milk', undefined], ['bread', undefined]]);
    expect(shown.dataState?.state).toBe('loading');

    gate.resolve([{ id: 't1', title: 'milk', done: true }, { id: 't2', title: 'bread', done: false }]);
    const landed = await opening;
    if ('missing' in landed) throw new Error('the widget vanished from the library');
    expect(landed.widget.items?.map((it) => it.done)).toEqual([true, false]);
    expect(landed.widget.dataState?.state).toBe('ready');
  });

  it('stays `loading` while the source hangs, and never goes empty', async () => {
    search.run = (() => new Promise(() => {})) as never;
    const { device } = await makeDevice();
    const id = save(device, 'inbox', inboxSpec());

    void device.launchSaved(id);
    await tick();
    await tick();

    const shown = (await device.getCurrent()).widget!;
    expect(shown.dataState?.state).toBe('loading');
    expect(shown.items).toHaveLength(2);
  });
});

describe('a refresh in flight changes nothing but the slot', () => {
  it('keeps the rows exactly as they were, and lands the new ones behind them', async () => {
    search.run = (async () => [{ id: 'm1', from: 'priya', subject: 'invoice' }]) as never;
    const { device } = await makeDevice();
    const id = save(device, 'inbox', inboxSpec());
    const opened = await device.launchSaved(id);
    if ('missing' in opened) throw new Error('the widget vanished from the library');
    const before = opened.widget.items;
    expect(before?.map((it) => it.label)).toEqual(['priya · invoice']);

    const gate = deferred<unknown[]>();
    search.run = (() => gate.promise) as never;
    // The refresh row the source row set carries: appended after the authored menu, and
    // lowercase because the capitalised words are the three lifecycle constants.
    expect(opened.widget.menu?.map((m) => m.label)).toEqual(['Archive', 'refresh']);
    const refreshing = device.action(opened.widget.id, { menuItemId: 2 });
    await tick();

    const mid = (await device.getCurrent()).widget!;
    expect(mid.dataState?.state).toBe('refreshing');
    expect(mid.items).toEqual(before);
    // The band is the only thing that moved: the title slot, while the rows stay put.
    expect(dataStateLabel(mid)).toBe('refreshing');

    gate.resolve([
      { id: 'm9', from: 'nadia', subject: 'contract' },
      { id: 'm1', from: 'priya', subject: 'invoice' },
    ]);
    const after = await refreshing;
    expect(after.widget?.dataState?.state).toBe('ready');
    expect(after.widget?.items?.map((it) => it.label)).toEqual(['nadia · contract', 'priya · invoice']);
  });

  it('leaves the border on the row it was on when the fetch reorders', async () => {
    search.run = (async () => [
      { id: 'm1', from: 'priya', subject: 'invoice' },
      { id: 'm2', from: 'sam', subject: 'lunch' },
    ]) as never;
    const { device } = await makeDevice();
    const id = save(device, 'inbox', inboxSpec());
    const opened = await device.launchSaved(id);
    if ('missing' in opened) throw new Error('the widget vanished from the library');
    // The wearer is on the second row (sam's lunch) when the list is asked again.
    device.setCurrent({ ...opened.widget, selected: 1 });

    search.run = (async () => [
      { id: 'm0', from: 'nadia', subject: 'contract' },
      { id: 'm1', from: 'priya', subject: 'invoice' },
      { id: 'm2', from: 'sam', subject: 'lunch' },
    ]) as never;
    const after = await device.action(opened.widget.id, { op: { op: 'data.refresh' } });

    expect(after.widget?.items?.[1]?.ref).toBe('m1');
    expect(after.widget?.selected).toBe(2);
    expect(after.widget?.items?.[after.widget.selected!]?.ref).toBe('m2');
  });
});

describe('a failure keeps what is on screen and dates it', () => {
  it('makes a failed first load `stale` with its start-state rows, not an error page', async () => {
    search.run = (async () => {
      throw new Error('Gmail needs reconnecting in the Telegram studio.');
    }) as never;
    const { device, frames } = await makeDevice();
    const id = save(device, 'inbox', inboxSpec());

    const landed = await device.launchSaved(id);
    if ('missing' in landed) throw new Error('the widget vanished from the library');

    expect(landed.widget.type).toBe('list');
    expect(landed.widget.dataState).toEqual({ state: 'stale' });
    expect(landed.widget.items?.map((it) => it.label)).toEqual(['priya · invoice', 'sam · lunch']);
    // One refusal line, through the transient band path: it names the failure and why.
    const said = frames.filter((f) => f.type === 'state').map((f) => f.text ?? '');
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/^× couldn't load/);
    expect(said[0]).toContain('Gmail needs reconnecting in the Telegram studio.');
  });

  it('keeps the last success’s asOf, so the age measures the data and not the failure', async () => {
    search.run = (async () => [{ id: 'm1', from: 'priya', subject: 'invoice' }]) as never;
    const { device } = await makeDevice();
    const id = save(device, 'inbox', inboxSpec());
    const opened = await device.launchSaved(id);
    if ('missing' in opened) throw new Error('the widget vanished from the library');
    const asOf = opened.widget.dataState!.asOf!;
    expect(opened.widget.dataState?.state).toBe('ready');

    search.run = (async () => {
      throw new Error('HTTP 500: backend error');
    }) as never;
    const after = await device.action(opened.widget.id, { op: { op: 'data.refresh' } });

    expect(after.widget?.dataState).toEqual({ state: 'stale', asOf });
    // The rows are still there, so the wearer can read what they had and see how old it is.
    expect(after.widget?.items?.map((it) => it.label)).toEqual(['priya · invoice']);
    expect(dataStateLabel(after.widget!, Date.parse(asOf) + 120_000)).toBe('stale · 2m');
  });
});

describe('the cadence is data, and nothing polls', () => {
  /** A countdown whose deadline the server confirmed, with the source's own cadence. */
  const deadline = (ttlSec: number): Widget =>
    WidgetSchema.parse({
      id: 'w-timer',
      type: 'countdown',
      title: 'pasta',
      countdown: { durationSec: 600, endsAt: new Date(Date.now() + 600_000).toISOString() },
      bindings: {},
      source: { plugin: 'gmail', tool: 'read', args: { id: 'm1' }, ...(ttlSec ? { ttlSec } : {}) },
      dataState: { state: 'ready', asOf: new Date().toISOString() },
    });

  it('dates a deadline past its cadence and holds the second it last confirmed', async () => {
    const w = deadline(60);
    const { device } = await makeDevice();
    device.setCurrent(w);
    const asOf = w.dataState!.asOf!;

    // Nothing has polled; the wearer has simply looked again, later.
    const later = Date.parse(asOf) + 61_000;
    const clock = Date.now;
    Date.now = () => later;
    try {
      const shown = (await device.getCurrent()).widget!;
      expect(shown.dataState).toEqual({ state: 'stale', asOf });
      expect(dataStateLabel(shown, later)).toBe('stale · 1m');

      const held = figureReading(shown, later + 300_000).seconds;
      expect(held).toBe(figureReading(shown, later).seconds);
      // The same figure drawn as if it were live keeps counting, so the freeze is the state.
      expect(figureReading(w, later + 300_000).seconds).toBeLessThan(held);
    } finally {
      Date.now = clock;
    }
  });

  it('never dates a source that declares no cadence', async () => {
    const w = deadline(0);
    const { device } = await makeDevice();
    device.setCurrent(w);

    const clock = Date.now;
    Date.now = () => Date.parse(w.dataState!.asOf!) + 3_600_000;
    try {
      const shown = (await device.getCurrent()).widget!;
      expect(shown.dataState?.state).toBe('ready');
    } finally {
      Date.now = clock;
    }
  });

  it('keeps the cadence in the library entry and leaves the fetch state out of it', async () => {
    search.run = (async () => [{ id: 'm1', from: 'priya', subject: 'invoice' }]) as never;
    const { device } = await makeDevice();
    const id = save(device, 'inbox', inboxSpec());
    await device.launchSaved(id);
    device.saveCurrent();

    const spec = device.listSaved().find((s) => s.id === id)!.spec;
    expect(spec).not.toHaveProperty('dataState');
    expect(spec.source).toMatchObject({ plugin: 'gmail', tool: 'search', ttlSec: 60 });
  });
});
