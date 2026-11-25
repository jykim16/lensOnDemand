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
  figureLaps: 20, // a stopwatch's lap list; the panel shows one at a time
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
  /**
   * Start or stop a figure's clock whichever way it is going: a stopwatch's press. The
   * named pause and resume are a countdown's, whose button says which one it will do
   * (`pause`/`resume`); a stopwatch has no deadline, and chrome.ts's rule that hides a
   * pause on a finished timer would hide a running stopwatch's only press.
   */
  z.object({ op: z.literal('timer.toggle') }),
  z.object({ op: z.literal('timer.add'), seconds: z.number().int() }),
  /** Record a lap on a stopwatch at the time the press lands. */
  z.object({ op: z.literal('timer.lap') }),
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
export const LIFECYCLE_OPS: readonly Action['op'][] = ['widget.save', 'widget.reset', 'widget.close'];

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

/**
 * The figure's variants (widget-types.md §4.3): one presenter, three clocks. The mode is
 * data, not a widget type, so a clock is a figure that reads the device clock and a
 * stopwatch one that reads its own lap list — no new renderer, and no new type.
 */
export const FIGURE_MODES = ['countdown', 'stopwatch', 'clock'] as const;
export type FigureMode = (typeof FIGURE_MODES)[number];

/**
 * A stopwatch's own data: the run in progress (`since`, absent when it is not running),
 * the time banked before it (`elapsedMs`), and the laps the wearer recorded, each one
 * the elapsed time it fell at.
 */
export const StopwatchSchema = z.object({
  since: z.string().optional(),
  elapsedMs: z.number().int().nonnegative(),
  laps: z.array(z.number().int().nonnegative()).max(LIMITS.figureLaps).optional(),
});
export type Stopwatch = z.infer<typeof StopwatchSchema>;

/**
 * The figure's data block. The field is still called `countdown` because every figure
 * began as a timer, and stored widgets and the chrome both read it by that name; `mode`
 * says which of the three clocks it is, and each mode requires only its own fields.
 */
export const CountdownSchema = z
  .object({
    /** Absent on every timer stored before the mode existed, and then it is a countdown. */
    mode: z.enum(FIGURE_MODES).optional(),
    endsAt: z.string().optional(), // countdown: the server's deadline
    durationSec: z.number().int().positive().optional(), // countdown: what it started at
    paused: z.object({ remainingSec: z.number().int().nonnegative() }).optional(),
    stopwatch: StopwatchSchema.optional(),
  })
  .superRefine((c, ctx) => {
    const mode = c.mode ?? 'countdown';
    const need = (ok: boolean, message: string) => {
      if (!ok) ctx.addIssue({ code: 'custom', message });
    };
    if (mode === 'countdown') {
      need(!!c.endsAt, 'a countdown needs endsAt: its deadline is what it counts to');
      need(c.durationSec != null, 'a countdown needs durationSec: its rail is a share of it');
    }
    if (mode === 'stopwatch') need(!!c.stopwatch, 'a stopwatch needs its stopwatch data');
    // A figure's data says what its clock reads and nothing else: a clock has no deadline,
    // no duration and no laps, and a stray field would draw a rail or a lap that never was.
    if (mode === 'clock') {
      need(
        !c.endsAt && c.durationSec == null && !c.paused && !c.stopwatch,
        'a clock has no deadline, duration, pause or laps: it reads the device clock',
      );
    }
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
      .object({
        plugin: z.string(),
        tool: z.string(),
        args: z.record(z.string(), z.unknown()),
        /**
         * The source's own cadence, copied from the tool's lens hint when the rows
         * arrived: how many seconds what it returns stays fresh. Absent means it does
         * not decay, so the widget is re-read only when the wearer asks.
         */
        ttlSec: z.number().int().nonnegative().optional(),
      })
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
        // A clock reads the device clock, so there is no source to be refreshing and
        // nothing that could ever go stale: the one state it must never wear is a data
        // state, because the band would then say `refreshing` about a number that is live.
        need(
          w.countdown?.mode !== 'clock' || !w.dataState,
          'a clock reads the device clock: it has no source and no data state',
        );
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
    // A sidebar that repeats a gesture or a menu row teaches the wearer that the gestures
    // and the menu are optional (widget-types.md §4.7). Refused here rather than tie-broken
    // while drawing, so a widget never reaches the glass with two ways to do one thing.
    const shape = (a: Action) =>
      JSON.stringify(a, (_, v) => (v && typeof v === 'object' && !Array.isArray(v)
        ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => x.localeCompare(y)))
        : v));
    const menu = new Set((w.menu ?? []).map((m) => shape(m.action)));
    const gestures = new Map(Object.entries(w.bindings).flatMap(([g, a]) => (a ? [[shape(a), g] as const] : [])));
    for (const row of sidebar.rows) {
      need(
        !menu.has(shape(row.action)),
        `sidebar row "${row.label}" repeats a menu row, and the menu is already the complete list`,
      );
      // A row that repeats a gesture teaches the wearer the gesture is optional (§4.7).
      const repeated = gestures.get(shape(row.action));
      need(
        !repeated,
        `sidebar row "${row.label}" repeats the ${repeated} gesture: a sidebar that repeats a gesture teaches the wearer the gesture is optional`,
      );
    }
  });
export type Widget = z.infer<typeof WidgetSchema>;
export type WidgetType = Widget['type'];
export type Gesture = (typeof GESTURES)[number];

