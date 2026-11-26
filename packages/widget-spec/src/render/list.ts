import { getTextWidth } from '@evenrealities/pretext';
import { isDone, itemDomain, itemValue, rowDomain } from '../domains.js';
import { BRIGHTNESS, NO_ROWS_LINE } from '../lens-style.js';
import { COUNTER_LIST_MIN, type Item, type Value, type Widget } from '../schema.js';
import { CELL_PLACEHOLDER, cellAlignFor, cellText, formatNameFor } from '../formats.js';
import type { Component, ListBox, Region } from './regions.js';
import { INDICATOR_MAX_PX, INNER_W, LINE_HEIGHT, LIST_ROW_PX, innerWidth, listRowsIn, textBoxIn } from './regions.js';
import { ROW_BYTES, SPACE_PX, fitRow, fitWords, glyphFor, padTo, rowTextWidth, utf8Bytes } from './text.js';

/**
 * The rows component (widget-types.md §4.3, "rows"): vertical rows, one border, a left
 * label and a right cell. It draws the checklist, the list and the scoreboard, because
 * those are the same drawing with different data — five whole rows, a selection, and a
 * cell column when the rows carry values.
 *
 * It is handed a region and reads the row count and text width from it, so the same
 * list draws in the body band or in a sidebar without knowing which it is in.
 *
 * **Two hosts, chosen by what a click does** (§4.5). A rebuilt firmware list always
 * returns its border to row 1 and SDK 0.0.16 has no call to move it, so a list that
 * rebuilds on a value change has to reorder itself to keep the border where the wearer
 * is — and a reordering list is wrong: the wearer's row jumps and a different row
 * appears to change. So rows whose click changes a value in place are drawn in a text
 * body, updated with a text upgrade, in a fixed order, with our own mark on the
 * selected row. Rows whose click only opens a view or runs an action stay a firmware
 * list, where the native border and scroll cost nothing because nothing updates in
 * place. A widget with both kinds of row uses the text host.
 */

/**
 * A list whose rows carry scores is a scoreboard: a tap moves the value on the row the
 * wearer is on, so its rows are value rows and it draws in the text host.
 */
export function isScoredList(w: Widget): boolean {
  return w.type === 'list' && !!w.items?.some((it) => itemDomain(it) !== undefined);
}

/** Which container a widget's rows are drawn in, or null when the widget has no rows. */
export type RowHost = 'text' | 'list';

/**
 * The host a widget's rows are drawn in (§4.5). Counters keep the firmware list they
 * have always used: the retired type's play order is its own thing, and it is not
 * authored any more.
 */
export function rowsHost(w: Widget): RowHost | null {
  // A counter is not an items host at all: its two-player form is its own prose block and
  // its board is a firmware list, both drawn by the counter branch in `draw`.
  if (w.type === 'counter') return (w.counters?.length ?? 0) >= COUNTER_LIST_MIN ? 'list' : null;
  const items = w.items ?? [];
  if (!items.length) return null;
  // Any row whose click changes a value makes the whole list a text host: the frequent
  // interaction must not move the list, whichever row the wearer happens to be on.
  return items.some((it) => rowDomain(w, it) !== undefined) ? 'text' : 'list';
}

/**
 * Display order of the rows: the wearer's own view of them (widget-types.md §4.7). By
 * default that is the order they were given — the text host keeps its own border, so
 * nothing has to be rotated to keep it in place — and it becomes a subset in a different
 * order when a sidebar's `select` hook has pointed `filter` or `sort`:
 *
 * - `filter` keeps the rows whose value is that value, so `work` shows the work rows;
 * - `sort: 'name'` orders by label and `sort: 'value'` by value; a name this presenter
 *   does not know leaves the order the author gave.
 *
 * Everything that draws or routes rows goes through here — the labels, the window, the
 * page's display-to-item map — so a filtered list is one list and not two answers.
 *
 * A counter board is a firmware list, so its selected player is drawn first, where the
 * firmware will put the border (counterOrder).
 */
export function itemOrder(w: Widget): number[] {
  if (w.type === 'counter') return counterOrder(w);
  const items = w.items ?? [];
  const gave = items.map((_, i) => i);
  const kept = w.filter == null
    ? gave
    : gave.filter((i) => {
      const value = itemValue(items[i]!);
      return value != null && String(value) === w.filter;
    });
  return sortOrder(w.sort, kept, items);
}

