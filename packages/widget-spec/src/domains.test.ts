import { describe, expect, it } from 'vitest';
import {
  cellsIn, coerceIn, fractionIn, hasValue, isDone, itemDomain, itemValue, rowDomain, stepIn,
  WidgetSchema, withDefaults, type Domain, type Item, type Widget,
} from './index.js';

/**
 * The value algebra (widget-types.md §4.1): a domain says which values a row may take,
 * and the legacy spellings a stored widget already carries map onto it through defaults.
 */

const item = (spec: Record<string, unknown>) => WidgetSchema.parse({
  id: 'w', type: 'list', title: 't', bindings: {}, items: [{ id: 'a', label: 'row', ...spec }],
}).items![0]!;

const widget = (spec: Record<string, unknown>): Widget => withDefaults(WidgetSchema.parse({ bindings: {}, ...spec }));
const rating: Domain = { kind: 'range', min: 0, max: 5, step: 1 };
const grade: Domain = { kind: 'enum', options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }, { id: 'c', label: 'C' }] };

describe('stored widgets map onto domains with no migration', () => {
  it('reads a checklist’s done as a bool and a score as a range', () => {
    expect(itemDomain(item({ done: true }))).toEqual({ kind: 'bool' });
    expect(itemDomain(item({ value: 7 }))).toMatchObject({ kind: 'range', step: 1 });
    expect(itemDomain(item({}))).toBeUndefined();
  });

  it('reads the value behind either spelling', () => {
    expect(itemValue(item({ done: true }))).toBe(true);
    expect(itemValue(item({ done: false }))).toBe(false);
    expect(itemValue(item({ value: 4 }))).toBe(4);
    expect(itemValue(item({ value: true }))).toBe(true);
  });

  it('makes every row of a checklist a bool row, whether or not it said done', () => {
    const checklist = widget({ id: 'c', type: 'checklist', title: 'groceries', items: [{ id: 'a', label: 'eggs' }, { id: 'b', label: 'milk', done: true }] });
    expect(checklist.items!.map((it) => rowDomain(checklist, it))).toEqual([{ kind: 'bool' }, { kind: 'bool' }]);
    expect(checklist.items!.map(isDone)).toEqual([false, true]);
    // A list is not a checklist: its rows carry values only when they say so.
    const list = widget({ id: 'l', type: 'list', title: 'inbox', items: [{ id: 'a', label: 'one' }] });
    expect(rowDomain(list, list.items![0]!)).toBeUndefined();
    expect(hasValue(list.items![0]!)).toBe(false);
  });

  it('keeps a bundled domain of its own, which is how a new cell kind needs no code', () => {
    expect(itemDomain(item({ value: 'b', domain: grade }))).toEqual(grade);
  });
});

describe('one step serves every domain', () => {
  it('toggles a bool either way, because a checkbox has one direction', () => {
    expect(stepIn({ kind: 'bool' }, false, 1)).toBe(true);
    expect(stepIn({ kind: 'bool' }, true, 1)).toBe(false);
    expect(stepIn({ kind: 'bool' }, true, -1)).toBe(false);
    expect(stepIn({ kind: 'bool' }, undefined, 1)).toBe(true);
  });

  it('steps a range and stops at its ends', () => {
    expect(stepIn(rating, 3, 1)).toBe(4);
    expect(stepIn(rating, 3, -1)).toBe(2);
    expect(stepIn(rating, 5, 1)).toBe(5);
    expect(stepIn(rating, 0, -1)).toBe(0);
    expect(stepIn({ kind: 'range', min: 0, max: 1, step: 0.25 }, 0.5, 1)).toBe(0.75);
    expect(stepIn({ kind: 'range', min: 0, max: 2, step: 0.1 }, 0.2, 1)).toBe(0.3);
    // Nothing in the range yet: a forward step starts at the bottom of it.
    expect(stepIn(rating, undefined, 1)).toBe(0);
  });

  it('wraps past the ends only when the domain asks it to', () => {
    expect(stepIn({ ...rating, wrap: true }, 5, 1)).toBe(0);
    expect(stepIn({ ...rating, wrap: true }, 0, -1)).toBe(5);
  });

  it('advances an enum through its options, and clamps or wraps the same way', () => {
    expect(stepIn(grade, 'a', 1)).toBe('b');
    expect(stepIn(grade, 'c', 1)).toBe('c');
    expect(stepIn({ ...grade, wrap: true }, 'c', 1)).toBe('a');
    expect(stepIn(grade, undefined, 1)).toBe('a');
    expect(stepIn(grade, undefined, -1)).toBe('c');
  });

  it('coerces an outright set into the domain, and refuses what it cannot hold', () => {
    expect(coerceIn(rating, 12)).toBe(5);
    expect(coerceIn(rating, -3)).toBe(0);
    expect(coerceIn({ kind: 'bool' }, 'true')).toBe(true);
    expect(coerceIn({ kind: 'bool' }, 'maybe')).toBeUndefined();
    expect(coerceIn(grade, 'b')).toBe('b');
    expect(coerceIn(grade, 'z')).toBeUndefined();
  });

  it('measures a range for the formats that need a span', () => {
    expect(cellsIn(rating)).toBe(6);
    expect(cellsIn({ kind: 'range', min: 0, max: Infinity, step: 1 })).toBeNull();
    expect(fractionIn(rating, 2.5)).toBe(0.5);
    expect(fractionIn(rating, 9)).toBe(1);
    expect(fractionIn({ kind: 'bool' }, true)).toBeNull();
  });

  it('keeps a legacy score unbounded, so a stored scoreboard keeps counting', () => {
    const legacy = item({ value: 99 });
    const domain = itemDomain(legacy);
    expect(stepIn(domain!, 99, 1)).toBe(100);
  });
});
