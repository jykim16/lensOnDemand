import { rowToItem, rowsHost, selectionRows, type Widget } from '@lod/widget-spec';

/** The row the firmware's selection border sits on after a page is painted. */
export const BORDER_ROW = 0;

export type Painted = { page: Widget; row: number };

/**
 * The widget as drawn on glass, with the wearer's item carried into it, and the row
 * the border is on. The firmware puts the border back on row 1 after every rebuild,
 * and SDK 0.0.16 replaces list text only by rebuilding, so the wearer's item has to
 * survive a rebuild of the same widget and go into the page for the renderer to draw
 * on that row (render.ts itemOrder). A different widget starts a fresh page.
 *
 * On a firmware list the border cannot be put back where the wearer left it (§4.7b): the
 * host draws the rows in their given order and starts its border on row 1, so a rebuilt
 * deck comes back on its first card. The page therefore carries the row the border is
 * *actually* on — `stateIndicator` counts from it, a press acts on it, and the bands never
 * name a row the wearer is not on. A counter board already draws the wearer's player first
 * (counterOrder), so this is the same answer there; the text host paints its own border on
 * the wearer's row and keeps it.
 */
export function pageFor(previous: Widget | null, next: Widget, selected: number): Painted {
  const same = previous?.id === next.id;
  const rows = selectionRows(next);
  const at = Math.max(0, Math.min(same ? selected : next.selected ?? 0, Math.max(0, rows - 1)));
  const onBorder = rowsHost(next) === 'list' ? rowToItem({ ...next, selected: at }, BORDER_ROW) : at;
  return { page: { ...next, selected: onBorder }, row: BORDER_ROW };
}