/** `name` orders by label, `value` by the row's value; anything else keeps the authored order. */
function sortOrder(sort: string | undefined, order: number[], items: Item[]): number[] {
  const key = sort?.toLowerCase();
  if (key === 'name') return [...order].sort((a, b) => items[a]!.label.localeCompare(items[b]!.label));
  if (key !== 'value') return order;
  const at = (i: number) => itemValue(items[i]!);
  // A row with no value sorts last: it is not smaller than zero, it is not a number at all.
  return [...order].sort((a, b) => {
    const [x, y] = [at(a), at(b)];
    if (x == null) return y == null ? 0 : 1;
    if (y == null) return -1;
    if (typeof x === 'number' && typeof y === 'number') return x - y;
    return String(x).localeCompare(String(y));
  });
}

/** Display row -> index in widget.items. */
export function rowToItem(w: Widget, row: number): number {
  const order = itemOrder(w);
  return order[Math.min(order.length - 1, Math.max(0, row))] ?? row;
}

/** Index in widget.items -> the display row it is drawn on. */
export function itemRow(w: Widget, index: number): number {
  const order = itemOrder(w);
  const at = order.indexOf(index);
  return at < 0 ? 0 : at;
}

/** The one glyph that marks the leader (lens-style: a filled dot, never ✓ or ✕). */
const LEADER = glyphFor('done');

/**
 * Whether a widget's body is a firmware list rather than a text block. The lens used to
 * ask this to decide a rebuild; it now asks the frame plan, but a scoreboard of three or
 * four players is still a list for the same reason a counter board is.
 */
export function usesListBody(w: Widget): boolean {
  return rowsHost(w) === 'list';
}

/** Rows a selection points at: a widget's items, or a scoreboard's players. */
export function selectionRows(w: Widget): number {
  return w.type === 'counter' ? (w.counters?.length ?? 0) : (w.items?.length ?? 0);
}

/**
 * Scoreboard rows: player name on the left, score flush right in a column
 * measured with getTextWidth, and a single ● on the one player in front. The
 * column keeps its width when nobody leads, so scores never shift sideways as
 * they change, and a tie marks nobody.
 */
export function counterRows(w: Widget, width = INNER_W): string[] {
  const counters = w.counters ?? [];
  if (!counters.length) return [];
  // One space of slack for the space-quantised gap, so a full row still fits.
  const markPx = getTextWidth(LEADER) + 2 * SPACE_PX;
  return scoreRows(counters, Math.max(0, width - markPx));
}

/**
 * The same rows for a list body. A firmware row holds 63 bytes, which a column
 * at the screen edge cannot reach once the padding is written out as spaces, so
 * a list's column sits one gap past the longest name instead. A region narrower
 * than that column takes the difference out of the names, so the scores stay in.
 */
export function counterListRows(w: Widget, width = INNER_W): string[] {
  const counters = w.counters ?? [];
  if (!counters.length) return [];
  const labelW = Math.max(...counters.map((c) => getTextWidth(c.label)));
  const valueW = Math.max(...counters.map((c) => getTextWidth(String(c.value))));
  const column = Math.min(width, labelW + 2 * SPACE_PX + valueW);
  const budget = Math.max(1, Math.min(labelW, column - valueW - 2 * SPACE_PX));
  const rows = scoreRows(counters, column, budget);
  return counterOrder(w).map((i) => rows[i] ?? '');
}

/**
 * Display order of a scoreboard's rows: the selected row is row 1, the rest follow
 * in the order they were given. The firmware puts the selection border on row 1 and
 * 0.0.16 has no call to move it, so a rebuilt list would otherwise jump back to the
 * first row after every point and the border would disagree with the hint. Everyone
 * else keeps their cyclic order rather than reshuffling.
 */
export function counterOrder(w: Widget): number[] {
  return scoreboardOrder(w.counters?.length ?? 0, w.selected ?? 0);
}

/** Rows in scoreboard order: the selected one first, then the rest cyclically. */
function scoreboardOrder(count: number, selected: number): number[] {
  const indexes = [...Array(count).keys()];
  if (!count) return indexes;
  const at = Math.min(count - 1, Math.max(0, selected));
  return [...indexes.slice(at), ...indexes.slice(0, at)];
}

