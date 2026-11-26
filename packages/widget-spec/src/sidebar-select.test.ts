import { describe, expect, it } from 'vitest';
import {
  applyOp, createWidget, figureReading, glyphFor, PRESENTER_SELECT_FIELDS, presenterOf, renderPage, sidebarIntent,
  SIDEBAR_SELECT_FIELDS, sidebarRows, WidgetSchema, withSidebarSelect,
  type SidebarSelectField, type Widget, type WidgetType,
} from './index.js';

/**
 * The six fields a sidebar's `select` hook may point (widget-types.md §3, §4.7), and the
 * presenter that owns each. Two things are tested, and both are the difference between a
 * schema and a wish: a field only the presenter that can use it may select, and a field
 * that is selected actually moves what that presenter draws.
 */

const now = Date.parse('2026-11-25T12:00:00Z'); // 12:00 UTC
const widget = (spec: Record<string, unknown>) => createWidget(WidgetSchema.parse({ bindings: {}, ...spec }));

/** The row a label is drawn on, whatever the defaults moved into the panel ahead of it. */
const rowOf = (w: Widget, label: string) => sidebarRows(w).findIndex((r) => r.label === label);

/**
 * The body's row labels, whichever host draws them: a firmware list's own rows, or the
 * text host's lines with our border mark taken off the line it marks.
 */
const labelsIn = (w: Widget): string[] => {
  const page = renderPage(w, now);
  const lines = page.textObject.find((t) => t.containerName === 'body')?.content.split('\n')
    ?? page.listObject!.find((l) => l.containerName === 'body')!.itemContainer.itemName;
  return lines.map((line) => line.replace(glyphFor('cursor'), '').trim().split(/\s+/)[0]!);
};

/** The rows each presenter can use, as the design doc's §4.7 tables put them. */
const OWNER: Record<SidebarSelectField, WidgetType[]> = {
  page: ['reader', 'text'],
  selected: ['list', 'checklist', 'counter'],
  filter: ['list', 'checklist', 'counter'],
  sort: ['list', 'checklist', 'counter'],
  // A named presentation is every presenter's (§4.3): what it names is the presenter's own.
  format: ['reader', 'text', 'list', 'checklist', 'counter', 'countdown'],
  timezone: ['countdown'],
};

const TYPES: WidgetType[] = ['text', 'countdown', 'checklist', 'counter', 'list', 'reader'];

const minimal: Record<WidgetType, Record<string, unknown>> = {
  text: { body: 'the plumber quoted 120 for the visit' },
  countdown: { countdown: { mode: 'clock' } },
  checklist: { items: [{ id: 'a', label: 'eggs' }, { id: 'b', label: 'milk' }] },
  counter: { counters: [{ id: 'c0', label: 'me', value: 1 }, { id: 'c1', label: 'sam', value: 0 }] },
  list: { items: [{ id: 'a', label: 'priya', value: 'work' }, { id: 'b', label: 'sam', value: 'family' }] },
  reader: { pages: ['one', 'two', 'three'] },
};

const panelled = (type: WidgetType, extra: Record<string, unknown> = {}) => widget({
  id: `w-${type}`, type, title: 'widget', ...minimal[type],
  sidebar: { rows: [{ label: 'first', action: { op: 'item.toggle' } }] },
  ...extra,
});

const hooked = (type: WidgetType, select: SidebarSelectField) => ({
  id: `w-${type}`, type, title: 'widget', bindings: {}, ...minimal[type],
  sidebar: { rows: [{ label: 'first', action: { op: 'item.toggle' } }], hook: { select } },
});

const rejection = (type: WidgetType, select: SidebarSelectField): string =>
  WidgetSchema.safeParse(hooked(type, select)).error!.issues.map((i) => i.message).join(' | ');

describe('a select field belongs to the presenter that can use it', () => {
  it('is the table the schema enforces, not a list of everything', () => {
    expect(Object.keys(PRESENTER_SELECT_FIELDS).sort()).toEqual(['figure', 'prose', 'rows']);
    expect([...PRESENTER_SELECT_FIELDS.rows].sort()).toEqual(['filter', 'format', 'selected', 'sort']);
    expect([...PRESENTER_SELECT_FIELDS.prose].sort()).toEqual(['format', 'page']);
    expect([...PRESENTER_SELECT_FIELDS.figure].sort()).toEqual(['format', 'timezone']);
    // Every field the hook can name is owned by at least one presenter.
    for (const field of SIDEBAR_SELECT_FIELDS) {
      expect(Object.values(PRESENTER_SELECT_FIELDS).some((fields) => fields.includes(field))).toBe(true);
    }
  });

  const cases = TYPES.flatMap((type) => SIDEBAR_SELECT_FIELDS.map((select) => ({ type, select })));

  it.each(cases)('$type + $select: parses when it owns the field, refuses it with a message when it does not', ({ type, select }) => {
    const owns = OWNER[select].includes(type);
    const parsed = WidgetSchema.safeParse(hooked(type, select));
    if (owns) {
      expect(parsed.success).toBe(true);
      expect(parsed.data?.sidebar?.hook).toEqual({ select });
      return;
    }
    expect(parsed.success).toBe(false);
    const presenter = presenterOf(type);
    const allowed = PRESENTER_SELECT_FIELDS[presenter];
    expect(rejection(type, select)).toContain(
      `sidebar select "${select}" on a ${type} widget: its ${presenter} presenter selects ${allowed.join(', ')}`,
    );
  });
});

