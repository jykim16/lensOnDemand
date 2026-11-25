import { getTextWidth } from '@evenrealities/pretext';
import { describe, expect, it } from 'vitest';
import {
  CELL_PLACEHOLDER, cellAlignFor, cellText, fit, FORMATS, formatNameFor, GLYPHS, glyph, glyphFor, INNER_W,
  renderPage, WidgetSchema, withDefaults, type Domain, type Item,
} from './index.js';

/**
 * The format registry (widget-types.md §4.3): pure functions, one shared fitter, and no
 * way to render the firmware's missing-glyph box.
 */

const item = (spec: Record<string, unknown> = {}): Item =>
  WidgetSchema.parse({ id: 'w', type: 'list', title: 't', bindings: {}, items: [{ id: 'a', label: 'row', ...spec }] }).items![0]!;

const bool: Domain = { kind: 'bool' };
const rating: Domain = { kind: 'range', min: 0, max: 5, step: 1 };
const score: Domain = { kind: 'range', min: 0, max: 99, step: 1 };
const presence: Domain = {
  kind: 'enum',
  options: [{ id: 'free', label: 'available', glyph: '●' }, { id: 'busy', label: 'busy', glyph: '◐' }, { id: 'away', label: 'away' }],
};
const grade: Domain = { kind: 'enum', options: ['a', 'b', 'c', 'd', 'f'].map((l) => ({ id: l, label: l.toUpperCase() })) };

const wide = (name: string, value: unknown, domain?: Domain) =>
  cellText(item({ value, ...(domain ? { domain } : {}), format: name }), INNER_W, domain);

describe('the nine formats, by the names the lens is briefed on', () => {
  it('registers exactly the set §4.3 names', () => {
    expect(Object.keys(FORMATS).sort()).toEqual(
      ['bar', 'clock', 'duration', 'enumLabel', 'glyphPair', 'integer', 'letter', 'percent', 'pips'],
    );
  });

  it('glyphPair draws the bool’s pair, or an enum option’s own glyph', () => {
    expect(wide('glyphPair', true, bool)).toBe(glyphFor('done'));
    expect(wide('glyphPair', false, bool)).toBe(glyphFor('open'));
    expect(wide('glyphPair', 'free', presence)).toBe('●');
    expect(wide('glyphPair', 'away', presence)).toBe('away');
  });

  it('falls back to the option’s word when an authored glyph is not in the font', () => {
    const odd: Domain = {
      kind: 'enum',
      options: [{ id: 'x', label: 'busy', glyph: '▸' }, { id: 'y', label: 'away', glyph: '●' }],
    };
    // ▸ (U+25B8) is one of the codepoints the firmware font lacks; ● is in it.
    expect(cellText(item({ value: 'x', domain: odd, format: 'glyphPair' }), INNER_W, odd)).toBe('busy');
    expect(cellText(item({ value: 'y', domain: odd, format: 'glyphPair' }), INNER_W, odd)).toBe('●');
  });

  it('integer is a whole number and nothing else', () => {
    expect(wide('integer', 12, score)).toBe('12');
    expect(wide('integer', 3.6, rating)).toBe('4');
    expect(wide('integer', undefined, score)).toBe(CELL_PLACEHOLDER);
  });

  it('pips fills a small range, and falls back to the number when the range has no ends', () => {
    // A 0..5 rating is five pips, the way a star rating reads: 5 is all of them full.
    expect(wide('pips', 2, rating)).toBe('●●○○○');
    expect(wide('pips', 0, rating)).toBe('○○○○○');
    expect(wide('pips', 5, rating)).toBe('●●●●●');
    // A legacy score has no ends, so there is no fraction to fill: it draws as the number.
    const unbounded: Domain = { kind: 'range', min: 0, max: Infinity, step: 1 };
    expect(cellText(item({ value: 140, format: 'pips' }), INNER_W, unbounded)).toBe('140');
  });

  it('letter is the grade’s letter, uppercased', () => {
    expect(wide('letter', 'b', grade)).toBe('B');
    expect(wide('letter', 'f', grade)).toBe('F');
  });

  it('bar draws a proportional bar out of the rail glyphs, sized to its cell', () => {
    const half = wide('bar', 2.5, rating);
    expect([...half].filter((c) => c === glyphFor('railOn'))).toHaveLength(6);
    expect([...half].filter((c) => c === glyphFor('railOff')).length).toBeGreaterThan(0);
    const narrow = cellText(item({ value: 2.5, domain: rating, format: 'bar' }), 60, rating);
    expect(getTextWidth(narrow)).toBeLessThanOrEqual(60);
    expect([...narrow].length).toBeLessThan([...half].length);
  });

  it('clock reads seconds since midnight as a time of day', () => {
    expect(wide('clock', 9 * 3600 + 5 * 60)).toBe('9:05');
    expect(wide('clock', 14 * 3600 + 30 * 60)).toBe('14:30');
    expect(wide('clock', 24 * 3600)).toBe('0:00');
  });

  it('duration reads seconds as a length of time', () => {
    expect(wide('duration', 720)).toBe('12:00');
    expect(wide('duration', 3900)).toBe('1:05:00');
    expect(wide('duration', 0)).toBe('00:00');
  });

  it('percent is a share of the range, or the number as it stands', () => {
    expect(wide('percent', 2.5, rating)).toBe('50%');
    expect(wide('percent', 42)).toBe('42%');
  });

  it('enumLabel says the option in words', () => {
    expect(wide('enumLabel', 'free', presence)).toBe('available');
    expect(wide('enumLabel', 'away', presence)).toBe('away');
  });

  it('accepts the spec’s hyphenated spelling of enumLabel', () => {
    expect(cellText(item({ value: 'free', domain: presence, format: 'enum-label' }), INNER_W, presence)).toBe('available');
  });
});

