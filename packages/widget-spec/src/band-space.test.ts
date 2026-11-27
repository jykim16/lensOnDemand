import { describe, expect, it } from 'vitest';
import {
  anchorHome, applyOp, confirmHint, DATA_RESULT, glyphFor, homePage, homePageIndicator, HINT_SEPARATOR, LIBRARY_RESULT,
  LIFECYCLE_RESULT, NO_MATCH_RESULT, pageIndicator, PAIRING, peekWidget, renderPage, SAVE_REFUSAL, SIDEBAR_RESULT,
  withDefaults, WidgetSchema, type HomeRow, type HomeState, type LensPage, type Widget,
} from './index.js';

/**
 * The band's whitespace (JON-127). A band is glyphs and words joined by one space; the only
 * wider run in one is the separator's own, which LENS-6 §3 writes `  ·  `. A second space
 * anywhere else is the defect this file exists for: on the firmware font it reads as a hole
 * in the middle of a verb, which is how home drew `hold  ask` for every wearer with nothing
 * saved.
 *
 * It is a property over the screens, not a list of strings, so a band that learns a new pair
 * — or a new screen — is covered without anyone remembering this test.
 */

const now = Date.parse('2026-11-25T12:00:00Z');
const widget = (spec: Record<string, unknown>): Widget => withDefaults(WidgetSchema.parse({ bindings: {}, ...spec }));

const article =
  'Priya Raman wrote about the invoice and the Q4 retainer. Finance has it now and the retainer ' +
  'renewal is queued for the December cycle, so nothing needs your attention until the third. ' +
  'Two things I do need from you before then: the signed SOW for the January scoping work, and a ' +
  'note on whether the migration window moves with the holiday freeze.';

const list = (rows = 9): Widget => widget({
  id: 'l', type: 'list', title: 'inbox',
  items: Array.from({ length: rows }, (_, i) => ({ id: `i${i}`, label: `row ${i + 1}` })),
});

const checklist = (): Widget => widget({
  id: 'c', type: 'checklist', title: 'groceries',
  items: [{ id: 'a', label: 'eggs', done: true }, { id: 'b', label: 'milk' }, { id: 'c', label: 'basil' }],
});

/** The reader, long enough to page: `tap next` and `2× back`, with the gutter's triangles. */
const reader = (): Widget => widget({ id: 'r', type: 'reader', title: 'invoice', body: article });

/** A card whose prose goes to the panel, opened: the peek's band, which is `↑ ↓ · 2× back`. */
const deckPeek = (): Widget => {
  const deck = widget({
    id: 'd', type: 'list', title: 'maths', selected: 0,
    items: [
      { id: 'c0', label: 'what is 7 × 8', open: { body: '56', target: 'sidebar' as const } },
      { id: 'c1', label: 'what is 12 + 19', open: { body: '31', target: 'sidebar' as const } },
    ],
  });
  return applyOp(deck, { op: 'view.open', itemId: 'c0' }).widget!;
};

/** A figure wearing a panel: the countdown keeps its own verbs and gains the way in. */
const figurePanel = (): Widget => widget({
  id: 't', type: 'countdown', title: 'pasta',
  countdown: { endsAt: '2026-11-25T12:08:42Z', durationSec: 720 },
  sidebar: { rows: [{ label: '+1m', action: { op: 'timer.add', seconds: 60 } }] },
});

/** A plugin view whose refresh failed: `stale · 10m` in the title, and the band it always wears. */
const stalePlugin = (): Widget => widget({
  id: 'p', type: 'list', title: 'inbox',
  source: { plugin: 'gmail', tool: 'list_messages', args: {} },
  dataState: { state: 'stale', asOf: '2026-11-25T11:50:00Z' },
  items: [{ id: 'i0', label: 'row 1' }, { id: 'i1', label: 'row 2' }],
});

const row = (id: string): HomeRow => ({ id, name: `widget ${id}` });
const home = (rows: number, border: string | null = null): HomeState =>
  anchorHome({ rows: Array.from({ length: rows }, (_, i) => row(String(i))), border }, border);

/**
 * The band the renderer drew, as words. Its trailing gutter is padding measured in spaces
 * for the flush-right page indicator — a pixel gap, never a sentence — so it comes off first.
 */
function bandOf(page: LensPage, indicator: string, where: string): string {
  const box = page.textObject.find((t) => t.containerName === 'hint');
  expect(box, `${where}: the page draws a hint container`).toBeTruthy();
  const content = box!.content;
  const words = indicator && content.endsWith(indicator) ? content.slice(0, -indicator.length) : content;
  return words.replace(/ +$/, '');
}

