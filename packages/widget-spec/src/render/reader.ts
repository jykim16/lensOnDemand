import { getTextWidth, measureTextWrap } from '@evenrealities/pretext';
import { BRIGHTNESS } from '../lens-style.js';
import type { Widget } from '../schema.js';
import type { Component, Region } from './regions.js';
import { INNER_W, LINE_HEIGHT, REGIONS, innerWidth, textBoxIn } from './regions.js';
import { glyphFor, hardCut } from './text.js';

/**
 * The prose presenter (widget-types.md §4.3, "prose"; §4.5 its opinions): one thing to
 * read — an article, an email, a receipt, a recipe, a transcript — paginated by
 * measurement into whole lines and whole pages. It also draws the plain `text` card,
 * which is the same component with nothing to page.
 *
 * The metrics and the decisions behind them are in packages/widget-spec/READER.md; the
 * three that shape this file:
 *
 * - **The page is the unit.** A page is measured to fit the region it draws in, so it
 *   never overflows and a page is the whole of the reading position: there is no scroll
 *   line to remember, because there is nothing a scroll line could reach (proven across
 *   widths and heights in reader.test.ts). A line never splits across a page; a
 *   paragraph may, because a paragraph is prose and a line is a drawing.
 * - **A dead click is a bad reader.** The press turns the page forward when the page has
 *   no action of its own, and a page turn that cannot happen is not advertised: the
 *   bindings a reader answers to (`pageTurnsReachable`) drop a page op with no page to
 *   turn, so the hint band and the page gutter both describe what the wearer can reach.
 * - **Position is state.** `widget.page` is the reading position, so it survives a
 *   refresh, a re-render and — through the device object's position memory — a close and
 *   a reopen. Nothing here writes it; ops.ts moves it, and this module only holds it
 *   inside the pages it has.
 */

/** The one secondary line a reader shows when it has no text of its own to show yet. */
export const LOADING_LINE = 'loading';

/**
 * Whole 27 px lines a prose page holds: seven, the same seven a text-hosted list draws
 * (list.ts TEXT_HOST_ROWS). The body band is 216 px, so eight lines fit it edge to edge
 * and eight is one too many — the eighth line's baseline lands on the hint band's top
 * edge (y 251 against 252) and reads as a line running into the chrome. Seven keep 27 px
 * of clear band under the last baseline. A shorter region holds as many whole lines as
 * fit, and the text that does not fit goes to the next page: prose is never clipped.
 */
export const PROSE_ROWS = 7;

/** Whole lines a region holds for prose: the region's height, capped at the prose budget. */
export function proseRowsIn(region: Region): number {
  return Math.max(1, Math.min(PROSE_ROWS, Math.floor(region.height / LINE_HEIGHT)));
}

/** Whole lines today's body holds for prose: seven. */
export function proseRows(): number {
  return proseRowsIn(REGIONS.body);
}

function lineCount(text: string, width: number): number {
  return measureTextWrap(text, width).lineCount;
}

/**
 * Trim text to whole rows, with an ellipsis when something was dropped. This is the
 * text card's opinion and not the reader's: a card has nothing bound to turn it, so the
 * rest of its text is unreachable and the ellipsis is the whole of the disclosure. A
 * reader never truncates — it pages (§4.5).
 */