/** valueRight is where every score's right edge sits; labelPx is the name's budget. */
function scoreRows(counters: NonNullable<Widget['counters']>, valueRight: number, labelPx?: number): string[] {
  const valueW = Math.max(...counters.map((c) => getTextWidth(String(c.value))));
  const top = Math.max(...counters.map((c) => c.value));
  const leads = counters.filter((c) => c.value === top).length === 1;
  // Without a given budget, leave room for the gap and the mark under a long name.
  const budget = Math.max(1, labelPx ?? valueRight - valueW - 2 * SPACE_PX);
  return counters.map((c) => {
    const value = String(c.value);
    const label = fitWords(c.label, budget);
    const gap = Math.max(1, Math.round((valueRight - getTextWidth(label) - getTextWidth(value)) / SPACE_PX));
    return label + ' '.repeat(gap) + value + (leads && c.value === top ? ' ' + LEADER : '');
  });
}

/**
 * One row of the firmware list host: the label and, for a scored item, its value. The
 * value's right edge sits on the list's single `column`, one gap past the longest name,
 * so scores line up down the list the way the scoreboard's do and a four-player board
 * still reads at a glance. The label is fitted to the space left before the column and
 * to the row's 63-byte cap, so the score never falls off the row.
 */
function listRow(w: Widget, it: Item | undefined, score: string, column: number, rowW: number): string {
  if (!it) return '';
  const mark = w.type === 'checklist' ? `${glyphFor(isDone(it) ? 'done' : 'open')} ` : '';
  const markPx = getTextWidth(mark);
  if (!score) return mark + fitRow(it.label, rowW - markPx, ROW_BYTES - utf8Bytes(mark));
  const scorePx = getTextWidth(score);
  const room = ROW_BYTES - utf8Bytes(mark) - utf8Bytes(score) - 2;
  const label = fitRow(it.label, Math.max(0, column - markPx - scorePx - 2 * SPACE_PX), room);
  const fill = Math.round((column - markPx - getTextWidth(label) - scorePx) / SPACE_PX);
  const fits = ROW_BYTES - utf8Bytes(mark) - utf8Bytes(label) - utf8Bytes(score);
  return mark + label + ' '.repeat(Math.max(2, Math.min(fill, fits))) + score;
}

/**
 * What a cell says while its values have not arrived (widget-types.md §2): the labels
 * are the widget's definition, the values are the data, so a loading row draws its cell
 * blank rather than inventing a value.
 */
export const DATA_PLACEHOLDER = CELL_PLACEHOLDER;

/** The firmware list host's row labels, measured into the region's width and byte caps. */
function listLabels(w: Widget, region: Region, loading: boolean): string[] {
  if (w.type === 'counter') return counterListRows(w, innerWidth(region));
  const items = w.items ?? [];
  const order = itemOrder(w);
  const rowW = rowTextWidth(innerWidth(region));
  const scores = order.map((i) => (itemValue(items[i]!) == null ? '' : String(itemValue(items[i]!))));
  const blank = loading && scores.some(Boolean) ? DATA_PLACEHOLDER : '';
  if (!blank && !scores.some(Boolean)) return order.map((i) => listRow(w, items[i], '', 0, rowW));
  const shown = blank ? scores.map(() => blank) : scores;
  const widest = (texts: string[]) => Math.max(0, ...texts.map((t) => getTextWidth(t)));
  const column = Math.min(rowW, widest(order.map((i) => items[i]!.label)) + 2 * SPACE_PX + widest(shown));
  return order.map((i, at) => listRow(w, items[i], shown[at] ?? '', column, rowW));
}

/**
 * The first row the text host shows: the border is always on screen, so the window
 * follows the selection instead of scrolling independently. That is what makes the
 * return from a child exact — the window is a function of `selected`, which the child
 * never moved.
 */
export function rowWindow(w: Widget, rowsIn: number): number {
  const total = itemOrder(w).length;
  if (total <= rowsIn) return 0;
  const border = itemRow(w, w.selected ?? 0);
  return Math.min(Math.max(0, border - (rowsIn - 1)), total - rowsIn);
}