function expectOneSpace(band: string, where: string): void {
  expect(band, `${where}: a band never starts or ends with a space`).toBe(band.trim());
  expect(band, `${where}: no tab or non-breaking space stands in for a space`).not.toMatch(/[^\S ]/);
  for (const piece of band.split(HINT_SEPARATOR)) {
    expect(piece, `${where}: the separator is a whole token, not glued to a word`).toBe(piece.trim());
    expect(piece, `${where}: one space between words`).not.toMatch(/ {2,}/);
  }
}

/** Every band the renderer produces for one screen, from the page it draws. */
function drawn(w: Widget, opts: Parameters<typeof renderPage>[3] = {}): LensPage {
  return renderPage(w, now, 0, opts);
}

const screens = (): { where: string; page: LensPage; indicator: string }[] => {
  const deckOpen = deckPeek();
  const childOpen = applyOp(
    widget({ id: 'l', type: 'list', title: 'inbox', items: [{ id: 'a', label: 'priya · invoice', open: { body: article } }] }),
    { op: 'view.open', itemId: 'a' },
  ).widget!;
  const screens: { where: string; page: LensPage; indicator: string }[] = [];

  const add = (where: string, w: Widget, opts: Parameters<typeof renderPage>[3] = {}) => {
    screens.push({ where, page: drawn(w, opts), indicator: pageIndicator(w) });
  };

  screens.push({ where: 'home with an empty library', page: homePage(home(0)), indicator: homePageIndicator(home(0)) });
  screens.push({ where: 'home with three saved', page: homePage(home(3)), indicator: homePageIndicator(home(3)) });
  screens.push({ where: 'home past five rows', page: homePage(home(8)), indicator: homePageIndicator(home(8)) });

  add('a list', list());
  add('a checklist', checklist());
  // Nothing bound at all: the band falls back to the ask, the sentence home wears empty.
  add('a text grid with nothing bound', widget({ id: 'x', type: 'text', title: 'notes', body: 'a short note' }));
  add('a reader', reader());
  add('a deck, closed', deckPeek());
  add('a deck with its panel open', deckPeek(), { sidebar: true });
  add('a deck whose peek replaced the panel', deckOpen, { sidebar: true, sidebarPeek: peekWidget(deckOpen, { body: '56' }) });
  add('a figure with a panel', figurePanel());
  add('a figure with a panel open', figurePanel(), { sidebar: true });
  add('a stale plugin list', stalePlugin());
  add('a confirm prompt', list(), { confirm: 'Archive' });
  add('a confirm prompt on a long label', checklist(), { confirm: 'Mark as done' });
  add('a child view', childOpen);
  return screens;
};

describe('no band holds two spaces between words', () => {
  for (const { where, page, indicator } of screens()) {
    it(`keeps one space in ${where}`, () => {
      expectOneSpace(bandOf(page, indicator, where), where);
    });
  }

  it('holds the home band that wore the defect to one space', () => {
    // JON-127 in one line: the glyph and its verb are one space apart, on both home bands.
    expect(bandOf(homePage(home(0)), '', 'home')).toBe(`${glyphFor('hold')} ask`);
    expect(bandOf(homePage(home(3)), '', 'home with rows')).toContain(`${glyphFor('hold')} ask`);
  });
});

describe('the lines the lens raises are bands too', () => {
  const lines: Record<string, string> = {
    saved: LIFECYCLE_RESULT.saved('pasta'),
    savedAgain: LIFECYCLE_RESULT.savedAgain('pasta'),
    nothingToSave: LIFECYCLE_RESULT.nothingToSave,
    liveView: LIFECYCLE_RESULT.liveView,
    refusal: SAVE_REFUSAL.nothing_to_save,
    gone: LIBRARY_RESULT.gone('pasta'),
    unreadable: LIBRARY_RESULT.unreadable,
    loadFailed: DATA_RESULT.loadFailed('Gmail needs reconnecting'),
    noMatch: NO_MATCH_RESULT,
    more: SIDEBAR_RESULT.more,
    pairingHint: PAIRING.hint,
    pairingAsk: PAIRING.ask,
    pairingWhere: PAIRING.where,
    pairingState: PAIRING.state,
    paired: PAIRING.paired,
    confirm: confirmHint('Archive'),
  };

  for (const [where, line] of Object.entries(lines)) {
    it(`keeps one space in ${where}`, () => {
      expectOneSpace(line, where);
    });
  }
});