export function fitRows(text: string, rows = proseRows(), width = INNER_W): string {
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
export function paginateText(text: string, rows = proseRows(), width = INNER_W): string[] {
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
  // Tokens are words with the whitespace between them, so a page boundary lands between
  // two words: the last line of a page is a whole wrapped line and the next page starts a
  // line of its own. Only the very last resort (a word wider than the whole band) cuts
  // inside a word, and even then by whole lines.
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

/**
 * The reader's pages, from its pages or its body, re-split so every page holds whole
 * rows. An authored page break is kept where it still fits, because a page the source
 * decided on ("page 2 of the receipt") is a real page; a page the source made taller
 * than the band is re-split rather than clipped, and an empty one carries nothing and is
 * dropped so it cannot draw a blank panel between two pages.
 */
export function readerPages(w: Widget, width = INNER_W, rows = proseRows()): string[] {
  const raw = w.pages?.length ? w.pages : [w.body ?? ''];
  const pages = raw.flatMap((p) => paginateText(p, rows, width)).filter((p) => p.trim() !== '');
  return pages.length ? pages : [''];
}

/** The pages this widget has in `region`: the region decides how much one page holds. */
export function readerPagesIn(w: Widget, region: Region): string[] {
  return readerPages(w, innerWidth(region), proseRowsIn(region));
}

/** The page the widget is on, held inside the pages it has. */
export function pageAt(w: Widget, pages = readerPages(w)): number {
  return Math.min(Math.max(0, pages.length - 1), Math.max(0, w.page ?? 0));
}

/** The page's text: nothing at all when the widget has nothing to read yet. */
function pageText(pages: string[], at: number): string {
  return pages[at] ?? '';
}

/** Which way the prose continues from where the wearer is: `[back, forward]`. */
export function proseReach(w: Widget): [boolean, boolean] {
  const pages = readerPages(w);
  const at = pageAt(w, pages);
  return [at > 0, at < pages.length - 1];
}

/**
 * The bindings a reader actually answers to right now. A page turn with no page to turn
 * is not an answer: dropping it is what keeps the hint band from advertising `↓ next` on
 * the last page and `↑ prev` on the first, which is the rule glasses-interaction.md §4
 * states for every gesture ("advertised, when it does something"). Routing is unchanged
 * — an op that would have moved nothing still moves nothing — and an authored press (an
 * open, a copy, an archive) is never dropped, because that is the page's own action and
 * it works on every page.
 */
export function pageTurnsReachable(w: Widget, bound: Widget['bindings']): Widget['bindings'] {
  const [back, forward] = proseReach(w);
  const keep = (op: string | undefined) =>
    op !== 'page.next' && op !== 'page.prev' ? true : op === 'page.next' ? forward : back;
  return Object.fromEntries(
    Object.entries(bound).filter(([, action]) => keep(action?.op)),
  ) as Widget['bindings'];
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
    return `${pageAt(w, pages) + 1}/${pages.length}`;
  },
  /**
   * A reader moves one page at a time, so it continues in either direction from its
   * page — and only where there is a page to reach, which is what the gutter's
   * triangles promise (§1: they describe scroll position, not page counts).
   */
  overflow({ widget: w }, region) {
    const pages = readerPagesIn(w, region).length;
    const page = Math.min(pages - 1, Math.max(0, w.page ?? 0));
    return [page > 0, page < pages - 1];
  },
  draw(region, { widget: w }) {
    // `loading` draws the start of the text when the definition carries it, because a
    // reader's definition already holds what it will read: the first page is start-state
    // data, not a skeleton (§2). `refreshing` and `stale` draw the same page: neither
    // blanks the body nor moves the wearer off the page they are on.
    const pages = readerPagesIn(w, region);
    const text = pageText(pages, pageAt(w, pages));
    if (text) return { text: textBoxIn(region, text, ink(w, BRIGHTNESS.content), true) };
    // Nothing to read yet: a single secondary line rather than an empty panel, which on
    // one ink reads as corruption.
    const loading = (w.dataState?.state ?? 'ready') === 'loading';
    return { text: textBoxIn(region, loading ? LOADING_LINE : '', BRIGHTNESS.secondary, true) };
  },
};

/** The plain text card: one fitted block, no pages, nothing else. */
export const textComponent: Component = {
  state() {
    return '';
  },
  draw(region, { widget: w }) {
    const body = fitRows(w.body ?? '', proseRowsIn(region), innerWidth(region));
    if (body) return { text: textBoxIn(region, body, ink(w, BRIGHTNESS.content), true) };
    // A card with nothing to show yet says the one true thing it has, in secondary ink:
    // an empty panel would read as corruption (widget-types.md §2).
    const loading = (w.dataState?.state ?? 'ready') === 'loading';
    return { text: textBoxIn(region, loading ? LOADING_LINE : '', BRIGHTNESS.secondary, true) };
  },
};
