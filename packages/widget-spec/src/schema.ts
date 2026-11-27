import { z } from 'zod';

/**
 * The widget spec: the one shape the agent fills, the backend stores and the
 * lens renders. Limits come from the design doc's SDK table.
 */

export const WIDGET_TYPES = ['text', 'countdown', 'checklist', 'counter', 'list', 'reader'] as const;
export const GESTURES = ['press', 'doublePress', 'swipeUp', 'swipeDown'] as const;

/**
 * The three presenters (widget-types.md §4.3): rows, prose, figure. A widget type is a
 * default bundle of one presenter, its formats and its gesture map (§4), so what a
 * widget can *do* is its presenter's answer and not its type's.
 */
export const PRESENTERS = ['rows', 'prose', 'figure'] as const;
export type Presenter = (typeof PRESENTERS)[number];

/** The presenter a widget of this type draws with. The one table, read by the schema and the renderer. */
export function presenterOf(type: (typeof WIDGET_TYPES)[number]): Presenter {
  switch (type) {
    case 'checklist':
    case 'list':
    case 'counter':
      return 'rows';
    case 'countdown':
      return 'figure';
    default:
      return 'prose'; // the reader and the plain text card
  }
}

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
  /**
   * Where a press on this prose shows it: the panel (§4.7, the peek) or the page (the drill-in
   * of §4.4, which is what a ref meant before the field existed). It belongs to the ref and not
   * to a new op, because it is the same prose in the same place on glass either way — only the
   * rectangle differs, and the row that carries it already says what it opens.
   */
  target: z.enum(['sidebar', 'body']).optional(),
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
  /**
   * Start a countdown over from a duration the wearer picked: `value.set` for a figure, and
   * what a preset row is (widget-types.md §4.7). `timer.add` is the ramp — one minute more
   * than whatever is left — and a preset that added instead of set would say `5 min` and
   * mean "five more", which is the one thing a preset must never do.
   */
  z.object({ op: z.literal('timer.set'), seconds: z.number().int().positive() }),
  /** Record a lap on a stopwatch at the time the press lands. */
  z.object({ op: z.literal('timer.lap') }),
  z.object({ op: z.enum(['item.toggle', 'item.open']) }),
  z.object({ op: z.literal('item.add'), delta: z.number().int() }),
  /** Move the bordered row's value forward or back inside its domain. */
  z.object({ op: z.enum(DomainActionOp), itemId: z.string().optional() }),
  /** Set a row's value outright, for a plugin that knows the answer. */
  z.object({ op: z.literal('value.set'), itemId: z.string().optional(), value: ValueSchema }),
  /**
   * Push the row's child view, or pop it (§4.4). `target: 'sidebar'` opens a sidebar row's
   * prose into the sidebar's own region instead — the peek (§4.7) — and `row` names which
   * row it is, because the panel's border is the lens's and not the widget's; absent, it is
   * the bordered row, the same way an absent `itemId` is. `target` absent is the body, which
   * is what every stored action means.
   */
  z.object({
    op: z.enum(['view.open', 'view.close']),
    itemId: z.string().optional(),
    target: z.enum(['body', 'sidebar']).optional(),
    row: z.number().int().nonnegative().optional(),
  }),
  /** Move the border: the text host's rows have no firmware selection to move. */
  z.object({ op: z.literal('selection.move'), delta: z.number().int() }),
  /** Ask the source again. The backend runs it; nothing in the widget moves. */
  z.object({ op: z.literal('data.refresh') }),
  /**
   * Open a plugin's connection (widget-types.md §2, `unconnected`): the one press an
   * unconnected widget has. It names the plugin rather than a tool because there is no
   * connection to call through — the row is the connection, so the action is too.
   */
  z.object({ op: z.literal('plugin.connect'), plugin: z.string() }),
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

/**
 * The label of the one row an unconnected widget draws (widget-types.md §2): the connection
 * itself, named in the wearer's lowercase after the plugin. Built here so the drafter, the
 * runtime and the band cannot word the same row two ways.
 */
export const connectLabel = (plugin: string) => `connect ${plugin}`;

/**
 * A card's own panel rows, read lazily: the row schema is declared below the item that may carry
 * it (a sidebar row can carry an item's open, never the other way round), and a deck's cards use
 * exactly the rows a widget's panel does. The cap is the panel's, because that is what it draws.
 */
const ItemRowsSchema = z.array(z.lazy(() => SidebarRowSchema)).max(LIMITS.sidebarRows);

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
  /** The prose a click on this row shows (§4.4, or in the panel when its ref says so). */
  open: ViewRefSchema.optional(),
  /**
   * The panel's rows for this row alone (§4.7): a deck's cards each carry their answer, so the
   * panel follows the border while the widget's own rows stay the fallback. The cap is four per
   * card for the same reason it is four for a widget — that is what the panel draws.
   */
  rows: ItemRowsSchema.optional(),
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
 * The fields a sidebar's `select` hook may point at (widget-types.md §3, §4.7). Each one
 * is a field of the widget, so a row that selects a page, a filter or a format moves the
 * same state the presenter already draws from and the body re-renders showing it.
 */
