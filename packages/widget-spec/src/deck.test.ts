import { describe, expect, it } from 'vitest';
import {
  applyOp, createWidget, renderPage, sidebarIntent, sidebarRows, peekView, peekOf, withDefaults, WidgetSchema, type Widget,
} from './index.js';

/**
 * The deck (widget-types.md §4.7): a list whose cards each carry their own panel rows, so the
 * answer to the card the wearer is on is one press away and the panel follows the border. Two
 * additions make it small, and both are tested here rather than assumed:
 *
 * 1. an item may carry its own panel rows, with the widget's rows as the fallback;
 * 2. an item's `open` may say that its prose lands in the panel, not on the page.
 */

const now = Date.parse('2026-11-25T12:00:00Z');
const widget = (spec: Record<string, unknown>): Widget => withDefaults(WidgetSchema.parse({ bindings: {}, ...spec }));

const CARDS = [
  { q: 'what is 7 × 8', a: '56' },
  { q: 'what is 12 + 19', a: '31' },
  { q: 'what is 9 × 9', a: '81' },
];

/** A deck: the cards are the rows and each card's own row is its answer. */
const deck = (): Widget => widget({
  id: 'd', type: 'list', title: 'maths', selected: 0,
  items: CARDS.map((c, i) => ({ id: `c${i}`, label: c.q, rows: [{ label: 'answer', open: { body: c.a } }] })),
});

/** The same three cards, whose prose is on the card itself and goes to the panel. */
const cardPeek = (): Widget => widget({
  id: 'p', type: 'list', title: 'maths', selected: 0,
  items: CARDS.map((c, i) => ({ id: `c${i}`, label: c.q, open: { body: c.a, target: 'sidebar' as const } })),
});

const panelLabels = (w: Widget): string[] =>
  renderPage(w, now, 0, { sidebar: true }).listObject?.find((l) => l.containerName === 'sidebar')?.itemContainer.itemName ?? [];

const panelText = (w: Widget): string =>
  renderPage(w, now, 0, { sidebar: true }).textObject.filter((t) => t.containerName === 'sidebar').map((t) => t.content).join('\n');

describe('a card carries its own panel rows', () => {
  it('draws the bordered card’s rows, not the widget’s', () => {
    const w = widget({
      ...deck(),
      sidebar: { rows: [{ label: 'menu', action: { op: 'item.toggle' } }] },
      items: deck().items,
    });
    expect(sidebarRows(w).map((r) => r.label)).toEqual(['answer']);
    expect(panelLabels(w)).toEqual(['answer']);
  });

  it('follows the border, so every card in a deck has its own panel', () => {
    let w = deck();
    expect(sidebarRows(w).map((r) => r.label)).toEqual(['answer']);
    for (let i = 0; i < CARDS.length; i++) {
      expect(sidebarRows(w)).toHaveLength(1);
      const opened = applyOp(w, { op: 'view.open', row: 0 }).widget!;
      expect(peekOf(opened)?.widget.body).toBe(CARDS[i]!.a);
      w = applyOp(w, { op: 'selection.move', delta: 1 }).widget!;
    }
  });

  it('keeps the widget’s rows as the fallback for a card with none', () => {
    const w = widget({
      id: 'x', type: 'list', title: 'mixed', selected: 0,
      items: [{ id: 'a', label: 'one' }, { id: 'b', label: 'two', rows: [{ label: 'answer', open: { body: 'two' } }] }],
      sidebar: { rows: [{ label: 'menu', action: { op: 'item.toggle' } }] },
    });
    expect(sidebarRows(w).map((r) => r.label)).toEqual(['menu']);
    const moved = applyOp(w, { op: 'selection.move', delta: 1 }).widget!;
    expect(sidebarRows(moved).map((r) => r.label)).toEqual(['answer']);
  });

  it('is a panel even when the widget declares none', () => {
    const w = deck();
    expect(w.sidebar).toBeUndefined();
    expect(panelLabels(w)).toEqual(['answer']);
  });

  it('does not let the panel see the same row twice when a card has its own', () => {
    // The card's rows are the panel's, so the widget's fallback is not drawn underneath them.
    const w = widget({
      ...deck(),
      sidebar: { rows: [{ label: 'menu', action: { op: 'item.toggle' } }] },
      items: deck().items,
    });
    expect(sidebarRows(w)).toHaveLength(1);
  });
});

describe('the panel’s press reads the card', () => {
  it('intends the peek a card row carries', () => {
    const w = deck();
    expect(sidebarIntent(w, 0)).toEqual({ peek: { body: '56' }, row: 0, region: 'sidebar' });
  });

  it('shows the answer in the panel and keeps the deck’s place', () => {
    const w = deck();
    const open = applyOp(w, { op: 'view.open', row: 0 }).widget!;
    expect(peekView(open)).toEqual({ body: '56' });
    expect(panelText(open)).toContain('56');
    // The card's own label is still the body's first row: reading the answer moves nothing.
    expect(open.selected).toBe(0);
    expect(open.child).toBeUndefined();
  });

  it('turns the peek’s pages without turning the body’s', () => {
    const long = widget({
      id: 'l', type: 'list', title: 'notes', selected: 0,
      items: [{ id: 'a', label: 'one', rows: [{ label: 'note', open: { pages: ['first', 'second'] } }] }],
    });
    const open = applyOp(long, { op: 'view.open', row: 0 }).widget!;
    const turned = applyOp(open, { op: 'page.next' }).widget!;
    expect(peekOf(turned)?.widget.page).toBe(1);
    expect(turned.page ?? 0).toBe(0);
  });
});

