import type { Action, Sidebar, SidebarHook, SidebarSelectField, Value, ViewRef, Widget } from '../schema.js';
import type { ComponentDrawing, Region, ViewState } from './regions.js';
import { componentFor, view } from './components.js';
import { REGIONS, SIDEBAR, innerWidth } from './regions.js';
import { listBoxIn } from './list.js';
import { proseRowsIn } from './reader.js';
import { viewPages } from './child.js';
import { fitRowLabel, rowTextWidth } from './text.js';

/**
 * The sidebar as a host (widget-types.md §3): a second region that draws a component
 * from the same vocabulary as the body, with rows from the same item schema, and one
 * declared hook that points an interaction at the body's state. Opening it draws an
 * overlay and changes nothing else; only an interaction moves the main widget.
 *
 * It always hosts rows (§4.7): the widget's own actions in a firmware list, drawn with the
 * body list's row metrics. Prose inside the panel arrives one way only — a row carries an
 * `open` and the panel shows that prose in its own region for the moment: the peek, one level
 * deep, whose double click goes back to the panel's rows before the next one closes it.
 *
 * There is no second kind of panel on purpose. A panel that could be rows or prose would cost
 * a widget the gesture its rows were carrying the moment a summary appeared, and the model
 * would then need two sets of rules for one rectangle.
 */

/** One row of a widget's sidebar: a label, and what pressing it runs, opens or points. */
export type SidebarRow = Sidebar['rows'][number];

/** The gesture that toggles the sidebar, in both directions. Fixed behaviour, not a field. */
export const SIDEBAR_GESTURE = 'doublePress' as const;

/**
 * The panel's rows for what is on glass, in one seam: the bordered card's own rows when it
 * carries any, and the widget's rows otherwise (§4.7). A deck is a list whose cards each hold
 * their answer, so the panel follows the border without the widget having to know which card
 * the wearer is on — and every reader of the panel below reads this one function, so the rows
 * drawn, the row a press runs and the row a peek shows cannot disagree.
 */
export function panelRowsFor(w: Widget): SidebarRow[] {
  const card = w.items?.[w.selected ?? 0];
  return card?.rows?.length ? card.rows : w.sidebar?.rows ?? [];
}

/**
 * The one way anything reads a widget's sidebar. An empty row list is no sidebar: the
 * schema already rejects it, and a panel with nothing in it would draw nothing. The hook is
 * the widget's, because a card's rows act on the same body the widget's rows do.
 */
