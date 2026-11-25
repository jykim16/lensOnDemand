import { describe, expect, it } from 'vitest';
import { homeRows, withDefaults, WidgetSchema, type Widget } from '@lod/widget-spec';
import {
  libraryFrom, LibraryPayloadError, loadHome, moveBorder, openBordered, rowFor, withLibrary, type Home, type LibraryApi,
} from '../src/library.js';
import { ApiError } from '../src/net.js';

const widget = (id: string): Widget => withDefaults(WidgetSchema.parse({
  id, type: 'list', title: id, items: [{ id: 'a', label: 'milk' }], bindings: {},
}));

const home = (rows: Home['rows'], border: string | null = null): Home =>
  withLibrary({ rows: [], border: null }, { rows, total: rows.length }, border);

/** A back end that answers Send and the home payload, and counts what it was asked. */
function fake(widgets: unknown[] = [], send: LibraryApi['send'] = async (id) => ({ widget: widget(id) })) {
  const calls = { home: 0, sent: [] as string[] };
  const api: LibraryApi = {
    home: async () => { calls.home++; return { widgets, total: widgets.length }; },
    send: async (id) => { calls.sent.push(id); return send(id); },
  };
  return { api, calls };
}

describe('the home payload', () => {
  it('reads { id, name } rows and drops anything that is not a row', () => {
    const { rows } = libraryFrom({
      widgets: [
        { id: 'w1', name: ' groceries ' }, { id: '', name: 'nameless' }, { id: 'w2' },
        { id: 'w3', name: '   ' }, { id: 4, name: 'numbered' },
      ],
      total: 5,
    });
    expect(rows).toEqual([{ id: 'w1', name: 'groceries' }]);
  });

  it('takes a bare array, and an empty one is a wearer with nothing saved', () => {
    expect(libraryFrom([{ id: 'w1', name: 'groceries' }])).toEqual({ rows: [{ id: 'w1', name: 'groceries' }], total: 1 });
    expect(libraryFrom({ widgets: [{ id: 'w1', name: 'tag' }], total: 1 })).toEqual({ rows: [{ id: 'w1', name: 'tag' }], total: 1 });
    expect(libraryFrom({ widgets: [], total: 0 })).toEqual({ rows: [], total: 0 });
  });

  it('fails loudly on a payload it cannot map, so a broken route never looks like an empty library', () => {
    // No list at all: the route answered something else.
    expect(() => libraryFrom({ nope: 1 })).toThrow(LibraryPayloadError);
    expect(() => libraryFrom(null)).toThrow(LibraryPayloadError);
    expect(() => libraryFrom('rows')).toThrow(LibraryPayloadError);
    // A list whose field names moved: rows arrived, none of them is a row.
    expect(() => libraryFrom({ rows: [{ key: 'w1', title: 'groceries' }] })).toThrow(LibraryPayloadError);
    // And it surfaces from the refresh rather than being swallowed into an empty home.
    return expect(loadHome({ home: async () => ({ widgets: [{ key: 'w1', title: 'x' }] }) }, home([])))
      .rejects.toThrow(LibraryPayloadError);
  });

  it('caps a long library at twenty rows when drawing it, and still states how many are saved', () => {
    const rows = [...Array(26).keys()].map((i) => ({ id: `w${i}`, name: `widget ${i}` }));
    const page = withLibrary({ rows: [], border: null }, { rows, total: 26 });
    expect(page.rows).toHaveLength(26);
    // The cap is the page's: a longer payload never draws more than twenty rows.
    expect(homeRows(page)).toHaveLength(20);
    // The indicator counts widgets, not rows on this screen.
    expect(page.count).toBe(26);
  });

  it('takes the route\'s total for the capped library and falls back to the rows it got', () => {
    expect(libraryFrom({ widgets: [{ id: 'a', name: 'agenda' }], total: 34 }).total).toBe(34);
    expect(libraryFrom({ widgets: [{ id: 'a', name: 'agenda' }] }).total).toBe(1);
    expect(libraryFrom({ widgets: [{ id: 'a', name: 'agenda' }], total: 0 }).total).toBe(1);
  });
});

describe('the border and the launch', () => {
  it('moves the border onto the row the firmware scrolled to', () => {
    const state = home([{ id: 'a', name: 'agenda' }, { id: 'b', name: 'bins' }, { id: 'c', name: 'calls' }], 'a');
    const moved = moveBorder(state, 2);
    expect(moved.border).toBe('c');
    expect(moveBorder(state, 9).border).toBe('c'); // clamped, never undefined
  });

  it('launches the bordered widget by id, with no model call', async () => {
    const { api, calls } = fake([{ id: 'a', name: 'agenda' }, { id: 'b', name: 'bins' }]);
    const state = home([{ id: 'a', name: 'agenda' }, { id: 'b', name: 'bins' }], 'b');
    const opened = await openBordered(api, state);
    expect(opened.kind).toBe('open');
    expect(calls.sent).toEqual(['b']);
  });

  it('launches what the wearer scrolled to, not what the page was built with', async () => {
    const { api, calls } = fake([{ id: 'a', name: 'agenda' }, { id: 'b', name: 'bins' }, { id: 'c', name: 'calls' }]);
    const state = home([{ id: 'a', name: 'agenda' }, { id: 'b', name: 'bins' }, { id: 'c', name: 'calls' }], 'a');
    const opened = await openBordered(api, moveBorder(state, 1));
    expect(opened.kind).toBe('open');
    expect(calls.sent).toEqual(['b']);
  });

  it('does nothing with an empty library', async () => {
    const { api, calls } = fake([]);
    expect((await openBordered(api, home([]))).kind).toBe('failed');
    expect(calls.sent).toEqual([]);
  });
});

