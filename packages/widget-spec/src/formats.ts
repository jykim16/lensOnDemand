import { getTextWidth } from '@evenrealities/pretext';
import { cellsIn, enumOption, fractionIn, itemDomain, itemValue, type EnumDomain } from './domains.js';
import type { Domain, Item, Value } from './schema.js';
import { fitWords, glyphFor, safeGlyph } from './render/text.js';
import { fmtClock } from './render/watch.js';

/**
 * The format registry (widget-types.md §4.3): pure functions that turn a value into the
 * text of a cell. A format knows nothing about rows, borders or the canvas; it is handed
 * a value, the domain it lives in and the width it may occupy, and it returns text that
 * already fits.
 *
 * Every format honours `fit`, the one shared fitter, so a narrower region (a sidebar, a
 * split body later) shrinks a cell instead of needing a special case here, and a glyph a
 * format needs comes from GLYPHS through `glyphFor`, so a codepoint the G2 font lacks
 * falls back to its ASCII word rather than drawing Even's missing-glyph box.
 */

/** What a format is handed: the value on its own is not enough, since a cell has a width. */
export type CellContext = {
  /** Pixels the cell may occupy. A format that overflows is a format that is wrong. */
  width: number;
  domain?: Domain;
  item: Item;
};

/** The shared fitter: the text when it fits, otherwise cut at a word boundary with a measured ellipsis. */
export function fit(text: string, width: number): string {
  return getTextWidth(text) <= width ? text : fitWords(text, width);
}

/** What a cell says before its data has arrived (widget-types.md §2): a hole, not a zero. */
export const CELL_PLACEHOLDER = '—';

/** One format: the value, and everything it needs to draw itself. Never overflows `fit`. */
export type CellFormatter = (value: Value | undefined, ctx: CellContext) => string;

const number = (value: Value | undefined): number | null => {
  if (value == null) return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
};

const enumOf = (domain: Domain | undefined): EnumDomain | undefined =>
  domain?.kind === 'enum' ? domain : undefined;

/**
 * `●`/`○`: the bool's pair, or the enum option's own glyph when it has one. An authored
 * glyph is drawn only if the font has it; otherwise the option's word stands in, so a
 * domain cannot smuggle a missing glyph onto the panel.
 */
const glyphPair: CellFormatter = (value, { domain }) => {
  const options = enumOf(domain);
  if (options) {
    const option = enumOption(options, value);
    if (!option) return '';
    return option.glyph ? safeGlyph(option.glyph, option.label) : option.label;
  }
  return glyphFor(value === true ? 'done' : 'open');
};

/** A whole number, and nothing else: a scoreboard's cell. */
const integer: CellFormatter = (value, ctx) => {
  const n = number(value);
  return n == null ? CELL_PLACEHOLDER : fit(String(Math.round(n)), ctx.width);
};

/** `●●●○○`: a small finite range as pips, falling back to the number when it has no ends. */
const pips: CellFormatter = (value, ctx) => {
  const cells = cellsIn(ctx.domain);
  if (cells == null || cells > 12) return integer(value, ctx);
  const frac = fractionIn(ctx.domain, value) ?? 0;
  const filled = Math.round(frac * (cells - 1));
  return fit(glyphFor('done').repeat(filled) + glyphFor('open').repeat(cells - 1 - filled), ctx.width);
};

/** A letter grade's cell: the enum option's first letter, uppercased. */
const letter: CellFormatter = (value, ctx) => {
  const options = enumOf(ctx.domain);
  const option = options && enumOption(options, value);
  if (!option) return integer(value, ctx);
  return fit(option.label.slice(0, 1).toUpperCase(), ctx.width);
};

/** `━━━───`: a finite range as a bar sized to the cell it was given. */
const bar: CellFormatter = (value, ctx) => {
  const frac = fractionIn(ctx.domain, value);
  if (frac == null) return integer(value, ctx);
  const one = getTextWidth(glyphFor('railOn'));
  const cells = Math.max(1, Math.min(12, Math.floor(ctx.width / Math.max(1, one))));
  const on = Math.round(frac * cells);
  return fit(glyphFor('railOn').repeat(on) + glyphFor('railOff').repeat(cells - on), ctx.width);
};

/**
 * A time of day, from seconds since midnight, in 24-hour form (`9:05`, `14:30`). It is
 * unambiguous on glass and needs no glyph the font may lack.
 */
