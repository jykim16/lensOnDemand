import { z } from 'zod';

/**
 * The widget spec: the one shape the agent fills, the backend stores and the
 * lens renders. Limits come from the design doc's SDK table.
 */

export const WIDGET_TYPES = ['text', 'countdown', 'checklist', 'counter', 'list', 'reader'] as const;
export const GESTURES = ['press', 'doublePress', 'swipeUp', 'swipeDown'] as const;

export const LIMITS = {
  titleChars: 40,
  bodyChars: 600,
  items: 20,
  countersMin: 2,
  countersMax: 4,
  menuItems: 9, // the widget's own rows; the lens appends Save, Reset and Close
  menuLabelBytes: 32,
  sidebarRows: 4, // rendered rows, the last of which is `more…` when the widget has more than four actions
} as const;

const utf8Bytes = (s: string) => new TextEncoder().encode(s).length;

/** Counters from here up are drawn as a firmware list: swipe selects a player, tap adds a point. */
export const COUNTER_LIST_MIN = 3;

/**
 * A counterId that means "the player the wearer has selected", so one binding
 * serves a scoreboard of any size and the lens and the backend resolve it the
 * same way (ops.ts counterIndex).
 */
export const SELECTED_COUNTER = '$selected';

/**
 * The transitions (widget-types.md §4.2), the closed set. Anything else that a row can
 * do is a plugin action, not a transition. None of them names a cell kind: they work
 * over a row's domain, so one op serves a bool, a range and an enum.
 *
 * `itemId` is "the row the action is about": omitted, it is the bordered row, which is
 * the row the wearer is looking at.
 */
export const DomainActionOp = ['value.next', 'value.prev'] as const;

/** A row's value: what a transition moves and a format draws. */
export const ValueSchema = z.union([z.string(), z.number(), z.boolean()]);
export type Value = z.infer<typeof ValueSchema>;

/**
 * A row's domain (widget-types.md §4.1): the set of values its value may take. Domains,
 * not cell kinds — a checkbox is a `bool`, a scoreboard a `range`, a letter grade or a
 * presence indicator an `enum` — so the transition engine only has to know how to move
 * inside a domain, and none of those needs a cell kind of its own.
 */
export const DomainSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('bool') }),
  z
    .object({
      kind: z.literal('range'),
      min: z.number(),
      max: z.number(),
      step: z.number().positive(),
      /** Past the end, keep going from the other end instead of stopping at it. */
      wrap: z.boolean().optional(),
    })
    .refine((d) => d.max >= d.min, 'a range domain needs max at or above min'),
  z.object({
    kind: z.literal('enum'),
    options: z
      .array(z.object({ id: z.string(), label: z.string(), glyph: z.string().optional() }))
      .min(1),
    wrap: z.boolean().optional(),
  }),
]);
export type Domain = z.infer<typeof DomainSchema>;
export type EnumOption = Extract<Domain, { kind: 'enum' }>['options'][number];

/**
 * What a row with `open` drills into (widget-types.md §4.4): the prose child the stack
 * holds. It is data like everything else, so the child is drawn by the same component
 * the reader is and nothing has to be fetched to open it.
 */
export const ViewRefSchema = z.object({
  title: z.string().max(LIMITS.titleChars).optional(),
  body: z.string().max(LIMITS.bodyChars).optional(),
  pages: z.array(z.string().max(LIMITS.bodyChars)).optional(),
});
export type ViewRef = z.infer<typeof ViewRefSchema>;

