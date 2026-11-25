import { DIGIT_BITMAP, DIGIT_ROWS } from './digits-data.js';

/**
 * The countdown's hero digits as a greyscale image the firmware draws at its own
 * brightness. The G2 sets text at one size only (a 27 px line), so the minutes
 * come from an image container instead: 96 px tall here, drawn on the body band
 * while the seconds and the rail stay text underneath (render.ts).
 *
 * The glyphs are baked by scripts/gen-digits.py, not rasterised at runtime: the
 * lens, the browser preview and the studio all blit the same bytes, so a preview
 * frame and a glass frame of the same second are the same pixels.
 */

/** Run-length alphabet from scripts/gen-digits.py: a level char then a count char. */
const LEVEL_CHARS = '0123456789abcdef';
const COUNT_CHARS = '!"#$%&()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[]^_`abcdefghijklmnopqrstuvwxyz{|}~';

/** Room between the two digit cells, so the pair does not read as one shape. */
const TRACKING = 8;
/** The image container's frame: as wide as the body allows (the SDK caps an image at 288 px). */
export const DIGITS_FRAME = { width: 288, height: DIGIT_BITMAP.height } as const;

const decoder = (() => {
  const levels = new Map<string, number>();
  [...LEVEL_CHARS].forEach((c, i) => levels.set(c, i));
  const counts = new Map<string, number>();
  [...COUNT_CHARS].forEach((c, i) => counts.set(c, i + 1));
  return { levels, counts };
})();

/** One row of runs -> greyscale bytes; null when the data is malformed. */
function decodeRow(row: string, width: number, levels: number): Uint8Array | null {
  const out = new Uint8Array(width);
  let x = 0;
  for (let i = 0; i < row.length; i += 2) {
    const level = decoder.levels.get(row.charAt(i));
    const count = decoder.counts.get(row.charAt(i + 1));
    if (level == null || count == null) return null;
    const value = Math.round((level / (levels - 1)) * 255);
    out.fill(value, x, Math.min(width, x + count));
    x += count;
  }
  return x === width ? out : null;
}

/**
 * Baked run rows -> one greyscale frame of `width * height` bytes. scripts/gen-digits.py
 * and scripts/gen-logo.py write the same alphabet, so both sets of baked ink decode here.
 * A malformed row stays black rather than shifting the rows under it.
 */
export function decodeRuns(rows: readonly string[], width: number, height: number, levels: number): Uint8Array {
  const frame = new Uint8Array(width * height);
  for (let y = 0; y < Math.min(height, rows.length); y++) {
    const line = decodeRow(rows[y]!, width, levels);
    if (line) frame.set(line, y * width);
  }
  return frame;
}

/** The glyph as greyscale rows, decoded once per session and reused for every minute. */
const glyphs = DIGIT_ROWS.map((rows) => decodeRuns(rows, DIGIT_BITMAP.width, DIGIT_BITMAP.height, DIGIT_BITMAP.levels));

/**
 * The word the image carries: minutes with no leading blank, but always two
 * digits so the pair keeps its position as the hour runs down.
 */
export function digitWord(minutes: number): string {
  return String(Math.max(0, Math.min(99, Math.floor(minutes)))).padStart(2, '0');
}

/** `MM` at 96 px on the frame, as gray8 bytes: `DIGITS_FRAME.width * DIGITS_FRAME.height` of them. */
export function minuteFrame(minutes: number): Uint8Array {
  const word = digitWord(minutes);
  const cell = DIGIT_BITMAP.width;
  const total = word.length * cell + (word.length - 1) * TRACKING;
  const frame = new Uint8Array(DIGITS_FRAME.width * DIGITS_FRAME.height);
  let x = Math.floor((DIGITS_FRAME.width - total) / 2);
  for (const ch of word) {
    const glyph = glyphs[Number(ch)];
    if (glyph) {
      for (let y = 0; y < DIGIT_BITMAP.height; y++) {
        frame.set(glyph.subarray(y * cell, (y + 1) * cell), y * DIGITS_FRAME.width + x);
      }
    }
    x += cell + TRACKING;
  }
  return frame;
}
