import { describe, expect, it } from 'vitest';
import { WidgetSchema, withDefaults } from '@lod/widget-spec';
import { GITHUB_ROWS, PRIYA_ROWS, SENTENCES, SOURCES, TASK_ROWS, TASK_TICKED } from './integration.js';

/**
 * The integration beat's fixtures are data, so the fixture file is what has to be held.
 * Two rules, both from a real defect rather than a taste: the drafter once returned the
 * ten filtered github rows with an empty argument object (JON-131), so a plate can be a
 * photograph of a fetch whose own call would do something else. A fixture therefore states
 * the call it came from, and this file refuses a plate whose words and call disagree.
 *
 * Every widget is also parsed through the schema and defaults, the way `wall.test.ts` holds
 * the wall's tiles: if a fixture stops being a legal widget the suite fails rather than the
 * render.
 */

const PLATES = { github: GITHUB_ROWS, tasks: TASK_ROWS, priya: PRIYA_ROWS } as const;

/** The number a title names in words, so "three unread messages" can be counted. */
const NUMBER_WORDS: Record<string, number> = {
  two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};

const rowsOf = (widget: { items?: readonly unknown[] }) => widget.items?.length ?? 0;
const queryOf = (key: keyof typeof SOURCES) => String(SOURCES[key].args.query ?? '');

describe('the integration fixtures', () => {
  it('are legal widgets', () => {
    for (const plate of [GITHUB_ROWS, TASK_ROWS, TASK_TICKED, PRIYA_ROWS]) {
      expect(() => withDefaults(WidgetSchema.parse(plate))).not.toThrow();
    }
  });

  it('carry the filter their title and their sentence name', () => {
    for (const key of Object.keys(SENTENCES) as (keyof typeof SENTENCES)[]) {
      const said = SENTENCES[key];
      const title = PLATES[key].title ?? '';
      // "from github" / "from priya" in the words the wearer used, `from:github` in the call.
      for (const text of [said, title]) {
        const named = /from\s+([a-z]+)/i.exec(text)?.[1];
        if (!named) continue;
        expect(queryOf(key), `${key}: "${text}" names a sender the call does not filter`).toContain(`from:${named.toLowerCase()}`);
      }
      if (/unread/i.test(title) || /unread/i.test(said)) {
        expect(queryOf(key), `${key}: the words say unread, the call does not`).toContain('is:unread');
      }
    }
  });

  it('has as many rows as their title says, when it says a number', () => {
    for (const key of Object.keys(PLATES) as (keyof typeof PLATES)[]) {
      const title = PLATES[key].title ?? '';
      const named = title.split(/\s+/).find((word) => NUMBER_WORDS[word.toLowerCase()] !== undefined);
      if (!named) continue;
      expect(rowsOf(PLATES[key]), `${key}: the title says "${named}"`).toBe(NUMBER_WORDS[named.toLowerCase()]);
    }
  });

  it('never claims a tool the product does not have', () => {
    // A row may carry a ref and an open (list) or a bool value (checklist); nothing else,
    // and no op beyond the two the drafter binds for these tools.
    for (const key of ['github', 'priya'] as const) {
      for (const item of PLATES[key].items ?? []) {
        expect(Object.keys(item).sort()).toEqual(['id', 'label', 'open', 'ref']);
      }
      expect(PLATES[key].bindings).toEqual({ press: { op: 'view.open' }, doublePress: { op: 'view.close' } });
    }
    for (const item of TASK_ROWS.items ?? []) {
      expect(Object.keys(item).sort()).toEqual(['domain', 'done', 'id', 'label', 'ref', 'value']);
    }
  });

  it('keeps the tick a state of the same nine rows', () => {
    expect(TASK_TICKED.items).toHaveLength(TASK_ROWS.items?.length ?? 0);
    expect(TASK_TICKED.title).toBe(TASK_ROWS.title);
    expect(TASK_TICKED.items?.[0]?.value).toBe(true);
    expect(TASK_ROWS.items?.[0]?.value).toBe(false);
  });
});
