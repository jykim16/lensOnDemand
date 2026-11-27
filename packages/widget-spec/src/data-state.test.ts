import { describe, expect, it } from 'vitest';
import {
  BRIGHTNESS, DATA_PLACEHOLDER, dataStateLabel, glyphFor, hintText, renderPage, stateIndicator, WidgetSchema, withDefaults,
  type Widget,
} from './index.js';

/**
 * The data state (widget-types.md §2): five drawings of the same component, and one
 * slot in the title band that says which. None of them is a screen of its own.
 */

const now = Date.parse('2026-11-25T12:00:00Z');
const widget = (spec: Record<string, unknown>) => withDefaults(WidgetSchema.parse({ bindings: {}, ...spec }));

const list = (data?: Record<string, unknown>) => widget({
  id: 'l', type: 'list', title: 'inbox',
  items: [{ id: 'a', label: 'invoice', value: 3 }, { id: 'b', label: 'receipt', value: 1 }],
  ...(data ? { dataState: data } : {}),
});
const checklist = (data?: Record<string, unknown>) => widget({
  id: 'c', type: 'checklist', title: 'groceries',
  items: [{ id: 'a', label: 'eggs', done: true }, { id: 'b', label: 'milk' }],
  ...(data ? { dataState: data } : {}),
});
const timer = (data?: Record<string, unknown>) => widget({
  id: 't', type: 'countdown', title: 'pasta',
  countdown: { endsAt: '2026-11-25T12:06:00Z', durationSec: 720 },
  ...(data ? { dataState: data } : {}),
});
/** A page's rows, whichever host draws them: a firmware list's labels, or the text host's lines. */
const rows = (w: Widget) => {
  const page = renderPage(w, now);
  return page.listObject?.[0]?.itemContainer.itemName
    ?? page.textObject.find((t) => t.containerName === 'body')!.content.split('\n');
};
const flat = (line: string) => line.replace(/\s+/g, ' ').trim();
const title = (w: Widget) => renderPage(w, now).textObject[0]!.content;

describe('the five states, in the one title slot', () => {
  it('says nothing at all when the data is ready, and lets the widget compute the slot', () => {
    expect(dataStateLabel(list({ state: 'ready' }), now)).toBe('');
    expect(stateIndicator(checklist(), now)).toBe('1/2');
    expect(stateIndicator(checklist({ state: 'ready' }), now)).toBe('1/2');
  });

  it('names a first load, a refresh, and a staleness with its age', () => {
    expect(stateIndicator(list({ state: 'loading' }), now)).toBe('loading');
    expect(stateIndicator(checklist({ state: 'refreshing' }), now)).toBe('refreshing');
    expect(stateIndicator(list({ state: 'stale', asOf: '2026-11-25T11:58:00Z' }), now)).toBe('stale · 2m');
    expect(stateIndicator(list({ state: 'stale' }), now)).toBe('stale');
  });

  it('dates staleness in the shortest unit that still says it', () => {
    const at = (ms: number) => dataStateLabel(list({ state: 'stale', asOf: new Date(now - ms).toISOString() }), now);
    expect(at(45_000)).toBe('stale · 45s');
    expect(at(120_000)).toBe('stale · 2m');
    expect(at(3 * 3600_000)).toBe('stale · 3h');
  });

  it('puts something happening now ahead of the data state, and the data state ahead of a count', () => {
    const paused = widget({
      id: 't', type: 'countdown', title: 'pasta',
      countdown: { endsAt: '2026-11-25T12:00:00Z', durationSec: 720, paused: { remainingSec: 394 } },
      dataState: { state: 'refreshing' },
    });
    expect(stateIndicator(paused, now)).toBe('paused');
    // A checklist has no session state, so its data state outranks `1/2`.
    expect(stateIndicator(checklist({ state: 'refreshing' }), now)).toBe('refreshing');
    expect(title(checklist({ state: 'refreshing' }))).toMatch(/groceries +refreshing$/);
  });

  it('is optional, so a widget that never says draws exactly what it drew before', () => {
    expect(WidgetSchema.parse({ id: 'x', type: 'text', title: 'notes', body: 'hi', bindings: {} }).dataState).toBeUndefined();
    for (const state of ['ready', 'loading', 'refreshing', 'stale']) {
      expect(() => list({ state })).not.toThrow();
    }
    expect(() => list({ state: 'half-loaded' })).toThrow();
  });
});

describe('loading draws start-state data, never a skeleton', () => {
  it('keeps the list’s own rows and blanks the values that have not arrived', () => {
    // A scored list is a text host, so its cells lead and an undelivered value is the
    // format's own hole rather than a zero it invented.
    const loading = rows(list({ state: 'loading' })).map(flat);
    expect(loading).toHaveLength(2);
    // A score is a value compared across rows, so its cell sits at the row's end.
    expect(loading[0]).toBe(`› invoice ${DATA_PLACEHOLDER}`);
    expect(loading[1]).toBe(`receipt ${DATA_PLACEHOLDER}`);
  });

  it('draws a checklist’s marks from its definition, with nothing to load', () => {
    expect(rows(checklist({ state: 'loading' }))).toEqual(rows(checklist()));
  });

  it('draws the watch’s structure with its duration, and no hero digits', () => {
    const page = renderPage(timer({ state: 'loading' }), now);
    expect(page.imageObject).toBeUndefined();
    expect(page.textObject[1]!.content).toContain('12:00');
    expect(page.textObject[1]!.content.split('\n').filter(Boolean)).toHaveLength(2);
    expect(title(timer({ state: 'loading' }))).toMatch(/pasta +loading$/);
  });

  it('says `loading` in secondary ink when a card has nothing of its own to show', () => {
    const empty = widget({ id: 'x', type: 'text', title: 'note', dataState: { state: 'loading' } });
    const box = renderPage(empty, now).textObject[1]!;
    expect(box.content).toBe('loading');
    expect(box.textColor).toBe(BRIGHTNESS.secondary);
  });
});

