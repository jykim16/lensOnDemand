import { describe, expect, it } from 'vitest';
import { measureTextWrap } from '@evenrealities/pretext';
import {
  applyOp, bindingsFor, BRIGHTNESS, childComponent, childPages, diffPage, GLYPHS, glyphFor, hintText, HINT_SEPARATOR,
  INNER_W, pageAt, pageTurnsReachable, paginateText, PROSE_ROWS, proseReach, readerPages, readerComponent, REGIONS,
  renderPage, stateIndicator, WidgetSchema, withDefaults, type Widget,
} from './index.js';

/**
 * The prose presenter's opinions (widget-types.md §4.5): pages are the unit and a page is
 * measured, so a line never splits across one; the press turns the page when the page has
 * no action of its own; a page turn that cannot happen is not advertised; the reading
 * position is state; and each data state is a different drawing of the same page.
 */

const now = Date.parse('2026-11-25T12:00:00Z');
const widget = (spec: Record<string, unknown>) => withDefaults(WidgetSchema.parse({ bindings: {}, ...spec }));

/**
 * An article as the agent builds one: three authored pages, each longer than a measured
 * page, so the pages the wearer sees are the measurement's and the paragraph breaks fall
 * inside them rather than on a page boundary.
 */
const paragraphs = [
  'The council approved the harbour plan on Tuesday after four years of argument, and the cranes are already moving. Under the plan the old fish market becomes a covered square, the ferry pier is rebuilt to take two boats at once, and the last stretch of the seawall is raised by a metre and a half, which is the number the whole argument turned on. The vote was nine to four, with one abstention, and the room was quiet when the clerk read it out, because the four who lost had come expecting to win and had written their speeches in the past tense.',
  'The square is designed to stay dry in the flood the survey calls a once-in-forty-years event. Opponents say the raise protects the shops and not the houses behind them. Supporters say the houses were never in the flood line and the survey, published in March, agrees with them. Both sides read the same four pages of it and came away certain, which is how four years happened. A fifth page, on drainage, was published late and read by almost nobody on either side.',
  'Work begins in April and is expected to run for twenty-two months, with the market closed for the middle eight. The traders have been offered the old bus depot on the ring road in the meantime, and most of them have taken it, though the fishmonger says the ice is on the wrong side of the building and the baker says the loading bay faces the wind. The council says both can be moved before the doors open.',
];
const article = paragraphs.join('\n\n');

const reader = (page = 0, extra: Record<string, unknown> = {}) =>
  widget({ id: 'r', type: 'reader', title: 'harbour plan', pages: paragraphs, page, ...extra });

const lines = (text: string, width = INNER_W) => measureTextWrap(text, width).lineCount;
const bodyOf = (w: Widget, now_ = now) => renderPage(w, now_).textObject.find((t) => t.containerName === 'body')!.content;

describe('the page is the unit', () => {
  it('splits the article into pages of whole lines, in order, with nothing lost', () => {
    const pages = readerPages(reader());
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) expect(lines(page)).toBeLessThanOrEqual(PROSE_ROWS);
    // Words are never reordered or dropped: the pages are the text, cut.
    expect(pages.join(' ').replace(/\s+/g, ' ')).toBe(article.replace(/\s+/g, ' '));
  });

  it('never splits a line across two pages, so every page ends between two words', () => {
    const source = article.replace(/\s+/g, ' ');
    let at = 0;
    for (const page of readerPages(reader())) {
      const text = page.replace(/\s+/g, ' ');
      expect(source.slice(at, at + text.length)).toBe(text);
      at += text.length;
      // The cut is the whitespace between two words, never inside one.
      if (at < source.length) expect(source[at]).toBe(' ');
      at += 1;
    }
  });

  it('may split a paragraph, because a paragraph is prose and a line is a drawing', () => {
    const pages = readerPages(reader());
    const first = paragraphs[0]!;
    // The first page is the start of the first paragraph and stops inside it, at the gap
    // between two words: the page is the unit, the paragraph is not.
    expect(first.startsWith(pages[0]!)).toBe(true);
    expect(pages[0]!.length).toBeLessThan(first.length);
    expect(first[pages[0]!.length]).toBe(' ');
  });

  it('holds whole lines at any region width, and at a one-line budget', () => {
    for (const width of [120, 200, 300, 420, INNER_W]) {
      for (const rows of [1, 2, 3, PROSE_ROWS]) {
        for (const page of paginateText(article, rows, width)) {
          expect(lines(page, width)).toBeLessThanOrEqual(rows);
        }
      }
    }
  });

  it('drops an empty authored page rather than drawing a blank panel between two', () => {
    const w = widget({ id: 'r', type: 'reader', title: 'receipt', pages: ['total 18.40', '   ', 'thanks'], page: 0 });
    expect(readerPages(w)).toEqual(['total 18.40', 'thanks']);
  });

  it('keeps an authored page break that still fits', () => {
    const w = widget({ id: 'r', type: 'reader', title: 'receipt', pages: ['three oranges', 'total 18.40'], page: 0 });
    expect(readerPages(w)).toEqual(['three oranges', 'total 18.40']);
  });
});