/**
 * What one row's cell says, in the format the row draws with (§4.3). On a first load the
 * labels and the checklist's marks are the definition's and can be drawn, but a score that
 * has not arrived is a hole rather than the number the widget was authored with (§2).
 */
function rowCell(w: Widget, it: Item, width: number, loading: boolean, domain = rowDomain(w, it)): string {
  if (loading && domain && domain.kind !== 'bool') return CELL_PLACEHOLDER;
  // The widget's own `format` is the cell the whole list was pointed at (§4.7, "which value
  // the cell shows"); a row that names its own format still wins, because it is the row's own.
  return cellText(it, width, domain, w.format);
}

/**
 * Whole rows the text host draws. 27 px lines fill a little more of the body than a
 * firmware list's 40 px rows do — seven against five — and the spec caps it there (§4.5)
 * rather than at the eight that would exactly fit, so the last line never sits on the band's edge.
 */
export const TEXT_HOST_ROWS = 7;
export function hostRowsIn(region: Region): number {
  return Math.max(1, Math.min(TEXT_HOST_ROWS, Math.floor(region.height / LINE_HEIGHT)));
}

/**
 * A line with its cell on the right edge: `label … cell`. The cell's own right edge sits
 * on the row's inner width for every row, so the column lines up down the panel; the gap
 * is written in spaces and then walked back until the row really fits, because a space is
 * 5 px and a row that overflows the body wraps.
 */
function trailLine(prefix: string, cell: string, width: number): string {
  let gap = Math.max(1, Math.round((width - getTextWidth(cell) - getTextWidth(prefix)) / SPACE_PX));
  let line = prefix + ' '.repeat(gap) + cell;
  while (gap > 1 && getTextWidth(line) > width) {
    gap--;
    line = prefix + ' '.repeat(gap) + cell;
  }
  return line;
}

/**
 * The text host's lines. The mark for the border comes first on every row; where the cell
 * goes is the format's decision (§4.3, amended 2026-11-25): a marker a wearer scans down
 * the column leads (`› ● milk`, `› ●●○○○ risotto`), and a value compared across rows sits
 * right-aligned at the row's end (`› algebra            A`). A status that led would read
 * like a checkbox.
 */
export function textHostRows(w: Widget, region: Region): string[] {
  const items = w.items ?? [];
  const order = itemOrder(w);
  if (!order.length) return [];
  const width = innerWidth(region);
  const rowsIn = hostRowsIn(region);
  const start = rowWindow(w, rowsIn);
  const visible = order.slice(start, start + rowsIn).map((i) => items[i]!);
  const loading = (w.dataState?.state ?? 'ready') === 'loading';
  const mark = glyphFor('cursor');
  const markW = getTextWidth(mark) + SPACE_PX;
  const domains = visible.map((it) => rowDomain(w, it));
  const cells = visible.map((it, i) => rowCell(w, it, width, loading, domains[i]));
  const aligns = visible.map((it, i) => cellAlignFor(formatNameFor(it, domains[i], w.format), domains[i]));
  const trailW = Math.min(Math.floor(width * 0.4), Math.max(0, ...cells.map((c, i) => (aligns[i] === 'trail' ? getTextWidth(c) : 0))));
  // The border is the widget's selected row, wherever the order has put it; a row a filter
  // has hidden cannot hold it, and the window's first row does instead.
  const border = Math.min(order.length - 1, itemRow(w, w.selected ?? 0));
  return visible.map((it, i) => {
    const selected = start + i === border;
    const cell = cells[i] ?? '';
    const prefix = padTo(selected ? mark : '', markW);
    if (aligns[i] === 'trail') {
      const room = Math.max(0, width - trailW - getTextWidth(prefix) - SPACE_PX);
      return trailLine(prefix + fitWords(it.label, room), cell, width);
    }
    // Leading: the marker, its cell, then the label, so the marks line up in one column.
    const lead = prefix + cell + ' ';
    return lead + fitWords(it.label, Math.max(0, width - getTextWidth(lead)));
  });
}

/**
 * One firmware list container in `region`: the row box every list draws into,
 * including the sidebar's, so a list looks like a list wherever it is hosted.
 */
export function listBoxIn(region: Region, labels: string[], height: number): ListBox {
  return {
    xPosition: region.x, yPosition: region.y, width: region.width, height,
    containerID: region.containerID, containerName: region.containerName, isEventCapture: 1,
    itemContainer: { itemCount: labels.length, itemName: labels, isItemSelectBorderEn: 1 },
  };
}

