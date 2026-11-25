import type { Action, Widget, WidgetState } from './schema.js';
import { SELECTED_COUNTER } from './schema.js';
import { itemOrder, paginateText, readerPages, remainingSec, selectionRows } from './render.js';

/**
 * Built-in ops, applied the same way on the lens (at once, optimistically) and
 * on the backend (authoritative). plugin.call and item.open are not handled
 * here: the backend runs those.
 */

export type OpResult = { widget: Widget | null; closed?: boolean; nothingToReset?: boolean };
const clone = <T>(v: T): T => structuredClone(v);

/**
 * The session state a widget starts with, read off the widget as it opens. Only the
 * fields with something in them are kept, so a widget that opened with no selection
 * does not come back from Reset holding one — and a widget with none of them at all
 * (a plain text card) has nothing to reset.
 */
export function startState(w: Widget): WidgetState {
  const state: WidgetState = {};
  // A reader is on a page from its first frame, even when the agent never set one.
  if (w.page != null || w.type === 'reader') state.page = w.page ?? 0;
  if (w.countdown) state.countdown = clone(w.countdown);
  if (w.items) state.items = clone(w.items);
  if (w.selected != null) state.selected = w.selected;
  if (w.counters) state.counters = clone(w.counters);
  if (w.undo) state.undo = clone(w.undo);
  return state;
}

/** A widget carrying its own starting state: what the backend records when a widget opens. */
export function withStart(w: Widget): Widget {
  if (w.start) return w;
  const start = startState(w);
  return Object.keys(start).length ? { ...w, start } : w;
}

/** Drop every field ops move and put `state` back in their place. */
function withState(w: Widget, state: WidgetState): Widget {
  const { page: _page, countdown: _countdown, items: _items, selected: _selected, counters: _counters, undo: _undo,
    ...rest } = w;
  return { ...rest, ...state };
}