describe('the indicator and the gutter', () => {
  it('counts pages in the state indicator, one-based and held inside them', () => {
    const pages = readerPages(reader());
    expect(stateIndicator(reader(0), now)).toBe(`1/${pages.length}`);
    expect(stateIndicator(reader(1), now)).toBe(`2/${pages.length}`);
    expect(stateIndicator(reader(99), now)).toBe(`${pages.length}/${pages.length}`);
  });

  it('shows the triangles only for pages the wearer can reach', () => {
    const pages = readerPages(reader());
    const gutter = (w: Widget) => renderPage(w, now).textObject.find((t) => t.containerName === 'hint')!.content;
    expect(gutter(reader(0))).toContain(glyphFor('triDown'));
    expect(gutter(reader(0))).not.toContain(glyphFor('triUp'));
    expect(gutter(reader(pages.length - 1))).toContain(glyphFor('triUp'));
    if (pages.length > 2) {
      expect(gutter(reader(1))).toContain(glyphFor('triUp'));
      expect(gutter(reader(1))).toContain(glyphFor('triDown'));
    }
    const one = widget({ id: 'r', type: 'reader', title: 'note', body: 'the kitchen closes at nine.' });
    expect(gutter(one)).not.toContain(glyphFor('triUp'));
    expect(gutter(one)).not.toContain(glyphFor('triDown'));
  });
});

describe('the gestures', () => {
  it('turns the page forward on a press: a reader with a dead click is a bad reader', () => {
    const w = reader(0);
    expect(bindingsFor(w).press).toEqual({ op: 'page.next' });
    expect(applyOp(w, bindingsFor(w).press!).widget?.page).toBe(1);
  });

  it('keeps a page action the widget authored instead of the page turn', () => {
    const copy = { op: 'plugin.call', plugin: 'gmail', tool: 'archive', args: {}, confirm: false } as const;
    const w = reader(1, { bindings: { press: copy } });
    expect(bindingsFor(w).press).toEqual(copy);
  });

  it('stops advertising a page turn with no page to turn, at either end', () => {
    const pages = readerPages(reader());
    const first = bindingsFor(reader(0));
    expect(first.swipeUp).toBeUndefined();
    expect(first.doublePress).toBeUndefined();
    const last = bindingsFor(reader(pages.length - 1));
    expect(last.press).toBeUndefined();
    expect(last.swipeDown).toBeUndefined();
    expect(last.swipeUp).toEqual({ op: 'page.prev' });
    // Reachability is a filter over page ops and never over anything else.
    const kept = reader(0, { bindings: { doublePress: { op: 'data.refresh' } } });
    expect(bindingsFor(kept).doublePress).toEqual({ op: 'data.refresh' });
  });

  it('bounds a page turn at the ends instead of wrapping (ops.ts clamps)', () => {
    const pages = readerPages(reader());
    expect(applyOp(reader(0), { op: 'page.prev' }).widget?.page).toBe(0);
    expect(applyOp(reader(0), { op: 'page.next' }).widget?.page).toBe(1);
    expect(applyOp(reader(pages.length - 1), { op: 'page.next' }).widget?.page).toBe(pages.length - 1);
  });

  it('names page turns prev and next, and never says back', () => {
    const pages = readerPages(reader());
    const band = hintText(reader(1));
    // The press and the down swipe both turn the page forward, so the band names the
    // swipe once (chrome.ts: one gesture per action, the directional one first) and the
    // press and the double click stay working aliases.
    expect(band).toContain(`${GLYPHS.swipeDown.glyph} next`);
    expect(band).toContain(`${GLYPHS.swipeUp.glyph} prev`);
    expect(band).not.toContain('back');
    // Page one has nothing to go back to, so the band offers the way forward, once.
    expect(hintText(reader(0))).toBe(`${GLYPHS.swipeDown.glyph} next`);
    // The last page offers only the way back, once.
    expect(hintText(reader(pages.length - 1))).toBe(`${GLYPHS.swipeUp.glyph} prev`);
  });

  it('is the page\'s undo on a double click when it is not a child view', () => {
    expect(bindingsFor(reader(2)).doublePress).toEqual({ op: 'page.prev' });
    expect(applyOp(reader(2), bindingsFor(reader(2)).doublePress!).widget?.page).toBe(1);
  });

  it('pops to the list on a double click when the prose came from a row, and says 2× back', () => {
    const list = widget({
      id: 'l', type: 'list', title: 'inbox',
      items: [{ id: 'a', label: 'priya · invoice', open: { pages: paragraphs } }, { id: 'b', label: 'sam · lunch' }],
    });
    const opened = applyOp(list, { op: 'view.open', itemId: 'a' }).widget!;
    expect(bindingsFor(opened).doublePress).toEqual({ op: 'view.close' });
    expect(hintText(opened)).toContain(`${GLYPHS.doublePress.glyph} back`);
    expect(hintText(opened)).not.toContain(`${GLYPHS.swipeUp.glyph} back`);
    const popped = applyOp(opened, bindingsFor(opened).doublePress!).widget!;
    expect(popped.child).toBeUndefined();
    // Opening and paging the child never touched the list's own page or selection.
    expect(popped.page ?? 0).toBe(0);
    expect(popped.selected ?? 0).toBe(0);
  });
});

