import { getTextWidth } from '@evenrealities/pretext';
import { describe, expect, it } from 'vitest';
import {
  applyOp, bindingsFor, CHILD_BINDINGS, childHint, childPages, diffPage, GLYPHS, glyphFor, hintText, INNER_W,
  itemOrder, renderPage, stateIndicator, withDefaults, WidgetSchema, type Widget,
} from './index.js';

/**
 * Prose as a child view (widget-types.md §4.4): a row with `open` pushes a page of text,
 * the double click pops it, and the list comes back exactly as it was. The way back is
 * the gesture and the band says `2× back`; no back arrow is drawn anywhere.
 */

const now = Date.parse('2026-11-25T12:00:00Z');
const widget = (spec: Record<string, unknown>): Widget => withDefaults(WidgetSchema.parse({ bindings: {}, ...spec }));

const long = 'The invoice covers the Q4 retainer and the January scoping work. Finance has it now. '
  + 'Two things from you before the third: the signed SOW, and a note on the migration window. '
  + 'Marcus is copied on the scheduling question and can answer if you are away for the rest of the month.';

const triage = (): Widget => widget({
  id: 't', type: 'list', title: 'inbox', selected: 1,
  items: [
    { id: 'a', label: 'Priya: invoice', open: { body: 'one short page' } },
    { id: 'b', label: 'Sam: standup', open: { pages: [long, 'a second page, shorter.'] } },
    { id: 'c', label: 'Ada: receipts', open: { body: 'three' } },
  ],
});

const page = (w: Widget) => renderPage(w, now);
const body = (w: Widget) => page(w).textObject.find((t) => t.containerName === 'body')!.content;
const title = (w: Widget) => page(w).textObject.find((t) => t.containerName === 'title')!.content;
const hint = (w: Widget) => page(w).textObject.find((t) => t.containerName === 'hint')!.content.replace(/\s+/g, ' ').trim();

describe('a row with open pushes prose', () => {
  it('draws the child in the body, with its own page count and the way back', () => {
    const opened = applyOp(triage(), { op: 'view.open' }).widget!;
    // The bordered row is the one that opens: row 2 of the list, not row 1.
    expect(opened.child).toEqual({ itemId: 'b', page: 0 });
    const simple = applyOp({ ...triage(), selected: 0 }, { op: 'view.open' }).widget!;
    expect(simple.child).toEqual({ itemId: 'a', page: 0 });
    expect(page(simple).listObject).toBeUndefined();
    expect(body(simple)).toBe('one short page');
    expect(stateIndicator(simple, now)).toBe('1/1');
    expect(hint(simple)).toBe('2× back');
  });

  it('says `tap next` while the child has another page, and `2× back` after it', () => {
    const opened = applyOp(triage(), { op: 'view.open', itemId: 'b' }).widget!;
    expect(childPages(opened).length).toBeGreaterThan(1);
    expect(hint(opened)).toBe('tap next · 2× back ▼');
    expect(getTextWidth(hint(opened))).toBeLessThanOrEqual(INNER_W);
  });

  it('never draws a back arrow: the way out is the gesture, and the band names it', () => {
    const opened = applyOp(triage(), { op: 'view.open' }).widget!;
    for (const text of [body(opened), title(opened), hint(opened)]) {
      expect(text).not.toContain('↑'); // the swipe glyph as an arrow pointing back
      expect(text).not.toContain('←');
      expect(text).not.toContain('‹');
    }
    // `↑` is the swipe glyph and `back` is the verb's word, but they never appear together:
    // the only `back` a child's screens carry is the double click's.
    const simple = applyOp({ ...triage(), selected: 0 }, { op: 'view.open' }).widget!;
    expect(childHint(simple)).toBe(`${glyphFor('doublePress')} back`);
  });

  it('answers its own gestures through the shared bindings, and pops on the double click', () => {
    const opened = applyOp(triage(), { op: 'view.open', itemId: 'b' }).widget!;
    // A press turns the page; the double click is the pop (bindingsFor, transitions.test).
    const turned = applyOp(opened, { op: 'page.next' }).widget!;
    expect(stateIndicator(turned, now)).toBe('2/2');
    expect(page(turned).textObject.find((t) => t.containerName === 'body')!.content).toContain('second page');
    expect(hint(turned)).toBe('2× back ▲');
    const popped = applyOp(turned, { op: 'view.close' }).widget!;
    expect(popped.child).toBeUndefined();
    // The list's own indicator is back, and it is nothing: the list draws its border itself.
    expect(stateIndicator(popped, now)).toBe('');
  });
});

describe('closing restores the list exactly', () => {
  it('brings back the same rows, the same order, and the border where it was', () => {
    const before = triage();
    const opened = applyOp(before, { op: 'view.open' }).widget!;
    const moved = applyOp(opened, { op: 'page.next' }).widget!;
    const closed = applyOp(moved, { op: 'view.close' }).widget!;
    expect(page(closed).listObject?.[0]?.itemContainer.itemName)
      .toEqual(page(before).listObject?.[0]?.itemContainer.itemName);
    expect(itemOrder(closed)).toEqual(itemOrder(before));
    expect(closed.selected).toBe(before.selected);
    expect(closed.page).toBe(before.page);
  });

  it('rebuilds the list on the way back, so the plan says so rather than upgrading silently', () => {
    const before = page(triage());
    const opened = page(applyOp(triage(), { op: 'view.open' }).widget!);
    const closed = page(applyOp(applyOp(triage(), { op: 'view.open' }).widget!, { op: 'view.close' }).widget!);
    expect(diffPage(before, opened).rebuild).toBe(true);
    expect(diffPage(opened, closed).rebuild).toBe(true);
    // The list that comes back is the same drawing it was, which is what makes the border's
    // return to row 1 harmless: the page is re-anchored on the same row by id.
    expect(diffPage(before, closed).text).toEqual([]);
  });

  it('opens from the border and needs no fifth gesture to get out', () => {
    const opened = applyOp({ ...triage(), selected: 2 }, { op: 'view.open' }).widget!;
    expect(opened.child?.itemId).toBe('c');
    expect(opened.selected).toBe(2);
    // Up and down page the child; the press turns the page; the double click pops it.
    expect(bindingsFor(opened)).toEqual(CHILD_BINDINGS);
    expect(glyphFor('doublePress')).toBe(GLYPHS.doublePress.glyph);
    expect(hintText(opened, {}, now)).toBe('2× back');
  });
});
