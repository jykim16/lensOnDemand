import { describe, expect, it } from 'vitest';
import { DIGITS_FRAME, IDS, REGIONS, WidgetSchema, minuteFrame, renderPage, withDefaults, type Widget } from '@lod/widget-spec';
import { frameFor } from '../src/display.js';

/**
 * What the lens sends for an image container has to be the size of the container it is sent
 * to. The panel takes its rectangle from the body's right edge while it is open (LENS-73,
 * widget-types.md §3), so a figure's digits can be handed a container narrower than the frame
 * the renderer drew; the lens crops the frame at the moment it sends it (`frameFor`), and these
 * are the two claims that makes: no page's image buffer is ever wider than its own container,
 * and the crop the panel's narrowing causes loses no ink.
 */

const NOW = Date.parse('2026-11-27T18:04:00Z');

const widget = (spec: Record<string, unknown>): Widget => withDefaults(WidgetSchema.parse({ bindings: {}, ...spec }));

const PAUSE_ADD = {
  press: { op: 'timer.pause' },
  swipeUp: { op: 'timer.add', seconds: 60 },
  swipeDown: { op: 'timer.add', seconds: -60 },
};

/** One widget per page shape the lens draws, so the walk below visits every presenter. */
const PAGES: [string, Widget][] = [
  ['countdown', widget({
    id: 'c', type: 'countdown', title: 'pasta', bindings: PAUSE_ADD,
    countdown: { endsAt: new Date(NOW + 527_000).toISOString(), durationSec: 720 },
  })],
  ['countdown, panel open', widget({
    id: 'c', type: 'countdown', title: 'pasta',
    countdown: { endsAt: new Date(NOW + 1_471_000).toISOString(), durationSec: 1_500 },
    sidebar: { rows: [{ label: 'pause', action: { op: 'timer.pause' } }, { label: 'five more', action: { op: 'timer.add', seconds: 300 } }] },
  })],
  ['clock', widget({ id: 'k', type: 'countdown', title: 'time', countdown: { mode: 'clock' } })],
  ['stopwatch', widget({
    id: 's', type: 'countdown', title: 'run', countdown: { mode: 'stopwatch', stopwatch: { elapsedMs: 0, since: new Date(NOW - 83_420).toISOString(), laps: [24_500, 51_900] } },
    sidebar: { rows: [{ label: 'lap', action: { op: 'timer.lap' } }] },
  })],
  ['checklist', widget({
    id: 'l', type: 'list', title: 'groceries',
    items: [{ id: 'a', label: 'milk', value: true, done: true }, { id: 'b', label: 'eggs' }],
  })],
  ['score', widget({
    id: 'r', type: 'list', title: 'score', format: 'score',
    items: [{ id: 'a', label: 'ada', value: 3 }, { id: 'b', label: 'bo', value: 2 }],
  })],
  ['deck, a card open on the panel', widget({
    id: 'd', type: 'list', title: 'cards',
    items: [{ id: 'a', label: 'what is 12²?', open: { title: 'what is 12²?', body: '144', target: 'sidebar' } }],
  })],
  ['reader', widget({
    id: 'p', type: 'text', title: 'brief',
    blocks: [{ kind: 'text', text: 'Priya: the SOW is signed, so January scoping is cleared to start. Finance has the invoice and the retainer renewal is queued.' }],
  })],
  ['text', widget({ id: 't', type: 'text', title: 'answer', blocks: [{ kind: 'text', text: 'about forty minutes' }] })],
];

/** Every page option the lens passes that changes which containers a page carries. */
const OPTS = [
  {}, { sidebar: true }, { digits: 'text' }, { menu: false },
  { sidebar: true, digits: 'text' },
];

describe('an image buffer is never larger than the container it is sent to', () => {
  it('fits every image container of every page the lens can draw', () => {
    for (const [name, w] of PAGES) {
      for (const opts of OPTS) {
        const page = renderPage(w, NOW, 0, opts);
        for (const box of page.imageObject ?? []) {
          const sent = frameFor(box, box.data);
          expect(sent.length % box.height, `${name} ${JSON.stringify(opts)}: rows of ${box.height}`).toBe(0);
          expect(sent.length / box.height, `${name} ${JSON.stringify(opts)}: frame width`).toBeLessThanOrEqual(box.width);
        }
      }
    }
  });

  it('crops the digits to the container the panel left them, losing no lit pixel', () => {
    // The panel's rule, applied the way the renderer applies it: a container that would share a
    // pixel with the panel stops at its left edge. Until the renderer's half lands this is the
    // only way to exercise the narrowed digits; afterwards it is the same rectangle.
    const page = renderPage(PAGES[0]![1], NOW, 0, { sidebar: true });
    const box = page.imageObject![0]!;
    expect(box.containerID).toBe(IDS.digits);
    const narrowed = { ...box, width: Math.min(box.width, REGIONS.sidebar.x - box.xPosition) };
    expect(narrowed.width).toBeLessThan(DIGITS_FRAME.width);

    const sent = frameFor(narrowed, box.data);
    expect(sent.length).toBe(narrowed.width * narrowed.height);
    // The crop is the frame's leading columns, so it holds exactly what the same rows held.
    expect(sent.subarray(0, narrowed.width)).toEqual(box.data.subarray(0, narrowed.width));
    // The two cells are centred in the frame, so what the crop gives up is the figure's right
    // margin and nothing of the figure.
    const frameWidth = box.data.length / box.height;
    for (let y = 0; y < box.height; y++) {
      for (let x = narrowed.width; x < frameWidth; x++) {
        expect(box.data[y * frameWidth + x], `lit pixel at ${x},${y} outside the container`).toBe(0);
      }
    }
  });

  it('leaves a frame that already fits alone', () => {
    const frame = minuteFrame(25);
    expect(frameFor({ width: DIGITS_FRAME.width, height: DIGITS_FRAME.height }, frame)).toBe(frame);
  });
});
