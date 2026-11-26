import { bindingsFor, menuRows, type Action, type Gesture, type MenuRow, type ViewRef, type Widget } from '@lod/widget-spec';

/**
 * Exactly one UI is loaded at any time: the home page or one widget
 * (glasses-interaction.md §1). There is no stack, so nothing here can go "back":
 * a widget is what the backend says is current, and Close returns home.
 *
 * `null` is the home page, not the absence of a widget. Home has no menu, no
 * bindings and its own hint, so a gesture or menu press there is answered by the
 * screen rather than by a widget that happens to be missing.
 */

/** The menu of what is on glass; home has none, so a menu press there says nothing. */
export function menuFor(w: Widget | null): MenuRow[] {
  return w ? menuRows(w) : [];
}

/** The row a menu pick means, or null when the pick addresses nothing on this screen. */
export function menuPick(w: Widget | null, itemId: number): MenuRow | null {
  return menuFor(w)[itemId - 1] ?? null;
}

/**
 * Where a row sits in the menu, 1-based, which is the itemID the page mints for it;
 * 0 when the widget does not draw that row. Rows are compared by what they draw and
 * do, because the voice matcher reads its own copy of the menu.
 */
export function menuId(w: Widget, row: MenuRow): number {
  return menuRows(w).findIndex((r) => r.label === row.label && JSON.stringify(r.action) === JSON.stringify(row.action)) + 1;
}

/**
 * What a press on the bordered card means (§4.7): the panel opens on that card, and when the
 * card's one row is its answer the answer reads at once — a hand presses a flashcard, it does
 * not open a panel first.
 *
 * A card carries its panel in one of two ways, and a deck uses both: `rows`, where the panel is
 * the card's own actions, or a bare `open` targeted at the sidebar, where the panel *is* the
 * prose. The second used to fall through here, so a deck's press became nothing at all. Null is a
 * card with no panel of its own, which is every row of an ordinary list.
 */
export type CardPress = { answer: ViewRef | null; from: 'rows' | 'item' };

export function cardPress(w: Widget, at: number): CardPress | null {
  const card = w.items?.[at];
  if (!card) return null;
  const rows = card.rows ?? [];
  if (rows.length) return { answer: rows.length === 1 ? rows[0]?.open ?? null : null, from: 'rows' };
  if (card.open?.target === 'sidebar') return { answer: card.open, from: 'item' };
  return null;
}

/**
 * The action a gesture runs on the widget that is on glass *now*. A gesture held while
 * a widget change was on its way is delivered through this, so it always resolves
 * against the page the wearer can see rather than the one being replaced.
 */
export function gestureAction(w: Widget, gesture: Gesture): Action | undefined {
  // The bindings of the screen on glass: an open child view is prose, so its press turns
  // the page and its double click is the way back (widget-types.md §4.4).
  return bindingsFor(w)[gesture];
}

/**
 * Does a widget frame from the backend belong on glass? A frame for the widget the
 * wearer just closed does not: Close is instant, and the home page appearing is its
 * whole feedback, so a backend that has not cleared its current widget yet must not
 * pull it back onto the lens.
 */
export function takesFrame(w: Widget | null, incoming: Widget | null, closedId: string | null): boolean {
  return !(w == null && incoming != null && incoming.id === closedId);
}

/**
 * The confirm prompt that is live on glass, if any. A prompt belongs to the widget that
 * asked for it, so it is never honoured against another one: the wearer asked to reset
 * that timer, and a new widget arriving must not turn their next tap into a reset of
 * something they never asked about (§1: exactly one UI, and its state with it).
 */
export function liveConfirm<T extends { widgetId: string }>(confirm: T | null, w: Widget | null): T | null {
  return confirm && w && confirm.widgetId === w.id ? confirm : null;
}