/** Old data is drawn at secondary brightness, so it reads as readable and as old. */
function ink(w: Widget, color: number): number {
  return w.dataState?.state === 'stale' ? BRIGHTNESS.secondary : color;
}

/** A leader's name and score, or nothing when nobody leads: a tie names nobody. */
export function leaderOf(entries: { label: string; value?: number }[], maxPx = INDICATOR_MAX_PX): string {
  const scored = entries.filter((e) => e.value != null);
  if (!scored.length) return '';
  const top = Math.max(...scored.map((e) => e.value!));
  const at = scored.filter((e) => e.value === top);
  if (at.length !== 1) return '';
  const score = String(top);
  const name = fitWords(at[0]!.label, Math.max(0, maxPx - getTextWidth(score) - SPACE_PX));
  return name ? `${name} ${score}` : score;
}

/** The rows family's one component: checklist, plain list and scoreboard. */
export const listComponent: Component = {
  /**
   * The value the type computes across its items (glasses-interaction.md §1):
   * `3/8` checked, the leader on a scoreboard, and nothing for a list whose rows only open —
   * its border is the firmware's and the app is not told where it is.
   */
  state({ widget: w }) {
    switch (w.type) {
      case 'checklist': {
        const items = w.items ?? [];
        return items.length ? `${items.filter((i) => isDone(i)).length}/${items.length}` : '';
      }
      case 'counter':
        return leaderOf((w.counters ?? []).map((c) => ({ label: c.label, value: c.value })));
      default: {
        // A scored list is a scoreboard, so the leader is the value worth a glance; a
        // plain list carries no tag of its own, so the border's place in it is the value.
        const items = w.items ?? [];
        if (isScoredList(w)) {
          return leaderOf(items.map((it) => ({
            label: it.label,
            value: typeof itemValue(it) === 'number' ? (itemValue(it) as number) : undefined,
          })));
        }
        // A place is only stated where the app can observe the border (§1). A firmware list
        // draws its border on the glasses and reports nothing until a press, so between
        // presses the row in front of the wearer is unknowable: the corner says nothing
        // rather than a number that would be wrong the moment the wearer scrolls.
        return '';
      }
    }
  },
  /**
   * Which way the content continues past the region: the text host scrolls by moving
   * the border, so its window says it; the firmware list scrolls natively, so it says it
   * for the window the firmware would have to be in to keep the border on screen.
   */
  overflow({ widget: w }, region) {
    if (rowsHost(w) === 'text') {
      const total = itemOrder(w).length;
      const rows = hostRowsIn(region);
      if (total <= rows) return [false, false];
      const start = rowWindow(w, rows);
      return [start > 0, start + rows < total];
    }
    const total = itemOrder(w).length;
    const rows = listRowsIn(region);
    if (total <= rows) return [false, false];
    const border = itemRow(w, w.selected ?? 0);
    const start = Math.min(Math.max(0, border - (rows - 1)), total - rows);
    return [start > 0, start + rows < total];
  },
  draw(region, state) {
    const w = state.widget;
    // A filter that matches nothing leaves no rows to draw, and a container with none draws
    // as a blank panel: one secondary line says the list is empty rather than broken (§2).
    if (w.type !== 'counter' && w.items?.length && !itemOrder(w).length) {
      return { text: textBoxIn(region, NO_ROWS_LINE, BRIGHTNESS.secondary, true) };
    }
    // A scoreboard of two is prose, not a list: it has a swipe per player, so it draws
    // the same rows as text and the firmware's border stays out of it.
    if (w.type === 'counter' && !usesListBody(w)) {
      return { text: textBoxIn(region, counterRows(w, innerWidth(region)).join('\n'), ink(w, BRIGHTNESS.content), true) };
    }
    if (rowsHost(w) === 'text') {
      return { text: textBoxIn(region, textHostRows(w, region).join('\n'), ink(w, BRIGHTNESS.content), true) };
    }
    const loading = (w.dataState?.state ?? 'ready') === 'loading';
    return { list: listBoxIn(region, listLabels(w, region, loading), listRowsIn(region) * LIST_ROW_PX) };
  },
};