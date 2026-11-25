import { describe, expect, it } from 'vitest';
import { WidgetSchema, type Widget } from '@lod/widget-spec';
import {
  CONFIRM_TTL_MS, badMenuMessage, failureTitle, matchConfirm, needsSelectedRef, resolveAction,
  type PendingConfirm,
} from '../src/actions.js';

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

  it('addresses Save, Reset and Close after the widget own rows, as ordinary rows', () => {
    const w = widget({ menu: [{ label: 'Archive', action: archive }] });
    expect(resolveAction(w, { menuItemId: 2 })).toEqual({ kind: 'lifecycle', op: 'widget.save' });
    expect(resolveAction(w, { menuItemId: 3 })).toEqual({ kind: 'lifecycle', op: 'widget.reset' });
    expect(resolveAction(w, { menuItemId: 4 })).toEqual({ kind: 'lifecycle', op: 'widget.close' });
    // No widget has a widget.menu of its own: the three constants are rows 1 to 3.
    expect(resolveAction(widget(), { menuItemId: 1 })).toEqual({ kind: 'lifecycle', op: 'widget.save' });
    expect(resolveAction(widget(), { menuItemId: 3 })).toEqual({ kind: 'lifecycle', op: 'widget.close' });
  });

  it('reports a menuItemId past the end of the menu instead of doing nothing', () => {
    const r = resolveAction(widget({ menu: [{ label: 'Archive', action: archive }] }), { menuItemId: 5 });
    expect(r.kind).toBe('bad');
    expect(r.kind === 'bad' && r.message).toMatch(
      /menuItemId 5 is not one of this widget's menu rows: its menu has 4 rows, addressed 1 to 4/,
    );
  });

  it('reports a menuItemId on a widget with no rows of its own, the old reserved close id included', () => {
    for (const menuItemId of [4, 99, 0, -1]) {
      const r = resolveAction(widget(), { menuItemId });
      expect(r.kind).toBe('bad');
      expect(r.kind === 'bad' && r.message).toMatch(/its menu has 3 rows/);
    }
  });

  it('describes the contract without naming an id that is no longer reserved', () => {
    // Close is an ordinary row, so there is no 99 and nothing to point at outside the
    // widget's own rows: a message that mentioned one would send the lens hunting for
    // a row that does not exist.
    const message = badMenuMessage(99, 3);
    expect(message).toBe("menuItemId 99 is not one of this widget's menu rows: its menu has 3 rows, addressed 1 to 3");
    expect(message).not.toMatch(/Close|plus/);
    expect(badMenuMessage(2, 1)).toMatch(/its menu has 1 row, addressed 1 to 1$/);
  });

  it('runs a widget op the lens resolved itself, such as a spoken timer change', () => {
    expect(resolveAction(widget(), { op: { op: 'timer.add', seconds: 120 } })).toEqual({ kind: 'action', action: { op: 'timer.add', seconds: 120 } });
  });
});

describe('resolveAction: gestures', () => {
  it('returns the binding the widget carries', () => {
    // withDefaults gives a list widget press = item.open; put it on explicitly.
    const w = widget({ bindings: { press: { op: 'item.open' } } });
    expect(resolveAction(w, { gesture: 'press' })).toEqual({ kind: 'action', action: { op: 'item.open' } });
  });

  it('treats every unbound gesture as a no-op: there is no hidden way out of a widget', () => {
    expect(resolveAction(widget(), { gesture: 'doublePress' })).toEqual({ kind: 'none' });
    expect(resolveAction(widget(), { gesture: 'swipeUp' })).toEqual({ kind: 'none' });
  });

  it('does nothing when the input carries neither a menu item nor a gesture', () => {
    expect(resolveAction(widget(), { selected: 1 })).toEqual({ kind: 'none' });
  });
});

describe('confirm prompts', () => {
  const pending: PendingConfirm = {
    widgetId: 'w1', plugin: 'gmail', tool: 'archive', args: { id: 'm1' }, expires: 2_000,
  };

  it('answers a press that carries the id the prompt was sent for, before the TTL runs out', () => {
    expect(matchConfirm(pending, 'w1', true, 1_000)).toBe(pending);
  });

  it('is spent and time-limited: no press, a different widget, or a later press matches nothing', () => {
    expect(matchConfirm(pending, 'w1', false, 1_000)).toBeNull();
    expect(matchConfirm(pending, 'w2', true, 1_000)).toBeNull();
    expect(matchConfirm(pending, 'w1', true, 2_000)).toBeNull();
    expect(matchConfirm(null, 'w1', true, 1_000)).toBeNull();
  });

  it('keeps a confirm live for longer than a press takes and shorter than a stale card', () => {
    expect(CONFIRM_TTL_MS).toBeGreaterThanOrEqual(30_000);
    expect(CONFIRM_TTL_MS).toBeLessThanOrEqual(300_000);
  });
});

describe('write arguments', () => {
  it('spots the placeholder that needs the selected item filled in', () => {
    expect(needsSelectedRef({ id: '$selected.ref' })).toBe(true);
    expect(needsSelectedRef({ id: 'm1', note: 'ok' })).toBe(false);
  });

  it('names the tool in the failure card title within the lens title limit', () => {
    expect(failureTitle('archive')).toBe("Couldn't archive");
    expect(failureTitle('draft_reply')).toBe("Couldn't draft reply");
    expect(failureTitle('a'.repeat(60)).length).toBe(40);
  });
});