describe('a card’s own prose may land in the panel', () => {
  it('peeks instead of pushing a page when the ref says sidebar', () => {
    const w = cardPeek();
    const open = applyOp(w, { op: 'view.open' }).widget!;
    expect(open.child).toBeUndefined();
    expect(open.peek).toEqual({ itemId: 'c0', page: 0, region: 'sidebar' });
    expect(peekView(open)).toEqual({ body: '56', target: 'sidebar' });
    expect(panelText(open)).toContain('56');
  });

  it('still drills in when the ref says nothing', () => {
    const w = widget({
      id: 'c', type: 'list', title: 'cafés', selected: 0,
      items: [{ id: 'a', label: 'Bar Centrale', open: { body: 'quiet before ten' } }],
    });
    const open = applyOp(w, { op: 'view.open' }).widget!;
    expect(open.child).toEqual({ itemId: 'a', page: 0 });
    expect(open.peek).toBeUndefined();
  });

  it('refuses a peek at a card that never said the panel is where its prose goes', () => {
    expect(() => widget({
      id: 'c', type: 'list', title: 'x', selected: 0,
      items: [{ id: 'a', label: 'one', open: { body: 'plain drill-in' } }],
      peek: { itemId: 'a' },
    })).toThrow(/targeted at the sidebar/);
  });

  it('reads the card the op names, not the panel’s first row', () => {
    const w = cardPeek();
    const open = applyOp(w, { op: 'view.open', itemId: 'c1', target: 'sidebar' }).widget!;
    expect(open.peek).toEqual({ itemId: 'c1', page: 0, region: 'sidebar' });
    expect(peekView(open)).toEqual({ body: '31', target: 'sidebar' });
    expect(open.child).toBeUndefined();
  });

  it('replaces the peek rather than stacking a second one', () => {
    const once = applyOp(cardPeek(), { op: 'view.open', itemId: 'c0', target: 'sidebar' }).widget!;
    const twice = applyOp(once, { op: 'view.open', itemId: 'c2', target: 'sidebar' }).widget!;
    expect(twice.peek).toEqual({ itemId: 'c2', page: 0, region: 'sidebar' });
    expect(panelText(twice)).toContain('81');
    expect(panelText(twice)).not.toContain('56');
  });

  it('opens nothing when the named item carries no prose', () => {
    const w = widget({
      id: 'n', type: 'list', title: 'bare', selected: 0,
      items: [{ id: 'a', label: 'one' }, { id: 'b', label: 'two' }],
    });
    const open = applyOp(w, { op: 'view.open', itemId: 'b', target: 'sidebar' }).widget!;
    expect(open.peek).toBeUndefined();
    expect(open.child).toBeUndefined();
  });
});

describe('the double click stays the panel’s', () => {
  it('takes it away from the type’s default when only cards carry rows', () => {
    // A plain list's default double press is `view.close`, which the panel needs instead.
    const w = deck();
    expect(w.bindings.doublePress).toBeUndefined();
    expect(w.bindings.press).toEqual({ op: 'item.open' });
  });

  it('moves no default into a card’s rows', () => {
    // A scored deck: the cards carry a value, so the type's double press is `item.add -1`.
    // The rows are per card, so a moved default would appear on one card and vanish on the next.
    const scored = widget({
      id: 's', type: 'list', title: 'score', selected: 0,
      items: [{ id: 'a', label: 'priya', value: 3, rows: [{ label: 'undo', open: { body: 'priya was 2' } }] }],
    });
    expect(sidebarRows(scored).map((r) => r.label)).toEqual(['undo']);
    expect(sidebarRows(scored)[0]!.action).toBeUndefined();
  });

  it('still moves the default when the widget declares the rows', () => {
    const w = widget({
      id: 'c', type: 'counter', title: 'score',
      counters: [{ id: 'c0', label: 'us', value: 1 }, { id: 'c1', label: 'them', value: 0 }],
      sidebar: { rows: [{ label: 'snooze', open: { body: 'later' } }] },
    });
    // A peek row reaches no action, so `undo` still moves to the panel's first row.
    expect(sidebarRows(w).map((r) => r.label)).toEqual(['undo', 'snooze']);
  });
});

describe('the schema', () => {
  it('caps a card’s rows at the panel’s four', () => {
    const rows = Array.from({ length: 5 }, (_, i) => ({ label: `r${i}`, open: { body: String(i) } }));
    expect(() => createWidget(WidgetSchema.parse({
      id: 'c', type: 'list', title: 'x', items: [{ id: 'a', label: 'one', rows }], bindings: {},
    }))).toThrow();
  });

  it('holds a card’s rows to the panel’s rules', () => {
    expect(() => createWidget(WidgetSchema.parse({
      id: 'c', type: 'list', title: 'x', items: [{ id: 'a', label: 'one', rows: [{ label: 'bad' }] }], bindings: {},
    }))).toThrow(/needs an action or an open/);
    expect(() => createWidget(WidgetSchema.parse({
      id: 'c', type: 'list', title: 'x',
      items: [{ id: 'a', label: 'one', rows: [{ label: 'save', action: { op: 'widget.save' } }] }], bindings: {},
    }))).toThrow(/Save, Reset and Close live in the menu/);
  });
});
