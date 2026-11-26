import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WidgetSchema, sidebarRows, type Widget } from '@lod/widget-spec';
import gmail from '@lod/plugin-gmail';
import type { ActionInput } from '../src/actions.js';
import { DeviceObject } from '../src/device.js';
import { seal } from '../src/crypto.js';
import app from '../src/index.js';
import { sqlStorage } from './sql.js';

/**
 * A press on one of the widget's sidebar rows, driven through the real device object and
 * then through the route the lens actually calls. The panel's rows were resolved by nobody
 * before this: the lens drew them, the wearer pressed one, and nothing anywhere moved. What
 * is pinned here is the three answers a row can carry (widget-types.md §4.7) — a field to
 * point, prose to open, an action to run — and the half that makes a selection stick: it is
 * stored, so the next payload carries it, and it dies at Reset and never reaches a saved spec.
 */

const KEY = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));

const starAction = {
  op: 'plugin.call' as const, plugin: 'gmail', tool: 'star', args: { id: '$selected.ref' }, confirm: false,
};
const archiveAction = {
  op: 'plugin.call' as const, plugin: 'gmail', tool: 'archive', args: { id: '$selected.ref' }, confirm: true,
};

/** The prose a row opens: one paragraph, no pages past it. */
const QUOTE = 'the plumber quoted 120 for the visit, and will come tuesday morning';

/** A long read whose panel points the page at the row the wearer pressed. */
const longRead = (): Widget =>
  WidgetSchema.parse({
    id: 'w-pages',
    type: 'reader',
    title: 'Long read',
    pages: ['one', 'two', 'three'],
    bindings: {},
    sidebar: {
      rows: [{ label: 'one', action: { op: 'page.prev' } }, { label: 'three', action: { op: 'page.next' } }],
      hook: { select: 'page' },
    },
  });

/**
 * An inbox whose panel filters the rows: a `select` hook means every row of it is a value
 * for that field, including the labelled all row, which names none and so shows everything.
 */
const inbox = (): Widget =>
  WidgetSchema.parse({
    id: 'w-inbox',
    type: 'list',
    title: 'Inbox',
    bindings: {},
    items: [
      { id: 'i0', label: 'priya · invoice', value: 'work', ref: 'm1' },
      { id: 'i1', label: 'sam · lunch', value: 'family', ref: 'm2' },
    ],
    sidebar: {
      rows: [
        { label: 'all', action: { op: 'data.refresh' } },
        { label: 'work', action: { op: 'item.open' }, value: 'work' },
        { label: 'family', action: { op: 'item.open' }, value: 'family' },
      ],
      hook: { select: 'filter' },
    },
  });

/** An inbox whose panel runs actions: no hook, so `applyTo: 'main'` is what a row means. */
const actionable = (): Widget =>
  WidgetSchema.parse({
    id: 'w-act',
    type: 'list',
    title: 'Inbox',
    bindings: {},
    items: [
      { id: 'i0', label: 'priya · invoice', value: 'work', ref: 'm1' },
      { id: 'i1', label: 'sam · lunch', value: 'family', ref: 'm2' },
    ],
    sidebar: { rows: [{ label: 'archive', action: archiveAction }, { label: 'star', action: starAction }] },
  });

/** A scoreboard whose panel picks the format its cells draw with. */
const scoreboard = (): Widget =>
  WidgetSchema.parse({
    id: 'w-score',
    type: 'counter',
    title: 'game night',
    bindings: {},
    counters: [{ id: 'c0', label: 'me', value: 7 }, { id: 'c1', label: 'sam', value: 3 }],
    sidebar: {
      rows: [{ label: 'plain', action: { op: 'item.toggle' }, value: 'integer' }, { label: 'percent', action: { op: 'item.toggle' }, value: 'percent' }],
      hook: { select: 'format' },
    },
  });

/** A clock whose panel picks the zone it reads. */
const clock = (): Widget =>
  WidgetSchema.parse({
    id: 'w-clock',
    type: 'countdown',
    title: 'home',
    bindings: {},
    countdown: { mode: 'clock' },
    sidebar: {
      rows: [{ label: 'here', action: { op: 'data.refresh' } }, { label: 'tokyo', action: { op: 'data.refresh' }, value: 'Asia/Tokyo' }],
      hook: { select: 'timezone' },
    },
  });

