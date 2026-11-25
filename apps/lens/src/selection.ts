import { selectionRows, type Widget } from '@lod/widget-spec';

/** The row the firmware's selection border sits on after a page is painted. */
export const BORDER_ROW = 0;

export type Painted = { page: Widget; row: number };

/**
 * The widget as drawn on glass, with the wearer's item carried into it, and the row
 * the border is on. The firmware puts the border back on row 1 after every rebuild,
 * and SDK 0.0.16 replaces list text only by rebuilding, so the wearer's item has to
 * survive a rebuild of the same widget and go into the page for the renderer to draw
 * on that row (render.ts itemOrder). A different widget starts a fresh page.
 */
export function pageFor(previous: Widget | null, next: Widget, selected: number): Painted {
  const same = previous?.id === next.id;
  const rows = selectionRows(next);
  const at = Math.max(0, Math.min(same ? selected : next.selected ?? 0, Math.max(0, rows - 1)));
  return { page: { ...next, selected: at }, row: BORDER_ROW };
}
