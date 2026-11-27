import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { WALL_TILES } from './fixtures.js';
import { drawableTiles, wallHtml, type WallTile } from './page-html.js';

/**
 * The wall is checked in, so nothing at deploy time regenerates it. This test is the
 * thing that keeps it from drifting: it draws the page from the fixtures again and
 * compares the result with the markup between the markers in index.html.
 */
const landing = readFileSync(fileURLToPath(new URL('../../apps/backend/public/index.html', import.meta.url).href), 'utf8');
const block = landing.match(/<!-- site-wall:start[^>]*-->([\s\S]*?)<!-- site-wall:end -->/);

describe('landing page widget wall', () => {
  it('is exactly what the generator draws from the fixtures', () => {
    expect(block, 'the wall markers are missing from index.html').not.toBeNull();
    expect(block![1]!.trim()).toBe(wallHtml(WALL_TILES).trim());
  });

  it('drops a counter fixture rather than advertising a type the drafter cannot author', () => {
    const counter = { does: 'a counter', widget: { type: 'counter' } } as unknown as WallTile;
    expect(drawableTiles([counter]).tiles).toEqual([]);
    expect(drawableTiles(WALL_TILES).skipped).toBe(0);
  });

  it('quotes only the tiles that came from a sentence', () => {
    const tiles = block![1]!;
    expect(tiles.match(/<q>/g) ?? []).toHaveLength(WALL_TILES.filter((tile) => tile.said).length);
  });
});