describe('a refresh in flight changes nothing but the slot', () => {
  it('keeps every row where it was, so the border does not jump when data lands', () => {
    expect(rows(list({ state: 'refreshing' }))).toEqual(rows(list()));
    expect(rows(list({ state: 'refreshing' }))).toEqual(rows(list({ state: 'ready' })));
  });

  it('keeps a reader’s text unchanged', () => {
    const body = 'Priya wrote about the invoice and the retainer renewal for December. '.repeat(8);
    const plain = widget({ id: 'r', type: 'reader', title: 'invoice', body });
    const refreshing = widget({ id: 'r', type: 'reader', title: 'invoice', body, dataState: { state: 'refreshing' } });
    expect(renderPage(refreshing, now).textObject[1]!.content).toBe(renderPage(plain, now).textObject[1]!.content);
    expect(title(refreshing)).toMatch(/refreshing$/);
  });
});

describe('stale keeps the data, dimmed and dated', () => {
  it('draws a text body at secondary brightness', () => {
    const body = 'the invoice is still unpaid';
    const plain = widget({ id: 'x', type: 'text', title: 'note', body });
    const stale = widget({ id: 'x', type: 'text', title: 'note', body, dataState: { state: 'stale', asOf: '2026-11-25T11:58:00Z' } });
    expect(renderPage(stale, now).textObject[1]!.textColor).toBe(BRIGHTNESS.secondary);
    expect(renderPage(plain, now).textObject[1]!.textColor).toBe(BRIGHTNESS.content);
    expect(renderPage(stale, now).textObject[1]!.content).toBe(renderPage(plain, now).textObject[1]!.content);
    expect(title(stale)).toMatch(/stale · 2m$/);
  });

  it('is a child of the same three bands: no new container, no new screen', () => {
    for (const state of ['loading', 'refreshing', 'stale']) {
      const page = renderPage(checklist({ state, asOf: '2026-11-25T11:58:00Z' }), now);
      expect(page.containerTotalNum).toBe(3);
      expect(page.textObject.map((t) => t.containerID)).toEqual([1, 2, 3]);
      expect(page.listObject).toBeUndefined();
    }
  });
});

/**
 * The fifth state (widget-types.md §2): a widget whose source the wearer has not connected draws
 * one row that is the connection itself. It is the same three bands and the same presenter; what
 * changes is that the content is not there to draw, and inventing it would be the worst empty.
 */
describe('unconnected draws the connection, never the content it cannot have', () => {
  const connecting = (spec: Record<string, unknown> = {}) => widget({
    id: 'g', type: 'list', title: 'inbox with three unread messages',
    items: [{ id: 'connect', label: 'connect gmail', action: { op: 'plugin.connect', plugin: 'gmail' } }],
    bindings: { press: { op: 'plugin.connect', plugin: 'gmail' } },
    dataState: { state: 'unconnected' },
    source: { plugin: 'gmail', tool: 'search', args: { query: 'is:unread' } },
    ...spec,
  });

  it('says `not connected` in the title slot, in the wearer’s words and not the state’s name', () => {
    expect(dataStateLabel(connecting(), now)).toBe('not connected');
    expect(stateIndicator(connecting(), now)).toBe('not connected');
    expect(title(connecting())).toMatch(/inbox with three unread messages +not connected$/);
  });

  it('draws one row, and that row is the connection', () => {
    const drawn = rows(connecting()).map(flat);
    expect(drawn).toHaveLength(1);
    expect(drawn[0]).toContain('connect gmail');
  });

  it('promises the press its one row can keep: connect', () => {
    expect(hintText(connecting(), {}, now)).toBe(`${glyphFor('press')} connect`);
  });

  it('is still the widget’s three bands, with no screen of its own', () => {
    const page = renderPage(connecting(), now);
    expect(page.containerTotalNum).toBe(3);
    expect(page.listObject).toHaveLength(1);
  });

  it('refuses rows that carry no ref, because those are content it cannot have', () => {
    const invented = ['Unread message 1', 'Unread message 2', 'Unread message 3']
      .map((label, i) => ({ id: `i${i}`, label }));
    expect(() => connecting({ items: invented })).toThrow(/one row, the connection itself/);
    // The wall's shipped tile, exactly: three labels, no refs, and an open nothing answers.
    expect(() => connecting({ items: invented, bindings: { press: { op: 'item.open' } } }))
      .toThrow(/one row, the connection itself/);
  });

  it('refuses content beside the connection, and a press that runs something else', () => {
    expect(() => connecting({ body: 'three unread messages' })).toThrow(/no content/);
    expect(() => connecting({ bindings: { press: { op: 'data.refresh' } } })).toThrow(/press is the connection/);
    expect(() => connecting({ source: undefined })).toThrow(/needs its source/);
  });
});
