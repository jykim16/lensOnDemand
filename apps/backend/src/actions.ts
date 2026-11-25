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