export const SIDEBAR_SELECT_FIELDS = ['selected', 'page', 'filter', 'sort', 'format', 'timezone'] as const;
export type SidebarSelectField = (typeof SIDEBAR_SELECT_FIELDS)[number];

/**
 * Which of those fields the presenter that owns each can use (§4.7). A field a presenter
 * cannot use is refused by the schema rather than stored and silently ignored: a reader
 * has no rows to filter, a list has no timezone, and a figure has no border to move.
 *
 * `format` is the one field more than one presenter owns, because a named presentation is
 * what §4.3 gives every presenter: a list picks which value its cell shows, a figure picks
 * 24-hour or 12-hour, and either can be counting in a unit the wearer chose.
 */
export const PRESENTER_SELECT_FIELDS: Record<Presenter, readonly SidebarSelectField[]> = {
  rows: ['selected', 'filter', 'sort', 'format'],
  prose: ['page', 'format'],
  figure: ['timezone', 'format'],
};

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
  /** What a press runs when the row is a command (§3). A row has this or an `open`, never both. */
  action: ActionSchema.optional(),
  /**
   * The prose this row opens (§4.7, the peek): a Gmail list's message, a figure's split
   * summary, a source's provenance. It is the one way text is drawn in the panel, and the
   * lens routes it from this field and never has to guess which view the press meant.
   */
  open: ViewRefSchema.optional(),
  /**
   * Where that prose opens: the sidebar's own region by default, or the page when the row
   * says so. Replacing the page is the rare case — a pick that deliberately changes the
   * screen — which is why it is written in the data rather than inferred from position.
   */
  region: z.enum(['sidebar', 'body']).optional(),
  /**
   * The value a `select` hook row points its field at: `work` for a filter, `clock12` for a
   * format, `home` for a timezone. Absent means the row's place in the panel for the two
   * positional fields (`page`, `selected`), and the field cleared for the named ones — the
   * labelled "all" row of a filter is a row that names no value.
   */
  value: ValueSchema.optional(),
});

/**
 * The widget's second surface (glasses-interaction.md section 2): its own actions
 * drawn over the body on the right edge. A double click opens it and the same
 * double click closes it, on every widget, so the field carries no opener of its
 * own: the gesture belongs to the sidebar, and the widget's bindings leave it free.
 */