describe('a selected page moves the prose', () => {
  const reader = () => widget({
    id: 'r', type: 'reader', title: 'invoice', pages: ['one', 'two', 'three'],
    sidebar: { rows: [{ label: 'two', action: { op: 'page.next' } }, { label: 'three', action: { op: 'page.next' } }], hook: { select: 'page' } },
  });

  it('points the page at the row’s place in the panel', () => {
    const w = reader();
    const intent = sidebarIntent(w, 1);
    expect(intent).toEqual({ select: 'page', value: 1 });
    const moved = withSidebarSelect(w, 'page', 1);
    expect(moved.page).toBe(1);
    expect(renderPage(moved, now).textObject.find((t) => t.containerName === 'body')!.content).toBe('two');
  });
});

describe('a selected row field moves the rows', () => {
  const scored = (extra: Record<string, unknown> = {}) => widget({
    id: 'l', type: 'list', title: 'scores', selected: 0,
    items: [
      { id: 'a', label: 'ada', value: 9 },
      { id: 'b', label: 'ben', value: 4 },
      { id: 'c', label: 'cleo', value: 7 },
    ],
    sidebar: { rows: [{ label: 'by value', action: { op: 'item.add', delta: 1 } }], hook: { select: 'sort' } },
    ...extra,
  });

  it('moves the border with `selected`, and the body draws the same page as the selection it means', () => {
    const w = widget({
      id: 'c', type: 'checklist', title: 'groceries', selected: 0,
      items: [{ id: 'a', label: 'eggs' }, { id: 'b', label: 'milk' }, { id: 'c', label: 'basil' }],
      sidebar: { rows: [{ label: 'milk', action: { op: 'selection.move', delta: 1 } }], hook: { select: 'selected' } },
    });
    expect(sidebarIntent(w, 0)).toEqual({ select: 'selected', value: 0 });
    const moved = withSidebarSelect(w, 'selected', 1);
    expect(moved.selected).toBe(1);
    // The border is state, so the drawing that follows from it is the widget's own selection.
    expect(renderPage(moved, now)).toEqual(renderPage({ ...w, selected: 1 }, now));
  });

  it('keeps the rows whose value `filter` names, and draws nothing but them', () => {
    const w = widget({
      id: 'f', type: 'list', title: 'inbox',
      items: [
        { id: 'a', label: 'priya', value: 'work' },
        { id: 'b', label: 'sam', value: 'family' },
        { id: 'c', label: 'stripe', value: 'work' },
      ],
      sidebar: {
        rows: [{ label: 'all', action: { op: 'item.open' } }, { label: 'work', action: { op: 'item.open' }, value: 'work' }],
        hook: { select: 'filter' },
      },
    });
    // A row that names no value is the "all" row: it clears the filter rather than naming one.
    expect(sidebarIntent(w, rowOf(w, 'all'))).toEqual({ select: 'filter', value: null });
    expect(sidebarIntent(w, rowOf(w, 'work'))).toEqual({ select: 'filter', value: 'work' });

    const work = withSidebarSelect(w, 'filter', 'work');
    expect(work.filter).toBe('work');
    expect(labelsIn(work)).toEqual(['priya', 'stripe']);

    // The all row clears it, and the list is the whole list again.
    const all = withSidebarSelect(work, 'filter', null);
    expect(all.filter).toBeUndefined();
    expect(labelsIn(all)).toEqual(['priya', 'sam', 'stripe']);

    // A filter nothing matches says so in one line instead of drawing a blank panel.
    const none = withSidebarSelect(w, 'filter', 'later');
    expect(renderPage(none, now).textObject.find((t) => t.containerName === 'body')!.content).toBe('nothing here');
  });

  it('orders the rows by `sort`, and leaves the authored order for a word it does not know', () => {
    const w = scored();
    expect(labelsIn(w)).toEqual(['ada', 'ben', 'cleo']);
    const byName = withSidebarSelect(w, 'sort', 'name');
    expect(byName.sort).toBe('name');
    const unordered = widget({
      id: 'u', type: 'list', title: 'scores',
      items: [{ id: 'a', label: 'cleo', value: 7 }, { id: 'b', label: 'ada', value: 9 }, { id: 'c', label: 'ben', value: 4 }],
    });
    expect(labelsIn(unordered)).toEqual(['cleo', 'ada', 'ben']);
    expect(labelsIn(withSidebarSelect(unordered, 'sort', 'name'))).toEqual(['ada', 'ben', 'cleo']);
    const byValue = withSidebarSelect(unordered, 'sort', 'value');
    expect(labelsIn(byValue)).toEqual(['ben', 'cleo', 'ada']); // 4, 7, 9
    // An order this presenter cannot compute is not invented: the rows stay as the author gave them.
    expect(labelsIn(withSidebarSelect(unordered, 'sort', 'by due'))).toEqual(['cleo', 'ada', 'ben']);
    expect(withSidebarSelect(byValue, 'sort', null).sort).toBeUndefined();
  });

  it('draws the cell in the format `format` names, for the whole list', () => {
    const w = scored();
    const body = (x: Widget) => renderPage(x, now).textObject.find((t) => t.containerName === 'body')!.content;
    expect(body(w)).toContain(' 9');
    const clocked = withSidebarSelect(w, 'format', 'duration');
    expect(clocked.format).toBe('duration');
    expect(body(clocked)).toContain('0:09'); // nine seconds, drawn as the clock it is
  });
});

