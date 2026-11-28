import { describe, expect, it } from 'vitest';
import { WidgetSchema, withDefaults } from '@lod/widget-spec';
import {
  GITHUB_ROWS, GITHUB_SYNCING, PRIYA_ROWS, SENTENCES, SOURCES, TASK_ROWS, TASK_SYNCING, TASK_TICKED,
} from './integration.js';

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
    for (const plate of [GITHUB_ROWS, GITHUB_SYNCING, TASK_ROWS, TASK_TICKED, TASK_SYNCING, PRIYA_ROWS]) {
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
        // A message is read on the page, so its ref drills in rather than peeking.
        expect(item.open.target).toBe('body');
      }
      // A widget with a sidebar owns its double click, and the schema refuses one that
      // binds both: the mail list binds the press alone.
      expect(PLATES[key].bindings).toEqual({ press: { op: 'view.open' } });
    }
    for (const item of TASK_ROWS.items ?? []) {
      expect(Object.keys(item).sort()).toEqual(['domain', 'done', 'id', 'label', 'ref', 'value']);
    }
  });

  it('offers the two writes Gmail has, on the row the wearer picked', () => {
    const rows = GITHUB_ROWS.sidebar?.rows ?? [];
    expect(rows.map((row) => row.label)).toEqual(['archive', 'star']);
    for (const row of rows) {
      expect(row.action?.op).toBe('plugin.call');
      // `$selected.ref` is what makes the press act on the bordered message and nothing else.
      expect(JSON.stringify(row.action?.args)).toContain('$selected.ref');
    }
  });

  it('says refreshing the way the backend does, without moving a row', () => {
    for (const [syncing, ready] of [[GITHUB_SYNCING, GITHUB_ROWS], [TASK_SYNCING, TASK_TICKED]] as const) {
      expect(syncing.dataState).toEqual({ state: 'refreshing' });
      expect(syncing.items).toEqual(ready.items);
      expect(syncing.title).toBe(ready.title);
    }
  });

  it('keeps the tick a state of the same nine rows', () => {
    expect(TASK_TICKED.items).toHaveLength(TASK_ROWS.items?.length ?? 0);
    expect(TASK_TICKED.title).toBe(TASK_ROWS.title);
    expect(TASK_TICKED.items?.[0]?.value).toBe(true);
    expect(TASK_ROWS.items?.[0]?.value).toBe(false);
  });
});