export const SidebarSchema = z.object({
  /**
   * The rows the panel draws. The sidebar always hosts rows (§4.7): prose inside it arrives
   * by opening a row as a peek, never as a second kind of panel, because a panel that changed
   * kind would cost the widget the gestures the panel's rows were carrying.
   */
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
 * (widget-types.md §2). Five states, drawn in the title band's one slot: `ready` says
 * nothing, `loading` draws start-state data, `refreshing` keeps the old data and says
 * so, `stale` keeps it at secondary brightness with its age, and `unconnected` draws the
 * connection in place of content the widget cannot have. `asOf` is when the data on
 * screen was fetched, which is how `stale · 2m` is measured.
 */
export const DATA_STATES = ['ready', 'loading', 'refreshing', 'stale', 'unconnected'] as const;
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

/**
 * The peek (widget-types.md §4.7): the sidebar row whose `open` is showing in the sidebar's
 * own region while the panel is open. One level is the whole stack — the prose a peek shows
 * has no rows of its own, so nothing can open from inside it — which is why this is one
 * entry rather than a stack, and why closing it goes back to the panel's rows.
 */
export const PeekSchema = z
  .object({
    /** The panel row whose `open` is showing; absent when a card's own prose is (the deck, §4.7). */
    row: z.number().int().nonnegative().optional(),
    /** The body row whose own `open` targets the panel: a deck's card, read on the card's press. */
    itemId: z.string().optional(),
    page: z.number().int().nonnegative().optional(),
    /** Where the prose is drawn: the panel (the usual) or the page a `region: 'body'` row asked for. */
    region: z.enum(['sidebar', 'body']).optional(),
  })
  .refine((p) => (p.row == null) !== (p.itemId == null), 'a peek is a panel row\'s prose or a card\'s, and never both');
export type Peek = z.infer<typeof PeekSchema>;

export const WidgetStateSchema = z.object({
  page: z.number().int().nonnegative().optional(),
  countdown: CountdownSchema.optional(),
  items: z.array(ItemSchema).max(LIMITS.items).optional(),
  selected: z.number().int().nonnegative().optional(),
  child: ChildViewSchema.optional(),
  peek: PeekSchema.optional(),
  filter: z.string().optional(),
  sort: z.string().optional(),
  format: z.string().optional(),
  timezone: z.string().optional(),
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
    /** The peek showing in the open sidebar's region, if any (§4.7). */
    peek: PeekSchema.optional(),
    /**
     * The wearer's own view of the rows, which a sidebar's `select` hook points (§4.7):
     * `filter` keeps the rows whose value is this one, `sort` orders them (`name`, `value`),
     * `format` names the cell format the whole component draws with, and `timezone` is the
     * zone a clock reads. State, like `selected`: Reset puts them back.
     */
    filter: z.string().optional(),
    sort: z.string().optional(),
    format: z.string().optional(),
    timezone: z.string().optional(),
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

    // The fifth data state (widget-types.md §2): a widget with nothing behind it draws the
    // connection, never the content it cannot have. That makes the connection the whole
    // widget — one action row naming its plugin, the press that opens it, and no content
    // anywhere — so rows that claim to be data are refused here rather than drawn as an
    // inbox the wearer presses and nothing answers. The state is a claim about the world the
    // backend keeps true; this is the shape it is allowed to wear while it says so.
    if (w.dataState?.state === 'unconnected') {
      const plugin = w.source?.plugin;
      need(!!plugin, 'an unconnected widget needs its source: the row it draws is the connection to that plugin');
      const rows = w.items ?? [];
      const action = rows[0]?.action;
      need(
        rows.length === 1 && action?.op === 'plugin.connect' && action.plugin === plugin,
        `an unconnected widget draws one row, the connection itself (${plugin ? connectLabel(plugin) : 'connect <plugin>'}): `
          + 'rows that carry no ref are content the widget cannot have',
      );
      need(
        !w.body && !w.pages?.length && !w.countdown && !w.counters?.length,
        'an unconnected widget has no content: it draws the connection in place of what it cannot read',
      );
      need(
        presenterOf(w.type) === 'rows',
        `an unconnected ${w.type} widget draws the connection, which is a row: a ${presenterOf(w.type)} presenter has nothing to draw it with`,
      );
      need(
        !!plugin && w.bindings.press?.op === 'plugin.connect' && w.bindings.press.plugin === plugin,
        `an unconnected widget's press is the connection, and the band is the only instruction the wearer gets`,
      );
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
    if (sidebar) need(sidebar.rows.length > 0, 'sidebar needs at least one row: an empty one would draw nothing');
    // The field a `select` hook points has to be one the widget's own presenter can use, or
    // the row would be a wish: a reader has no rows to filter and a figure has no border.
    const hook = sidebar?.hook;
    if (hook && 'select' in hook) {
      const presenter = presenterOf(w.type);
      const fields = PRESENTER_SELECT_FIELDS[presenter];
      need(
        fields.includes(hook.select),
        `sidebar select "${hook.select}" on a ${w.type} widget: its ${presenter} presenter selects ${fields.join(', ')}`,
      );
    }
    const selecting = !!hook && 'select' in hook;
    // The panel hosts the bordered card's rows when it has any, and the widget's rows otherwise
    // (§4.7), so a card's rows are panel rows too and are held to the same rules. A widget whose
    // only rows are its cards' is still a widget with a panel.
    const cardRows = (w.items ?? []).filter((it) => it.rows?.length);
    const allRows = [...(sidebar?.rows ?? []), ...cardRows.flatMap((it) => it.rows!)];
    // A peek is checked before the rows are counted: it can be a card's own prose, which is a
    // peek with no panel rows behind it at all.
    if (w.peek) {
      if (w.peek.itemId != null) {
        // A card's own prose, which is only a peek when its ref says the panel is where it goes.
        const card = w.items?.find((it) => it.id === w.peek!.itemId);
        need(
          !!card?.open && card.open.target === 'sidebar',
          `peek item ${w.peek.itemId} has no open targeted at the sidebar: a card shows prose in the panel only when its ref says so`,
        );
      } else {
        const rows = (w.items ?? [])[w.selected ?? 0]?.rows?.length
          ? w.items![w.selected ?? 0]!.rows!
          : sidebar?.rows ?? [];
        need(
          !!rows[w.peek.row ?? 0]?.open,
          `peek row ${w.peek.row} has no open: a peek shows the prose a sidebar row carries`,
        );
      }
    }
    if (!allRows.length) return;
    for (const [i, row] of allRows.entries()) {
      // A row is a command or a peek, never both: one press cannot run something and show
      // the prose something else is about.
      //
      // Under a `select` hook a row may carry neither, because that is what a row does there:
      // §4.7's filters, contents and timezones are rows that *point* the body and run nothing.
      // Requiring a filler action made every such row press something it did not mean, and the
      // intent routes the select first, so the filler was dead data that only looked like a command.
      need(
        !(row.action && row.open) && (selecting || !!row.action || !!row.open),
        `sidebar row "${row.label}" needs an action or an open, and not both`,
      );
      if (row.action) {
        need(
          !LIFECYCLE_OPS.includes(row.action.op),
          `sidebar row "${row.label}" is ${row.action.op}: Save, Reset and Close live in the menu, never in a sidebar`,
        );
        // It is the last of the four rendered rows by definition, so nothing can follow it.
        need(
          row.action.op !== 'sidebar.more' || i === allRows.length - 1,
          `sidebar row "${row.label}" is sidebar.more: the overflow row is the last row of a sidebar and nothing follows it`,
        );
      }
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
    for (const row of allRows) {
      if (!row.action) continue; // a row that peeks runs nothing, so it can repeat nothing
      need(
        !menu.has(shape(row.action)),
        `sidebar row "${row.label}" repeats a menu row, and the menu is already the complete list`,
      );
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

