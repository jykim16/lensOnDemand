import type { Item, ViewRef, Widget } from '../schema.js';
import { BRIGHTNESS } from '../lens-style.js';
import type { Component, Region } from './regions.js';
import { INNER_W, innerWidth, textBoxIn } from './regions.js';
import { LOADING_LINE, paginateText, proseRows, proseRowsIn } from './reader.js';

/**
 * The child view (widget-types.md §4.4): the prose a row with `open` pushes, and the
 * gesture map it is serviced by. It is the reader component's drawing — the same
 * paginated text, measured into whatever region it is handed — reached through the
 * list instead of as a widget of its own.
 *
 * The stack holds one child (the schema's policy: two deep on a device with no back
 * button is a maze), so `widget.child` is the whole of it. Opening and paging a child
 * never touches `selected`, which is why closing it restores the list's border exactly
 * where the wearer left it.
 */

/** The row whose child is open, if any. */
export function openRow(w: Widget): Item | undefined {
  const child = w.child;
  if (!child) return undefined;
  return w.items?.find((it) => it.id === child.itemId);
}

/**
 * The child's gesture map, and the one reason the child is not simply the widget's
 * bindings: up and down page the text, the press turns the page, and the double click
 * is the way out. There is no back arrow and no back row: `2× back` is the whole way
 * back, which is why the hint band says exactly that.
 */
export const CHILD_BINDINGS: Widget['bindings'] = {
  press: { op: 'page.next' },
  swipeUp: { op: 'page.prev' },
  swipeDown: { op: 'page.next' },
  doublePress: { op: 'view.close' },
};

/**
 * The peek's gesture map (§4.7): the same reading gestures as a child view — the press
 * turns the peek's page — but its double click closes the *peek*, which puts the panel's
 * rows back. The second double click, the one that finds no peek open, is the sidebar's
 * and closes it, so backing out is two presses out of reading and one out of the list.
 */
export const PEEK_BINDINGS: Widget['bindings'] = {
  press: { op: 'page.next' },
  swipeUp: { op: 'page.prev' },
  swipeDown: { op: 'page.next' },
  doublePress: { op: 'view.close', target: 'sidebar' },
};

/**
 * One view's pages, measured into one region. The child a row pushes and the peek a
 * sidebar row opens are the same prose drawn in different rectangles, so they share the
 * pagination that decides how many pages there are and where each one ends.
 */
export function viewPages(view: ViewRef, width = INNER_W, rows = proseRows()): string[] {
  const raw = view.pages?.length ? view.pages : [view.body ?? ''];
  const pages = raw.flatMap((p) => paginateText(p, rows, width));
  return pages.length ? pages : [''];
}

/** The child's pages, measured into the region it draws in. */
export function childPages(w: Widget, width = INNER_W, rows = proseRows()): string[] {
  const view = openRow(w)?.open;
  return view ? viewPages(view, width, rows) : [];
}

/** The page the child is on, held inside the pages it has. */
export function childPage(w: Widget, pages = childPages(w)): number {
  return Math.min(pages.length - 1, Math.max(0, w.child?.page ?? 0));
}

/** True for every state the child view has: one non-wrapping page is still a page. */
export function childOverflow(w: Widget, region: Region): [boolean, boolean] {
  const pages = childPages(w, innerWidth(region), proseRowsIn(region)).length;
  const page = childPage(w);
  return [page > 0, page < pages - 1];
}

/** Old data is drawn at secondary brightness, so it reads as readable and as old. */
function ink(w: Widget, color: number): number {
  return w.dataState?.state === 'stale' ? BRIGHTNESS.secondary : color;
}

export const childComponent: Component = {
  /** `2/3`, in the state indicator the reader already uses for its own pages. */
  state({ widget: w }) {
    const pages = childPages(w);
    return `${childPage(w, pages) + 1}/${pages.length}`;
  },
  overflow({ widget: w }, region) {
    return childOverflow(w, region);
  },
  draw(region, { widget: w }) {
    const pages = childPages(w, innerWidth(region), proseRowsIn(region));
    const page = pages[childPage(w, pages)] ?? '';
    if (page) return { text: textBoxIn(region, page, ink(w, BRIGHTNESS.content), true) };
    // Nothing to read in the child yet: the same one secondary line a reader shows,
    // never a blank panel (§2).
    const loading = (w.dataState?.state ?? 'ready') === 'loading';
    return { text: textBoxIn(region, loading ? LOADING_LINE : '', BRIGHTNESS.secondary, true) };
  },
};
