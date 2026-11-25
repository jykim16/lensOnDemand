import { describe, expect, it } from 'vitest';
import { LIMITS, WidgetSchema } from './index.js';

/**
 * The sidebar field of glasses-interaction.md section 2: a widget's own actions on
 * a second surface, opened and closed by the same double click. The lens owns
 * everything drawn; the schema only has to make a legal sidebar expressible and an
 * illegal one unparseable.
 */

const inbox = (sidebar: unknown) => ({
  id: 'w-mail',
  type: 'list',
  title: 'Inbox',
  bindings: {},
  items: [{ id: 'i0', label: 'Priya: invoice', ref: 'm1' }],
  sidebar,
});

const archive = { op: 'plugin.call', plugin: 'gmail', tool: 'archive', args: { id: '$selected.ref' }, confirm: false };

describe('a widget with a sidebar', () => {
  it('parses with its action rows and no opener of its own', () => {
    const w = WidgetSchema.parse(
      inbox({
        rows: [
          { label: 'archive', action: archive },
          { label: 'open next', action: { op: 'item.open' } },
        ],
      }),
    );

    expect(w.sidebar).toEqual({
      rows: [
        { label: 'archive', action: archive },
        { label: 'open next', action: { op: 'item.open' } },
      ],
    });
    expect(w.sidebar).not.toHaveProperty('open');
  });

  it('survives a JSON round trip', () => {
    const w = WidgetSchema.parse(inbox({ rows: [{ label: 'snooze', action: { op: 'item.toggle' } }] }));
    expect(WidgetSchema.parse(JSON.parse(JSON.stringify(w))).sidebar?.rows[0]?.label).toBe('snooze');
  });

  it(`holds at most ${LIMITS.sidebarRows} rows, because more than that is a list`, () => {
    const rows = Array.from({ length: LIMITS.sidebarRows + 1 }, (_, i) => ({ label: `row ${i}`, action: { op: 'item.open' } }));
    expect(WidgetSchema.safeParse(inbox({ rows })).success).toBe(false);
  });

  it('leaves a widget without a sidebar free to bind its double click', () => {
    const w = WidgetSchema.parse({ ...inbox(undefined), bindings: { doublePress: { op: 'item.toggle' } } });
    expect(w.sidebar).toBeUndefined();
    expect(w.bindings.doublePress).toEqual({ op: 'item.toggle' });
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
    const r = WidgetSchema.safeParse(inbox({ rows: [] }));
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.message)).toContain('sidebar needs at least one row: an empty one would draw nothing');
  });

  it.each(['widget.save', 'widget.reset', 'widget.close'])(
    "never carries %s, because lifecycle is the menu's alone",
    (op) => {
      const r = WidgetSchema.safeParse(inbox({ rows: [{ label: 'close', action: { op } }] }));
      expect(r.success).toBe(false);
      expect(r.error?.issues[0]?.message).toMatch(/live in the menu/);
    },
  );

  it('rejects a widget that spends its double click on its own action instead of the sidebar', () => {
    const r = WidgetSchema.safeParse({
      ...inbox({ rows: [{ label: 'archive', action: archive }] }),
      bindings: { doublePress: { op: 'item.toggle' } },
    });
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.message)).toContain(
      'doublePress is bound to item.toggle, but this widget has a sidebar: a double click has to open and close it',
    );
  });
});
