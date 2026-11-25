import { describe, expect, it } from 'vitest';
import {
  applyOp, bindingsFor, childPage, createWidget, itemOrder, itemValue, renderPage, selectionRows, WidgetSchema,
  withDefaults, withSelection, type Widget,
} from './index.js';

/**
 * The transition set (widget-types.md §4.2), and the two names the lens and the backend
 * already speak as aliases of it. One op serves every domain: the same `value.next` moves
 * a bool, a range and an enum.
 */

const widget = (spec: Record<string, unknown>): Widget => withDefaults(WidgetSchema.parse({ bindings: {}, ...spec }));

const groceries = () => widget({
  id: 'g', type: 'checklist', title: 'groceries', selected: 1,
  items: [{ id: 'a', label: 'eggs', done: true }, { id: 'b', label: 'milk' }, { id: 'c', label: 'basil' }],
});

const rating = () => widget({
  id: 'r', type: 'list', title: 'rating', selected: 0,
  items: [{ id: 'a', label: 'pasta', value: 2, domain: { kind: 'range', min: 0, max: 5, step: 1 }, format: 'pips' }],
});

const presence = () => widget({
  id: 'p', type: 'list', title: 'presence', selected: 0,
  items: [{
    id: 'a', label: 'priya', value: 'free',
    domain: { kind: 'enum', options: [{ id: 'free', label: 'available' }, { id: 'busy', label: 'busy' }, { id: 'away', label: 'away' }] },
  }],
});

const inbox = () => widget({
  id: 'i', type: 'list', title: 'inbox', selected: 0,
  items: [
    { id: 'a', label: 'Priya: invoice', open: { body: 'the invoice body' } },
    { id: 'b', label: 'Sam: standup', open: { pages: ['page one', 'page two'] } },
  ],
});

const apply = (w: Widget, action: Parameters<typeof applyOp>[1]) => applyOp(w, action).widget!;

describe('value.next / value.prev move one value inside its domain', () => {
  it('toggles a bool, and toggles it back', () => {
    const ticked = apply(groceries(), { op: 'value.next' });
    expect(ticked.items![1]!.value).toBe(true);
    expect(ticked.items![1]!.done).toBe(true); // the legacy spelling stays in step
    expect(itemValue(ticked.items![0]!)).toBe(true); // untouched row
    expect(apply(ticked, { op: 'value.prev' }).items![1]!.value).toBe(false);
  });

  it('steps a range by its step and stops at its ends', () => {
    const up = apply(rating(), { op: 'value.next' });
    expect(up.items![0]!.value).toBe(3);
    expect(apply(rating(), { op: 'value.prev' }).items![0]!.value).toBe(1);
    const floored = apply({ ...rating(), items: [{ ...rating().items![0]!, value: 0 }] }, { op: 'value.prev' });
    expect(floored.items![0]!.value).toBe(0);
  });

  it('advances an enum through its options', () => {
    expect(apply(presence(), { op: 'value.next' }).items![0]!.value).toBe('busy');
    expect(apply(presence(), { op: 'value.prev' }).items![0]!.value).toBe('free'); // clamped at the start
  });

  it('targets the row it names, else the bordered row', () => {
    const byId = apply(groceries(), { op: 'value.next', itemId: 'c' });
    expect(byId.items!.map(itemValue)).toEqual([true, undefined, true]);
    const border = apply({ ...groceries(), selected: 0 }, { op: 'value.next' });
    expect(border.items![0]!.value).toBe(false); // eggs was done, so the click unchecks it
  });

  it('pushes the child view on a row whose value it has none of', () => {
    const opened = apply(inbox(), { op: 'value.next' });
    expect(opened.child).toEqual({ itemId: 'a', page: 0 });
  });
});

describe('value.set writes what a plugin knows', () => {
  it('coerces into the domain and refuses what it cannot hold', () => {
    expect(apply(rating(), { op: 'value.set', value: 12 }).items![0]!.value).toBe(5);
    expect(apply(presence(), { op: 'value.set', value: 'away' }).items![0]!.value).toBe('away');
    expect(apply(presence(), { op: 'value.set', value: 'thursday' }).items![0]!.value).toBe('free');
  });
});

describe('the old names are aliases of the same transitions', () => {
  it('item.toggle is one step on the bordered row', () => {
    const viaAlias = apply(groceries(), { op: 'item.toggle' });
    const viaOp = apply(groceries(), { op: 'value.next' });
    expect(viaAlias).toEqual(viaOp);
  });

  it('item.add is `delta` steps of it, and leaves the undo ring it always did', () => {
    const plusTwo = apply(rating(), { op: 'item.add', delta: 2 });
    expect(plusTwo.items![0]!.value).toBe(4);
    expect(plusTwo.undo).toEqual([{ itemId: 'a', delta: 2 }]);
    expect(apply(plusTwo, { op: 'counter.undo' }).items![0]!.value).toBe(2);
    expect(apply(rating(), { op: 'item.add', delta: -1 }).items![0]!.value).toBe(1);
  });
});

