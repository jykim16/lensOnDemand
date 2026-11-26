import {
  bindingsFor, isLifecycle, menuRows, sidebarIntent, sidebarRows,
  type Action, type Gesture, type SidebarSelectField, type Value, type ViewRef, type Widget,
} from '@lod/widget-spec';

/**
 * Which action a press, a menu pick or a spoken command means, as plain data so it
 * can be tested without the Durable Object runtime. The lens sends a menu item's
 * itemID, which render.ts mints as row + 1 over the widget's own rows followed by
 * Save, Reset and Close (glasses-interaction.md §3): Close is an ordinary row, so
 * there is no reserved id anywhere.
 */

export type ActionInput = {
  gesture?: Gesture;
  menuItemId?: number;
  selected?: number;
  confirmed?: boolean;
  /** A widget op the lens resolved itself, such as a countdown number said aloud. */
  op?: Action;
  /**
   * The row of the widget's sidebar the wearer pressed, addressed from 0 the way the panel
   * draws it. The backend resolves it with `resolveSidebarRow` before the gesture, menu and
   * op paths, so a row that selects a field, opens prose or runs an action is decided once,
   * by the same `sidebarIntent` the lens reads.
   */
  sidebarRow?: number;
};

/** The three lifecycle ops, which act on the widget rather than on its content. */
export type LifecycleOp = 'widget.save' | 'widget.reset' | 'widget.close';

export type Resolved =
  | { kind: 'lifecycle'; op: LifecycleOp }
  | { kind: 'action'; action: Action }
  /** A sidebar row that points a field of the widget at a value: apply and store it. */
  | { kind: 'select'; field: SidebarSelectField; value: Value | null }
  /** A sidebar row that opens prose in the panel: drawn for this press, never stored. */
  | { kind: 'peek'; open: ViewRef; region: 'sidebar' | 'body'; row: number }
  | { kind: 'none' }
  | { kind: 'bad'; message: string };

/** What a gesture, a menu id or an op resolves to: the two sidebar answers cannot come from them. */
export type ActionResolved = Exclude<Resolved, { kind: 'select' } | { kind: 'peek' }>;

/** The prose a pressed item carries, and the region the card said to draw it in. */
export type ItemPeek = { open: ViewRef; region: 'sidebar' | 'body' };

export function badMenuMessage(menuItemId: number, menuLength: number): string {
  return `menuItemId ${menuItemId} is not on this widget: its menu has ${menuLength} row${menuLength === 1 ? '' : 's'}, addressed 1 to ${menuLength}`;
}

/**
 * The same refusal for a sidebar row, which the panel addresses from 0: the message names
 * how big the panel is, so a lens sending a stale row can be told what it should have sent.
 *
 * A deck is the case that made the old sentence a lie: its panel is its cards' own prose
 * (`open`s), so there are no rows to address while the wearer is looking straight at a panel.
 * A widget that names a panel some way — its own rows, or its cards' opens — is told the panel
 * has no rows to address; only a widget with no panel at all is told it has no sidebar.
 */
export function badSidebarMessage(w: Widget, sidebarRow: number): string {
  const rowCount = sidebarRows(w).length;
  if (rowCount) {
    return `sidebarRow ${sidebarRow} is not on this widget: its sidebar has ${rowCount} row${rowCount === 1 ? '' : 's'}, addressed 0 to ${rowCount - 1}`;
  }
  const cards = (w.items ?? []).some((it) => it.open || it.rows?.length);
  if (cards) return `sidebarRow ${sidebarRow} is not on this widget: its cards' panel has no rows to address`;
  return `sidebarRow ${sidebarRow} is not on this widget: it has no sidebar`;
}

/**
 * What a press on one of the widget's sidebar rows means. `sidebarIntent` clamps a row into
 * the panel, so the bounds are checked here first: an out-of-range row is the caller's
 * mistake and says so, rather than silently acting on the row at the edge.
 *
 * The three answers are the three things a row can be (§4.7): `select` moves the field its
 * hook names, `peek` opens the prose the row carries, and an action row is handed back as a
 * plain action so it runs through the same path a bound gesture does.
 */
