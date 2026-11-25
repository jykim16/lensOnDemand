import type { Action, Gesture, Widget } from '@lod/widget-spec';

/**
 * Which action a press or a menu pick means, as plain data so it can be tested
 * without the Durable Object runtime. The lens sends a menu item's itemID, which
 * render.ts mints as index + 1 and closes with 99.
 */

export type ActionInput = {
  gesture?: Gesture;
  menuItemId?: number;
  selected?: number;
  confirmed?: boolean;
};

/** The lens's Close item, fixed by render.ts so it never collides with a widget's menu. */
export const MENU_CLOSE_ID = 99;

export type Resolved =
  | { kind: 'close' }
  | { kind: 'action'; action: Action }
  | { kind: 'none' }
  | { kind: 'bad'; message: string };

export function badMenuMessage(menuItemId: number, menuLength: number): string {
  if (!menuLength) {
    return `this widget has no menu, so menuItemId ${menuItemId} addresses nothing (${MENU_CLOSE_ID} closes it)`;
  }
  return `menuItemId ${menuItemId} is not on this widget: it has ${menuLength} menu item${menuLength === 1 ? '' : 's'}, addressed 1 to ${menuLength}, plus ${MENU_CLOSE_ID} for Close`;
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
  if (input.menuItemId != null) {
    if (input.menuItemId === MENU_CLOSE_ID) return { kind: 'close' };
    // An id the widget does not have is the lens's mistake, not a no-op: say so.
    const menu = w.menu ?? [];
    const item = Number.isInteger(input.menuItemId) ? menu[input.menuItemId - 1] : undefined;
    if (!item) return { kind: 'bad', message: badMenuMessage(input.menuItemId, menu.length) };
    return { kind: 'action', action: item.action };
  }
  if (input.gesture) {
    const action = w.bindings[input.gesture];
    if (action) return { kind: 'action', action };
    // A double press with nothing bound is the lens's close gesture.
    if (input.gesture === 'doublePress') return { kind: 'close' };
  }
  return { kind: 'none' };
}