describe('the reading position is state', () => {
  it('draws the page the widget is on, and holds the last page when the number runs past it', () => {
    const pages = readerPages(reader());
    expect(bodyOf(reader(1))).toBe(pages[1]);
    expect(bodyOf(reader(99))).toBe(pages.at(-1));
    expect(pageAt(reader(99))).toBe(pages.length - 1);
  });

  it('survives a refresh that arrives while the wearer is reading', () => {
    const pages = readerPages(reader());
    const refreshing = reader(1, { dataState: { state: 'refreshing' } });
    expect(bodyOf(refreshing)).toBe(pages[1]);
    expect(stateIndicator(refreshing, now)).toBe('refreshing');
  });

  it('does not rebuild the page when it turns: a page turn is a text upgrade', () => {
    const first = renderPage(reader(0), now);
    const second = renderPage(applyOp(reader(0), { op: 'page.next' }).widget!, now);
    const plan = diffPage(first, second);
    expect(plan.rebuild).toBe(false);
    expect(plan.text.map((t) => t.containerName).sort()).toEqual(['body', 'hint', 'title']);
  });
});

describe('the data states, drawn', () => {
  it('draws the start of the text on a first load, not a spinner and not an empty panel', () => {
    const pages = readerPages(reader(0));
    const loading = reader(0, { dataState: { state: 'loading' } });
    expect(bodyOf(loading)).toBe(pages[0]);
    expect(stateIndicator(loading, now)).toBe('loading');
  });

  it('draws one secondary line when a first load has no text at all', () => {
    const empty = { ...reader(0), body: '', pages: [], dataState: { state: 'loading' as const } };
    expect(bodyOf(empty)).toBe('loading');
    const box = readerComponent.draw(REGIONS.body, { widget: empty, now, clockOffsetMs: 0, opts: {} }).text!;
    expect(box.textColor).toBe(BRIGHTNESS.secondary);
    expect(box.content).not.toMatch(/[█░]/);
  });

  it('draws stale text at secondary brightness, dated, on the page it was left on', () => {
    const pages = readerPages(reader(1));
    const stale = reader(1, { dataState: { state: 'stale', asOf: new Date(now - 120_000).toISOString() } });
    const box = readerComponent.draw(REGIONS.body, { widget: stale, now, clockOffsetMs: 0, opts: {} }).text!;
    expect(box.content).toBe(pages[1]);
    expect(box.textColor).toBe(BRIGHTNESS.secondary);
    expect(stateIndicator(stale, now)).toBe('stale · 2m');
    expect(pageAt(stale)).toBe(1);
  });

  it('leaves a ready reader at content brightness with the page count in the slot', () => {
    const box = readerComponent.draw(REGIONS.body, { widget: reader(1), now, clockOffsetMs: 0, opts: {} }).text!;
    expect(box.textColor).toBe(BRIGHTNESS.content);
    expect(stateIndicator(reader(1), now)).toMatch(/^2\//);
  });
});

describe('the child view is the same prose', () => {
  const list = (open: Record<string, unknown> = { pages: paragraphs }) => widget({
    id: 'l', type: 'list', title: 'inbox',
    items: [{ id: 'a', label: 'priya · invoice', open }, { id: 'b', label: 'sam · lunch' }],
  });

  it('paginates the child the same way, at the prose budget', () => {
    const opened = applyOp(list(), { op: 'view.open', itemId: 'a' }).widget!;
    const pages = childPages(opened);
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.join(' ').replace(/\s+/g, ' ')).toBe(article.replace(/\s+/g, ' '));
    for (const page of pages) expect(lines(page)).toBeLessThanOrEqual(PROSE_ROWS);
    expect(childComponent.state({ widget: opened, now, clockOffsetMs: 0, opts: {} })).toBe(`1/${pages.length}`);
  });

  it('says tap next while there is a next page, and only 2× back on the last one', () => {
    const opened = applyOp(list(), { op: 'view.open', itemId: 'a' }).widget!;
    const pages = childPages(opened);
    expect(hintText(opened)).toBe(`${GLYPHS.press.glyph} next${HINT_SEPARATOR}${GLYPHS.doublePress.glyph} back`);
    const second = applyOp(opened, { op: 'page.next' }).widget!;
    expect(childComponent.state({ widget: second, now, clockOffsetMs: 0, opts: {} })).toBe(`2/${pages.length}`);
    const last = { ...opened, child: { itemId: 'a', page: pages.length - 1 } };
    expect(hintText(last)).toBe(`${GLYPHS.doublePress.glyph} back`);
  });

  it('draws start-state data and staple brightness the same way a reader does', () => {
    const opened = applyOp(list({ body: 'one short passage' }), { op: 'view.open', itemId: 'a' }).widget!;
    const loading = { ...opened, dataState: { state: 'loading' as const } };
    expect(childComponent.draw(REGIONS.body, { widget: loading, now, clockOffsetMs: 0, opts: {} }).text!.content)
      .toBe('one short passage');
    const stale = { ...opened, dataState: { state: 'stale' as const, asOf: new Date(now).toISOString() } };
    expect(childComponent.draw(REGIONS.body, { widget: stale, now, clockOffsetMs: 0, opts: {} }).text!.textColor)
      .toBe(BRIGHTNESS.secondary);
  });
});

