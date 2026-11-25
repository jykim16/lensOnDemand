import type { Action, Sidebar, SidebarHook, SidebarSelectField, ViewRef, Widget } from '../schema.js';
import { componentFor, view } from './components.js';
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

/**
 * How many action rows the panel holds: four, the geometry's answer and the one number a
 * change to the capability moves (widget-types.md §4.7). Rows are 40 px like the body's
 * list rows, so six would make the sidebar the only surface with a different metric; the
 * prose it hosts wraps to its narrower region but keeps the shared prose line budget.
 */
export const SIDEBAR_ROW_CAP = SIDEBAR.rows;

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
 * A row that points rather than acts (widget-types.md §4.7): `open` is the same viewRef a
 * body row carries, and it opens in the sidebar unless the row says `region: 'body'`,
 * which is the rare case and has to be visible in the data rather than inferred.
 *
 * The schema for these two fields lands with the presenter-side change; until it does the
 * row is read through this one shape, so the field's home is a single line here.
 */
export type SidebarRowPoint = { open: ViewRef; region: 'sidebar' | 'body' };
export function rowPoint(row: SidebarRow): SidebarRowPoint | null {
  const point = row as SidebarRow & { open?: ViewRef; region?: 'sidebar' | 'body' };
  return point.open ? { open: point.open, region: point.region ?? 'sidebar' } : null;
}

/**
 * The prose a row's viewRef opens, as the widget the prose presenter draws: a peek at an
 * item's own text is `reader` with nothing to page past, and a summary is the same shape.
 */
export function peekWidget(w: Widget, ref: ViewRef, type: 'reader' | 'text' = 'reader'): Widget {
  return {
    id: `${w.id}:peek`,
    type,
    title: ref.title ?? w.title,
    ...(ref.body ? { body: ref.body } : {}),
    ...(ref.pages?.length ? { pages: ref.pages } : {}),
    bindings: {},
  };
}

/**
 * The open sidebar's drawing: one component in the fixed rectangle. A rows host draws one
 * firmware list whose labels are fitted by the same row rule the body's list uses, so a
 * list looks like a list wherever it is hosted; a prose host draws the prose presenter in
 * the same rectangle, so a peek at an item reads like reading and not like a list. Either
 * way it takes the border while it is open, and the body underneath is untouched.
 */
export function sidebarComponent(region: Region, state: ViewState, peek: Widget | null = null): ComponentDrawing {
  if (peek) return componentFor(peek).draw(region, view(peek, state.now, state.clockOffsetMs, { ...state.opts, sidebar: false, menu: false, sidebarPeek: null }));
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
