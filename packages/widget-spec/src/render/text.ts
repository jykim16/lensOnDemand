import { getTextWidth } from '@evenrealities/pretext';
import { GLYPHS, type GlyphName } from '../lens-style.js';
import { INNER_W } from './regions.js';

/**
 * Measuring and fitting, shared by every component: the one place that knows a band
 * line is written in spaces, an ellipse is measured rather than typed, and a list row
 * holds 63 bytes. Components pass the width they were given; none of this reads the
 * canvas.
 */

/** Width the firmware gives a codepoint its font lacks; ✕ is one of them (lens-style.ts). */
const MISSING_GLYPH_PX = getTextWidth('\u2715');
export const SPACE_PX = getTextWidth(' ') || 5;

/** A glyph from the table, or its ASCII fallback if the firmware font can't draw it. */
export function glyphFor(name: GlyphName): string {
  const { glyph: g, ascii } = GLYPHS[name];
  const drawn = [...g].every((ch) => ch <= '\u007f' || getTextWidth(ch) > MISSING_GLYPH_PX);
  return drawn ? g : ascii;
}

/**
 * A glyph a domain or a widget asks for by hand, kept only if the firmware font can draw
 * it. `text` is what should be drawn and `fallback` what to draw instead when it cannot —
 * the same test `glyphFor` applies to the table, so an authored option glyph cannot put
 * Even's missing-glyph box on the panel (widget-types.md §4.3).
 */
export function safeGlyph(text: string, fallback: string): string {
  const draws = [...text].every((ch) => ch <= '\u007f' || getTextWidth(ch) > MISSING_GLYPH_PX);
  return draws ? text : fallback;
}

/** Cut to a pixel budget on the last whole word, ending with the measured ellipsis. */
export function fitWords(text: string, maxPx: number): string {
  const line = text.trim();
  if (getTextWidth(line) <= maxPx) return line;
  const ell = glyphFor('ellipsis');
  const budget = maxPx - getTextWidth(ell);
  if (budget <= 0) return '';
  const words = line.replace(/\s+/g, ' ').split(' ');
  let out = '';
  for (const word of words) {
    const next = out ? `${out} ${word}` : word;
    if (getTextWidth(next) > budget) break;
    out = next;
  }
  return out ? out + ell : hardCut(line, budget) + ell;
}

/** Cut to a pixel budget mid-word, for a single word wider than the line. */
export function hardCut(text: string, maxPx: number): string {
  const chars = [...text];
  let lo = 0, hi = chars.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (getTextWidth(chars.slice(0, mid).join('')) <= maxPx) lo = mid; else hi = mid - 1;
  }
  return chars.slice(0, lo).join('');
}

/**
 * Pad with spaces until the text occupies at least `px`, which is how a column is held
 * open on a panel whose only unit is the space. It never returns a shorter string, so a
 * column built from it starts at the same pixel on every row: a rounded-down pad would
 * shave a glyph off one row's column and slide that row's label sideways.
 */
export function padTo(text: string, px: number): string {
  let out = text;
  while (getTextWidth(out) < px) out += ' ';
  return out;
}

/** Left pad with spaces so a line sits in the middle of the band. */
export function centre(line: string, width = INNER_W): string {
  const pad = Math.max(0, Math.floor((width - getTextWidth(line)) / 2 / SPACE_PX));
  return ' '.repeat(pad) + line;
}

/**
 * One band line: text on the left, an indicator flush right. The gap is measured in
 * pixels, never written as a fixed column, and the left text is fitted to the room the
 * indicator leaves, so a long name or a long hint can never push the indicator off.
 */
export function bandLine(left: string, right: string, width = INNER_W): string {
  const rightW = getTextWidth(right);
  const text = fitWords(left, Math.max(0, width - rightW - SPACE_PX));
  // The gap is written in whole spaces, so it is rounded down and then walked back
  // until the line really fits: a space is 5 px and the band is a fixed 568.
  let pad = Math.max(1, Math.floor((width - getTextWidth(text) - rightW) / SPACE_PX));
  while (pad > 1 && getTextWidth(text + ' '.repeat(pad) + right) > width) pad--;
  return text + ' '.repeat(pad) + right;
}

/** Width one firmware list row gives its text: the container inset plus the row inset. */
export function rowTextWidth(bandWidth: number): number {
  return bandWidth - 16;
}

/** A firmware list row holds 63 bytes, the same cap the schema puts on an item label. */
export const ROW_BYTES = 63;

export const utf8Bytes = (s: string): number => new TextEncoder().encode(s).length;

/** Fit `text` to a row: its pixel width and its byte cap, both at a word boundary. */
export function fitRow(text: string, rowWidth: number, maxBytes = ROW_BYTES): string {
  return fitBytes(fitWords(text, rowWidth), maxBytes);
}

/** One list row's label: fitted to the row's width and its 63-byte cap. */
export function fitRowLabel(text: string, rowWidth = rowTextWidth(INNER_W)): string {
  return fitRow(text, rowWidth);
}

/** Cut to a byte budget on the last whole word, ending with the measured ellipsis. */
function fitBytes(text: string, maxBytes: number): string {
  if (utf8Bytes(text) <= maxBytes) return text;
  const ell = glyphFor('ellipsis');
  const budget = maxBytes - utf8Bytes(ell);
  if (budget <= 0) return '';
  const words = text.replace(/\s+/g, ' ').split(' ');
  let out = '';
  for (const word of words) {
    const next = out ? `${out} ${word}` : word;
    if (utf8Bytes(next) > budget) break;
    out = next;
  }
  if (out) return out + ell;
  const chars = [...text];
  let n = 0;
  while (n < chars.length && utf8Bytes(chars.slice(0, n + 1).join('')) <= budget) n++;
  return chars.slice(0, n).join('') + ell;
}
