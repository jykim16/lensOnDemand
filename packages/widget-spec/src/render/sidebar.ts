import type { Action, Sidebar, SidebarHook, SidebarSelectField, Widget } from '../schema.js';
import type { ComponentDrawing, Region, ViewState } from './regions.js';
import { REGIONS, SIDEBAR, innerWidth } from './regions.js';
import { listBoxIn } from './list.js';
import { fitRowLabel, rowTextWidth } from './text.js';

/**
 * The sidebar as a host (widget-types.md §3): a second region that draws a component
 * from the same vocabulary as the body, with rows from the same item schema, and one
 * declared hook that points an interaction at the body's state. Opening it draws an
 * overlay and changes nothing else; only an interaction moves the main widget.
 */

/** One row of a widget's sidebar: a label and the action a click on it runs. */
export type SidebarRow = Sidebar['rows'][number];

/** The gesture that toggles the sidebar, in both directions. Fixed behaviour, not a field. */
export const SIDEBAR_GESTURE = 'doublePress' as const;

/**
 * The one way anything reads a widget's sidebar. An empty row list is no sidebar: the
 * schema already rejects it, and a panel with nothing in it would draw nothing.
 */
export function sidebarOf(w: Widget): Sidebar | null {
  return w.sidebar?.rows.length ? w.sidebar : null;
}

/**
 * A widget that carries a sidebar cannot also bind its double click: that would leave the
 * wearer no way in or out, and the schema rejects it. If such a widget ever reaches the
 * lens, the sidebar still wins (it is fixed behaviour) and this says so, rather than a
 * tie-break hidden in the renderer.
 */
export function sidebarConflict(w: Widget): boolean {
  return !!sidebarOf(w) && !!w.bindings[SIDEBAR_GESTURE];
}

/**
 * The rows the sidebar draws, exactly as the widget carries them (§2). The overflow row
 * is data too: `withDefaults` puts `more…` in the fourth row when the actions run past
 * them, so the renderer draws what it is handed and never mints a row of its own — a
 * renderer that appended its own would drift from the cap the moment either side moved.
 */
export function sidebarRows(w: Widget): SidebarRow[] {
  return sidebarOf(w)?.rows ?? [];
}

/**
 * The hook a sidebar declares (widget-types.md §3). Absent means `applyTo: 'main'`,
 * which is what every widget stored before the field existed does: its rows act on the
 * widget's own state. `select: '<field>'` is the other one — a sidebar of tags or
 * players points a field of the main widget at the row the wearer picked.
 */
export function sidebarHook(sidebar: Sidebar | null): SidebarHook {
  return sidebar?.hook ?? { applyTo: 'main' };
}

/** Everything a host needs to draw and to route a sidebar: its rectangle, its rows, its hook. */
export type SidebarHost = { region: Region; rows: SidebarRow[]; hook: SidebarHook };

/** The sidebar a widget hosts, or null when it has none. */
export function sidebarHost(w: Widget): SidebarHost | null {
  const sidebar = sidebarOf(w);
  return sidebar ? { region: REGIONS.sidebar, rows: sidebar.rows, hook: sidebarHook(sidebar) } : null;
}

/**
 * The open sidebar's drawing: one firmware list in the fixed rectangle, its labels
 * fitted by the same row rule the body's list uses, so a list looks like a list
 * wherever it is hosted. It takes the border while it is open.
 */
export function sidebarComponent(region: Region, state: ViewState): ComponentDrawing {
  const rowWidth = rowTextWidth(innerWidth(region));
  const labels = sidebarRows(state.widget).map((r) => fitRowLabel(r.label, rowWidth));
  return { list: listBoxIn(region, labels, labels.length * SIDEBAR.rowPx) };
}

/**
 * What a sidebar row means for the main widget, as plain data so the lens and the
 * backend read the same contract: `applyTo: 'main'` runs the row's action against the
 * widget's state, `select: '<field>'` points that field at the row's place in the panel.
 */
export type SidebarIntent =
  | { applyTo: 'main'; action: Action }
  | { select: SidebarSelectField; value: number };

export function sidebarIntent(w: Widget, row: number): SidebarIntent | null {
  const sidebar = sidebarOf(w);
  if (!sidebar) return null;
  // The row the wearer pressed, held inside the panel they pressed it in.
  const at = Math.min(Math.max(0, row), sidebar.rows.length - 1);
  const hook = sidebarHook(sidebar);
  return 'select' in hook ? { select: hook.select, value: at } : { applyTo: 'main', action: sidebar.rows[at]!.action };
}

/** The widget with `field` pointed at `value`: how a `select` hook moves the main state. */
export function withSidebarSelect(w: Widget, field: SidebarSelectField, value: number): Widget {
  const at = Math.max(0, Math.round(value));
  return field === 'page' ? { ...w, page: at } : { ...w, selected: at };
}