/**
 * A deck: no widget-level panel rows at all, because each card carries its own prose and the
 * panel lights the bordered one. It has a panel — so a press past its rows must not be told
 * it has no sidebar.
 */
const deck = (): Widget =>
  WidgetSchema.parse({
    id: 'w-deck',
    type: 'list',
    title: 'Brief',
    bindings: {},
    items: [
      { id: 'i0', label: 'the news', open: { body: 'the bridge is closed', title: 'the news' } },
      { id: 'i1', label: 'the weather', open: { body: 'rain by four', title: 'the weather' } },
    ],
  });

/** A list whose one row opens prose into the panel, and whose hook would otherwise filter. */
const summarised = (): Widget =>
  WidgetSchema.parse({
    id: 'w-sum',
    type: 'list',
    title: 'Inbox',
    bindings: {},
    items: [{ id: 'i0', label: 'plumber', value: 'home', ref: 'm1' }],
    sidebar: {
      rows: [{ label: 'read', open: { body: QUOTE, title: 'plumber' } }],
      hook: { select: 'filter' },
    },
  });

type Device = {
  action(widgetId: string, input: ActionInput): Promise<{
    widget: Widget | null; needsConfirm?: boolean; badMenu?: string; badSidebar?: string;
    peek?: { widget: Widget; region: 'sidebar' | 'body' };
  }>;
  getCurrent(): Promise<{ widget: Widget | null; serverNow: number }>;
  saveCurrent(): { widget: Widget; saved: { id: string; spec: Record<string, unknown> } };
  resetCurrent(): { widget: Widget | null };
  sendSaved(id: string): Promise<Widget>;
  setCurrent(w: Widget | null, opts?: { push?: boolean }): Widget | null;
};

async function makeDevice(): Promise<{ device: Device; sql: ReturnType<typeof sqlStorage> }> {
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
  // A live access token, so a connected device never reaches Google for one.
  (object as unknown as { accessCache: Map<string, { token: string; until: number }> }).accessCache
    .set('google', { token: 'access-token', until: Date.now() + 60_000 });
  return { device: object as unknown as Device, sql };
}

const starTool = gmail.tools.find((t) => t.name === 'star')!;
const archiveTool = gmail.tools.find((t) => t.name === 'archive')!;
const originalStar = starTool.run;
const originalArchive = archiveTool.run;

afterEach(() => {
  starTool.run = originalStar;
  archiveTool.run = originalArchive;
});

describe('a sidebar row that selects a field', () => {
  it('moves a reader to the page its row names, and the page is still there on the next read', async () => {
    const { device } = await makeDevice();
    const w = longRead();
    device.setCurrent(w);

    const r = await device.action(w.id, { sidebarRow: 1 });

    expect(r.badSidebar).toBeUndefined();
    expect(r.widget?.page).toBe(1);
    // The half that makes the press mean anything: the stored widget carries it, so the
    // lens's next payload does too, and nothing in the round trip drops it.
    expect((await device.getCurrent()).widget?.page).toBe(1);
    expect((await device.getCurrent()).widget?.page).toBe(1);
  });

  it('keeps a format, a timezone and a filter, and clears a filter with the row that names nothing', async () => {
    const { device } = await makeDevice();

    const score = scoreboard();
    device.setCurrent(score);
    expect((await device.action(score.id, { sidebarRow: 1 })).widget?.format).toBe('percent');
    expect((await device.getCurrent()).widget?.format).toBe('percent');

    const zone = clock();
    device.setCurrent(zone);
    expect((await device.action(zone.id, { sidebarRow: 1 })).widget?.timezone).toBe('Asia/Tokyo');
    expect((await device.getCurrent()).widget?.timezone).toBe('Asia/Tokyo');

    const list = inbox();
    device.setCurrent(list);
    expect((await device.action(list.id, { sidebarRow: 1 })).widget?.filter).toBe('work');
    expect((await device.getCurrent()).widget?.filter).toBe('work');
    // The all row carries no value, so it is the press that shows everything again.
    expect((await device.action(list.id, { sidebarRow: 0 })).widget?.filter).toBeUndefined();
    expect((await device.getCurrent()).widget).not.toHaveProperty('filter');
  });

  it('is session state: Reset puts it back to the widget’s creation state', async () => {
    const { device } = await makeDevice();
    const w = longRead();
    device.setCurrent(w);
    await device.action(w.id, { sidebarRow: 1 });
    expect((await device.getCurrent()).widget?.page).toBe(1);

    expect(device.resetCurrent().widget?.page).toBe(0);
    expect((await device.getCurrent()).widget?.page).toBe(0);
  });

  it('never reaches a saved spec, so the saved widget opens unselected', async () => {
    const { device } = await makeDevice();
    const w = inbox();
    device.setCurrent(w);
    await device.action(w.id, { sidebarRow: 1 });
    const filtered = (await device.getCurrent()).widget!;
    expect(filtered.filter).toBe('work');

    const saving = device.saveCurrent();

    expect(saving.saved.spec).not.toHaveProperty('filter');
    expect(saving.saved.spec).not.toHaveProperty('page');
    expect(saving.saved.spec).not.toHaveProperty('sort');
    expect(saving.saved.spec).not.toHaveProperty('format');
    expect(saving.saved.spec).not.toHaveProperty('timezone');
    // Saving writes the definition, not the session: the widget on glass keeps its filter.
    expect(saving.widget.filter).toBe('work');
    const opened = await device.sendSaved(saving.saved.id);
    expect(opened.filter).toBeUndefined();
  });
});

