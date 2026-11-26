import { describe, expect, it } from 'vitest';
import { WidgetSchema, withDefaults, type Widget } from '@lod/widget-spec';
import { cardPress, liveConfirm, menuFor, menuId, menuPick, takesFrame } from '../src/ui.js';

const widget = (extra: Record<string, unknown> = {}): Widget => withDefaults(WidgetSchema.parse({
  id: 'w1', type: 'checklist', title: 'groceries', items: [{ id: 'a', label: 'milk' }], bindings: {}, ...extra,
}));

describe('exactly one UI is loaded: the home page or one widget', () => {
  it('has no menu on home, so a menu press there does nothing and says nothing', () => {
    expect(menuFor(null)).toEqual([]);
    expect(menuPick(null, 1)).toBeNull();
    expect(menuPick(null, 99)).toBeNull();
  });

  it('has the widget menu on a widget: its own rows, then Save, Reset, Close', () => {
    expect(menuFor(widget()).map((r) => r.label)).toEqual(['Save', 'Reset', 'Close']);
    const withRows = widget({ menu: [{ label: 'Archive', action: { op: 'plugin.call', plugin: 'gmail', tool: 'archive', args: {}, confirm: false } }] });
    expect(menuFor(withRows).map((r) => r.label)).toEqual(['Archive', 'Save', 'Reset', 'Close']);
    expect(menuPick(withRows, 1)?.label).toBe('Archive');
    expect(menuPick(withRows, 4)?.action).toEqual({ op: 'widget.close' });
    expect(menuPick(withRows, 5)).toBeNull();
  });

  it('places a row at the itemID the page mints for it', () => {
    const w = widget();
    for (const row of menuFor(w)) expect(menuId(w, row)).toBeGreaterThanOrEqual(1);
    expect(menuId(w, menuFor(w)[2]!)).toBe(3);
  });
});

describe('Close returns home', () => {
  it('does not let a late frame for the closed widget pull it back on screen', () => {
    const w = widget();
    // The lens is home now (null), and this frame still carries the widget it closed.
    expect(takesFrame(null, w, w.id)).toBe(false);
    // A new widget is welcome, and a widget frame while a widget is open always is.
    expect(takesFrame(null, widget({ id: 'w2' }), w.id)).toBe(true);
    expect(takesFrame(w, w, null)).toBe(true);
    expect(takesFrame(w, null, null)).toBe(true);
  });
});

describe('a confirm prompt belongs to the widget that asked for it', () => {
  it('is live for its own widget', () => {
    const prompt = { widgetId: 'w1', label: 'Reset' };
    expect(liveConfirm(prompt, widget())).toBe(prompt);
  });

  it('dies when a different widget lands on glass, so the next tap is not its reset', () => {
    expect(liveConfirm({ widgetId: 'w1', label: 'Reset' }, widget({ id: 'w2' }))).toBeNull();
  });

  it('dies on the home page, where there is nothing to confirm', () => {
    expect(liveConfirm({ widgetId: 'w1', label: 'Reset' }, null)).toBeNull();
  });

  it('reports no prompt when none was asked', () => {
    expect(liveConfirm(null, widget())).toBeNull();
  });
});

describe('a press on a card that carries its own panel rows', () => {
  const deck = (rows: unknown[] | null) => withDefaults(WidgetSchema.parse({
    id: 'd', type: 'list', title: 'maths', selected: 0, bindings: {},
    items: [
      { id: 'a', label: 'what is 7 × 8', ...(rows ? { rows } : {}) },
      { id: 'b', label: 'what is 9 × 6', rows: [{ label: 'answer', open: { body: '54' } }] },
    ],
  }));

  it('reads the answer at once when the card has exactly one thing to show', () => {
    expect(cardPress(deck([{ label: 'answer', open: { body: '56' } }]), 0)).toEqual({ answer: { body: '56' }, from: 'rows' });
  });

  it('opens the card’s panel without reading anything when it holds several rows', () => {
    const rows = [
      { label: 'archive', action: { op: 'plugin.call', plugin: 'gmail', tool: 'archive', args: {}, confirm: false } },
      { label: 'snooze', open: { body: 'until tomorrow' } },
    ];
    expect(cardPress(deck(rows), 0)).toEqual({ answer: null, from: 'rows' });
    expect(cardPress(deck(null), 0)).toBeNull();
  });

  it('follows the border, so every card reads its own answer', () => {
    const w = deck([{ label: 'answer', open: { body: '56' } }]);
    expect(cardPress(w, 1)).toEqual({ answer: { body: '54' }, from: 'rows' });
  });

  it('opens a card whose panel is its prose, which used to fall through', () => {
    // A deck's card can carry no rows at all: its `open` says the panel *is* the prose (§4.7).
    const w = withDefaults(WidgetSchema.parse({
      id: 'd', type: 'list', title: 'notes', bindings: {},
      items: [{ id: 'a', label: 'priya · invoice', open: { body: 'the invoice, in full', target: 'sidebar' } }],
    }));
    expect(cardPress(w, 0)).toEqual({ answer: { body: 'the invoice, in full', target: 'sidebar' }, from: 'item' });
    // An ordinary list row carries no panel of its own, prose or rows.
    expect(cardPress(deck(null), 0)).toBeNull();
  });
});
