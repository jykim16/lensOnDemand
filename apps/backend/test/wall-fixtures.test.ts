import { describe, expect, it } from 'vitest';
import { homePage, WidgetSchema, withDefaults } from '@lod/widget-spec';
import { TILES } from '../src/site/wall-fixtures.js';

/**
 * The widget wall's tile set, held to the schema. The tiles are marketing copy that ships
 * outside this repository (the widget wall), so a fixture that stops being a legal widget has
 * to fail here rather than on a page: every tile is either a widget that parses and takes the
 * defaults with no throw, or the home library, which parses as a page.
 */

describe('the widget wall fixtures', () => {
  it('captions every tile', () => {
    for (const tile of TILES) {
      expect(typeof tile.says, tile.id).toBe('string');
      expect(tile.says.trim(), tile.id).not.toBe('');
      expect(tile.note.trim(), tile.id).not.toBe('');
    }
  });

  it('gives every tile a widget or the home library, and one anchor id each', () => {
    for (const tile of TILES) {
      expect(!!tile.widget !== !!tile.home, tile.id).toBe(true);
    }
    expect(new Set(TILES.map((t) => t.id)).size).toBe(TILES.length);
  });

  it('parses every widget tile as a Widget, with the defaults applied', () => {
    const widgets = TILES.filter((tile) => tile.widget);
    expect(widgets.length).toBeGreaterThan(0);
    for (const tile of widgets) {
      const widget = withDefaults(WidgetSchema.parse(tile.widget));
      expect(widget.id, tile.id).toBe(tile.widget!.id);
      expect(widget.bindings, tile.id).toBeTypeOf('object');
    }
  });

  it('draws the home library', () => {
    const home = TILES.find((tile) => tile.home);
    expect(home?.id).toBe('home');
    const page = homePage(home!.home!);
    expect(page.textObject.length).toBeGreaterThan(0);
  });
});