const clock: CellFormatter = (value, ctx) => {
  const n = number(value);
  if (n == null) return CELL_PLACEHOLDER;
  const sec = ((Math.round(n) % 86_400) + 86_400) % 86_400;
  const h = Math.floor(sec / 3600);
  const m = String(Math.floor((sec % 3600) / 60)).padStart(2, '0');
  return fit(`${h}:${m}`, ctx.width);
};

/** A length of time, from seconds: `12:00`, `1:05:00` — the timer's own clock. */
const duration: CellFormatter = (value, ctx) => {
  const n = number(value);
  return n == null ? CELL_PLACEHOLDER : fit(fmtClock(n), ctx.width);
};

/** Share of a finite range, or the number itself as a percentage: `42%`. */
const percent: CellFormatter = (value, ctx) => {
  const frac = fractionIn(ctx.domain, value);
  const pct = frac != null ? Math.round(frac * 100) : number(value);
  return pct == null ? CELL_PLACEHOLDER : fit(`${Math.round(pct)}%`, ctx.width);
};

/** An enum option's words: `available`, `busy`, `away`. */
const enumLabel: CellFormatter = (value, ctx) => {
  const options = enumOf(ctx.domain);
  const option = options && enumOption(options, value);
  if (option) return fit(option.label, ctx.width);
  return value == null ? '' : fit(String(value), ctx.width);
};

/**
 * The registry, by name. The names are the contract the lens and the studio brief against
 * (§4.3), so they are lowercase words and nothing else: `enum-label` is accepted as a
 * spelling of `enumLabel`, because the spec writes it with a hyphen.
 */
export const FORMATS = { glyphPair, integer, pips, letter, bar, clock, duration, percent, enumLabel } as const;
export type FormatName = keyof typeof FORMATS;

/** Look a format up by name, accepting `enum-label` and `enum_label` for `enumLabel`. */
export function formatNamed(name: string | undefined): CellFormatter | undefined {
  if (!name) return undefined;
  const key = name.replace(/[-_\s]+/g, '').toLowerCase();
  return Object.entries(FORMATS).find(([n]) => n.toLowerCase() === key)?.[1];
}

/** The format a row draws with when it names none: the domain picks one (§4.4's table). */
export function defaultFormat(domain: Domain | undefined): FormatName | undefined {
  switch (domain?.kind) {
    case 'bool':
      return 'glyphPair';
    case 'range':
      return 'integer';
    case 'enum':
      return 'enumLabel';
    default:
      return undefined;
  }
}

/**
 * Where a format's cell sits on its line (widget-types.md §4.3, amended 2026-11-25): the
 * format's decision, not the host's.
 *
 * `lead` is for the two formats a wearer scans *down* the left edge to find the one that
 * differs — a checklist's mark and a rating's pips — and `trail` is for values compared
 * *across* rows, which only read if they line up: a score, a grade, a share, a status, a
 * time. A status that led would read like a checkbox.
 *
 * `bar` and the value formats follow the comparison rule; a bar's cells are one width by
 * construction, so leading it would draw the same line.
 */
export type CellAlign = 'lead' | 'trail';

export function cellAlignFor(name: string | null, domain?: Domain): CellAlign {
  const key = (name ?? '').replace(/[-_\s]+/g, '').toLowerCase();
  // A bool's pair is a marker; an enum's pair is a status word or glyph, which is a value.
  if (key === 'glyphpair') return domain?.kind === 'bool' || domain === undefined ? 'lead' : 'trail';
  if (key === 'pips' || key === 'bar') return 'lead';
  return 'trail';
}

/**
 * The name of the format a row draws with: the row's own when it names one, else the
 * widget's (`format`, which a sidebar row can point, §4.7), else the one its domain
 * implies. Null when it draws no cell.
 */
export function formatNameFor(item: Item, domain = itemDomain(item), widgetFormat?: string): string | null {
  if (item.format) return item.format;
  // A name the registry does not know is not a format, so it falls through to the domain's.
  if (widgetFormat && formatNamed(widgetFormat)) return widgetFormat;
  return defaultFormat(domain) ?? null;
}

/**
 * A row's cell text, in `width` pixels: the row's own format when it names one, else the
 * widget's, else the one its domain implies, else the value as it stands. Always already
 * fitted.
 */
export function cellText(item: Item, width: number, domain = itemDomain(item), widgetFormat?: string): string {
  const value = itemValue(item);
  const formatter = formatNamed(item.format) ?? formatNamed(widgetFormat) ?? formatNamed(defaultFormat(domain));
  if (!formatter) return value == null ? '' : fit(String(value), width);
  return formatter(value, { width, domain, item });
}
