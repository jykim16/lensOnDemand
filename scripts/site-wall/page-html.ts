import {
  BANDS,
  HINT_SEPARATOR,
  LIST_ROW_PX,
  REGIONS,
  componentFor,
  glyphFor,
  homeBorderRow,
  homePage,
  homePageIndicator,
  itemRow,
  pageIndicatorFor,
  presenterOf,
  renderPage,
  view,
  wrapLines,
  type HomeState,
  type LensPage,
  type Widget,
} from '@lod/widget-spec';
import { pngDataUri } from './png.js';

/**
 * The landing page's widget wall, drawn from the renderer's own containers.
 *
 * Nothing here invents a screen: `renderPage` (or `homePage` for the library) decides
 * every band and row, and this module only turns those containers into the page's
 * existing `.screen` / `.band` / `.row` markup. A tile that looks wrong is a fixture
 * that is wrong, so the fix belongs in the fixtures or the renderer, never here.
 */

/** One tile: the sentence that produced it (or the named screen that was not said) and its page. */
export type WallTile = {
  /** The fixture's anchor id, from the tile module. */
  id?: string;
  /** The sentence the drafter accepted, exactly as the wearer said it. */
  said?: string;
  /** A screen that is not a sentence's result, such as the library home. */
  label?: string;
  /** One clause on what the tile shows. */
  does: string;
  widget?: Widget;
  home?: HomeState;
  /** The bordered row, when the fixture names one. */
  selected?: number;
  /** Draw the widget's panel over the body. */
  sidebar?: boolean;
  /** The instant the tile is drawn at, so a counting figure is stable between runs. */
  now?: number;
};

/** The glyph the text host marks its bordered row with: `›`, or `>` where the font lacks it. */
const CURSOR = glyphFor('cursor');

