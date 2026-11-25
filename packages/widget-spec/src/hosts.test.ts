import { getTextWidth } from '@evenrealities/pretext';
import { describe, expect, it } from 'vitest';
import {
  applyOp, bodyRows, diffPage, IDS, INNER_W, itemOrder, renderPage, rowsHost, stateIndicator, TEXT_HOST_ROWS,
  withDefaults, WidgetSchema, type LensPage, type Widget,
} from './index.js';

/**
 * The two hosts (widget-types.md §4.5), and the frame trace that proves the fix Jonathan
 * found: a click that changes a value updates the panel in place. No page rebuild is
 * issued, so the firmware's border is never returned to row 1, so the list never has to
 * reorder itself to keep the border on the row the wearer is editing.
 *
 * The trace below runs the exact decision the lens paints (render/frames.ts) — the page
 * before, the page after, and what has to happen on glass between them.
 */

const now = Date.parse('2026-11-25T12:00:00Z');
const widget = (spec: Record<string, unknown>): Widget => withDefaults(WidgetSchema.parse({ bindings: {}, ...spec }));

const groceries = (): Widget => widget({
  id: 'g', type: 'checklist', title: 'groceries', selected: 1,
  items: [
    { id: 'a', label: 'eggs', done: true },
    { id: 'b', label: 'milk' },
    { id: 'c', label: 'basil', done: true },
    { id: 'd', label: 'garlic' },
    { id: 'e', label: 'sourdough loaf' },
    { id: 'f', label: 'olive oil' },
    { id: 'g', label: 'tomatoes' },
  ],
});

const gameNight = (): Widget => widget({
  id: 'gn', type: 'list', title: 'game night', selected: 1,
  items: ['priya', 'sam', 'alex', 'jonathan'].map((label, i) => ({
    id: `p${i}`, label, value: [12, 9, 7, 5][i], domain: { kind: 'range' as const, min: 0, max: 99, step: 1 },
  })),
});

const cafes = (): Widget => widget({
  id: 'c', type: 'list', title: 'cafés',
  items: [
    { id: 'a', label: 'Bar Centrale', open: { body: 'Flat white, eight seats, quiet before ten.' } },
    { id: 'b', label: 'Café Lumière', open: { body: 'Roasts on Mondays, terrace in the back.' } },
    { id: 'c', label: 'Maison Bleue', open: { body: 'Pastries until they run out.' } },
  ],
});

const bodyOf = (w: Widget): string => renderPage(w, now).textObject.find((t) => t.containerName === 'body')!.content;
const lines = (w: Widget): string[] => bodyOf(w).split('\n');
/**
 * Row labels, whichever side the cell sits on (§4.3: a marker leads, a value trails).
 * The mark for the border and the cell are stripped; the label is what is left.
 */
const checklistLabels = (w: Widget): string[] => lines(w).map((line) => line.replace(/^[\s›]*[●○]\s+/, ''));
const scoreLabels = (w: Widget): string[] => lines(w).map((line) => line.replace(/^[\s›]+/, '').replace(/\s+\d+$/, ''));
const flat = (text: string): string => text.replace(/\s+/g, ' ').trim();

describe('the host is chosen by what a click does', () => {
  it('draws value rows as text and navigation rows as a firmware list', () => {
    expect(rowsHost(groceries())).toBe('text'); // a click ticks
    expect(rowsHost(gameNight())).toBe('text'); // a click adds a point
    expect(rowsHost(cafes())).toBe('list'); // a click opens a view
    expect(renderPage(groceries(), now).listObject).toBeUndefined();
    expect(renderPage(cafes(), now).listObject).toHaveLength(1);
  });

  it('gives a widget with both kinds of row the text host, because the value change must not move the list', () => {
    const both = widget({
      id: 'b', type: 'list', title: 'inbox', selected: 0,
      items: [
        { id: 'a', label: 'priya', value: 1, domain: { kind: 'range' as const, min: 0, max: 9, step: 1 }, open: { body: 'the thread' } },
        { id: 'b', label: 'sam', open: { body: 'another thread' } },
      ],
    });
    expect(rowsHost(both)).toBe('text');
    expect(renderPage(both, now).listObject).toBeUndefined();
  });

  it('holds whole 27 px lines, and no more of them than the spec allows', () => {
    expect(lines(groceries())).toHaveLength(TEXT_HOST_ROWS);
    for (const line of lines(groceries())) expect(getTextWidth(line)).toBeLessThanOrEqual(INNER_W);
    // The body band holds 216 px: seven whole lines, which is what §4.5 asks for.
    expect(TEXT_HOST_ROWS * 27).toBeLessThanOrEqual(bodyRows() * 27 + 27);
  });
});

