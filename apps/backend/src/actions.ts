import { isLifecycle, menuRows, type Action, type Gesture, type Widget } from '@lod/widget-spec';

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
};

/** The three lifecycle ops, which act on the widget rather than on its content. */
export type LifecycleOp = 'widget.save' | 'widget.reset' | 'widget.close';

export type Resolved =
  | { kind: 'lifecycle'; op: LifecycleOp }
  | { kind: 'action'; action: Action }
  | { kind: 'none' }
  | { kind: 'bad'; message: string };

/**
 * The 400 for a menu id the widget has no row for. The contract is that a menu id is
 * one of the widget's own menu rows — its plugin rows followed by Save, Reset and Close,
 * addressed from 1 — so the message says exactly that and nothing about ids that used
 * to be reserved. The old text offered "plus 99 for Close", which stopped being true
 * when Close became an ordinary row (glasses-interaction.md §3).
 */
export function badMenuMessage(menuItemId: number, menuLength: number): string {
  return `menuItemId ${menuItemId} is not one of this widget's menu rows: its menu has ${menuLength} row${menuLength === 1 ? '' : 's'}, addressed 1 to ${menuLength}`;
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

export function resolveAction(w: Widget, input: ActionInput): Resolved {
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
  if (input.gesture && w.bindings[input.gesture]) return { kind: 'action', action: w.bindings[input.gesture]! };
  return { kind: 'none' };
}
