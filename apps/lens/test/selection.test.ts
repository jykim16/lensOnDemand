import { describe, expect, it } from 'vitest';
import { applyOp, renderPage, rowToItem, withDefaults, WidgetSchema, type Widget } from '@lod/widget-spec';
import { BORDER_ROW, pageFor } from '../src/selection.js';

const widget = (spec: Record<string, unknown>): Widget => withDefaults(WidgetSchema.parse({ bindings: {}, ...spec }));

/** The four-player scorer LENS-4 drove: a list whose items carry a value, tap +1, double tap −1. */
const scorer = (selected = 0): Widget => widget({
  id: 'g1',
  type: 'list',
  title: 'game scorer',
  selected,
  items: ['Player 1', 'Player 2', 'Player 3', 'Player 4'].map((label, i) => ({ id: `p${i}`, label, value: 0 })),
});

describe('the wearer keeps their row', () => {
  it('carries the selected item into a rebuilt page of the same widget', () => {
    // Swipe to Player 3 (row 2, item 2), press: the widget comes back from the backend
    // rebuilt, and the lens keeps item 2 as its selection.
    const scored = applyOp(scorer(2), { op: 'item.add', delta: 1 }).widget!;
    const { page, row } = pageFor(scorer(), scored, 2);
    expect(page.selected).toBe(2);
    expect(row).toBe(BORDER_ROW);
    // Row 1 on glass is the player the wearer was on, so the border and the tap agree.
    expect(rowToItem(page, row)).toBe(2);
    expect(renderPage(page).listObject![0]!.itemContainer.itemName[0]).toMatch(/^Player 3 +1$/);
  });

  it('starts a different widget on its first row', () => {
    const next = widget({ id: 'g2', type: 'list', title: 'game scorer', items: [{ id: 'a', label: 'Player 1' }] });
    expect(pageFor(scorer(), next, 2).page.selected).toBe(0);
  });

  it('clamps a selection the rebuilt widget no longer has a row for', () => {
    const shorter = widget({ id: 'g1', type: 'list', title: 'game scorer', items: [{ id: 'p0', label: 'Player 1' }] });
    expect(pageFor(scorer(), shorter, 3).page.selected).toBe(0);
  });
});

describe('undo reverses the same row', () => {
  it('takes the point back off the player the border came back on', () => {
    // Sweep: swipe to Player 2, tap (+1), double tap (−1). Every step reads the row
    // the border is on, the way main.ts does after each rebuild.
    let w = scorer(1);
    w = applyOp(w, { op: 'item.add', delta: 1 }).widget!;
    expect(w.items?.map((it) => it.value)).toEqual([0, 1, 0, 0]);
    const border = rowToItem(w, BORDER_ROW);
    expect(border).toBe(1);
    const back = applyOp(pageFor(scorer(), w, border).page, { op: 'item.add', delta: -1 }).widget!;
    expect(back.items?.map((it) => it.value)).toEqual([0, 0, 0, 0]);
  });

  it('undoes the ring rather than the row it was scrolled to', () => {
    const scored = applyOp(scorer(2), { op: 'item.add', delta: 1 }).widget!;
    const undone = applyOp(scored, { op: 'counter.undo' }).widget!;
    expect(undone.items?.map((it) => it.value)).toEqual([0, 0, 0, 0]);
  });
});
