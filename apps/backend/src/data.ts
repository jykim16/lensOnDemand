import { LIMITS, type Item, type Widget } from '@lod/widget-spec';

/**
 * The freshness of what is on glass (widget-types.md §2), decided here because this is
 * where the data is fetched. `render/` owns the other half — what each state looks like —
 * so this module holds only the state a widget is in and what it looks like in it, and
 * every function keeps one rule: **a widget that already has rows keeps them.**
 *
 * - `loading` blanks the definition's known values, so a first load draws structure
 *   (start-state data) and never an empty panel or a skeleton.
 * - `refreshing` touches nothing but the slot: the rows the wearer is reading stay.
 * - `stale` keeps the rows and dates them from the last success, so `stale · 2m`
 *   measures the data and not the failure.
 *
 * The cadence is data too (§2): a source declares how long its rows stay fresh, and a
 * source that declares nothing is only ever re-read when the wearer asks.
 */

/** The rows a definition knows, with their values blanked: what a first load draws. */
export function startItems(items: Item[] | undefined): Item[] | undefined {
  return items?.map(({ value: _value, done: _done, ...known }) => known);
}

/** Before the first fetch: the definition's own structure with its values blank. */
export function loading(w: Widget): Widget {
  return { ...w, items: startItems(w.items), dataState: { state: 'loading' } };
}

/**
 * A fetch in flight over rows the wearer can already read. The last success's `asOf`
 * stays on the widget, so a fetch that fails still knows how old the data is.
 */
export function refreshing(w: Widget): Widget {
  return { ...w, dataState: { state: 'refreshing', ...(w.dataState?.asOf ? { asOf: w.dataState.asOf } : {}) } };
}

/** Data arrived: the rows are the caller's, and the widget dates them. */
export function ready(w: Widget, at = Date.now()): Widget {
  return { ...w, dataState: { state: 'ready', asOf: new Date(at).toISOString() } };
}

/** The fetch failed: what is on screen stays, dated from the last time the source answered. */
export function stale(w: Widget): Widget {
  return { ...w, dataState: { state: 'stale', ...(w.dataState?.asOf ? { asOf: w.dataState.asOf } : {}) } };
}

/** The source's cadence in ms, or null for a source that does not decay. */
export function sourceTtlMs(w: Widget): number | null {
  const ttlSec = w.source?.ttlSec;
  return ttlSec ? ttlSec * 1000 : null;
}

/**
 * A widget whose data has outlived its source's cadence, or null while it is current.
 * Nothing polls: staleness is discovered when the widget is next looked at or pressed,
 * which is the only moment the wearer can be misled by rows drawn as live.
 */
export function expired(w: Widget, now = Date.now()): Widget | null {
  const ttl = sourceTtlMs(w);
  const asOf = w.dataState?.asOf ? Date.parse(w.dataState.asOf) : NaN;
  if (!ttl || !Number.isFinite(asOf) || now - asOf <= ttl) return null;
  return w.dataState!.state === 'stale' ? null : stale(w);
}

/**
 * The row that asks the source again (§2: "menu, voice `refresh`, or reopening"). It is
 * appended last so every authored row keeps the id the wearer learned, and a widget
 * with nothing to ask gets none: it would be a row that runs nothing. Lowercase, because
 * the menu's capitalised words are the three lifecycle constants and a data action
 * belongs to the widget, which speaks in its own voice.
 */
export function withRefreshRow(w: Widget): Widget {
  if (!w.source) return w;
  const menu = w.menu ?? [];
  if (menu.some((m) => m.action.op === 'data.refresh') || menu.length >= LIMITS.menuItems) return w;
  return { ...w, menu: [...menu, { label: 'refresh', action: { op: 'data.refresh' } }] };
}