describe('density: seven lines where a firmware list holds five', () => {
  const nine = (): Widget => widget({
    id: 'n', type: 'checklist', title: 'groceries', selected: 0,
    items: ['eggs', 'milk', 'basil', 'garlic', 'sourdough loaf', 'olive oil', 'tomatoes', 'lemons', 'coffee']
      .map((label, i) => ({ id: `l${i}`, label, done: i < 2 })),
  });

  it('draws seven whole rows and says there is more below', () => {
    expect(lines(nine())).toHaveLength(7);
    expect(stateIndicator(nine(), now)).toBe('2/9');
    expect(renderPage(nine(), now).textObject.find((t) => t.containerName === 'hint')!.content).toContain('▼');
  });

  it('scrolls the window with the border instead of clipping an eighth row', () => {
    const eight = applyOp(nine(), { op: 'selection.move', delta: 7 }).widget!;
    const ninth = applyOp(nine(), { op: 'selection.move', delta: 8 }).widget!;
    // Seven rows every time, whole ones, with the border on the row the wearer moved to.
    expect(lines(eight)).toHaveLength(7);
    expect(checklistLabels(eight)[6]).toBe('lemons');
    expect(lines(eight)[6]!.startsWith('›')).toBe(true);
    expect(checklistLabels(eight)[0]).toBe('milk'); // the window slid, nothing was cut off
    const hintEight = renderPage(eight, now).textObject.find((t) => t.containerName === 'hint')!.content;
    expect(hintEight).toContain('▲');
    expect(hintEight).toContain('▼');
    expect(checklistLabels(ninth)[6]).toBe('coffee');
    expect(renderPage(ninth, now).textObject.find((t) => t.containerName === 'hint')!.content).not.toContain('▼');
  });

  it('says the same thing a firmware list does: five rows, and the gutter for the rest', () => {
    // The comparison §4.5 draws: seven 27 px lines against five 40 px rows.
    expect(TEXT_HOST_ROWS).toBe(7);
    const list = widget({ id: 'l', type: 'list', title: 'inbox', items: Array.from({ length: 9 }, (_, i) => ({ id: `r${i}`, label: `row ${i + 1}`, open: { body: 'x' } })) });
    expect(renderPage(list, now).listObject![0]!.itemContainer.itemCount).toBe(9);
  });
});

