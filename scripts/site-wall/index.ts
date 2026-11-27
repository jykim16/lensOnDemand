import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WALL_TILES } from './wall-tiles.js';
import { drawableTiles, wallHtml } from './page-html.js';

/**
 * Writes the landing page's widget wall between its markers:
 *
 *   pnpm site:wall
 *
 * Every tile comes out of `renderPage` / `homePage` in @lod/widget-spec — the same
 * functions the glasses call — so the page cannot show a screen the firmware would not
 * draw. The markup is checked in, which is why `pnpm build` never needs this script:
 * `apps/backend/test/landing-wall.test.ts` regenerates it and fails when it has drifted.
 */

const START = '<!-- site-wall:start';
const START_LINE = /<!-- site-wall:start[^>]*-->/;
const END = '<!-- site-wall:end -->';

const here = dirname(fileURLToPath(import.meta.url));
const pagePath = join(here, '..', '..', 'apps', 'backend', 'public', 'index.html');
const page = readFileSync(pagePath, 'utf8');

const open = page.search(START_LINE);
const marker = page.match(START_LINE);
if (open < 0 || !marker) throw new Error(`${pagePath} has no "${START}" marker`);
const close = page.indexOf(END, open + marker[0].length);
if (close < 0) throw new Error(`${pagePath} has no "${END}" marker after its start marker`);

const { skipped } = drawableTiles(WALL_TILES);
const wall = wallHtml(WALL_TILES);
const before = page.slice(0, open + marker[0].length);
const after = page.slice(close);
writeFileSync(pagePath, `${before}\n${wall}\n${after}`);

const drawn = drawableTiles(WALL_TILES).tiles.length;
console.log(`site:wall wrote ${drawn} tile${drawn === 1 ? '' : 's'}${skipped ? `, dropped ${skipped} counter tile${skipped === 1 ? '' : 's'}` : ''}`);