export const ActionSchema = z.discriminatedUnion('op', [
  z.object({ op: z.enum(['timer.pause', 'timer.resume', 'timer.cancel']) }),
  z.object({ op: z.literal('timer.add'), seconds: z.number().int() }),
  z.object({ op: z.enum(['item.toggle', 'item.open']) }),
  z.object({ op: z.literal('item.add'), delta: z.number().int() }),
  /** Move the bordered row's value forward or back inside its domain. */
  z.object({ op: z.enum(DomainActionOp), itemId: z.string().optional() }),
  /** Set a row's value outright, for a plugin that knows the answer. */
  z.object({ op: z.literal('value.set'), itemId: z.string().optional(), value: ValueSchema }),
  /** Push the row's child view, or pop it (§4.4). */
  z.object({ op: z.enum(['view.open', 'view.close']), itemId: z.string().optional() }),
  /** Move the border: the text host's rows have no firmware selection to move. */
  z.object({ op: z.literal('selection.move'), delta: z.number().int() }),
  /** Ask the source again. The backend runs it; nothing in the widget moves. */
  z.object({ op: z.literal('data.refresh') }),
  z.object({ op: z.literal('counter.add'), counterId: z.string(), delta: z.number().int() }),
  z.object({ op: z.literal('counter.undo') }),
  z.object({ op: z.enum(['page.next', 'page.prev']) }),
  // The lifecycle ops (glasses-interaction.md section 3). widget.save and
  // widget.reset are the backend's to persist and to restore; widget.close is the
  // one that ends the widget, the same way timer.cancel does.
  z.object({ op: z.enum(['widget.save', 'widget.reset', 'widget.close']) }),
  // The sidebar's overflow row (glasses-interaction.md section 2): it runs nothing
  // itself. The lens closes the sidebar and reports the menu hint, and the backend
  // parses the row so one vocabulary covers glass and server.
  z.object({ op: z.literal('sidebar.more') }),
  z.object({
    op: z.literal('plugin.call'),
    plugin: z.string(),
    tool: z.string(),
    args: z.record(z.string(), z.unknown()),
    confirm: z.boolean(),
  }),
]);
export type Action = z.infer<typeof ActionSchema>;

/** The ops that belong to the menu alone (glasses-interaction.md section 2). */
const LIFECYCLE_OPS: readonly Action['op'][] = ['widget.save', 'widget.reset', 'widget.close'];

/** The label of the sidebar's overflow row, the one row that runs nothing. */
export const SIDEBAR_MORE_LABEL = 'more…';

export const ItemSchema = z.object({
  id: z.string(),
  label: z.string().max(63), // simulator caps list item text at 63 bytes
  /**
   * The row's value (widget-types.md §4.1). `done` below is the checklist's legacy
   * spelling of a `bool` value and a bare number is a scoreboard's of a `range` one:
   * domains.ts reads both through defaults, so no stored widget needs migrating.
   */
  value: ValueSchema.optional(),
  domain: DomainSchema.optional(),
  /** A name from the format registry (§4.3); absent, the domain picks one. */
  format: z.string().optional(),
  done: z.boolean().optional(),
  ref: z.string().optional(), // the plugin's own id, e.g. a Gmail message id
  /** The child view a click on this row pushes (§4.4). */
  open: ViewRefSchema.optional(),
  /** A plugin call, for a row with nothing to modify. */
  action: ActionSchema.optional(),
});
export type Item = z.infer<typeof ItemSchema>;

export const CounterSchema = z.object({
  id: z.string(),
  label: z.string(),
  value: z.number().int(),
});

export const CountdownSchema = z.object({
  endsAt: z.string(), // ISO time from the server clock
  durationSec: z.number().int().positive(),
  paused: z.object({ remainingSec: z.number().int().nonnegative() }).optional(),
});

/**
 * One step on the undo ring. Counters and scored items share it, so counter.undo
 * reverses whichever came last; an entry carries the id of the thing it moved.
 * Old stored widgets only ever hold counter entries, which still parse.
 */
export const UndoEntry = z.union([
  z.object({ counterId: z.string(), delta: z.number().int() }),
  z.object({ itemId: z.string(), delta: z.number().int() }),
]);
export type UndoEntry = z.infer<typeof UndoEntry>;

export const MenuItemSchema = z.object({
  label: z.string().refine((s) => utf8Bytes(s) <= LIMITS.menuLabelBytes, 'menu label over 32 bytes'),
  action: ActionSchema,
});

/**
 * The fields a sidebar's `select` hook may point at (widget-types.md §3): the two the
 * built-in ops already move. A row that selects points the field at its own place in
 * the panel, so the body re-renders on the wearer's choice.
 */
export const SIDEBAR_SELECT_FIELDS = ['selected', 'page'] as const;
export type SidebarSelectField = (typeof SIDEBAR_SELECT_FIELDS)[number];

