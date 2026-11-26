import { getTextWidth, measureTextWrap } from '@evenrealities/pretext';
import { describe, expect, it } from 'vitest';
import {
  bindingsFor, bodyText, glyph, glyphFor, HINT_SEPARATOR, MAX_BODY_ROWS, hintBand, hintText, INDICATOR_MAX_PX, INNER_W, pageIndicator, PROSE_ROWS, readerPages,
  renderPage, stateIndicator, titleText, withDefaults, WidgetSchema, type Widget,
} from './index.js';

const now = Date.parse('2026-11-25T12:00:00Z');
const widget = (spec: Record<string, unknown>) => withDefaults(WidgetSchema.parse({ bindings: {}, ...spec }));

const timer = () => widget({ id: 't', type: 'countdown', title: 'pasta', countdown: { endsAt: '2026-11-25T12:08:42Z', durationSec: 720 } });
const paused = () => widget({ id: 't', type: 'countdown', title: 'pasta', countdown: { endsAt: '2026-11-25T12:00:00Z', durationSec: 720, paused: { remainingSec: 394 } } });
const up = () => widget({ id: 'u', type: 'countdown', title: 'tea', countdown: { endsAt: '2026-11-25T11:59:00Z', durationSec: 600 } });
const checklist = () => widget({
  id: 'c', type: 'checklist', title: 'groceries',
  items: [{ id: 'a', label: 'eggs', done: true }, { id: 'b', label: 'milk' }, { id: 'c', label: 'basil', done: true }, { id: 'd', label: 'garlic' }],
});
const many = (n: number, scored = false) => widget({
  id: 'l', type: 'list', title: 'inbox',
  items: Array.from({ length: n }, (_, i) => ({ id: `i${i}`, label: `row ${i + 1}`, ...(scored ? { value: i } : {}) })),
});
const scoreboard = () => widget({
  id: 's', type: 'counter', title: 'score',
  counters: [{ id: 'c0', label: 'us', value: 3 }, { id: 'c1', label: 'sam', value: 7 }],
});
const readerBody =
  'Priya Raman wrote about the invoice and the Q4 retainer. Finance has it now and the retainer ' +
  'renewal is queued for the December cycle, so nothing needs your attention until the third. Two ' +
  'things I do need from you before then: the signed SOW for the January scoping work, and a note on ' +
  'whether the migration window moves with the holiday freeze. Our platform team is happy to keep the ' +
  'current window if that suits you, but they would rather know this week than next, and I have copied ' +
  'Marcus on the scheduling question so he can answer directly if you are away for the rest of the month.';
const reader = (page = 0) => widget({ id: 'r', type: 'reader', title: 'invoice', body: readerBody, page });

describe('the state indicator: one value, chosen by precedence', () => {
  it('puts the widget session state ahead of any count', () => {
    expect(stateIndicator(timer(), now)).toBe('');       // the remaining time is the body
    expect(stateIndicator(paused(), now)).toBe('paused');
    expect(stateIndicator(up(), now)).toBe("time's up");
  });

  it('computes a value across all the items', () => {
    expect(stateIndicator(checklist(), now)).toBe('2/4');
    expect(stateIndicator(widget({ id: 'r', type: 'reader', title: 'invoice', body: readerBody, page: 1 }), now))
      .toBe(`2/${readerPages(reader()).length}`);
    expect(stateIndicator(scoreboard(), now)).toBe('sam 7');
  });

  it('states no place on a firmware list, whose border the app cannot observe', () => {
    // The firmware draws a list's border itself and reports nothing until a press, so a place
    // in the corner would be wrong the moment the wearer scrolls (glasses-interaction §1).
    const list = many(8);
    expect(stateIndicator({ ...list, selected: 0 }, now)).toBe('');
    expect(stateIndicator({ ...list, selected: 4 }, now)).toBe('');
    // The name takes the room the empty corner leaves: the band is the title, unpadded to a
    // right-hand column that has nothing in it.
    expect(titleText(list.title, '', INNER_W)).toBe('inbox');
    // A scored list is a scoreboard, so the leader is what a glance is worth.
    const scored = many(4, true);
    expect(stateIndicator({ ...scored, selected: 1 }, now)).toBe('row 4 3');
  });

  it('names nobody when the lead is shared, and shows nothing at all for prose', () => {
    const tied = widget({ id: 's', type: 'counter', title: 'score', counters: [{ id: 'c0', label: 'us', value: 2 }, { id: 'c1', label: 'sam', value: 2 }] });
    expect(stateIndicator(tied, now)).toBe('');
    expect(stateIndicator(widget({ id: 'x', type: 'text', title: 'note', body: 'hi' }), now)).toBe('');
  });
});