describe('view.open / view.close are the child stack', () => {
  it('pushes the row’s child with its own page, and pops back to the same selection', () => {
    const opened = apply({ ...inbox(), selected: 1 }, { op: 'view.open' });
    expect(opened.child).toEqual({ itemId: 'b', page: 0 });
    // Opening never touches the border, which is why closing restores it exactly.
    expect(opened.selected).toBe(1);
    const closed = apply(opened, { op: 'view.close' });
    expect(closed.child).toBeUndefined();
    expect(closed.selected).toBe(1);
    expect(closed.items).toEqual(inbox().items);
  });

  it('turns the child’s pages, not the widget’s', () => {
    const opened = apply({ ...inbox(), selected: 1 }, { op: 'view.open' });
    const page2 = apply(opened, { op: 'page.next' });
    expect(childPage(page2)).toBe(1);
    expect(page2.page).toBeUndefined(); // a widget's own page is kept for the return
    expect(childPage(apply(page2, { op: 'page.next' }))).toBe(1); // held at the last page
  });

  it('replaces a child that is already open rather than stacking a second one', () => {
    const opened = apply(inbox(), { op: 'view.open' });
    const other = apply({ ...opened, selected: 1 }, { op: 'view.open' });
    expect(other.child?.itemId).toBe('b');
  });

  it('answers the child’s gestures, not the widget’s, and pops on the double click', () => {
    const opened = apply(inbox(), { op: 'view.open' });
    expect(bindingsFor(opened).press).toEqual({ op: 'page.next' });
    expect(bindingsFor(opened).doublePress).toEqual({ op: 'view.close' });
    // A widget with no child answers its own bindings.
    expect(bindingsFor(inbox()).press).toEqual({ op: 'view.open' });
  });

  it('is put back by Reset, because it is state like any other', () => {
    const opened = apply(createWidget(inbox()), { op: 'view.open' });
    expect(opened.start?.child).toBeUndefined();
    expect(apply(opened, { op: 'widget.reset' }).child).toBeUndefined();
  });
});

describe('selection.move moves the border, and only inside the rows', () => {
  it('clamps at both ends', () => {
    expect(apply(groceries(), { op: 'selection.move', delta: 1 }).selected).toBe(2);
    expect(apply(groceries(), { op: 'selection.move', delta: -1 }).selected).toBe(0);
    expect(apply(groceries(), { op: 'selection.move', delta: 0 }).selected).toBe(1);
  });

  it('is resolved through the order a scoreboard is drawn in', () => {
    const board = widget({
      id: 's', type: 'counter', title: 'game night',
      counters: [{ id: 'c0', label: 'us', value: 3 }, { id: 'c1', label: 'sam', value: 7 }, { id: 'c2', label: 'alex', value: 1 }],
      selected: 1,
    });
    // The board draws sam first (the selected player), then alex, then us, so a step
    // forward from sam is alex.
    expect(itemOrder(board)).toEqual([1, 2, 0]);
    expect(applyOp(board, { op: 'selection.move', delta: 1 }).widget!.selected).toBe(2);
    expect(withSelection(board, 2).selected).toBe(0); // a display row, resolved through the order
    expect(selectionRows(board)).toBe(3);
  });
});

describe('data.refresh changes nothing by itself', () => {
  it('leaves the widget exactly as it was', () => {
    const before = groceries();
    expect(apply(before, { op: 'data.refresh' })).toEqual(before);
  });
});

describe('every transition parses on the wire', () => {
  it('accepts the closed set through the schema', () => {
    const actions = [
      { op: 'value.next' }, { op: 'value.prev', itemId: 'a' }, { op: 'value.set', value: 3 },
      { op: 'view.open' }, { op: 'view.close' }, { op: 'selection.move', delta: -1 }, { op: 'data.refresh' },
    ];
    for (const action of actions) {
      expect(applyOp(groceries(), action as Parameters<typeof applyOp>[1]).widget).toBeTruthy();
    }
    expect(() => withDefaults(WidgetSchema.parse({ id: 'x', type: 'checklist', title: 't', bindings: {}, items: [{ id: 'a', label: 'l' }] }))).not.toThrow();
  });

  it('draws a page for a child without a special screen', () => {
    const page = renderPage(apply(inbox(), { op: 'view.open' }));
    expect(page.containerTotalNum).toBe(3);
    expect(page.listObject).toBeUndefined();
  });
});