describe('the format decides where its cell sits', () => {
  it('leads a marker a wearer scans down, trails a value compared across rows', () => {
    // §4.3 (amended 2026-11-25): a checklist's mark and a rating's pips lead, because the
    // eye scans that column to find the one that differs; everything else is a value and
    // sits right-aligned at the row's end, where it lines up with the row above it.
    expect(cellAlignFor('glyphPair', bool)).toBe('lead');
    expect(cellAlignFor('pips', rating)).toBe('lead');
    for (const name of ['integer', 'letter', 'percent', 'enumLabel'] as const) {
      expect(cellAlignFor(name)).toBe('trail');
    }
    // An enum's pair is a status word, not a checkbox.
    expect(cellAlignFor('glyphPair', presence)).toBe('trail');
    expect(cellAlignFor('enum-label', presence)).toBe('trail');
  });

  it('places both on the line the host draws', () => {
    const checklist = WidgetSchema.parse({
      id: 'c', type: 'checklist', title: 'groceries', selected: 0,
      bindings: {}, items: [{ id: 'a', label: 'milk' }],
    });
    const lead = renderPage(withDefaults(checklist)).textObject.find((t) => t.containerName === 'body')!.content;
    expect(lead.startsWith(`${glyphFor('cursor')} ${glyphFor('open')} milk`)).toBe(true);

    const graded = WidgetSchema.parse({
      id: 'g', type: 'list', title: 'grades', selected: 0, bindings: {},
      items: [{ id: 'a', label: 'algebra', value: 'a', format: 'letter', domain: grade }],
    });
    const trail = renderPage(withDefaults(graded)).textObject.find((t) => t.containerName === 'body')!.content;
    expect(trail.trimEnd()).toMatch(/algebra +A$/);
    expect(getTextWidth(trail)).toBeLessThanOrEqual(INNER_W);
  });
});

describe('a row with no format draws the one its domain implies', () => {
  it('picks the default per domain', () => {
    expect(formatNameFor(item({ done: true }))).toBe('glyphPair');
    expect(formatNameFor(item({ value: 3 }))).toBe('integer');
    expect(formatNameFor(item({ value: 'b', domain: grade }))).toBe('enumLabel');
    expect(formatNameFor(item({}))).toBeNull();
    // A row's own name wins.
    expect(formatNameFor(item({ value: 2.5, domain: rating, format: 'pips' }))).toBe('pips');
  });

  it('draws a named format without a domain, and no cell without either', () => {
    expect(cellText(item({ value: 3, format: 'duration' }), INNER_W)).toBe('00:03');
    expect(cellText(item({ value: 'plain' }), INNER_W)).toBe('plain');
    expect(cellText(item({}), INNER_W)).toBe('');
  });
});

describe('one fitter, and no missing glyph', () => {
  it('shrinks any format’s text to the cell it was given', () => {
    for (const [name, value, domain] of [
      ['enumLabel', 'available', presence], ['integer', 123456, score], ['duration', 3900, undefined],
    ] as const) {
      const narrow = cellText(item({ value, ...(domain ? { domain } : {}), format: name }), 20, domain);
      expect(getTextWidth(narrow)).toBeLessThanOrEqual(20);
    }
    const cut = fit('a long word', 30);
    expect(cut.endsWith(glyphFor('ellipsis'))).toBe(true);
    expect(getTextWidth(cut)).toBeLessThanOrEqual(30);
  });

  it('resolves every glyph a format uses through the table, with its ASCII fallback', () => {
    // A format can only ask for a glyph by name; glyphFor falls back to the ASCII word on
    // a font that lacks it, so no format can draw the firmware's placeholder box.
    for (const name of ['done', 'open', 'railOn', 'railOff', 'cursor'] as const) {
      expect(GLYPHS[name].ascii.length).toBeGreaterThan(0);
      expect(glyphFor(name).length).toBeGreaterThan(0);
      expect(glyph(name, true)).toBe(GLYPHS[name].ascii);
    }
  });
});