describe('the title band: name left, indicator right', () => {
  it('keeps the indicator whole and truncates the name first', () => {
    const line = titleText('groceries for sunday lunch with the whole family and a few neighbours', '3/8');
    expect(line.endsWith('3/8')).toBe(true);
    expect(line).toContain('…');
    expect(getTextWidth(line)).toBeLessThanOrEqual(INNER_W);
    const name = line.slice(0, line.lastIndexOf(' ', line.length - 4) + 1);
    expect(getTextWidth(name.trimEnd())).toBeLessThanOrEqual(INNER_W - getTextWidth('3/8'));
  });

  it('caps the indicator at 40% of the band', () => {
    expect(getTextWidth(titleText('x', 'a name that goes on and on and on', ))).toBeLessThanOrEqual(INNER_W);
    const long = titleText('score', 'jonathanathan 1234567');
    expect(getTextWidth(long.replace(/^.* {2,}/, ''))).toBeLessThanOrEqual(INDICATOR_MAX_PX);
    expect(INDICATOR_MAX_PX).toBe(Math.floor(INNER_W * 0.4));
  });

  it('leaves a bare name when there is nothing to report', () => {
    expect(titleText('pasta', '')).toBe('pasta');
  });
});

describe('the page indicator: scroll position, not pages', () => {
  it('says nothing when the whole widget fits', () => {
    expect(pageIndicator(checklist())).toBe('');
    expect(pageIndicator(many(5))).toBe('');       // the body holds five whole rows
  });

  it('points only down at the top, both once it must scroll, and only up at the end', () => {
    const list = many(9);
    // Five rows fit, so rows 1 to 5 are one view: on row 5 there is nothing above yet.
    expect(pageIndicator({ ...list, selected: 0 })).toBe(glyphFor('triDown'));
    expect(pageIndicator({ ...list, selected: 4 })).toBe(glyphFor('triDown'));
    expect(pageIndicator({ ...list, selected: 5 })).toBe(`${glyphFor('triUp')} ${glyphFor('triDown')}`);
    expect(pageIndicator({ ...list, selected: 8 })).toBe(glyphFor('triUp'));
  });

  it('follows a reader one page at a time', () => {
    const pages = readerPages(reader()).length;
    expect(pages).toBeGreaterThan(1);
    expect(pageIndicator(reader(0))).toBe(glyphFor('triDown'));
    expect(pageIndicator(reader(pages - 1))).toBe(glyphFor('triUp'));
    if (pages > 2) expect(pageIndicator(reader(1))).toBe(`${glyphFor('triUp')} ${glyphFor('triDown')}`);
  });

  it('takes both triangles from the glyph table, with ASCII fallbacks beside them', () => {
    expect(pageIndicator({ ...many(9), selected: 5 })).toContain(glyphFor('triUp'));
    // The fallbacks exist so a firmware surprise is a table edit, not a renderer change.
    expect(glyph('triUp', true)).toBe('^');
    expect(glyph('triDown', true)).toBe('v');
    expect(pageIndicator({ ...many(9), selected: 0 })).not.toContain(glyphFor('triUp'));
  });
});

describe('the hint band fits around the page indicator', () => {
  it('keeps the hint and both triangles on the band when the hint is longest', () => {
    // Three hint pairs and both triangles: the worst case the band has to hold.
    const worst = widget({
      id: 'x', type: 'list', title: 'inbox',
      items: Array.from({ length: 9 }, (_, i) => ({ id: `i${i}`, label: `row ${i + 1}` })),
      bindings: {
        press: { op: 'item.open' }, swipeUp: { op: 'page.prev' },
        swipeDown: { op: 'page.next' }, doublePress: { op: 'counter.undo' },
      },
      selected: 6,
    });
    const band = hintBand({ ...worst, undo: [{ itemId: 'i0', delta: 1 }] }, {}, now);
    expect(band).toContain(glyphFor('triUp'));
    expect(band).toContain(glyphFor('triDown'));
    expect(band.trimEnd().endsWith(glyphFor('triDown'))).toBe(true);
    expect(getTextWidth(band)).toBeLessThanOrEqual(INNER_W);
    expect(band).not.toContain('…'); // whole pairs are dropped, never cut
  });

  it('drops verbs rather than cutting one, when the gutter takes their room', () => {
    const w = widget({
      id: 'x', type: 'list', title: 'inbox',
      items: Array.from({ length: 9 }, (_, i) => ({ id: `i${i}`, label: `row ${i + 1}` })),
      bindings: { press: { op: 'item.open' }, swipeUp: { op: 'page.prev' }, swipeDown: { op: 'page.next' } },
      selected: 6,
    });
    const room = INNER_W - getTextWidth(pageIndicator(w)) - 5;
    expect(hintText(w, {}, now, 0, room)).toBe(hintText(w, {}, now, 0, room));
    expect(getTextWidth(hintText(w, {}, now, 0, room))).toBeLessThanOrEqual(room);
    expect(hintText(w, {}, now, 0, room).split(HINT_SEPARATOR)).toHaveLength(3);
  });

  it('keeps a confirm line inside the gutter too', () => {
    const w = { ...many(9), selected: 6 };
    const band = hintBand(w, { confirm: 'Archive' }, now);
    expect(band).toContain('tap again to archive');
    expect(getTextWidth(band)).toBeLessThanOrEqual(INNER_W);
  });

  it('is on the page the renderer draws, in the hint container', () => {
    const page = renderPage({ ...many(9), selected: 6 }, now);
    const hint = page.textObject.find((t) => t.containerName === 'hint')!.content;
    expect(hint).toContain(glyphFor('triUp'));
    expect(getTextWidth(hint)).toBeLessThanOrEqual(INNER_W);
    // And the title band is the name alone: a firmware list states no place.
    expect(page.textObject[0]!.content).toBe('inbox');
  });
});