describe('a widget that is gone', () => {
  it('refreshes the library and reports which widget vanished on a 404', async () => {
    const { api, calls } = fake(
      [{ id: 'b', name: 'bins' }],
      async () => { throw new ApiError('/saved/a/send', 404, 'no_saved_widget'); },
    );
    const state = home([{ id: 'a', name: 'agenda' }, { id: 'b', name: 'bins' }], 'a');
    const opened = await openBordered(api, state);
    expect(opened.kind).toBe('gone');
    if (opened.kind !== 'gone') return;
    expect(opened.name).toBe('agenda');
    // The list was re-read, and the dead row is not on it.
    expect(calls.home).toBeGreaterThan(0);
    expect(opened.home.rows.map((r) => r.id)).toEqual(['b']);
    expect(opened.home.border).toBe('b');
  });

  it('still drops the dead row when the refresh itself cannot land', async () => {
    const api: LibraryApi = {
      home: async () => { throw new Error('offline'); },
      send: async () => { throw new ApiError('/saved/a/send', 404, 'no_saved_widget'); },
    };
    const opened = await openBordered(api, home([{ id: 'a', name: 'agenda' }, { id: 'b', name: 'bins' }], 'a'));
    expect(opened.kind).toBe('gone');
    if (opened.kind !== 'gone') return;
    expect(opened.home.rows.map((r) => r.id)).toEqual(['b']);
  });

  it('leaves home exactly as it was on any other failure', async () => {
    const { api } = fake([], async () => { throw new Error('500'); });
    const state = home([{ id: 'a', name: 'agenda' }], 'a');
    const opened = await openBordered(api, state);
    expect(opened.kind).toBe('failed');
    expect(state.rows).toHaveLength(1);
  });
});

describe('home remembers the row a widget came from', () => {
  it('names the row a launched widget came from, not the session id the widget carries', () => {
    // openSaved builds the widget with a fresh id and no savedFrom: its own id is on no row.
    const launched = { id: 'session-1', type: 'list' as const, title: 'bins', bindings: {} };
    expect(rowFor(launched, { widgetId: 'session-1', rowId: 'row-7' })).toBe('row-7');
    // The launch remembered for another widget says nothing about this one.
    expect(rowFor(launched, { widgetId: 'session-2', rowId: 'row-7' })).toBe('session-1');
  });

  it('prefers the entry a widget was saved to, which is its row already', () => {
    expect(rowFor({ id: 'session-2', savedFrom: 'row-3' }, { widgetId: 'session-2', rowId: 'row-7' })).toBe('row-3');
  });

  it('anchors home on that row, so the border comes back to the widget that just closed', () => {
    const state = home([
      { id: 'row-1', name: 'agenda' }, { id: 'row-2', name: 'bins' }, { id: 'row-3', name: 'calls' },
    ], 'row-1');
    const after = withLibrary(state, { rows: state.rows, total: 3 }, rowFor({ id: 'session-1' }, { widgetId: 'session-1', rowId: 'row-3' }));
    expect(after.border).toBe('row-3');
    // And the widget it opened is the one ahead of the border, not the first row.
    expect(after.order?.[0]).toBe('row-3');
  });
});

describe('the library after a save', () => {
  it('is re-read, so a widget saved a moment ago is on the list when its widget closes', async () => {
    // The back end's library grows after the save; entering home asks for it again.
    let saved = [{ id: 'a', name: 'agenda' }];
    const api = { home: async () => ({ widgets: saved, total: saved.length }) };
    const before = await loadHome(api, home([]));
    expect(before.rows.map((r) => r.id)).toEqual(['a']);
    saved = [...saved, { id: 'b', name: 'bins' }];
    const after = await loadHome(api, before, 'b');
    expect(after.rows.map((r) => r.id)).toEqual(['a', 'b']);
    // The border lands on the widget just closed, which is the one that was saved.
    expect(after.border).toBe('b');
  });

  it('keeps the border on a widget that was already there when the names change', async () => {
    const api = { home: async () => ({ widgets: [{ id: 'a', name: 'zzz' }, { id: 'b', name: 'bins' }], total: 2 }) };
    const state = home([{ id: 'a', name: 'agenda' }, { id: 'b', name: 'bins' }], 'a');
    const reloaded = await loadHome(api, state);
    expect(reloaded.border).toBe('a');
    expect(reloaded.rows.map((r) => r.name)).toEqual(['zzz', 'bins']);
  });
});
