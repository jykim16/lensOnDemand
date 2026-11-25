import type { Action, Widget, WidgetState } from './schema.js';
import { LIMITS, SELECTED_COUNTER } from './schema.js';
import { withDefaults } from './defaults.js';
import { itemOrder, paginateText, readerPages, remainingSec, selectionRows } from './render.js';

/**
 * Built-in ops, applied the same way on the lens (at once, optimistically) and
 * on the backend (authoritative). plugin.call and item.open are not handled
 * here: the backend runs those.
 *
 * Reset is why every widget carries a creation snapshot: a widget's creation state
 * is part of its definition (glasses-interaction.md §5), so `createWidget` records
 * it and Reset always has something to restore.
 */

export type OpResult = { widget: Widget | null; closed?: boolean };
const clone = <T>(v: T): T => structuredClone(v);

/**
 * The session state a widget carries in `start`, read off it as it is constructed.
 * Only the fields it was built with are kept, so a widget that was built without a
 * selection does not come back from Reset holding one.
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

/**
 * Construct a widget: the one way a widget comes into existence (glasses-interaction
 * §5). Gesture defaults fill the gaps and the creation state is recorded, so every
 * widget carries the snapshot `widget.reset` restores and no widget exists without
 * one. The agent's output, a studio draft, a saved widget filled with its parameters
 * and every test factory all go through here.
 */
export function createWidget(w: Widget): Widget {
  const built = withDefaults(w);
  return { ...built, start: startState(built) };
}

/**
 * Give a widget the snapshot it was stored without: a widget kept before the creation
 * snapshot existed (or one from a client that does not construct through
 * `createWidget`) gets one the first time it opens, so legacy widgets are resettable
 * rather than an exception. A widget that already carries its snapshot keeps it: a
 * session's Reset goes back to the widget's creation, never to now.
 */
export function withStart(w: Widget): Widget {
  return w.start ? w : { ...w, start: startState(w) };
}

/** Drop every field ops move and put `state` back in their place. */
function withState(w: Widget, state: WidgetState): Widget {
  const { page: _page, countdown: _countdown, items: _items, selected: _selected, counters: _counters, undo: _undo,
    ...rest } = w;
  return { ...rest, ...state };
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
    case 'sidebar.more':
      // The lens closes the sidebar and reports the menu hint; the menu is the complete
      // list. Nothing about the widget moves, so the backend only has to parse the row.
      return { widget: w };
    case 'widget.save':
      // The backend persists, and nothing in the widget changes: the op exists so the
      // menu, the voice matcher and the backend name this one action the same way.
      return { widget: w };
    case 'widget.reset': {
      // A widget always carries its creation snapshot (createWidget, or withStart when it
      // opens); one that somehow does not is left as it is rather than reporting a refusal.
      if (!w.start) return { widget: w };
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

/** Fallback the backend shows when the agent fails or returns something invalid. */
export function fallbackWidget(id: string, request: string): Widget {
  return createWidget({
    id,
    type: 'text',
    title: "Couldn't build that",
    body: request.slice(0, LIMITS.bodyChars),
    bindings: {},
  });
}