export function resolveSidebarRow(w: Widget, row: number): Resolved {
  const rows = sidebarRows(w).length;
  if (!Number.isInteger(row) || row < 0 || row >= rows) return { kind: 'bad', message: badSidebarMessage(w, row) };
  const intent = sidebarIntent(w, row);
  if (!intent) return { kind: 'none' };
  if ('peek' in intent) return { kind: 'peek', open: intent.peek, region: intent.region, row: intent.row };
  if ('select' in intent) return { kind: 'select', field: intent.select, value: intent.value };
  return { kind: 'action', action: intent.action };
}

/**
 * The prose the pressed item carries (widget-types.md §4.7, the deck): a card's `open` is the
 * same viewRef a panel row carries, so a press on the card is answered the way a press on a
 * row is — the prose goes where the card said, and to the page for a card that asked for
 * `target: 'body'`. A press that names the region itself is honoured for a card whose ref
 * declares none, which is how the lens asks for a bare card's answer in the panel.
 *
 * The item is the one the op names, or the bordered row, which is the row the press was on.
 * A card that declares no `open`, and a widget whose items carry none, is not this answer:
 * the press keeps the path it had, so a list with nothing behind its rows still says nothing
 * behind them. An op that names a panel `row`, or points at the panel with no item, is the
 * panel's own answer and was resolved above.
 */
export function resolveItemOpen(w: Widget, action: Action): ItemPeek | null {
  if (action.op !== 'view.open' && action.op !== 'item.open') return null;
  const named = action.op === 'view.open' && action.itemId != null;
  if (action.op === 'view.open' && (action.row != null || (!named && action.target != null))) return null;
  const items = w.items ?? [];
  const at = named ? items.findIndex((it) => it.id === action.itemId) : (w.selected ?? 0);
  const open = items[at]?.open;
  if (!open) return null;
  const region = open.target ?? (action.op === 'view.open' ? action.target : undefined);
  return region ? { open, region } : null;
}

/** The placeholder a widget's action uses to mean "the selected item's plugin id". */
export const SELECTED_REF = '$selected.ref';

/** How long a confirm prompt stays live: long enough for a press, short enough that a stale prompt dies. */
export const CONFIRM_TTL_MS = 120_000;

/**
 * The write the wearer was asked to confirm, recorded when the confirm prompt goes
 * out. A confirm used to be re-resolved against the widget the lens sent, so a widget
 * id that had drifted in the round trip made the press land on nothing; keeping the
 * resolved call here lets the confirming press run exactly what it was shown.
 */
export type PendingConfirm = {
  widgetId: string;
  plugin: string;
  tool: string;
  args: Record<string, unknown>;
  expires: number;
};

/** True when the args still need the selected item's ref filled in. */
export function needsSelectedRef(args: Record<string, unknown>): boolean {
  return JSON.stringify(args).includes(SELECTED_REF);
}

/** The pending confirm this press answers, or null when it answers nothing. */
export function matchConfirm(
  pending: PendingConfirm | null,
  widgetId: string,
  confirmed: boolean,
  now = Date.now(),
): PendingConfirm | null {
  if (!confirmed || !pending) return null;
  if (pending.expires <= now) return null;
  return pending.widgetId === widgetId ? pending : null;
}

/** "Couldn't archive": the tool's own name, made readable for a title. */
export function failureTitle(toolName: string): string {
  return `Couldn't ${toolName.replace(/_/g, ' ')}`.slice(0, 40);
}

export function resolveAction(w: Widget, input: ActionInput): ActionResolved {
  if (input.op) return { kind: 'action', action: input.op };
  if (input.menuItemId != null) {
    // An id the widget does not have is the lens's mistake, not a no-op: say so.
    const menu = menuRows(w);
    const item = Number.isInteger(input.menuItemId) ? menu[input.menuItemId - 1] : undefined;
    if (!item) return { kind: 'bad', message: badMenuMessage(input.menuItemId, menu.length) };
    return isLifecycle(item.action) ? { kind: 'lifecycle', op: item.action.op as LifecycleOp } : { kind: 'action', action: item.action };
  }
  // An unbound gesture is nothing: there is no hidden way out of a widget, because
  // Close is a menu row and a thing to say, and nothing else (glasses-interaction.md §1).
  // `bindingsFor` is the screen on glass: with a child view open the press turns its page
  // and the double click pops it, not the widget's own pair.
  const bound = bindingsFor(w);
  if (input.gesture && bound[input.gesture]) return { kind: 'action', action: bound[input.gesture]! };
  return { kind: 'none' };
}
