import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { WidgetSchema, withDefaults } from '@lod/widget-spec';
import { TILES } from '../../apps/backend/src/site/wall-fixtures.js';
import { drawableTiles, wallHtml, type WallTile } from './page-html.js';
import { HOME_LABEL, WALL_TILES, wallTiles } from './wall-tiles.js';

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

  it('draws the same bytes twice, so a regeneration is a no-op', () => {
    expect(wallHtml(wallTiles())).toBe(wallHtml(wallTiles()));
  });

  it('shows every fixture tile once, in the page order', () => {
    const ids = WALL_TILES.map((tile) => tile.id);
    expect([...ids].sort()).toEqual(TILES.map((tile) => tile.id).sort());
    expect(ids[0]).toBe('countdown');
    expect(ids.at(-1)).toBe('home');
  });

  it('lays a value cell out as a cell, never as padded spaces', () => {
    const lines = [...block![1]!.matchAll(/<div class="line[^"]*">([\s\S]*?)<\/div>/g)]
      .map((match) => match[1]!.replace(/<[^>]+>/g, ''));
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      const body = line.replace(/^ +/, '');
      expect(body, `"${line.trim()}" holds a cell open with spaces`).not.toMatch(/ {2,}/);
    }
    expect(block![1]).toContain('line cells');
  });

  it('prints a hint pair with one space per gap', () => {
    for (const hint of block![1]!.matchAll(/<div class="band hint">([\s\S]*?)<\/div>/g)) {
      expect(hint[1], `"${hint[1]}" holds a gap open with spaces`).not.toMatch(/ {2,}/);
    }
  });

  it('draws only legal widgets, through the schema the lens reads', () => {
    for (const tile of TILES) {
      if (!tile.widget) continue;
      expect(() => withDefaults(WidgetSchema.parse(tile.widget)), tile.id).not.toThrow();
    }
  });

  it('names every widget in the wearer\'s lowercase', () => {
    for (const tile of TILES) {
      const title = tile.widget?.title;
      if (!title) continue;
      const first = title.split(/[^A-Za-z]+/).filter(Boolean)[0] ?? '';
      if (!/^[A-Z]/.test(first)) continue;
      // A capital is allowed only where the caption itself names that word, such as a place.
      expect(tile.says.includes(first), `"${title}" opens with "${first}", which its caption does not name`).toBe(true);
    }
  });

  it('drops a counter fixture rather than advertising a type the drafter cannot author', () => {
    const counter = { does: 'a counter', widget: { type: 'counter' } } as unknown as WallTile;
    expect(drawableTiles([counter]).tiles).toEqual([]);
    expect(drawableTiles(WALL_TILES).skipped).toBe(0);
  });

  it('quotes the sentences and labels the one screen that was not said', () => {
    const tiles = block![1]!;
    const quoted = tiles.match(/<q>/g) ?? [];
    expect(quoted).toHaveLength(TILES.filter((tile) => tile.provenance !== 'fixture').length);
    expect(tiles).toContain(HOME_LABEL);
    expect(tiles).not.toContain('<q>show me my widgets</q>');
  });
});
