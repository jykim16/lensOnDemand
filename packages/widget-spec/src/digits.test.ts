import { describe, expect, it } from 'vitest';
import { DIGITS_FRAME, digitWord, minuteFrame } from './digits.js';
import { drawLensPage } from './preview.js';
import { withDefaults } from './defaults.js';
import { WidgetSchema } from './schema.js';
import { DIGITS_BOX, digitMinutes, IDS, renderPage, secondsText } from './render.js';

const now = Date.parse('2026-11-25T12:00:00Z');
const timer = (endsAt: string, durationSec = 720) => withDefaults(WidgetSchema.parse({
  id: 't', type: 'countdown', title: 'pasta', bindings: {}, countdown: { endsAt, durationSec },
}));

/** Ink bounding box of a gray8 frame. */
function inkBox(frame: Uint8Array, width: number) {
  let left = width, right = -1, top = -1, bottom = -1, ink = 0;
  for (let y = 0; y < frame.length / width; y++) {
    for (let x = 0; x < width; x++) {
      if (frame[y * width + x]! < 8) continue;
      ink++;
      if (x < left) left = x;
      if (x > right) right = x;
      if (top < 0) top = y;
      bottom = y;
    }
  }
  return { left, right, top, bottom, ink };
}

describe('hero digits', () => {
  it('fills the image container with one grey byte per pixel', () => {
    const frame = minuteFrame(12);
    expect(frame).toHaveLength(DIGITS_FRAME.width * DIGITS_FRAME.height);
    expect(Math.max(...frame)).toBe(255);
    expect(Math.min(...frame)).toBe(0);
  });

  it('keeps the pair on the same pixels as the number counts down', () => {
    // Tabular figures: one fixed cell per digit, so the tens digit never moves while
    // the ones digit counts, which is what a hero number needs to stay calm.
    const cell = 84;
    const tracking = 8;
    const origin = Math.floor((DIGITS_FRAME.width - (2 * cell + tracking)) / 2);
    const frame = (m: number) => minuteFrame(m);
    for (const [base, next] of [[10, 11], [10, 13], [20, 29], [90, 99]] as const) {
      frame(next).forEach((v, i) => {
        if (v === frame(base)[i]) return;
        const x = i % DIGITS_FRAME.width;
        expect(x, `${base} vs ${next} at pixel ${i}`).toBeGreaterThanOrEqual(origin + cell + tracking);
      });
    }
    // The pair stays inside the frame with a margin on each side.
    for (const minute of [0, 7, 12, 59, 99]) {
      const box = inkBox(frame(minute), DIGITS_FRAME.width);
      expect(box.left).toBeGreaterThan(origin);
      expect(box.right).toBeLessThan(origin + 2 * cell + tracking);
    }
  });

  it('leaves room above the cap line and below the baseline', () => {
    const box = inkBox(minuteFrame(80), DIGITS_FRAME.width);
    expect(box.top).toBeGreaterThan(0);
    expect(box.bottom).toBeLessThan(DIGITS_FRAME.height - 1);
    // The ink is 96 px of cap height in a frame that also holds the overshoot of 0, 6, 8 and 9.
    expect(box.bottom - box.top + 1).toBeGreaterThanOrEqual(96);
    expect(box.bottom - box.top + 1).toBeLessThanOrEqual(DIGITS_FRAME.height);
  });

  it('is a readable share of ink, not a solid block or a ghost', () => {
    const share = (m: number) => inkBox(minuteFrame(m), DIGITS_FRAME.width).ink / (DIGITS_FRAME.width * DIGITS_FRAME.height);
    for (const minute of [0, 11, 88]) {
      expect(share(minute)).toBeGreaterThan(0.04);
      expect(share(minute)).toBeLessThan(0.35);
    }
  });

  it('always says the minute in two digits', () => {
    expect(digitWord(0)).toBe('00');
    expect(digitWord(7)).toBe('07');
    expect(digitWord(59)).toBe('59');
    expect(digitWord(120)).toBe('99');
    expect(digitMinutes(419.4)).toBe(6);
    expect(digitMinutes(0)).toBe(0);
    expect(secondsText(419.4)).toBe(':59');
    expect(secondsText(0)).toBe(':00');
  });
});

describe('the countdown page', () => {
  it('carries the image frame for the minutes left', () => {
    const page = renderPage(timer('2026-11-25T12:06:00Z'), now);
    expect(page.imageObject?.[0]?.containerID).toBe(IDS.digits);
    expect(page.imageObject?.[0]?.data).toEqual(minuteFrame(6));
    expect(page.containerTotalNum).toBe(page.textObject.length + (page.imageObject?.length ?? 0));
  });
});

/** A canvas that records what the preview draws, so a preview frame can be compared with a glass one. */
function stubDom() {
  const calls: { drawImage: unknown[][]; putImageData: { alpha: number[] }[] } = { drawImage: [], putImageData: [] };
  const makeCanvas = () => {
    const ctx = {
      font: '', textBaseline: '', fillStyle: '', strokeStyle: '', lineWidth: 0,
      setTransform() {}, fillRect() {}, measureText: (t: string) => ({ width: t.length * 7 }),
      fillText() {}, beginPath() {}, rect() {}, clip() {}, save() {}, restore() {}, stroke() {},
      translate() {}, scale() {}, moveTo() {}, arcTo() {}, closePath() {}, roundRect() {},
      createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      putImageData(image: { data: Uint8ClampedArray }) {
        calls.putImageData.push({ alpha: [...image.data.filter((_, i) => i % 4 === 3)] });
      },
      drawImage(...args: unknown[]) { calls.drawImage.push(args); },
    };
    return { width: 0, height: 0, className: '', style: { width: '', height: '' }, getContext: () => ctx };
  };
  const host = { canvas: makeCanvas(), querySelector: () => null, appendChild() {} };
  (globalThis as { document?: unknown }).document = { createElement: () => host.canvas };
  return { host, calls };
}

describe('the preview draws the digits the glasses draw', () => {
  it('blits the frame at the image container rectangle, in the glass green', () => {
    const { host, calls } = stubDom();
    const page = renderPage(timer('2026-11-25T12:06:00Z'), now);
    drawLensPage(page, host, 1, 0);
    const frame = page.imageObject![0]!;
    expect(calls.drawImage).toHaveLength(1);
    expect(calls.drawImage[0]!.slice(1)).toEqual([DIGITS_BOX.xPosition, DIGITS_BOX.yPosition, frame.width, frame.height]);
    // Brightness rides in alpha over a constant green, exactly as the framebuffer exports it.
    expect(calls.putImageData[0]!.alpha).toEqual([...frame.data]);
  });
});