describe('prose metrics', () => {
  it('holds seven whole 27 px lines in the body band, and says why', () => {
    expect(PROSE_ROWS).toBe(7);
    // 7 × 27 = 189 of the body's 216 px, so the last baseline clears the hint band.
    expect(PROSE_ROWS * 27).toBeLessThan(REGIONS.body.height);
    expect((PROSE_ROWS + 1) * 27 - 1).toBeGreaterThanOrEqual(REGIONS.body.height - 1);
  });

  it('never renders a partial line: every drawn page measures within the budget', () => {
    for (let page = 0; page < readerPages(reader()).length; page++) {
      expect(lines(bodyOf(reader(page)))).toBeLessThanOrEqual(PROSE_ROWS);
    }
  });

  it('reads the reachability of a page from the same pages the gutter counts', () => {
    const pages = readerPages(reader());
    expect(proseReach(reader(0))).toEqual([false, pages.length > 1]);
    expect(proseReach(reader(pages.length - 1))).toEqual([pages.length > 1, false]);
    const last = reader(pages.length - 1);
    expect(pageTurnsReachable(last, { press: { op: 'page.next' } })).toEqual({});
    expect(pageTurnsReachable(reader(0), { press: { op: 'page.next' } })).toEqual({ press: { op: 'page.next' } });
  });
});