export function sidebarOf(w: Widget): Sidebar | null {
  const rows = panelRowsFor(w);
  if (!rows.length) return null;
  return { rows, ...(w.sidebar?.hook ? { hook: w.sidebar.hook } : {}) };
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

/**
 * A row that points rather than acts (widget-types.md §4.7): `open` is the same viewRef a body
 * row carries, and it opens in the sidebar unless the row says `region: 'body'`. One shape,
 * read by the lens and the renderer, so neither has to know the field's spelling twice.
 */
export type SidebarRowPoint = { open: ViewRef; region: 'sidebar' | 'body' };

export function rowPoint(row: SidebarRow): SidebarRowPoint | null {
  return row.open ? { open: row.open, region: row.region ?? 'sidebar' } : null;
}

/**
 * The prose a row's viewRef opens, as the widget the prose presenter draws: a peek at an
 * item's own text is `reader` with nothing to page past, and a summary is the same shape.
 * `region: 'body'` rows replace the page with this, which is the one case that needs a widget
 * rather than the panel's own prose.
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
 * The prose the peek is showing: the `open` of the row the wearer pressed, or the card's own
 * prose when the press was on the card itself (§4.7). One function, so a peek that came from a
 * row and one that came from a card read the same afterwards.
 */
export function peekView(w: Widget): ViewRef | null {
  if (!w.peek) return null;
  if (w.peek.itemId != null) return w.items?.find((it) => it.id === w.peek!.itemId)?.open ?? null;
  return sidebarRows(w)[w.peek.row ?? 0]?.open ?? null;
}

/** The peek's pages, measured into the panel's rectangle: what a swipe inside the panel turns. */
export function peekPages(w: Widget, width = innerWidth(REGIONS.sidebar), rows = proseRowsIn(REGIONS.sidebar)): string[] {
  const view = peekView(w);
  return view ? viewPages(view, width, rows) : [];
}

/**
 * The peek the widget's state says is open, as the widget the prose presenter draws, with the
 * page it is on: one projection, so the state is the truth and the drawing is derived from it.
 */
export function peekOf(w: Widget): { widget: Widget; region: 'sidebar' | 'body' } | null {
  const view = peekView(w);
  if (!view) return null;
  const point: SidebarRowPoint = { open: view, region: view.target ?? 'sidebar' };
  const region = w.peek?.region ?? point.region;
  const page = w.peek?.page;
  return { widget: { ...peekWidget(w, point.open), ...(page != null ? { page } : {}) }, region };
}

/** Everything a host needs to draw and to route a sidebar: its rectangle, its rows and its hook. */
export type SidebarHost = { region: Region; rows: SidebarRow[]; hook: SidebarHook };

/** The sidebar a widget hosts, or null when it has none. */
export function sidebarHost(w: Widget): SidebarHost | null {
  const sidebar = sidebarOf(w);
  return sidebar ? { region: REGIONS.sidebar, rows: sidebar.rows, hook: sidebarHook(sidebar) } : null;
}

/**
 * The open sidebar's drawing: its rows, or the peek a row opened, in the fixed rectangle.
 * The rows are a firmware list fitted by the same row rule the body's list uses, so a list
 * looks like a list wherever it is hosted. A peek is the prose presenter drawing into the
 * panel's narrower rectangle, so it reads like reading and not like a list — the same
 * component the drill-in uses, holding the shared prose line budget rather than its own.
 */
export function sidebarComponent(region: Region, state: ViewState, peek: Widget | null = null): ComponentDrawing {
  if (peek) {
    return componentFor(peek).draw(region, view(peek, state.now, state.clockOffsetMs, { ...state.opts, sidebar: false, menu: false }));
  }
  const rowWidth = rowTextWidth(innerWidth(region));
  const labels = sidebarRows(state.widget).map((r) => fitRowLabel(r.label, rowWidth));
  return { list: listBoxIn(region, labels, labels.length * SIDEBAR.rowPx) };
}

/**
 * What a sidebar row means for the main widget, as plain data so the lens and the
 * backend read the same contract: `applyTo: 'main'` runs the row's action against the
 * widget's state, `select: '<field>'` points that field at what the row names, and
 * `peek` shows the row's prose in the panel's own region (§4.7).
 *
 * The target of a peek is decided here, once, and not in the lens: a row of the sidebar
 * that carries an `open` opens into the sidebar, and no press has to guess which view was
 * meant.
 */
export type SidebarIntent =
  | { applyTo: 'main'; action: Action }
  | { select: SidebarSelectField; value: Value | null }
  | { peek: ViewRef; row: number; region: 'sidebar' | 'body' };

/** The two select fields that mean a place in the panel; the others name a value. */
const POSITIONAL: readonly SidebarSelectField[] = ['page', 'selected'];

export function sidebarIntent(w: Widget, row: number): SidebarIntent | null {
  const sidebar = sidebarOf(w);
  if (!sidebar) return null;
  // The panel is showing a peek, so its rows are not on glass: a press there belongs to the
  // prose (a page turn), and the stack is already one deep — a peek never opens a second.
  if (w.peek) return null;
  // The row the wearer pressed, held inside the panel they pressed it in.
  const at = Math.min(Math.max(0, row), sidebar.rows.length - 1);
  const picked = sidebar.rows[at]!;
  const point = rowPoint(picked);
  if (point) return { peek: point.open, row: at, region: point.region };
  const hook = sidebarHook(sidebar);
  if ('select' in hook) {
    // A positional field is pointed at the row's place in the panel; a named one at the value
    // the row carries, and at nothing at all when it names none (the "all" row of a filter).
    return { select: hook.select, value: picked.value ?? (POSITIONAL.includes(hook.select) ? at : null) };
  }
  return picked.action ? { applyTo: 'main', action: picked.action } : null;
}

/** One of the four fields a row points by naming a value, rather than by its place in the panel. */
function withNamedField(w: Widget, field: 'filter' | 'sort' | 'format' | 'timezone', value: Value | null): Widget {
  const next = { ...w };
  if (value == null) delete next[field];
  else next[field] = String(value);
  return next;
}

/** The widget with `field` pointed at `value`: how a `select` hook moves the main state. */
export function withSidebarSelect(w: Widget, field: SidebarSelectField, value: Value | null): Widget {
  if (field === 'page' || field === 'selected') {
    const at = Math.max(0, Math.round(Number(value ?? 0)));
    return field === 'page' ? { ...w, page: at } : { ...w, selected: at };
  }
  return withNamedField(w, field, value);
}
