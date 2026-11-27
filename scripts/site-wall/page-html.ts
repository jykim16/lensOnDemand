import {
  BANDS,
  HINT_SEPARATOR,
  LIST_ROW_PX,
  REGIONS,
  componentFor,
  homeBorderRow,
  homePage,
  homePageIndicator,
  itemRow,
  pageIndicatorFor,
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
  /** The sentence the drafter accepted, exactly as the wearer said it. */
  said?: string;
  /** A screen that is not a sentence's result, such as the library home. */
  label?: string;
  /** One clause on what the widget does, in the page's voice. */
  does: string;
  widget?: Widget;
  home?: HomeState;
  /** The instant the tile is drawn at, so a counting figure is stable between runs. */
  now?: number;
};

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
  const pairs = line.split(HINT_SEPARATOR).map((pair) => pair.trim()).filter(Boolean).map((pair) => span(pair)).join('');
  return `<div class="band hint">${pairs}${indicator ? span(indicator, 'gutter') : ''}</div>`;
}

/** One firmware-list row: the dim level every unselected row takes, and the border on one. */
function rowHtml(label: string, selected: boolean): string {
  return `<div class="row${selected ? ' sel' : ''}">${span(label)}</div>`;
}

/** The body's containers, placed at the canvas coordinates the renderer gave them. */
function bodyHtml(page: LensPage, selected: number): string {
  const out: string[] = [];
  for (const list of page.listObject ?? []) {
    const labels = list.itemContainer.itemName;
    // A firmware list draws five 40 px rows and is vertically centred when it holds fewer.
    const top = Math.max(0, Math.round((list.height - labels.length * LIST_ROW_PX) / 2));
    const rows = labels.map((label, i) => rowHtml(label, i === selected)).join('');
    out.push(`<div class="rows" style="top:calc(${top} * var(--u))">${rows}</div>`);
  }
  for (const box of page.textObject) {
    if (box.containerName !== 'body') continue;
    // Prose is one long paragraph in the container: the firmware wraps it at the width
    // it has, so the page wraps it with the package's own rule rather than clipping it.
    const lines = wrapLines(box.content, box.width - (box.paddingLength ?? 0))
      .map((line) => `<div class="line">${esc(line)}</div>`).join('');
    out.push(`<div class="lines" style="top:calc(${box.yPosition - BANDS.body.y} * var(--u))">${lines}</div>`);
  }
  for (const image of page.imageObject ?? []) {
    const box = `left:calc(${image.xPosition} * var(--u));top:calc(${image.yPosition - BANDS.body.y} * var(--u))`
      + `;width:calc(${image.width} * var(--u));height:calc(${image.height} * var(--u))`;
    out.push(`<img class="fig" alt="" style="${box}" src="${pngDataUri(image.width, image.height, image.data)}">`);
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
  const page = tile.home ? homePage(tile.home) : renderPage(tile.widget!, now, 0);
  const selected = tile.home
    ? homeBorderRow(tile.home)
    : itemRow(tile.widget!, tile.widget!.selected ?? 0);
  const indicator = tile.home
    ? homePageIndicator(tile.home)
    : pageIndicatorFor(componentFor(tile.widget!), view(tile.widget!, now, 0), REGIONS.body);
  const band = (name: string): string => page.textObject.find((box) => box.containerName === name)?.content ?? '';
  const screen = `<div class="screen on">${titleBand(band('title'))}${bodyHtml(page, selected)}${hintBand(band('hint'), indicator)}</div>`;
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
