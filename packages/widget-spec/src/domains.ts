import type { Domain, EnumOption, Item, Value, Widget } from './schema.js';

/**
 * The value algebra of a row (widget-types.md §4.1). A domain says which values a row
 * may take and which way "next" is; everything else — the transition engine, the
 * formats, the state indicator — asks here instead of switching over a cell kind.
 *
 * `done` on a checklist item and a bare numeric `value` on a scoreboard row are the
 * spellings widgets already carry. They map onto a `bool` and a `range` domain through
 * the defaults below, so a widget stored before domains existed parses, moves and draws
 * the way it always did, and nothing in the Durable Object needs migrating.
 */

/**
 * The domain a legacy scored row lives in. A stored scoreboard never said where its
 * score stops, so it does not stop: an unbounded range keeps `item.add` counting in both
 * directions exactly as it did, and formats that need a span (bar, percent, pips) fall
 * back to the plain number when the domain has no finite ends.
 */
const LEGACY_RANGE: Domain = {
  kind: 'range',
  min: Number.NEGATIVE_INFINITY,
  max: Number.POSITIVE_INFINITY,
  step: 1,
};

export type RangeDomain = Extract<Domain, { kind: 'range' }>;
export type EnumDomain = Extract<Domain, { kind: 'enum' }>;

/**
 * The domain of one row, on the widget it is drawn on: a checklist's rows are bools even
 * when a row never said `done`, because the widget type is what makes them a checklist.
 * Everything that moves or draws a row asks this rather than the row alone.
 */
export function rowDomain(w: Widget, it: Item): Domain | undefined {
  if (w.type === 'checklist') return it.domain ?? { kind: 'bool' };
  return itemDomain(it);
}

/** The domain a row's value lives in: its own, or the one its legacy fields imply. */
export function itemDomain(it: Item): Domain | undefined {
  if (it.domain) return it.domain;
  if (it.done !== undefined) return { kind: 'bool' };
  if (typeof it.value === 'number') return LEGACY_RANGE;
  return undefined;
}

/** The row's value: `value` when it has one, else the checklist's `done`. */
export function itemValue(it: Item): Value | undefined {
  return it.value !== undefined ? it.value : it.done;
}

/** Does this row carry something a transition can move? (§4.5's "value row") */
export function hasValue(it: Item): boolean {
  return itemDomain(it) !== undefined;
}

/** The checklist's question, in one place: is this row done? */
export function isDone(it: Item): boolean {
  return itemValue(it) === true;
}

/** The option an enum row's value names, or the option a label names. */
export function enumOption(domain: EnumDomain, value: Value | undefined): EnumOption | undefined {
  const key = typeof value === 'string' ? value : undefined;
  return domain.options.find((o) => o.id === key) ?? domain.options.find((o) => o.label === key);
}

/** How many steps an enum has, and where its current value sits in it. */
function enumIndex(domain: EnumDomain, value: Value | undefined): number {
  const at = domain.options.findIndex((o) => o.id === value);
  return at < 0 ? -1 : at;
}

/** Trimming float noise off a stepped value: 0.30000000000000004 is not a value anyone reads. */
function clean(n: number): number {
  return Number.isFinite(n) ? Number(n.toFixed(6)) : n;
}

/** The grid a range domain's values sit on, starting at its minimum. */
function rangeCells(domain: RangeDomain): number {
  return Math.floor((domain.max - domain.min) / domain.step) + 1;
}

/** One step inside a range: clamp at the ends, or wrap past them when the domain says so. */
function stepRange(domain: RangeDomain, value: Value | undefined, dir: 1 | -1): number {
  const from = typeof value === 'number' && Number.isFinite(value) ? value : undefined;
  if (from === undefined) {
    // A range with nothing in it yet starts inside it rather than at an unwritten end.
    return Number.isFinite(domain.min) ? domain.min : dir > 0 ? domain.step : -domain.step;
  }
  const next = clean(from + dir * domain.step);
  if (domain.wrap && Number.isFinite(domain.min) && Number.isFinite(domain.max)) {
    const cells = rangeCells(domain);
    const at = Math.round((next - domain.min) / domain.step);
    return clean(domain.min + (((at % cells) + cells) % cells) * domain.step);
  }
  return clean(Math.min(domain.max, Math.max(domain.min, next)));
}

/** One step inside an enum: the next or previous option, clamped or wrapped. */
function stepEnum(domain: EnumDomain, value: Value | undefined, dir: 1 | -1): string {
  const at = enumIndex(domain, value);
  if (at < 0) return (dir > 0 ? domain.options[0]! : domain.options[domain.options.length - 1]!).id;
  const next = at + dir;
  if (domain.wrap) return domain.options[(next + domain.options.length) % domain.options.length]!.id;
  return domain.options[Math.min(domain.options.length - 1, Math.max(0, next))]!.id;
}

/**
 * Move a value one step inside its domain, forward or back (§4.2 `value.next` /
 * `value.prev`). A bool toggles either way — the click toggles and the double click
 * toggles back — because a checkbox has no other direction.
 */
export function stepIn(domain: Domain, value: Value | undefined, dir: 1 | -1): Value {
  switch (domain.kind) {
    case 'bool':
      return value !== true;
    case 'range':
      return stepRange(domain, value, dir);
    case 'enum':
      return stepEnum(domain, value, dir);
  }
}

/** Coerce a value a plugin set outright (§4.2 `value.set`) into its domain, or nothing it cannot hold. */
export function coerceIn(domain: Domain, value: Value): Value | undefined {
  switch (domain.kind) {
    case 'bool':
      return value === true || value === 'true' ? true : value === false || value === 'false' ? false : undefined;
    case 'range': {
      const n = typeof value === 'number' ? value : Number(value);
      if (!Number.isFinite(n)) return undefined;
      return clean(Math.min(domain.max, Math.max(domain.min, n)));
    }
    case 'enum': {
      const option = enumOption(domain, value);
      return option?.id;
    }
  }
}

/** How far through a finite range a value sits, 0..1, or null when the domain has no span. */
export function fractionIn(domain: Domain | undefined, value: Value | undefined): number | null {
  if (domain?.kind !== 'range') return null;
  const { min, max } = domain;
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return null;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.min(1, Math.max(0, (n - min) / (max - min)));
}

/** How many cells a finite range has (a 0..5 rating has 6), or null when it has no span. */
export function cellsIn(domain: Domain | undefined): number | null {
  if (domain?.kind !== 'range') return null;
  if (!Number.isFinite(domain.min) || !Number.isFinite(domain.max) || domain.max < domain.min) return null;
  return Math.floor((domain.max - domain.min) / domain.step) + 1;
}
