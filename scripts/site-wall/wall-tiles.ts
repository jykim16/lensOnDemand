import { NOW, TILES, type Tile } from '../../apps/backend/src/site/wall-fixtures.js';
import type { WallTile } from './page-html.js';

/**
 * The wall's tiles: Frames' module, adapted and ordered. Nothing here writes a caption or
 * invents a screen — `says` and `note` come from `wall-fixtures.ts`, and the renderer
 * draws the widget. The only judgement this file holds is which order the page shows
 * them in, and one label: home is not a sentence's result, so it is never quoted.
 */

/**
 * Display order, top left to bottom right: what a widget can be, then where they live.
 * Ids, never indices, because a fixture can be inserted anywhere in Frames' module.
 * The three figures are deliberately not adjacent: a wall that reads as an inventory
 * reads as a spec sheet rather than a product. `presence` is the one fixture the order
 * did not name; it follows the enum-format tile it belongs beside.
 */
export const WALL_ORDER = [
  'countdown', 'panel', 'clock', 'stopwatch',
  'checklist', 'packing', 'score', 'rating', 'grades', 'presence', 'inbox',
  'deck', 'text', 'reader',
  'home',
] as const;

/** Home is the saved library, not a request: its caption names the screen instead. */
export const HOME_LABEL = 'the library you come back to';

/**
 * One clause per tile, in the page's own voice, matching the `Try saying` lines. The
 * module's `note` is written for the spec ("a bool per row", "enum domain again"), which
 * is the right register for the code and the wrong one for a visitor, so the sentences
 * come from Frames and the clause is the page's. A fixture with no clause stops the
 * generator rather than shipping uncaptioned.
 */
const CLAUSE: Record<string, string> = {
  countdown: 'a countdown you can pause and add minutes to',
  panel: 'the widget\u2019s own actions on a panel over the body',
  clock: 'the time, drawn by the same figure as the timer',
  stopwatch: 'time taken, with the laps you recorded',
  checklist: 'rows you tick as you go',
  packing: 'a list longer than the screen, with arrows for the rest',
  score: 'one number per player that a tap moves',
  rating: 'the same scores drawn as pips',
  presence: 'a closed set of answers, one row each',
  grades: 'one letter per class',
  inbox: 'Gmail\u2019s three newest, once it\u2019s connected',
  deck: 'cards whose answers open on the panel',
  text: 'one short answer',
  reader: 'pages you turn with a press',
  home: 'your saved widgets, opened by name with no wait',
};

function clauseFor(tile: Tile): string {
  const clause = CLAUSE[tile.id];
  if (!clause) throw new Error(`site-wall: no page clause for tile "${tile.id}"`);
  return clause;
}

export function wallTiles(tiles: readonly Tile[] = TILES): WallTile[] {
  const rank = new Map<string, number>(WALL_ORDER.map((id, at) => [id, at]));
  const ordered = [...tiles].sort((a, b) => (rank.get(a.id) ?? WALL_ORDER.length) - (rank.get(b.id) ?? WALL_ORDER.length));
  return ordered.map((tile) => ({
    id: tile.id,
    said: tile.provenance === 'fixture' ? undefined : tile.says,
    label: tile.provenance === 'fixture' ? HOME_LABEL : undefined,
    does: clauseFor(tile),
    widget: tile.widget,
    home: tile.home,
    selected: tile.selected,
    sidebar: tile.sidebar,
    // The module pins the clock so the checked-in markup does not drift between runs.
    now: NOW,
  }));
}

export const WALL_TILES: WallTile[] = wallTiles();
