import { getTextWidth } from '@evenrealities/pretext';
import { BRIGHTNESS } from '../lens-style.js';
import { COUNTER_LIST_MIN, type Item, type Widget } from '../schema.js';
import type { Component, ListBox, Region } from './regions.js';
import { INDICATOR_MAX_PX, INNER_W, LIST_ROW_PX, innerWidth, listRowsIn, textBoxIn } from './regions.js';
import { ROW_BYTES, SPACE_PX, fitRow, fitWords, glyphFor, rowTextWidth, utf8Bytes } from './text.js';

/**
 * The list component (widget-types.md §4, "list"): rows, one border, one thing to do
 * to a row. It draws the checklist, the plain list and the scoreboard, because those
 * are the same drawing with different row labels — five whole rows, a selection the
 * firmware owns, and a value column when the rows carry values.
 *
 * It is handed a region and reads the row count and text width from it, so the same
 * list draws in the body band or in a sidebar without knowing which it is in.
 */

/**
 * A list whose rows carry scores is a scoreboard: a tap moves the value on the row
 * the wearer is on (defaults.ts binds item.add), so its rows keep the scored row on
 * the border the way a counter board's do.
 */
export function isScoredList(w: Widget): boolean {
  return w.type === 'list' && !!w.items?.some((it) => it.value != null);
}

/**
 * Display order of a checklist. The list anchors on the item the wearer is on
 * (widget.selected, an index in widget.items): row 1 is the next open item after
 * it, the rest of the open items follow, and done items come last, starting with
 * the one just finished. So the firmware's selection border lands on the next
 * thing to do and nothing looks lost when a row is ticked. Plain lists keep their
 * order; a scored list is a scoreboard and follows counterOrder's rule instead.
 *
 * `selected` is an item index, not a row: main.ts maps the firmware's row through
 * rowToItem() on the way in and is stored back as an item index.
 */
export function itemOrder(w: Widget): number[] {
  if (w.type === 'counter') return counterOrder(w);
  const items = w.items ?? [];
  const indexes = items.map((_, i) => i);
  if (isScoredList(w)) return scoreboardOrder(items.length, w.selected ?? 0);
  if (w.type !== 'checklist' || !items.length) return indexes;
  const anchor = Math.min(items.length - 1, Math.max(0, w.selected ?? 0));
  const open = indexes.filter((i) => !items[i]?.done);
  const done = indexes.filter((i) => items[i]?.done);
  const rotateAt = (group: number[]) => {
    const at = group.findIndex((i) => i >= anchor);
    return at < 0 ? group : [...group.slice(at), ...group.slice(0, at)];
  };
  return [...rotateAt(open), ...rotateAt(done)];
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
 * Whether a widget's body is the firmware list rather than a text block. The
 * lens has to rebuild the page instead of setting text when this is true, and a
 * three- or four-player scoreboard is a list for the same reason a checklist is.
 */
export function usesListBody(w: Widget): boolean {
  return w.type === 'checklist' || w.type === 'list' || (w.type === 'counter' && (w.counters?.length ?? 0) >= COUNTER_LIST_MIN);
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
 * One row: the label and, for a scored item, its value. The value's right edge
 * sits on the list's single `column`, one gap past the longest name, so scores
 * line up down the list the way the scoreboard's do and a four-player board still
 * reads at a glance. The label is fitted to the space left before the column and
 * to the row's 63-byte cap, so the score never falls off the row.
 */
function listRow(w: Widget, it: Item | undefined, score: string, column: number, rowW: number): string {
  if (!it) return '';
  const mark = w.type === 'checklist' ? `${glyphFor(it.done ? 'done' : 'open')} ` : '';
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
 * What a row says while its values have not arrived (widget-types.md §2): the labels
 * are the widget's definition, the values are the data, so a loading scored list
 * draws its column blank rather than inventing a score.
 */
export const DATA_PLACEHOLDER = '—';

/** The list body's row labels, measured into the region's width and byte caps. */
function listLabels(w: Widget, region: Region, loading: boolean): string[] {
  if (w.type === 'counter') return counterListRows(w, innerWidth(region));
  const items = w.items ?? [];
  const order = itemOrder(w);
  const rowW = rowTextWidth(innerWidth(region));
  const scores = items.map((it) => (it.value == null ? '' : String(it.value)));
  const blank = loading && scores.some(Boolean) ? DATA_PLACEHOLDER : '';
  if (!blank && !scores.some(Boolean)) return order.map((i) => listRow(w, items[i], '', 0, rowW));
  const shown = blank ? scores.map(() => blank) : scores;
  const column = Math.min(rowW, Math.max(...items.map((it) => getTextWidth(it.label))) + 2 * SPACE_PX + Math.max(...shown.map((s) => getTextWidth(s))));
  return order.map((i) => listRow(w, items[i], shown[i] ?? '', column, rowW));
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

/** The list family's one component: checklist, plain list and scoreboard. */
export const listComponent: Component = {
  /**
   * The value the type computes across its items (glasses-interaction.md §1):
   * `3/8` checked, the leader on a scoreboard, the bordered row's place otherwise.
   */
  state({ widget: w }) {
    switch (w.type) {
      case 'checklist': {
        const items = w.items ?? [];
        return items.length ? `${items.filter((i) => i.done).length}/${items.length}` : '';
      }
      case 'counter':
        return leaderOf((w.counters ?? []).map((c) => ({ label: c.label, value: c.value })));
      default: {
        // A scored list is a scoreboard, so the leader is the value worth a glance; a
        // plain list carries no tag of its own, so the border's place in it is the value.
        const items = w.items ?? [];
        if (isScoredList(w)) return leaderOf(items.map((it) => ({ label: it.label, value: it.value })));
        return items.length ? `${Math.min(items.length, itemRow(w, w.selected ?? 0) + 1)}/${items.length}` : '';
      }
    }
  },
  /**
   * A list scrolls only as far as it must to keep the border on screen, so its
   * window starts where the firmware would have to put it. A region holding fewer
   * rows overflows sooner, and says so in the gutter.
   */
  overflow({ widget: w }, region) {
    const total = itemOrder(w).length;
    const rows = listRowsIn(region);
    if (total <= rows) return [false, false];
    const border = itemRow(w, w.selected ?? 0);
    const start = Math.min(Math.max(0, border - (rows - 1)), total - rows);
    return [start > 0, start + rows < total];
  },
  draw(region, state) {
    const w = state.widget;
    // A scoreboard of two is prose, not a list: it has a swipe per player, so it draws
    // the same rows as text and the firmware's border stays out of it.
    if (!usesListBody(w)) {
      return { text: textBoxIn(region, counterRows(w, innerWidth(region)).join('\n'), ink(w, BRIGHTNESS.content), true) };
    }
    const loading = (w.dataState?.state ?? 'ready') === 'loading';
    return { list: listBoxIn(region, listLabels(w, region, loading), listRowsIn(region) * LIST_ROW_PX) };
  },
};