describe('a sidebar row that runs an action', () => {
  it('runs it through the same path a bound gesture takes', async () => {
    const star = vi.fn(async (args: { id: string }) => ({ ok: true, id: args.id }));
    starTool.run = star as never;
    const { device } = await makeDevice();
    const w = actionable();
    device.setCurrent(w);

    // Row 1 is a plugin call: the selected row's ref is filled in by the same §3 code.
    const r = await device.action(w.id, { sidebarRow: 1 });

    expect(r.widget?.type).toBe('list');
    expect(star).toHaveBeenCalledTimes(1);
    expect(star.mock.calls[0]![0]).toEqual({ id: 'm1' });
  });

  it('asks for a confirm and then runs exactly what it was shown', async () => {
    const archive = vi.fn(async (args: { id: string }) => ({ ok: true, id: args.id }));
    archiveTool.run = archive as never;
    const { device } = await makeDevice();
    const w = actionable();
    device.setCurrent(w);

    const asked = await device.action(w.id, { sidebarRow: 0 });
    expect(asked.needsConfirm).toBe(true);
    expect(archive).not.toHaveBeenCalled();

    const ran = await device.action(w.id, { sidebarRow: 0, confirmed: true });
    expect(ran.needsConfirm).toBeUndefined();
    expect(archive).toHaveBeenCalledTimes(1);
    expect(archive.mock.calls[0]![0]).toEqual({ id: 'm1' });
  });
});

describe('a sidebar row that opens prose', () => {
  it('answers with the peek and stores nothing', async () => {
    const { device } = await makeDevice();
    const w = summarised();
    device.setCurrent(w);
    const before = (await device.getCurrent()).widget!;

    const r = await device.action(w.id, { sidebarRow: 0 });

    expect(r.peek?.region).toBe('sidebar');
    expect(r.peek?.widget.type).toBe('reader');
    expect(r.peek?.widget.body).toBe(QUOTE);
    expect(r.peek?.widget.title).toBe('plumber');
    // A peek is the panel's own moment and not a field of the widget, so the stored widget
    // is untouched: no peek recorded, no filter applied by the hook it shares the panel with.
    const after = (await device.getCurrent()).widget!;
    expect(after).not.toHaveProperty('peek');
    expect(after).not.toHaveProperty('filter');
    expect(after.items).toEqual(before.items);
  });
});

