import { describe, expect, it } from 'vitest';
import { LIMITS, WIDGET_TYPES, WidgetSchema, applyOp, withDefaults, type WidgetType } from './index.js';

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

/** §2's worst case: four actions the author wrote, one the type adds, so the fourth row is `more…`. */
const fourRows = [
  { label: 'archive', action: { op: 'item.open' } },
  { label: 'snooze', action: { op: 'item.open' } },
  { label: 'flag', action: { op: 'item.toggle' } },
  { label: 'share', action: { op: 'item.open' } },
];
const more = { label: 'more…', action: { op: 'sidebar.more' } };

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

describe('defaults yield to a sidebar', () => {
  const sidebar = { rows: [{ label: 'archive', action: { op: 'item.open' } }] };

  // The least a widget of each type needs to parse: a sidebar has to be legal on
  // every one of them, not only on the types that happen to be tested elsewhere.
  const minimal: Record<WidgetType, Record<string, unknown>> = {
    text: { body: 'paid' },
    countdown: { countdown: { endsAt: '2026-11-25T12:12:00.000Z', durationSec: 720 } },
    checklist: { items: [{ id: 'i0', label: 'eggs' }, { id: 'i1', label: 'milk' }] },
    counter: { counters: [{ id: 'c0', label: 'me', value: 0 }, { id: 'c1', label: 'sam', value: 0 }] },
    list: { items: [{ id: 'i0', label: 'Ana', value: 0 }, { id: 'i1', label: 'Ben', value: 0 }] },
    reader: { pages: ['one', 'two'] },
  };
  const build = (type: WidgetType, extra: Record<string, unknown> = {}) =>
    WidgetSchema.parse({ id: `w-${type}`, type, title: 'widget', bindings: {}, ...minimal[type], ...extra });

  const today: Record<WidgetType, unknown> = {
    text: undefined,
    countdown: { op: 'widget.reset' },
    checklist: undefined,
    counter: { op: 'counter.undo' },
    list: { op: 'item.add', delta: -1 },
    // A reader's double click is the undo of its last forward turn (widget-types.md §4.5).
    reader: { op: 'page.prev' },
  };

  it.each(WIDGET_TYPES)('leaves a %s widget with no doublePress binding', (type) => {
    const w = withDefaults(build(type, { sidebar }));
    expect(w.sidebar?.rows.length).toBeGreaterThan(0);
    expect(w.bindings.doublePress).toBeUndefined();
    expect(WidgetSchema.parse(w).sidebar?.rows.length).toBe(w.sidebar?.rows.length);
  });

  it.each(WIDGET_TYPES)('keeps the double click a %s widget has today without one', (type) => {
    expect(withDefaults(build(type)).bindings.doublePress).toEqual(today[type]);
  });

  it('leaves a reader its prev, on the swipe it already had, and spends no row on a copy', () => {
    const w = withDefaults(build('reader', { sidebar }));
    // The double click is the panel's now, but `page.prev` is still reachable: the swipe up
    // already runs it, so the panel gets no `prev` row duplicating a gesture (§4.7).
    expect(w.bindings.doublePress).toBeUndefined();
    expect(w.bindings.swipeUp).toEqual({ op: 'page.prev' });
    expect(w.sidebar?.rows).toEqual([{ label: 'archive', action: { op: 'item.open' } }]);
  });

  it('moves the double press only when the remaining gestures do not already reach it', () => {
    // The same type twice, differing only in whether a swipe still performs the double
    // click's action: the rule is about the gestures the widget keeps, not about its type.
    const swiped = build('reader', { sidebar, bindings: { swipeUp: { op: 'page.next' } } });
    expect(withDefaults(swiped).sidebar?.rows[0]).toEqual({ label: 'prev', action: { op: 'page.prev' } });

    const unswiped = withDefaults(build('reader', { sidebar }));
    expect(unswiped.sidebar?.rows).toEqual([{ label: 'archive', action: { op: 'item.open' } }]);
  });

  it("leaves a countdown's Reset in the menu, which is where Reset always lives", () => {
    const w = withDefaults(build('countdown', { sidebar }));
    // Save, Reset and Close are the menu's, so the double click it lost is not a row here:
    // the authored row is the first row and the action is still one menu press away.
    expect(w.sidebar?.rows[0]).toEqual({ label: 'archive', action: { op: 'item.open' } });
    expect(w.bindings.doublePress).toBeUndefined();
  });

  it("moves a scored list's minus tap onto the first row", () => {
    const w = withDefaults(build('list', { sidebar }));
    expect(w.sidebar?.rows[0]).toEqual({ label: '-1', action: { op: 'item.add', delta: -1 } });
    // The list still taps a point on; only the double click changed address.
    expect(w.bindings.press).toEqual({ op: 'item.add', delta: 1 });
  });

  it('adds no row to a deck whose rows are peeks, and still moves a capability nothing else reaches', () => {
    // A deck: cards whose press opens a card's prose, and a panel of answer rows. The double
    // click that popped the prose is the prose's own gesture (§4.4), so the panel gains no
    // `close` row it never had, and the deck keeps exactly the rows it authored.
    const deck = build('list', {
      items: [
        { id: 'i0', label: '7 × 8', open: { title: '7 × 8', body: '56' } },
        { id: 'i1', label: '9 × 6', open: { title: '9 × 6', body: '54' } },
      ],
      sidebar: { rows: [{ label: 'card 1', open: { title: '7 × 8', body: '56' } }] },
    });
    const w = withDefaults(deck);
    expect(w.sidebar?.rows).toEqual([{ label: 'card 1', open: { title: '7 × 8', body: '56' } }]);
    expect(w.bindings.press).toEqual({ op: 'view.open' });
    expect(w.bindings.doublePress).toBeUndefined();

    // The other direction: a capability the panel is the only place left to reach still moves.
    const counter = withDefaults(build('counter', { sidebar }));
    expect(counter.sidebar?.rows[0]).toEqual({ label: 'undo', action: { op: 'counter.undo' } });
  });

  it('adds no duplicate when a row already carries that action', () => {
    const authored = build('counter', { sidebar: { rows: [{ label: 'take one back', action: { op: 'counter.undo' } }] } });
    const w = withDefaults(authored);
    expect(w.sidebar?.rows).toEqual([{ label: 'take one back', action: { op: 'counter.undo' } }]);
  });

  it('gives four authored rows plus the moved action three actions and the more… row', () => {
    const w = withDefaults(build('counter', { sidebar: { rows: fourRows } }));

    expect(w.sidebar?.rows).toEqual([
      { label: 'undo', action: { op: 'counter.undo' } },
      fourRows[0],
      fourRows[1],
      more,
    ]);
    expect(WidgetSchema.parse(w).sidebar?.rows).toEqual(w.sidebar?.rows);
  });

  it('draws nothing over four when one of the four already carries the moved action', () => {
    const rows = [fourRows[0]!, { label: 'undo', action: { op: 'counter.undo' } }, fourRows[2]!, fourRows[3]!];
    const w = withDefaults(build('counter', { sidebar: { rows } }));

    expect(w.sidebar?.rows).toEqual(rows);
  });

  it('keeps the moved action across a second pass, with no second more… row', () => {
    const once = withDefaults(build('counter', { sidebar: { rows: fourRows } }));
    expect(withDefaults(once).sidebar?.rows).toEqual(once.sidebar?.rows);
  });

  it('runs more… as a no-op, because the lens owns what it does', () => {
    const w = build('list', { sidebar });
    expect(applyOp(w, { op: 'sidebar.more' })).toEqual({ widget: w });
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

  it('takes more… as the last row and refuses it anywhere else', () => {
    const ok = WidgetSchema.safeParse(inbox({ rows: [{ label: 'archive', action: archive }, more] }));
    expect(ok.success).toBe(true);

    const early = WidgetSchema.safeParse(inbox({ rows: [more, { label: 'archive', action: archive }] }));
    expect(early.success).toBe(false);
    expect(early.error?.issues.map((i) => i.message)).toContain(
      'sidebar row "more…" is sidebar.more: the overflow row is the last row of a sidebar and nothing follows it',
    );

    const bound = WidgetSchema.safeParse({ ...inbox(undefined), bindings: { doublePress: { op: 'sidebar.more' } } });
    expect(bound.success).toBe(false);
    expect(bound.error?.issues.map((i) => i.message)).toContain(
      'doublePress is bound to sidebar.more: `more…` is the sidebar\'s overflow row, not an action',
    );
  });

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