describe('the hint band names one gesture per action', () => {
  // Three short pages, so the first, a middle and the last one are all reachable.
  const paged = (page = 0) => widget({ id: 'r', type: 'reader', title: 'invoice', pages: ['one', 'two', 'three'], page });

  it('advertises one pair where the click and the swipe both turn the page forward', () => {
    // Both reach page.next, and the press stays a working alias rather than a second
    // sentence about the same thing.
    expect(bindingsFor(paged(0)).press).toEqual({ op: 'page.next' });
    expect(hintText(paged(0))).toBe(`${glyphFor('swipeDown')} next`);
  });

  it('keeps both pairs on a page that can go either way', () => {
    expect(hintText(paged(1))).toBe(`${glyphFor('swipeUp')} prev${HINT_SEPARATOR}${glyphFor('swipeDown')} next`);
  });

  it('advertises one pair on the last page, where up and the double click agree', () => {
    expect(bindingsFor(paged(2)).doublePress).toEqual({ op: 'page.prev' });
    expect(hintText(paged(2))).toBe(`${glyphFor('swipeUp')} prev`);
  });

  it("keeps a click that does something of its own, whatever the band's order says", () => {
    // A scored list: the click gives a point and the double click takes one back.
    expect(hintText(many(3, true))).toBe(`${glyphFor('press')} +1${HINT_SEPARATOR}${glyphFor('doublePress')} -1`);
    // A reader whose press is its own action: an email that opens on a click and pages on
    // a swipe advertises both, because they are different actions.
    const gmail = { ...paged(1), bindings: { press: { op: 'plugin.call', plugin: 'gmail', tool: 'archive', args: {}, confirm: false } } } as Widget;
    expect(hintText(gmail)).toBe(
      `${glyphFor('press')} run${HINT_SEPARATOR}${glyphFor('swipeUp')} prev${HINT_SEPARATOR}${glyphFor('swipeDown')} next`,
    );
  });

  it('keeps the tap, ↑, ↓, 2× order for the actions that survive', () => {
    const w = widget({
      id: 'x', type: 'list', title: 'inbox',
      items: [{ id: 'a', label: 'one' }, { id: 'b', label: 'two' }],
      bindings: {
        press: { op: 'page.prev' }, swipeUp: { op: 'page.prev' },
        swipeDown: { op: 'page.next' }, doublePress: { op: 'widget.save' },
      },
    });
    expect(hintText(w)).toBe(
      `${glyphFor('swipeUp')} prev${HINT_SEPARATOR}${glyphFor('swipeDown')} next${HINT_SEPARATOR}${glyphFor('doublePress')} save`,
    );
  });
});

/** Whole rows a body draws: the firmware wraps prose itself, so rows are measured, not newlines. */
const rowsOf = (block: string) => measureTextWrap(block, INNER_W).lineCount;

describe('a text body that overflows tells you so', () => {
  // 600 characters is the schema's cap for a text body, and it still overflows a page.
  const long = readerBody.slice(0, 600);

  it('ends in a measured ellipsis when something was dropped', () => {
    const body = bodyText(widget({ id: 'x', type: 'text', title: 'notes', body: long }));
    expect(body.endsWith(glyphFor('ellipsis'))).toBe(true);
    // Measured, not a fixed "...": the glyph is the table's, and the line still fits.
    expect(rowsOf(body)).toBeLessThanOrEqual(PROSE_ROWS);
    expect(body).not.toContain('...');
  });

  it('adds nothing when the body fits, so the ellipsis always means there is more', () => {
    for (const text of ['call the plumber', 'two\nshort\nlines']) {
      const body = bodyText(widget({ id: 'x', type: 'text', title: 'notes', body: text }));
      expect(body).toBe(text);
      expect(body).not.toContain(glyphFor('ellipsis'));
    }
  });

  it('keeps the ellipsis even for one token too wide to break', () => {
    const body = bodyText(widget({ id: 'x', type: 'text', title: 'notes', body: 'x'.repeat(600) }));
    expect(body.endsWith(glyphFor('ellipsis'))).toBe(true);
    expect(rowsOf(body)).toBeLessThanOrEqual(PROSE_ROWS);
  });
});