describe('a click changes one row in place, and nothing moves', () => {
  it('leaves the order exactly as it was, before and after a tick', () => {
    const before = groceries();
    const after = applyOp(before, { op: 'value.next' }).widget!;
    // This is the test that fails against the old behaviour: main rotated the ticked row
    // into the done block, so the order changed under the wearer (itemOrder was [1,3,0,2]).
    expect(itemOrder(before)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(itemOrder(after)).toEqual(itemOrder(before));
    expect(checklistLabels(after)).toEqual(['eggs', 'milk', 'basil', 'garlic', 'sourdough loaf', 'olive oil', 'tomatoes']);
  });

  it('keeps the border on the row the wearer was on, and changes only the row they clicked', () => {
    const before = groceries();
    const after = applyOp(before, { op: 'value.next' }).widget!;
    expect(after.selected).toBe(before.selected);
    const mark = (w: Widget) => lines(w).findIndex((line) => line.startsWith('›'));
    expect(mark(after!)).toBe(mark(before));
    const changed = lines(after!).map((line, i) => (flat(line) === flat(lines(before)[i]!) ? null : i)).filter((i) => i !== null);
    // The ticked row, and nothing else: the check that leads it.
    expect(changed).toEqual([1]);
    expect(flat(lines(after!)[1]!)).toBe('› ● milk');
    expect(stateIndicator(after!, now)).toBe('3/7');
  });

  it('does the same for a score, on a board that used to reorder itself', () => {
    const before = gameNight();
    const after = applyOp(before, { op: 'value.next' }).widget!;
    expect(scoreLabels(after!)).toEqual(['priya', 'sam', 'alex', 'jonathan']);
    // A score is a value compared across rows, so it sits right-aligned at the row's end.
    expect(flat(lines(after!)[1]!).replace(/ +10$/, ' 10')).toBe('› sam 10');
    expect(flat(lines(after!)[0]!).replace(/ +12$/, ' 12')).toBe('priya 12');
    expect(after!.selected).toBe(1);
  });
});

describe('the frame trace: no rebuild is issued for a value change', () => {
  /** One frame of the trace: what the page was, what it became, and what glass needs. */
  type Step = { op: string; rebuild: boolean; reason: string; upgraded: string[]; order: number[]; selected: number };

  const trace = (start: Widget, ops: Parameters<typeof applyOp>[1][]): Step[] => {
    let w = start;
    let page: LensPage = renderPage(w, now);
    const steps: Step[] = [];
    for (const op of ops) {
      const next = applyOp(w, op).widget!;
      const drawn = renderPage(next, now);
      const plan = diffPage(page, drawn);
      steps.push({
        op: op.op, rebuild: plan.rebuild, reason: plan.reason,
        upgraded: plan.text.map((t) => t.containerName), order: drawn.itemOrder, selected: next.selected ?? 0,
      });
      w = next;
      page = drawn;
    }
    return steps;
  };

  it('ticks a checklist in place: two text upgrades, no rebuild, same order, same border', () => {
    const steps = trace(groceries(), [
      { op: 'value.next' }, { op: 'value.prev' }, { op: 'selection.move', delta: 1 }, { op: 'value.next' },
    ]);
    // Print the trace: this is the evidence the PR carries, readable without the simulator.
    for (const step of steps) {
      // eslint-disable-next-line no-console
      console.log(`${step.op}: rebuild=${step.rebuild}${step.reason ? ` (${step.reason})` : ''} `
        + `upgrade=[${step.upgraded.join(',')}] order=[${step.order.join(',')}] selected=${step.selected}`);
    }
    for (const step of steps) {
      expect(step.rebuild).toBe(false);
      expect(step.reason).toBe('');
      expect(step.order).toEqual([0, 1, 2, 3, 4, 5, 6]);
    }
    // A value change carries the cell and the count. It also carries the hint, because the
    // verb follows the value ("tap check" becomes "tap uncheck"); the lens leaves the band
    // to its state channel and pushes only the title and the body.
    expect(steps[0]!.upgraded).toEqual(['title', 'body', 'hint']);
    expect(steps[2]!.upgraded).toContain('body');
    // The border never moved while the value changed.
    expect(steps[0]!.selected).toBe(1);
    expect(steps[1]!.selected).toBe(1);
  });

  it('upgrades the same containers for every value row, whatever its domain', () => {
    const steps = trace(gameNight(), [{ op: 'value.next' }, { op: 'value.set', value: 42 }]);
    for (const step of steps) {
      expect(step.rebuild).toBe(false);
      expect(step.upgraded).toContain('body');
      expect(step.order).toEqual([0, 1, 2, 3]);
    }
    // The second step moves the lead to sam, so the title's indicator changes with it.
    expect(steps[1]!.upgraded).toContain('title');
  });

  it('rebuilds only when the page’s containers change: a child view, then back', () => {
    const steps = trace(cafes(), [{ op: 'view.open' }, { op: 'view.close' }]);
    // A list has to be rebuilt to become prose — and prose back into a list — so both
    // directions of a drill-in rebuild, which is why the selection is re-anchored by id.
    expect(steps[0]!.rebuild).toBe(true);
    expect(steps[1]!.rebuild).toBe(true);
    // One container becomes three: a list body plus the two bands against three bands.
    expect(steps[0]!.reason).toBe('text containers');
  });

  it('never rebuilds for a data-state change, which is a text upgrade in the title slot', () => {
    const ready = groceries();
    const stale: Widget = { ...ready, dataState: { state: 'stale', asOf: new Date(now - 120_000).toISOString() } };
    const plan = diffPage(renderPage(ready, now), renderPage(stale, now));
    expect(plan.rebuild).toBe(false);
    // The title says `stale · 2m` and the body is drawn in secondary ink: both are upgrades.
    expect(plan.text.map((t) => t.containerID)).toEqual([IDS.title, IDS.body]);
  });
});
