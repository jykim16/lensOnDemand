import { getTextWidth, measureTextWrap } from '@evenrealities/pretext';
import { describe, expect, it } from 'vitest';
import {
  LIST_ROW_PX, innerWidth, listComponent, readerComponent, textComponent, view, watchComponent, WidgetSchema, withDefaults,
  type Component, type Region, type Widget,
} from '../index.js';

/**
 * The component contract (widget-types.md §1, §5): a component is handed a region and
 * draws inside it. Nothing here mentions the canvas — the point of the region model is
 * that a component cannot tell whether it is in today's body band or in a corner.
 */

const now = Date.parse('2026-11-25T12:00:00Z');
const widget = (spec: Record<string, unknown>) => withDefaults(WidgetSchema.parse({ bindings: {}, ...spec }));

/**
 * A region half today's body in both directions, with an id that is not the body's:
 * a component that read a canvas constant would draw outside it.
 */
const HALF: Region = { x: 40, y: 60, width: 288, height: 108, containerID: 77, containerName: 'split' };

const readerBody =
  'Priya Raman wrote about the invoice and the Q4 retainer. Finance has it now and the retainer ' +
  'renewal is queued for the December cycle, so nothing needs your attention until the third. Two ' +
  'things I do need from you before then: the signed SOW for the January scoping work, and a note on ' +
  'whether the migration window moves with the holiday freeze.';

const list = () => widget({
    id: 'l', type: 'list', title: 'inbox',
    items: Array.from({ length: 8 }, (_, i) => ({ id: `i${i}`, label: `row number ${i + 1}`, open: { body: `note ${i + 1}` } })),
  });
/** The same rows with values: a score changes in place, so this one is drawn as text. */
const scored = () => widget({
    id: 's', type: 'list', title: 'scores',
    items: Array.from({ length: 8 }, (_, i) => ({ id: `i${i}`, label: `row number ${i + 1}`, value: i })),
  });
const checklist = () => widget({ id: 'c', type: 'checklist', title: 'groceries', items: [{ id: 'a', label: 'eggs', done: true }, { id: 'b', label: 'milk' }] });
const counter = () => widget({
  id: 's', type: 'counter', title: 'score',
  counters: [{ id: 'c0', label: 'priya', value: 12 }, { id: 'c1', label: 'us', value: 9 }, { id: 'c2', label: 'sam', value: 4 }],
});
const reader = () => widget({ id: 'r', type: 'reader', title: 'invoice', body: readerBody });
const text = () => widget({ id: 'x', type: 'text', title: 'notes', body: readerBody });
const countdown = () => widget({ id: 't', type: 'countdown', title: 'pasta', countdown: { endsAt: '2026-11-25T12:06:00Z', durationSec: 720 } });

/** The component each type is drawn by, so the test never asks the canvas what it is looking at. */
const cases: Record<string, { make: () => Widget; component: Component }> = {
  list: { make: list, component: listComponent },
  scored: { make: scored, component: listComponent },
  checklist: { make: checklist, component: listComponent },
  counter: { make: counter, component: listComponent },
  reader: { make: reader, component: readerComponent },
  text: { make: text, component: textComponent },
  countdown: { make: countdown, component: watchComponent },
};

/** Every container the component drew, whatever kind it is. */
function boxes(drawn: ReturnType<Component['draw']>) {
  return [drawn.text, drawn.list, drawn.image].filter((b) => !!b);
}

describe('a component draws inside the region it is handed', () => {
  for (const [name, { make, component }] of Object.entries(cases)) {
    it(`${name} stays inside a half-width, half-height region`, () => {
      const drawn = component.draw(HALF, view(make(), now));
      const drawnBoxes = boxes(drawn);
      expect(drawnBoxes.length).toBeGreaterThan(0);
      for (const box of drawnBoxes) {
        expect(box!.xPosition).toBeGreaterThanOrEqual(HALF.x);
        expect(box!.yPosition).toBeGreaterThanOrEqual(HALF.y);
        expect(box!.xPosition + box!.width).toBeLessThanOrEqual(HALF.x + HALF.width);
        expect(box!.yPosition + box!.height).toBeLessThanOrEqual(HALF.y + HALF.height);
        expect(box!.containerID).toBe(HALF.containerID);
        expect(box!.containerName).toBe(HALF.containerName);
      }
    });
  }

  it('holds whole rows of the shorter region, not today’s five', () => {
    const drawn = listComponent.draw(HALF, view(list(), now));
    expect(drawn.list!.height).toBe(Math.floor(HALF.height / LIST_ROW_PX) * LIST_ROW_PX);
    expect(drawn.list!.height).toBeLessThanOrEqual(HALF.height);
    // Eight rows in a two-row window: the gutter says there is more below.
    expect(listComponent.overflow!(view(list(), now), HALF)).toEqual([false, true]);
  });

  it('fits every row label to the narrower region', () => {
    const drawn = listComponent.draw(HALF, view(list(), now));
    for (const label of drawn.list!.itemContainer.itemName) {
      expect(label.length).toBeLessThanOrEqual(63);
    }
  });

  it('draws score rows as text in the same region, one whole line a row', () => {
    // A value row is a text host (§4.5), so the shorter region holds whole 27 px lines
    // rather than 40 px rows, and the gutter counts them the same way.
    const drawn = listComponent.draw(HALF, view(scored(), now));
    expect(drawn.list).toBeUndefined();
    const lines = drawn.text!.content.split('\n');
    expect(lines).toHaveLength(Math.floor(HALF.height / 27));
    for (const line of lines) expect(getTextWidth(line)).toBeLessThanOrEqual(innerWidth(HALF));
    expect(listComponent.overflow!(view(scored(), now), HALF)).toEqual([false, true]);
  });

  it('paginates the reader to the shorter region, and says which way it runs', () => {
    const w = reader();
    const drawn = readerComponent.draw(HALF, view(w, now));
    const lines = measureTextWrap(drawn.text!.content, innerWidth(HALF)).lineCount;
    expect(lines).toBeLessThanOrEqual(Math.floor(HALF.height / 27));
    expect(readerComponent.overflow!(view(w, now), HALF)).toEqual([false, true]);
  });

  it('draws the shortest region’s watch as a text clock, because the digits need more height', () => {
    const drawn = watchComponent.draw(HALF, view(countdown(), now));
    expect(drawn.image).toBeUndefined();
    const lines = drawn.text!.content.split('\n').filter(Boolean);
    expect(lines).toHaveLength(2);
    expect(lines[0]!.trim()).toMatch(/^\d\d:\d\d$/);
  });

  it('keeps the body region exactly when it is handed today’s rectangle', () => {
    const today: Region = { x: 0, y: 36, width: 576, height: 216, containerID: 2, containerName: 'body' };
    expect(listComponent.draw(today, view(list(), now)).list!.height).toBe(5 * LIST_ROW_PX);
    expect(watchComponent.draw(today, view(countdown(), now)).image).toBeDefined();
  });
});
