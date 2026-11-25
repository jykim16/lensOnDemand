import { describe, expect, it } from 'vitest';
import { WidgetSchema, type Widget } from '@lod/widget-spec';
import { MENU_CLOSE_ID, resolveAction } from '../src/actions.js';

const widget = (extra: Partial<Widget> = {}): Widget =>
  WidgetSchema.parse({
    id: 'w1',
    type: 'list',
    title: 'Inbox',
    bindings: {},
    items: [
      { id: 'i0', label: 'priya · invoice', ref: 'm1' },
      { id: 'i1', label: 'sam · lunch', ref: 'm2' },
    ],
    ...extra,
  });

const archive = { op: 'plugin.call', plugin: 'gmail', tool: 'archive', args: { id: '$selected.ref' }, confirm: true } as const;
const star = { op: 'plugin.call', plugin: 'gmail', tool: 'star', args: { id: '$selected.ref' }, confirm: false } as const;

describe('resolveAction: menu items', () => {
  it('addresses a menu item by the itemID the lens mints (index + 1), confirm intact', () => {
    const w = widget({ menu: [{ label: 'Star', action: star }, { label: 'Archive', action: archive }] });
    expect(resolveAction(w, { menuItemId: 1 })).toEqual({ kind: 'action', action: star });
    expect(resolveAction(w, { menuItemId: 2 })).toEqual({ kind: 'action', action: archive });
  });

  it('closes on the reserved Close id whether or not the widget has a menu', () => {
    expect(resolveAction(widget({ menu: [{ label: 'Archive', action: archive }] }), { menuItemId: MENU_CLOSE_ID })).toEqual({ kind: 'close' });
    expect(resolveAction(widget(), { menuItemId: MENU_CLOSE_ID })).toEqual({ kind: 'close' });
  });

  it('reports a menuItemId past the end of the menu instead of doing nothing', () => {
    const r = resolveAction(widget({ menu: [{ label: 'Archive', action: archive }] }), { menuItemId: 2 });
    expect(r.kind).toBe('bad');
    expect(r.kind === 'bad' && r.message).toMatch(/menuItemId 2 is not on this widget: it has 1 menu item, addressed 1 to 1/);
  });

  it('reports a menuItemId on a widget with no menu', () => {
    for (const menuItemId of [1, 2, 0, -1]) {
      const r = resolveAction(widget(), { menuItemId });
      expect(r.kind).toBe('bad');
      expect(r.kind === 'bad' && r.message).toMatch(/this widget has no menu/);
    }
  });
});

describe('resolveAction: gestures', () => {
  it('returns the binding the widget carries', () => {
    // withDefaults gives a list widget press = item.open; put it on explicitly.
    const w = widget({ bindings: { press: { op: 'item.open' } } });
    expect(resolveAction(w, { gesture: 'press' })).toEqual({ kind: 'action', action: { op: 'item.open' } });
  });

  it('keeps a double press as close and other unbound gestures as a no-op', () => {
    expect(resolveAction(widget(), { gesture: 'doublePress' })).toEqual({ kind: 'close' });
    expect(resolveAction(widget(), { gesture: 'swipeUp' })).toEqual({ kind: 'none' });
  });

  it('does nothing when the input carries neither a menu item nor a gesture', () => {
    expect(resolveAction(widget(), { selected: 1 })).toEqual({ kind: 'none' });
  });
});
