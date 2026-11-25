import { describe, expect, it } from 'vitest';
import { LIMITS, WidgetSchema } from './index.js';

/**
 * The sidebar field of glasses-interaction.md section 2: a widget's own actions on
 * a second surface, opened by one gesture it declares. The lens owns everything
 * drawn; the schema only has to make a legal sidebar expressible and an illegal
 * one unparseable.
 */

const inbox = (sidebar: unknown) => ({
  id: 'w-mail',
  type: 'list',
  title: 'Inbox',
  bindings: {},
  items: [{ id: 'i0', label: 'Priya: invoice', ref: 'm1' }],
  sidebar,
});

describe('a widget with a sidebar', () => {
  it('parses with the opener gesture and its action rows', () => {
    const w = WidgetSchema.parse(
      inbox({
        open: 'press',
        rows: [
          { label: 'archive', action: { op: 'plugin.call', plugin: 'gmail', tool: 'archive', args: { id: '$selected.ref' }, confirm: false } },
          { label: 'open next', action: { op: 'item.open' } },
        ],
      }),
    );

    expect(w.sidebar).toEqual({
      open: 'press',
      rows: [
        { label: 'archive', action: { op: 'plugin.call', plugin: 'gmail', tool: 'archive', args: { id: '$selected.ref' }, confirm: false } },
        { label: 'open next', action: { op: 'item.open' } },
      ],
    });
  });

  it('takes doublePress as its opener too, and survives a JSON round trip', () => {
    const w = WidgetSchema.parse(
      inbox({ open: 'doublePress', rows: [{ label: 'snooze', action: { op: 'item.toggle' } }] }),
    );
    expect(WidgetSchema.parse(JSON.parse(JSON.stringify(w))).sidebar?.open).toBe('doublePress');
  });

  it(`holds at most ${LIMITS.sidebarRows} rows, because more than that is a list`, () => {
    const rows = Array.from({ length: LIMITS.sidebarRows + 1 }, (_, i) => ({ label: `row ${i}`, action: { op: 'item.open' } }));
    expect(WidgetSchema.safeParse(inbox({ open: 'press', rows })).success).toBe(false);
  });
});

describe('a widget stored before sidebars existed', () => {
  it('parses unchanged, with no sidebar field', () => {
    const stored = {
      id: 'old',
      type: 'countdown',
      title: 'Pasta',
      bindings: { press: { op: 'timer.pause' }, doublePress: { op: 'timer.cancel' } },
      countdown: { endsAt: '2026-11-25T12:12:00.000Z', durationSec: 720 },
      menu: [{ label: 'Keep warm', action: { op: 'timer.add', seconds: 60 } }],
    };

    const w = WidgetSchema.parse(stored);

    expect(w.sidebar).toBeUndefined();
    expect(w).toEqual(stored);
  });
});

describe('a sidebar the schema refuses', () => {
  it('needs at least one row', () => {
    const r = WidgetSchema.safeParse(inbox({ open: 'press', rows: [] }));
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.message)).toContain('sidebar needs at least one row: an empty one would draw nothing');
  });

  it.each(['widget.save', 'widget.reset', 'widget.close'])(
    'never carries %s, because lifecycle is the menu\'s alone',
    (op) => {
      const r = WidgetSchema.safeParse(inbox({ open: 'doublePress', rows: [{ label: 'close', action: { op } }] }));
      expect(r.success).toBe(false);
      expect(r.error?.issues[0]?.message).toMatch(/live in the menu/);
    },
  );

  it('rejects an opener gesture that is already bound to another action', () => {
    const r = WidgetSchema.safeParse({
      ...inbox({ open: 'press', rows: [{ label: 'archive', action: { op: 'item.open' } }] }),
      bindings: { press: { op: 'item.toggle' } },
    });
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.message)).toContain(
      'sidebar opens on press, but press is already bound to item.toggle: one gesture, one meaning',
    );
  });
});