/**
 * How a sidebar's interactions reach the widget (widget-types.md §3): `applyTo: 'main'`
 * runs the row's action on the widget's own state, `select: '<field>'` points a field of
 * it at the row. Those two exist and nothing else does, so a host never has to guess.
 */
export const SidebarHookSchema = z.union([
  z.strictObject({ applyTo: z.literal('main') }),
  z.strictObject({ select: z.enum(SIDEBAR_SELECT_FIELDS) }),
]);
export type SidebarHook = z.infer<typeof SidebarHookSchema>;

export const SidebarRowSchema = z.object({
  label: z.string(), // one or two words; the lens truncates it by measurement, not by bytes
  action: ActionSchema,
});

/**
 * The widget's second surface (glasses-interaction.md section 2): its own actions
 * drawn over the body on the right edge. A double click opens it and the same
 * double click closes it, on every widget, so the field carries no opener of its
 * own: the gesture belongs to the sidebar, and the widget's bindings leave it free.
 */
export const SidebarSchema = z.object({
  rows: z.array(SidebarRowSchema).max(LIMITS.sidebarRows),
  /**
   * Optional, and absent means `applyTo: 'main'`: that is what every widget stored
   * before the field existed does, so none of them changes behaviour.
   */
  hook: SidebarHookSchema.optional(),
});
export type Sidebar = z.infer<typeof SidebarSchema>;

/**
 * The state a session writes: exactly the fields the built-in ops move. It is
 * what a widget carries in `start` so widget.reset can put it back.
 */
/**
 * Where a component's content came from outside the device, and whether it is current
 * (widget-types.md §2). Four states, drawn in the title band's one slot: `ready` says
 * nothing, `loading` draws start-state data, `refreshing` keeps the old data and says
 * so, and `stale` keeps it at secondary brightness with its age. `asOf` is when the
 * data on screen was fetched, which is how `stale · 2m` is measured.
 */
export const DATA_STATES = ['ready', 'loading', 'refreshing', 'stale'] as const;
export const DataStateSchema = z.object({
  state: z.enum(DATA_STATES),
  /** ISO instant the data on screen was fetched; without it, stale is undated. */
  asOf: z.string().optional(),
});
export type DataState = z.infer<typeof DataStateSchema>;

/**
 * The child view a row with `open` pushes (widget-types.md §4.4): the row it came from
 * and the page it is on. The stack is capped at one child — two deep on a device with
 * no back button is a maze — so the whole stack is this entry. Popping it restores the
 * list exactly, because opening or paging the child never touched `selected`.
 */
export const ChildViewSchema = z.object({
  itemId: z.string(),
  page: z.number().int().nonnegative().optional(),
});
export type ChildView = z.infer<typeof ChildViewSchema>;

export const WidgetStateSchema = z.object({
  page: z.number().int().nonnegative().optional(),
  countdown: CountdownSchema.optional(),
  items: z.array(ItemSchema).max(LIMITS.items).optional(),
  selected: z.number().int().nonnegative().optional(),
  child: ChildViewSchema.optional(),
  counters: z.array(CounterSchema).max(LIMITS.countersMax).optional(),
  undo: z.array(UndoEntry).max(50).optional(),
});
export type WidgetState = z.infer<typeof WidgetStateSchema>;

