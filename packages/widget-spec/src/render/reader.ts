import { getTextWidth, measureTextWrap } from '@evenrealities/pretext';
import { BRIGHTNESS } from '../lens-style.js';
import type { Widget } from '../schema.js';
import type { Component, Region } from './regions.js';
import { INNER_W, bodyRows, innerWidth, textBoxIn, textRowsIn } from './regions.js';
import { glyphFor, hardCut } from './text.js';

/**
 * The reader component (widget-types.md §4, "reader"): one thing to read, paginated
 * by measurement, never scrolled mid-line. It also draws the plain `text` card,
 * which is the same component with nothing to page.
 *
 * Pagination is a function of the region it draws in: a narrower or shorter region
 * holds shorter pages and fewer of them, and the component reports that through its
 * own overflow instead of knowing what band it was given.
 */

function lineCount(text: string, width: number): number {
  return measureTextWrap(text, width).lineCount;
}

/** Trim text to whole rows, with an ellipsis when something was dropped. */
export function fitRows(text: string, rows = bodyRows(), width = INNER_W): string {
  const clean = text.replace(/\r\n/g, '\n').trim();
  if (lineCount(clean, width) <= rows) return clean;
  const ell = glyphFor('ellipsis');
  const words = clean.split(/(\s+)/);
  while (words.length > 1 && lineCount(words.join('').trimEnd() + ell, width) > rows) words.pop();
  const kept = words.join('').trimEnd();
  if (lineCount(kept + ell, width) <= rows) return kept + ell;
  // One unbreakable token wider than the whole band: cut it to leave the ellipsis its
  // room, so that overflow is still told rather than looking like the end of the text.
  return hardCut(kept, Math.max(0, width - getTextWidth(ell))) + ell;
}

/** Split text into pages that hold whole rows, so a long reader page pages instead of clipping. */
export function paginateText(text: string, rows = bodyRows(), width = INNER_W): string[] {
  const clean = text.replace(/\r\n/g, '\n').trim();
  if (!clean) return [''];
  if (lineCount(clean, width) <= rows) return [clean];
  const pages: string[] = [];
  let cur = '';
  const flush = () => {
    const page = cur.trim();
    cur = '';
    if (!page) return;
    if (lineCount(page, width) > rows) pages.push(...splitByRows(page, rows, width));
    else pages.push(page);
  };
  for (const token of clean.split(/(\s+)/)) {
    if (cur.trim() && lineCount(cur + token, width) > rows) {
      flush();
      cur = token.trimStart();
    } else cur += token;
  }
  flush();
  return pages.length ? pages : [''];
}

/** Last resort for a single token taller than a page. */
function splitByRows(text: string, rows: number, width: number): string[] {
  const chars = [...text];
  const out: string[] = [];
  let start = 0;
  while (start < chars.length) {
    let lo = start + 1, hi = chars.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (lineCount(chars.slice(start, mid).join(''), width) <= rows) lo = mid; else hi = mid - 1;
    }
    out.push(chars.slice(start, lo).join(''));
    start = lo;
  }
  return out;
}

/** The reader's pages, from its pages or its body, re-split so every page holds whole rows. */
export function readerPages(w: Widget, width = INNER_W, rows = bodyRows()): string[] {
  const raw = w.pages?.length ? w.pages : [w.body ?? ''];
  const pages = raw.flatMap((p) => paginateText(p, rows, width));
  return pages.length ? pages : [''];
}

/** The pages this widget has in `region`: the region decides how much one page holds. */
export function readerPagesIn(w: Widget, region: Region): string[] {
  return readerPages(w, innerWidth(region), textRowsIn(region));
}

/** The page the widget is on, held inside the pages it has. */
function currentPage(pages: string[], w: Widget): string {
  return pages[Math.min(pages.length - 1, Math.max(0, w.page ?? 0))] ?? '';
}

/** Old data is drawn at secondary brightness, so it reads as readable and as old. */
function ink(w: Widget, color: number): number {
  return w.dataState?.state === 'stale' ? BRIGHTNESS.secondary : color;
}

export const readerComponent: Component = {
  /**
   * `2/3`: which page of how many, counted at the standard body width, because the
   * title band describes the widget rather than the rectangle it happens to be in.
   */
  state({ widget: w }) {
    const pages = readerPages(w);
    return `${Math.min(pages.length, Math.max(0, w.page ?? 0) + 1)}/${pages.length}`;
  },
  /** A reader moves one page at a time, so it continues in either direction from its page. */
  overflow({ widget: w }, region) {
    const pages = readerPagesIn(w, region).length;
    const page = Math.min(pages - 1, Math.max(0, w.page ?? 0));
    return [page > 0, page < pages - 1];
  },
  draw(region, { widget: w }) {
    // `loading` is the same drawing: a reader's definition already carries the text it
    // will read, and its first load shows that page rather than an empty panel.
    return { text: textBoxIn(region, currentPage(readerPagesIn(w, region), w), ink(w, BRIGHTNESS.content), true) };
  },
};

/** The plain text card: one fitted block, no pages, nothing else. */
export const textComponent: Component = {
  state() {
    return '';
  },
  draw(region, { widget: w }) {
    const body = fitRows(w.body ?? '', textRowsIn(region), innerWidth(region));
    if (body) return { text: textBoxIn(region, body, ink(w, BRIGHTNESS.content), true) };
    // A card with nothing to show yet says the one true thing it has, in secondary ink:
    // an empty panel would read as corruption (widget-types.md §2).
    const loading = (w.dataState?.state ?? 'ready') === 'loading';
    return loading
      ? { text: textBoxIn(region, 'loading', BRIGHTNESS.secondary, true) }
      : { text: textBoxIn(region, '', BRIGHTNESS.content, true) };
  },
};