/** Structural equality over the JSON a widget holds: arrays in order, objects by key. */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => sameValue(v, b[i]));
  }
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length
    && keys.every((k) => sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/**
 * The part of a widget's state that a Reset restores and a wearer would notice, which
 * is what "nothing to reset" is judged on. Three session fields are deliberately left
 * out of the comparison:
 *
 * - `countdown.endsAt` is an absolute timestamp, rewritten from the clock whenever a
 *   timer pauses or resumes, so a pause and a resume leave it a few milliseconds
 *   different with nothing changed. Its `durationSec` and, while paused, its frozen
 *   `remainingSec` are compared instead: those are the numbers a wearer reads.
 * - `selected` is the firmware's border, which every swipe moves and which
 *   `counter.add` records for itself. Restoring it is a view detail, not state the
 *   wearer asked to put back, so a widget whose border moved still has nothing to
 *   reset.
 * - `undo` can only differ from the start snapshot when a score was undone again,
 *   i.e. when the widget already looks untouched; Reset clearing the ring is not
 *   something the wearer can see.
 */
function heldState(w: Pick<Widget, 'page' | 'countdown' | 'items' | 'counters'>) {
  return {
    page: w.page ?? null,
    items: w.items ?? null,
    counters: w.counters ?? null,
    countdown: w.countdown
      ? { durationSec: w.countdown.durationSec, remainingSec: w.countdown.paused?.remainingSec ?? null }
      : null,
  };
}

/** Index of the counter an action names, with $selected read off the widget's selection. */
export function counterIndex(w: Widget, counterId: string): number {
  const counters = w.counters ?? [];
  if (counterId === SELECTED_COUNTER) return Math.min(counters.length - 1, Math.max(0, w.selected ?? 0));
  return counters.findIndex((c) => c.id === counterId);
}

/**
 * Store the selection the firmware reports: a row of items, or a player on a
 * scoreboard list. A scoreboard row is a display position, so it is resolved
 * through the order the page was drawn in. Widgets with nothing to select are
 * left alone.
 */
export function withSelection(w: Widget, selected: number): Widget {
  const rows = selectionRows(w);
  if (!rows) return w;
  const row = Math.min(rows - 1, Math.max(0, Math.round(selected)));
  return { ...w, selected: w.type === 'counter' ? (itemOrder(w)[row] ?? row) : row };
}

export function applyOp(w0: Widget, action: Action, now = Date.now()): OpResult {
  const w = clone(w0);
  switch (action.op) {
    case 'timer.pause':
    case 'timer.resume': {
      if (!w.countdown) return { widget: w };
      if (w.countdown.paused) {
        w.countdown.endsAt = new Date(now + w.countdown.paused.remainingSec * 1000).toISOString();
        delete w.countdown.paused;
      } else if (action.op === 'timer.pause') {
        w.countdown.paused = { remainingSec: Math.round(remainingSec(w, now)) };
      }
      return { widget: w };
    }
    case 'timer.add': {
      if (!w.countdown) return { widget: w };
      if (w.countdown.paused) w.countdown.paused.remainingSec = Math.max(0, w.countdown.paused.remainingSec + action.seconds);
      else {
        const base = Math.max(now, Date.parse(w.countdown.endsAt));
        w.countdown.endsAt = new Date(base + action.seconds * 1000).toISOString();
      }
      w.countdown.durationSec = Math.max(1, w.countdown.durationSec + action.seconds);
      return { widget: w };
    }
    case 'timer.cancel':
    case 'widget.close':
      return { widget: null, closed: true };
    case 'widget.save':
      // The backend persists, and nothing in the widget changes: the op exists so the
      // menu, the voice matcher and the backend name this one action the same way.
      return { widget: w };
    case 'widget.reset': {
      if (!w.start) return { widget: w, nothingToReset: true };
      // Reset confirms before it acts, and a confirm that restores what is already on
      // glass is a press the wearer spends on nothing: a widget that still matches the
      // snapshot it opened with says so instead (glasses-interaction.md acceptance 18).
      if (sameValue(heldState(w), heldState(w.start))) return { widget: w, nothingToReset: true };
      return { widget: withState(w, w.start) };
    }
    case 'item.toggle': {
      const it = w.items?.[w.selected ?? 0];
      if (it) it.done = !it.done;
      return { widget: w };
    }
    case 'item.add': {
      // The selected row, not a fixed id: the firmware moves the list selection and
      // the lens sends it with every action, so "the player I'm on" is targetable.
      const it = w.items?.[w.selected ?? 0];
      if (it) {
        it.value = (it.value ?? 0) + action.delta;
        w.undo = [...(w.undo ?? []), { itemId: it.id, delta: action.delta }].slice(-50);
      }
      return { widget: w };
    }
    case 'counter.add': {
      const at = counterIndex(w, action.counterId);
      const c = w.counters?.[at];
      if (c) {
        c.value += action.delta;
        // The scoreboard list rebuilds from this selection, so the row border and
        // the hint's player name survive the widget coming back from the backend.
        w.selected = at;
        w.undo = [...(w.undo ?? []), { counterId: c.id, delta: action.delta }].slice(-50);
      }
      return { widget: w };
    }
    case 'counter.undo': {
      const last = w.undo?.pop();
      if (!last) return { widget: w };
      if ('counterId' in last) {
        const c = w.counters?.find((x) => x.id === last.counterId);
        if (c) c.value -= last.delta;
      } else {
        const it = w.items?.find((x) => x.id === last.itemId);
        if (it) it.value = (it.value ?? 0) - last.delta;
      }
      return { widget: w };
    }
    case 'page.next':
    case 'page.prev': {
      const total = readerPages(w).length;
      const p = (w.page ?? 0) + (action.op === 'page.next' ? 1 : -1);
      w.page = Math.min(total - 1, Math.max(0, p));
      return { widget: w };
    }
    default:
      return { widget: w };
  }
}

/** Split long text into pages of whole rows, capped at the schema's body limit. */
export function paginate(text: string, maxPages = 10): string[] {
  return paginateText(text).slice(0, maxPages);
}