/** The fixed instant a tile without its own `now` is drawn at: a printed page must not drift. */
export const WALL_NOW = Date.parse('2026-11-26T18:00:00Z');

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const esc = (text: string): string => text.replace(/[&<>"]/g, (char) => ESCAPES[char]!);

/**
 * The two cells of a band line. The renderer holds a band's right cell open with a run
 * of spaces (`bandLine`), which is the only padding it has, so the widest run is the
 * gap; a line filled to the edges has no gap and comes back whole.
 */
export function bandCells(content: string): [string, string] {
  const runs = [...content.matchAll(/ {2,}/g)];
  if (!runs.length) return [content.trimEnd(), ''];
  const gap = runs.reduce((widest, run) => (run[0].length > widest[0].length ? run : widest));
  const at = gap.index!;
  return [content.slice(0, at).trimEnd(), content.slice(at + gap[0].length).trim()];
}

const span = (text: string, cls?: string): string =>
  `<span${cls ? ` class="${cls}"` : ''}>${esc(text)}</span>`;

function titleBand(content: string): string {
  const [left, right] = bandCells(content);
  return `<div class="band title">${span(left)}${right ? span(right) : ''}</div>`;
}

/**
 * The hint band: the renderer's own pairs, with the page indicator in the gutter when
 * it draws one. The gutter is taken from the renderer rather than guessed from the
 * line's spaces, because the pairs are separated by spaces too.
 */
function hintBand(content: string, indicator: string): string {
  const line = indicator && content.endsWith(indicator) ? content.slice(0, -indicator.length) : content;
  // One space per gap: the renderer's own string holds `hold` two spaces from `ask`, and a
  // band reads as a verb and a word, not as a run of spaces the browser collapses anyway.
  const pairs = line.split(HINT_SEPARATOR)
    .map((pair) => pair.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .map((pair) => span(pair))
    .join('');
  return `<div class="band hint">${pairs}${indicator ? span(indicator, 'gutter') : ''}</div>`;
}

/** One firmware-list row: the dim level every unselected row takes, and the border on one. */
function rowHtml(label: string, selected: boolean): string {
  return `<div class="row${selected ? ' sel' : ''}">${span(label)}</div>`;
}

/**
 * A text line's two cells, where the renderer holds one open with a run of spaces — the
 * only padding a band or a row has. A line whose run is only leading padding (a centred
 * figure line, the mark column on a checklist) is not a cell pair, and splitting it would
 * move text the renderer keeps centred.
 */
function splitCells(line: string): [string, string] | null {
  const gap = [...line.matchAll(/ {2,}/g)].at(-1);
  if (!gap) return null;
  const left = line.slice(0, gap.index).trimEnd();
  const right = line.slice(gap.index + gap[0].length).trim();
  return left && right ? [left, right] : null;
}

/** One text line, and whether it is the bordered row. */
function lineHtml(line: string, bordered: boolean): string {
  const content = bordered ? ` ${line.slice(CURSOR.length)}` : line;
  const cells = splitCells(content);
  const cls = `line${bordered ? ' sel' : ''}${cells ? ' cells' : ''}`;
  // A cell pair is a layout, not a padded string: the page's font gives a space a
  // different advance than the glass does, so reproducing the padding clips the value.
  if (cells) return `<div class="${cls}">${span(cells[0])}${span(cells[1])}</div>`;
  return `<div class="${cls}">${esc(content)}</div>`;
}

/** A container's rectangle, in the canvas units the page's `--u` already measures. */
const rect = (x: number, y: number, width: number, height?: number): string =>
  `left:calc(${x} * var(--u));top:calc(${y - BANDS.body.y} * var(--u));width:calc(${width} * var(--u))`
  + (height == null ? '' : `;height:calc(${height} * var(--u))`);

/** The body's containers, placed at the canvas coordinates the renderer gave them. */
function bodyHtml(page: LensPage, selected: number, prose: boolean): string {
  const out: string[] = [];
  for (const list of page.listObject ?? []) {
    const labels = list.itemContainer.itemName;
    const panel = list.containerName === 'sidebar';
    // A firmware list draws whole 40 px rows and is vertically centred when it holds fewer.
    const centre = Math.max(0, Math.round((list.height - labels.length * LIST_ROW_PX) / 2));
    // A rebuilt container puts its border on row 1, so the panel's bordered row is its top
    // one; the body's is the row the widget has selected.
    const rows = labels.map((label, i) => rowHtml(label, i === (panel ? 0 : selected))).join('');
    // A list container is its own height and clips what falls past it: a deck of six cards
    // in a five-row container shows five, exactly as the firmware does.
    out.push(`<div class="rows" style="${rect(list.xPosition, list.yPosition + centre, list.width, list.height)}">${rows}</div>`);
  }
  for (const box of page.textObject) {
    if (box.containerName !== 'body' && box.containerName !== 'sidebar') continue;
    // A prose container is one paragraph the firmware breaks at its own measured width.
    // The browser's font is wider than the glass's, so the page lets the paragraph wrap
    // here: the words are the renderer's, and a line that runs past its region is worse
    // than a break one word earlier. The reader tile is the one place the wall is not
    // break-exact — holding pretext's breaks would cost about 8% of the type size on the
    // 2026-11-27 capture (widest line 546 px against a 505 px region), which the wall does
    // not spend. Rows are the other case: they are laid out, not wrapped,
    // and the text host marks its bordered row with a cursor glyph and no box, which the
    // wall draws as the box so a press's target reads the same on every tile.
    const lines = prose
      ? box.content.split('\n').map((para) => `<div class="line prose">${esc(para)}</div>`).join('')
      : wrapLines(box.content, box.width - (box.paddingLength ?? 0))
        .map((line) => lineHtml(line, box.containerName === 'body' && line.startsWith(CURSOR)))
        .join('');
    out.push(`<div class="lines" style="${rect(box.xPosition, box.yPosition, box.width)}">${lines}</div>`);
  }
  for (const image of page.imageObject ?? []) {
    // The container clips the figure it is given rather than rescaling it, and a gray8 buffer
    // is one byte per pixel, so the frame is as wide as its own bytes say: a container the
    // panel narrowed shows the part of the figure that is left of it.
    const frame = { width: image.height ? image.data.length / image.height : image.width, height: image.height };
    out.push(`<img class="fig" alt="" style="${rect(image.xPosition, image.yPosition, image.width, image.height)}" src="${pngDataUri(frame.width, frame.height, image.data)}">`);
  }
  return `<div class="band body">${out.join('')}</div>`;
}

function caption(tile: WallTile): string {
  const lead = tile.said ? `<q>${esc(tile.said)}</q>` : `<span class="label">${esc(tile.label ?? '')}</span>`;
  return `<figcaption>${lead}<small>${esc(tile.does)}</small></figcaption>`;
}

export function tileHtml(tile: WallTile): string {
  if (!!tile.widget === !!tile.home) throw new Error('a wall tile is one widget or the home library, never both');
  if (!tile.said && !tile.label) throw new Error('a wall tile is captioned by the sentence that made it, or by a label');
  const now = tile.now ?? WALL_NOW;
  const page = tile.home ? homePage(tile.home) : renderPage(tile.widget!, now, 0, { sidebar: !!tile.sidebar });
  const selected = tile.home
    ? homeBorderRow(tile.home)
    : itemRow(tile.widget!, tile.selected ?? tile.widget!.selected ?? 0);
  const indicator = tile.home
    ? homePageIndicator(tile.home)
    : pageIndicatorFor(componentFor(tile.widget!), view(tile.widget!, now, 0), REGIONS.body);
  const prose = !tile.home && presenterOf(tile.widget!.type) === 'prose' && !tile.widget!.child;
  const band = (name: string): string => page.textObject.find((box) => box.containerName === name)?.content ?? '';
  const screen = `<div class="screen on">${titleBand(band('title'))}${bodyHtml(page, selected, prose)}${hintBand(band('hint'), indicator)}</div>`;
  return `<figure class="tile"><div class="lens">${screen}</div>${caption(tile)}</figure>`;
}

/**
 * The tiles the wall may draw. A `counter` fixture is dropped rather than redrawn: the
 * drafter can no longer author one, so a tile of it would advertise a capability the
 * product does not have. Returns the drawable tiles and the count it skipped.
 */
export function drawableTiles(tiles: readonly WallTile[]): { tiles: WallTile[]; skipped: number } {
  const kept = tiles.filter((tile) => tile.widget?.type !== 'counter');
  return { tiles: kept, skipped: tiles.length - kept.length };
}

/** The markup between the page's markers: one `<figure>` per tile, in fixture order. */
export function wallHtml(tiles: readonly WallTile[]): string {
  return drawableTiles(tiles).tiles.map(tileHtml).join('\n');
}