describe('a sidebar row the widget does not have', () => {
  it('is a refusal that names the panel’s size, not a press at its edge', async () => {
    const { device } = await makeDevice();
    const w = longRead();
    device.setCurrent(w);
    expect(sidebarRows(w)).toHaveLength(2);

    const past = await device.action(w.id, { sidebarRow: 2 });
    expect(past.badSidebar).toBe('sidebarRow 2 is not on this widget: its sidebar has 2 rows, addressed 0 to 1');
    expect((await device.getCurrent()).widget?.page).toBeUndefined();
    expect((await device.action(w.id, { sidebarRow: -1 })).badSidebar).toMatch(/has 2 rows/);

    const plain = WidgetSchema.parse({ id: 'w-plain', type: 'text', title: 'note', body: 'hi', bindings: {} });
    device.setCurrent(plain);
    expect((await device.action(plain.id, { sidebarRow: 0 })).badSidebar)
      .toBe('sidebarRow 0 is not on this widget: it has no sidebar');
  });
});

describe('a selection the rows no longer hold', () => {
  it('keeps its place in the list instead of jumping to the top', async () => {
    const search = gmail.tools.find((t) => t.name === 'search')!;
    const originalSearch = search.run;
    const row = (id: string, title: string) => ({ id, title, from: 'x', snippet: '' });
    search.run = (async () => [row('m1', 'one'), row('m2', 'two'), row('m3', 'three')]) as never;
    try {
      const { device } = await makeDevice();
      const w = WidgetSchema.parse({
        ...inbox(),
        sidebar: { rows: [{ label: 'work', action: { op: 'item.open' }, value: 'work' }], hook: { select: 'filter' } },
        source: { plugin: 'gmail', tool: 'search', args: { query: 'in:inbox', max: 5 }, ttlSec: 60 },
      });
      device.setCurrent(w);
      await device.action(w.id, { op: { op: 'data.refresh' } });
      device.setCurrent({ ...(await device.getCurrent()).widget!, selected: 1 });

      // The fetch comes back without the bordered row, and with two rows left.
      search.run = (async () => [row('m1', 'one'), row('m3', 'three')]) as never;
      await device.action(w.id, { op: { op: 'data.refresh' } });

      const after = (await device.getCurrent()).widget!;
      expect(after.items).toHaveLength(2);
      expect(after.selected).toBe(1);
      expect(after.items?.[1]?.ref).toBe('m3');
    } finally {
      search.run = originalSearch;
    }
  });
});

describe('POST /api/lens/widgets/:id/action with a sidebarRow', () => {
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

  it('answers a select row with the stored widget and a peek row with the prose', async () => {
    const { device } = await makeDevice();
    const w = longRead();
    device.setCurrent(w);

    const selected = await call(device, w.id, { sidebarRow: 1 });
    expect(selected.status).toBe(200);
    expect(((await selected.json()) as { widget: Widget }).widget.page).toBe(1);

    const prose = summarised();
    device.setCurrent(prose);
    const peeked = await call(device, prose.id, { sidebarRow: 0 });
    expect(peeked.status).toBe(200);
    expect(((await peeked.json()) as { peek?: { widget: Widget } }).peek?.widget.body).toBe(QUOTE);
  });

  it('answers an out-of-range row with a 400 naming the panel’s size', async () => {
    const { device } = await makeDevice();
    device.setCurrent(longRead());

    const res = await call(device, 'w-pages', { sidebarRow: 2 });

    expect(res.status).toBe(400);
    expect((await res.json()) as { error: string }).toEqual({
      error: 'sidebarRow 2 is not on this widget: its sidebar has 2 rows, addressed 0 to 1',
    });
  });

  it('answers a deck’s out-of-range press with the panel it actually has', async () => {
    const { device } = await makeDevice();
    const w = deck();
    device.setCurrent(w);
    expect(sidebarRows(w)).toEqual([]);

    const res = await call(device, w.id, { sidebarRow: 2 });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "sidebarRow 2 is not on this widget: its cards' panel has no rows to address",
    });
  });

  it('leaves the gesture path exactly as it was', async () => {
    const { device } = await makeDevice();
    const w = longRead();
    device.setCurrent(w);

    const res = await call(device, w.id, { gesture: 'press' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { widget: Widget; peek?: unknown; needsConfirm: boolean };
    expect(body.widget.page).toBe(1); // the read's own press binding turns the page
    expect(body.peek).toBeUndefined();
    expect(body.needsConfirm).toBe(false);
  });
});