describe('a selected figure field moves the clock', () => {
  // The figure's own zone, stated: a clock reading is a locale question, so the fixture says UTC
  // rather than inheriting whichever zone the test runner happens to be set to.
  const clock = (extra: Record<string, unknown> = {}) => widget({
    id: 'c', type: 'countdown', title: 'home', timezone: 'UTC',
    countdown: { mode: 'clock' },
    sidebar: {
      rows: [{ label: 'home', action: { op: 'data.refresh' }, value: 'Asia/Tokyo' }],
      hook: { select: 'timezone' },
    },
    ...extra,
  });

  it('reads the zone `timezone` names, and the device’s own clock when it names none', () => {
    const w = clock();
    expect(sidebarIntent(w, 0)).toEqual({ select: 'timezone', value: 'Asia/Tokyo' });
    const tokyo = withSidebarSelect(w, 'timezone', 'Asia/Tokyo');
    expect(tokyo.timezone).toBe('Asia/Tokyo');
    const reading = figureReading(tokyo, now);
    // 12:00 UTC is 21:00 in Tokyo; the device's own clock is whatever this machine is set to.
    expect(reading.whole).toBe('21:00');
    expect(figureReading(w, now).whole).not.toBe(reading.whole);
    // A zone this runtime does not know falls back to the device rather than drawing a wrong hour,
    // so the comparison is against a clock that names no zone — the device's own reading.
    const ambient = clock({ timezone: undefined });
    expect(figureReading(withSidebarSelect(ambient, 'timezone', 'Mars/Olympus'), now).whole)
      .toBe(figureReading(ambient, now).whole);
    // And the all row clears it.
    expect(withSidebarSelect(tokyo, 'timezone', null).timezone).toBeUndefined();
  });

  it('draws 24- or 12-hour with `format`, and the seconds when the name asks for them', () => {
    const w = clock();
    expect(figureReading(w, now).whole).toBe('12:00');
    expect(figureReading(withSidebarSelect(w, 'format', 'clock12'), now).whole).toBe('12:00');
    expect(figureReading(withSidebarSelect(w, 'format', 'clock12s'), now).whole).toBe('12:00:00');
    expect(figureReading(withSidebarSelect(withSidebarSelect(w, 'timezone', 'Asia/Tokyo'), 'format', 'clock12s'), now).whole)
      .toBe('9:00:00');
    // A format the figure does not know draws the clock it always drew.
    expect(figureReading(withSidebarSelect(w, 'format', 'enumLabel'), now).whole).toBe('12:00');
  });
});

describe('a selection is state, so it is reset and it is drawn', () => {
  it('records the fields a widget was created with, so widget.reset puts them back', () => {
    const w = widget({
      id: 'l', type: 'list', title: 'inbox', filter: 'work', sort: 'name',
      items: [{ id: 'a', label: 'priya', value: 'work' }, { id: 'b', label: 'sam', value: 'family' }],
      sidebar: { rows: [{ label: 'work', action: { op: 'item.open' }, value: 'work' }], hook: { select: 'filter' } },
    });
    expect(w.start).toMatchObject({ filter: 'work', sort: 'name' });
    const moved = withSidebarSelect(w, 'filter', 'family');
    expect(moved.filter).toBe('family');
    const reset = applyOp(moved, { op: 'widget.reset' }, now).widget!;
    expect(reset.filter).toBe('work');
    expect(reset.sort).toBe('name');
  });

  it('keeps a peek out of the creation snapshot: it dies with the panel it was opened in', () => {
    const w = widget({
      id: 'p', type: 'list', title: 'inbox', items: [{ id: 'a', label: 'priya' }],
      sidebar: { rows: [{ label: 'read', open: { body: 'hello' } }] },
    });
    expect(w.start).not.toHaveProperty('peek');
    expect(applyOp(w, { op: 'widget.reset' }, now).widget!.peek).toBeUndefined();
  });
});
