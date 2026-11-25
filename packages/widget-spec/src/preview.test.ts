import { describe, expect, it } from 'vitest';
import { getTextWidth, measureTextWrap } from '@evenrealities/pretext';
import { BRIGHTNESS, LENS_DIM_GREEN, LENS_GREEN, greenFor } from '../src/lens-style.js';
import { LENS_TYPE, wrapLines } from '../src/preview.js';

const INNER_W = 576 - 8;

/** What the firmware's own measurement says this text needs. */
const firmwareLines = (text: string, width = INNER_W) => measureTextWrap(text, width).lineCount;

describe('wrapLines', () => {
  it('agrees with pretext on how many lines a body needs', () => {
    const corpus = [
      'milk',
      'Priya wrote:\n\nThe invoice for the G2 stand is attached. Payment is due within thirty days of the date on the invoice, and the terms are net thirty from the delivery date, not from the order date. If anything in the attached breakdown looks wrong, reply here and we will reissue it before the end of the week. Thanks again for the quick turnaround on the stand design, it came out better than the sketch.',
      'a '.repeat(200).trim(),
      'The quick brown fox jumps over the lazy dog. '.repeat(6),
      'ground-breaking hyphenation makes-a-long-compound-wrap',
      'supercalifragilisticexpialidocious-supercalifragilisticexpialidocious-supercalifragilisticexpialidocious',
    ];
    for (const text of corpus) expect(wrapLines(text, INNER_W).length, text.slice(0, 40)).toBe(firmwareLines(text));
  });

  it('keeps the spaces the renderer centres with', () => {
    const centred = ' '.repeat(20) + '11:59';
    expect(wrapLines(centred, INNER_W)).toEqual([centred]);
  });

  it('never draws a line wider than the space it was given', () => {
    const text = 'The invoice for the G2 stand is attached, and the terms are net thirty from delivery.';
    for (const line of wrapLines(text, 300)) expect(getTextWidth(line)).toBeLessThanOrEqual(300);
  });

  it('keeps an empty line where the renderer asked for one', () => {
    expect(wrapLines('\n\n  11:59', INNER_W)).toEqual(['', '', '  11:59']);
  });
});

describe('lens greens', () => {
  it('maps the five brightness levels to the greens in the simulator framebuffer', () => {
    expect([4, 3, 2, 1, 0].map(greenFor)).toEqual(['#00ff00', '#00e600', '#00c500', '#00b300', '#000000']);
  });

  it('falls back to content for a level no renderer emits, and clamps out of range', () => {
    expect(greenFor(undefined)).toBe(LENS_GREEN[BRIGHTNESS.content]);
    expect(greenFor(9)).toBe(LENS_GREEN[BRIGHTNESS.focal]);
    expect(greenFor(-2)).toBe(LENS_GREEN[BRIGHTNESS.off]);
  });

  it('keeps the dim row green darker than every level', () => {
    const lum = (hex: string) => parseInt(hex.slice(3, 5), 16);
    expect(lum(LENS_DIM_GREEN)).toBeLessThan(lum(LENS_GREEN[BRIGHTNESS.chrome]));
  });
});

describe('lens type metrics', () => {
  it('uses whole 27 px lines and 40 px rows, as the firmware does', () => {
    expect(LENS_TYPE.lineHeight).toBe(27);
    expect(LENS_TYPE.rowHeight).toBe(40);
    expect(LENS_TYPE.baseline).toBeLessThan(LENS_TYPE.lineHeight);
    expect(LENS_TYPE.rowBaseline).toBeLessThan(LENS_TYPE.rowHeight);
  });
});
