import { describe, expect, it } from 'vitest';
import { applyOp, itemRow, renderPage, stateIndicator, withDefaults, WidgetSchema, type Widget } from '@lod/widget-spec';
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
    // Swipe to Player 3, press: the widget comes back from the backend, and the lens keeps
    // item 2 as its selection. The rows are a text host, so that selection is the border.
    const scored = applyOp(scorer(2), { op: 'item.add', delta: 1 }).widget!;
    const { page, row } = pageFor(scorer(), scored, 2);
    expect(page.selected).toBe(2);
    expect(row).toBe(BORDER_ROW);
    const rows = renderPage(page).textObject.find((t) => t.containerName === 'body')!.content.split('\n');
    expect(rows[2]!.replace(/\s+/g, ' ').trim()).toBe('› Player 3 1');
    // And the order is the order it was given: nothing reorders around the border.
    expect(renderPage(page).itemOrder).toEqual([0, 1, 2, 3]);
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
  it('takes the point back off the player the border is on', () => {
    // Sweep: swipe to Player 2, tap (+1), double tap (−1). The text host keeps its own
    // border, so the row the wearer is on is the widget's selection at every step.
    let w = scorer(1);
    w = applyOp(w, { op: 'item.add', delta: 1 }).widget!;
    expect(w.items?.map((it) => it.value)).toEqual([0, 1, 0, 0]);
    const page = pageFor(scorer(), w, 1).page;
    expect(page.selected).toBe(1);
    const back = applyOp(page, { op: 'item.add', delta: -1 }).widget!;
    expect(back.items?.map((it) => it.value)).toEqual([0, 0, 0, 0]);
  });

  it('undoes the ring rather than the row it was scrolled to', () => {
    const scored = applyOp(scorer(2), { op: 'item.add', delta: 1 }).widget!;
    const undone = applyOp(scored, { op: 'counter.undo' }).widget!;
    expect(undone.items?.map((it) => it.value)).toEqual([0, 0, 0, 0]);
  });
});

describe('a rebuilt deck comes back where the border does (§4.7b)', () => {
  /** Six cards, each pressing open into the panel: the deck LENS-4 drove. */
  const deck = (selected = 0): Widget => widget({
    id: 'dk',
    type: 'list',
    title: 'maths',
    selected,
    items: ['one', 'two two', 'three three', 'four four four', 'fivefivefive', 'sixsixsixsix']
      .map((label, i) => ({ id: `c${i}`, label, open: { title: `card ${i + 1}`, body: 'answer.', target: 'sidebar' } })),
  });

  it('carries the row the border is actually on, not the row the wearer left', () => {
    const { page, row } = pageFor(deck(), deck(), 2);
    // The firmware's border is back on row 1, so the page's selection is the first card.
    expect(row).toBe(BORDER_ROW);
    expect(page.selected).toBe(0);
    // The invariant the ruling asks for: after a rebuild the band counts the border's row.
    expect(itemRow(page, page.selected ?? 0)).toBe(BORDER_ROW);
    expect(stateIndicator(page)).toBe('1/6');
    // And nothing reordered around it: the rows are the rows the author gave.
    expect(renderPage(page).itemOrder).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('keeps the wearer’s row on a text host, where we paint the border ourselves', () => {
    const scored = pageFor(scorer(), applyOp(scorer(2), { op: 'item.add', delta: 1 }).widget!, 2).page;
    expect(scored.selected).toBe(2);
    // The text host's own border row is the third one, so the page and the band agree there too.
    expect(itemRow(scored, scored.selected ?? 0)).toBe(2);
  });
});