export const WidgetSchema = z
  .object({
    id: z.string(),
    type: z.enum(WIDGET_TYPES),
    title: z.string().max(LIMITS.titleChars),
    body: z.string().max(LIMITS.bodyChars).optional(),
    pages: z.array(z.string().max(LIMITS.bodyChars)).optional(), // reader only
    page: z.number().int().nonnegative().optional(),
    countdown: CountdownSchema.optional(),
    items: z.array(ItemSchema).max(LIMITS.items).optional(),
    selected: z.number().int().nonnegative().optional(), // item index, or player index on a scoreboard list
    /** The open child view: when it is set, the page draws prose instead of the rows (§4.4). */
    child: ChildViewSchema.optional(),
    counters: z.array(CounterSchema).max(LIMITS.countersMax).optional(),
    bindings: z.partialRecord(z.enum(GESTURES), ActionSchema),
    menu: z.array(MenuItemSchema).max(LIMITS.menuItems).optional(),
    /**
     * The widget's own actions on a second surface, opened and closed by a double
     * click: the sidebar owns that gesture and the defaults yield to it. Optional,
     * so every widget stored before it existed parses unchanged, and a widget with
     * nothing beyond lifecycle has none: its rows hold plugin actions and widget
     * ops only, because Save, Reset and Close are the menu's.
     */
    sidebar: SidebarSchema.optional(),
    /**
     * The freshness of everything on this widget that comes from outside the device:
     * a plugin's rows, a server deadline. Optional, so a widget that never says is
     * `ready` and draws exactly what it drew before the field existed.
     */
    dataState: DataStateSchema.optional(),
    source: z
      .object({ plugin: z.string(), tool: z.string(), args: z.record(z.string(), z.unknown()) })
      .optional(),
    savedFrom: z.string().optional(), // saved widget id when it came from the studio library
    undo: z.array(UndoEntry).max(50).optional(),
    /**
     * The widget's creation state: the snapshot `widget.reset` restores. It is part of
     * a widget's definition, so whoever constructs one records it (`createWidget`) and
     * no widget exists without it. It holds only the fields ops overwrite
     * (WidgetStateSchema), so a plain card's snapshot is empty — and Reset on it still
     * works rather than reporting that there was nothing to put back. Optional in the
     * schema so every widget stored before this rule still parses; the backend backfills
     * one (`withStart`) the first time such a widget opens, and a saved definition never
     * carries it.
     */
    start: WidgetStateSchema.optional(),
  })
  .superRefine((w, ctx) => {
    const need = (cond: boolean, msg: string) => {
      if (!cond) ctx.addIssue({ code: 'custom', message: msg });
    };
    switch (w.type) {
      case 'countdown':
        need(!!w.countdown, 'countdown widget needs countdown');
        break;
      case 'checklist':
      case 'list':
        need(!!w.items && w.items.length > 0, `${w.type} widget needs items`);
        break;
      case 'counter':
        need(
          !!w.counters && w.counters.length >= LIMITS.countersMin,
          `counter widget needs ${LIMITS.countersMin} to ${LIMITS.countersMax} counters`,
        );
        break;
      case 'reader':
        need(!!w.body || (!!w.pages && w.pages.length > 0), 'reader widget needs body or pages');
        break;
      case 'text':
        break;
    }

    // `sidebar.more` is a row of the sidebar and nothing else: as a gesture binding or a
    // menu row it would be a press that runs nothing and says nothing.
    for (const [gesture, action] of Object.entries(w.bindings)) {
      need(
        action?.op !== 'sidebar.more',
        `${gesture} is bound to sidebar.more: \`more…\` is the sidebar's overflow row, not an action`,
      );
    }
    for (const item of w.menu ?? []) {
      need(
        item.action.op !== 'sidebar.more',
        `menu row "${item.label}" is sidebar.more: \`more…\` is the sidebar's overflow row, never a menu one`,
      );
    }

    const sidebar = w.sidebar;
    if (!sidebar) return;
    need(sidebar.rows.length > 0, 'sidebar needs at least one row: an empty one would draw nothing');
    for (const [i, row] of sidebar.rows.entries()) {
      need(
        !LIFECYCLE_OPS.includes(row.action.op),
        `sidebar row "${row.label}" is ${row.action.op}: Save, Reset and Close live in the menu, never in a sidebar`,
      );
      // It is the last of the four rendered rows by definition, so nothing can follow it.
      need(
        row.action.op !== 'sidebar.more' || i === sidebar.rows.length - 1,
        `sidebar row "${row.label}" is sidebar.more: the overflow row is the last row of a sidebar and nothing follows it`,
      );
    }
    // A double click is the sidebar's own press, both ways, so a widget carrying one
    // cannot spend it on an action of its own and leave the sidebar unreachable.
    const double = w.bindings.doublePress;
    need(
      !double,
      `doublePress is bound to ${double?.op}, but this widget has a sidebar: a double click has to open and close it`,
    );
  });
export type Widget = z.infer<typeof WidgetSchema>;
export type WidgetType = Widget['type'];
export type Gesture = (typeof GESTURES)[number];

