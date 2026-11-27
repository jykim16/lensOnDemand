import type { Action, Item, Value, Widget, WidgetState } from './schema.js';
import { LIMITS, SELECTED_COUNTER, connectLabel } from './schema.js';
import { coerceIn, itemDomain, itemValue, rowDomain, stepIn } from './domains.js';
import { withDefaults } from './defaults.js';
import { childPages } from './render/child.js';
import {
  figureMode, itemOrder, itemRow, paginateText, panelRowsFor, peekPages, readerPages, remainingSec, selectionRows, stopwatchSec,
} from './render.js';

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
  if (w.child) state.child = clone(w.child);
  // Which rows, in what order, drawn with what format: the wearer's own view, so it is
  // state like the border is and Reset puts it back. A peek is not: it dies with the panel.
  if (w.filter != null) state.filter = w.filter;
  if (w.sort != null) state.sort = w.sort;
  if (w.format != null) state.format = w.format;
  if (w.timezone != null) state.timezone = w.timezone;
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

/**
 * The connection a widget with nothing behind it draws (widget-types.md §2): one row that is
 * the connection itself, named after the plugin, carrying the press that opens it, and the
 * `unconnected` state in the title's slot. Everything the widget would have shown is gone —
 * a title and a source are all it keeps — because invented rows look like data and answer
 * nothing, which is worse than an empty list.
 *
 * The caller decides when a source has nothing behind it: the drafter when it had no tools
 * for that plugin, the backend when the connection row says so. Nothing here is a claim
 * about the world, only the drawing of one.
 */
export function connectWidget(w: Widget): Widget {
  const source = { plugin: w.source?.plugin ?? '', tool: w.source?.tool ?? '', args: w.source?.args ?? {} };
  const action: Action = { op: 'plugin.connect', plugin: source.plugin };
  return createWidget({
    id: w.id,
    type: 'list',
    title: w.title,
    items: [{ id: 'connect', label: connectLabel(source.plugin), action }],
    selected: 0,
    bindings: { press: action },
    dataState: { state: 'unconnected' },
    source,
  });
}

/** Drop every field ops move and put `state` back in their place. */
function withState(w: Widget, state: WidgetState): Widget {
  const { page: _page, countdown: _countdown, items: _items, selected: _selected, child: _child,
    peek: _peek, filter: _filter, sort: _sort, format: _format, timezone: _timezone,
    counters: _counters, undo: _undo, ...rest } = w;
  return { ...rest, ...state };
}

/**
 * The row a transition is about: the one it names by id, or the bordered row — the row
 * the wearer is looking at — when it names none (widget-types.md §4.2).
 */
function rowAt(w: Widget, itemId?: string): number {
  if (itemId != null) {
    const at = (w.items ?? []).findIndex((it) => it.id === itemId);
    if (at >= 0) return at;
  }
  return Math.min((w.items?.length ?? 1) - 1, Math.max(0, w.selected ?? 0));
}

/**
 * Write a row's value and keep the spelling it was stored with in step: a checklist row
 * carries `done`, and the lens, the backend and every plugin write-back still read that
 * field, so a domain move sets both rather than leaving two answers on one row.
 */
function setItemValue(it: Item, next: Value): void {
  it.value = next;
  // A checklist's row carries its bool as `done`, and the backend's plugin write-back and
  // counter.undo still read that field: a row the wearer just ticked keeps both in step
  // rather than leaving two answers on one row.
  if (typeof next === 'boolean') it.done = next;
}

/**
 * Move one row's value inside its domain. A bool has one direction (it toggles, and so
 * toggles back); a range and an enum take as many steps as the action asks for. A range
 * move of a whole number leaves an undo entry, so a score can be taken back the way it
 * always could — a toggle needs none, because the double click is its own way back.
 */
function moveRow(w: Widget, steps: number, itemId?: string): boolean {
  const at = rowAt(w, itemId);
  const it = w.items?.[at];
  if (!it || !steps) return false;
  const domain = rowDomain(w, it);
  if (!domain) return false;
  const dir: 1 | -1 = steps < 0 ? -1 : 1;
  const before = itemValue(it);
  let value: Value | undefined = before;
  for (let i = 0; i < (domain.kind === 'bool' ? 1 : Math.abs(steps)); i++) value = stepIn(domain, value, dir);
  if (value === undefined) return false;
  setItemValue(it, value);
  if (domain.kind === 'range' && typeof value === 'number' && typeof before === 'number' && value !== before) {
    w.undo = [...(w.undo ?? []), { itemId: it.id, delta: value - before }].slice(-50);
  }
  return true;
}

/**
 * Push the child view the row opens (widget-types.md §4.4), replacing one that is open — or, when
 * the ref says the panel is where its prose goes, show it there as a peek instead (§4.7). A card
 * that answers itself is the deck: the press reads the answer without leaving the cards, and the
 * page, the border and the scroll are all still there when the double click comes back.
 */
function openChild(w: Widget, itemId?: string): boolean {
  const it = w.items?.[rowAt(w, itemId)];
  if (!it?.open) return false;
  if (it.open.target === 'sidebar') {
    w.peek = { itemId: it.id, page: 0, region: 'sidebar' };
    return true;
  }
  w.child = { itemId: it.id, page: 0 };
  return true;
}

/**
 * Open a sidebar row's prose (widget-types.md §4.7, the peek). The row is the one the press
 * named, or the bordered row of the panel when the caller names none, and where the prose goes
 * is the row's own declaration: the panel by default, the page when it says `region: 'body'`,
 * and the op's `target` when a caller overrides it. A row with no `open` opens nothing, and a
 * second open replaces the first so the peek is never two deep.
 */
function openPeek(w: Widget, row?: number, target?: 'body' | 'sidebar'): boolean {
  // The panel's rows are the bordered card's when it has any, so the row the press named is read
  // off the panel that is on glass (§4.7), not off the widget's fallback.
  const rows = panelRowsFor(w);
  const at = Math.min(rows.length - 1, Math.max(0, Math.round(row ?? 0)));
  const picked = rows[at];
  if (!picked?.open) return false;
  const region = target ?? picked.region ?? 'sidebar';
  w.peek = { row: at, page: 0, region };
  return true;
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
    case 'timer.toggle':
    case 'timer.pause':
    case 'timer.resume': {
      if (!w.countdown) return { widget: w };
      const mode = figureMode(w);
      // A clock has no button: the time of day is not something a press starts or stops.
      if (mode === 'clock') return { widget: w };
      if (mode === 'stopwatch') {
        const sw = w.countdown.stopwatch ?? { elapsedMs: 0 };
        // `timer.pause` only stops and `timer.resume` only starts; the stopwatch's own
        // press is `timer.toggle`, which does whichever the wearer is not in.
        if (sw.since && action.op !== 'timer.resume') {
          sw.elapsedMs = Math.round(stopwatchSec(w, now) * 1000);
          delete sw.since;
        } else if (!sw.since && action.op !== 'timer.pause') {
          sw.since = new Date(now).toISOString();
        }
        w.countdown.stopwatch = sw;
        return { widget: w };
      }
      if (w.countdown.paused) {
        w.countdown.endsAt = new Date(now + w.countdown.paused.remainingSec * 1000).toISOString();
        delete w.countdown.paused;
      } else if (action.op !== 'timer.resume') {
        w.countdown.paused = { remainingSec: Math.round(remainingSec(w, now)) };
      }
      return { widget: w };
    }
    case 'timer.add': {
      if (!w.countdown || figureMode(w) !== 'countdown') return { widget: w };
      if (w.countdown.paused) w.countdown.paused.remainingSec = Math.max(0, w.countdown.paused.remainingSec + action.seconds);
      else {
        const ends = w.countdown.endsAt ? Date.parse(w.countdown.endsAt) : now;
        const base = Math.max(now, Number.isFinite(ends) ? ends : now);
        w.countdown.endsAt = new Date(base + action.seconds * 1000).toISOString();
      }
      w.countdown.durationSec = Math.max(1, (w.countdown.durationSec ?? 0) + action.seconds);
      return { widget: w };
    }
    case 'timer.set': {
      // A preset is a pick, not a ramp: the countdown starts over at that duration, so what
      // the wearer picked is what they get whether the timer was fresh, part-run or paused.
      if (!w.countdown || figureMode(w) !== 'countdown') return { widget: w };
      const seconds = Math.max(1, Math.round(action.seconds));
      w.countdown = { mode: 'countdown', durationSec: seconds, endsAt: new Date(now + seconds * 1000).toISOString() };
      w.page = 0;
      return { widget: w };
    }
    case 'timer.lap': {
      if (!w.countdown || figureMode(w) !== 'stopwatch') return { widget: w };
      const sw = w.countdown.stopwatch ?? { elapsedMs: 0 };
      // The lap list is what the figure pages through, so the lap just recorded is the
      // one it shows: the press is the wearer saying "mark this one".
      const laps = [...(sw.laps ?? []), Math.round(stopwatchSec(w, now) * 1000)].slice(-LIMITS.figureLaps);
      w.countdown.stopwatch = { ...sw, laps };
      w.page = laps.length - 1;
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
    /**
     * The two names the lens and the backend already speak, kept as aliases of the
     * transitions they always meant: `item.toggle` is one step forward on the bordered
     * row (a bool toggles), `item.add` is `delta` steps of it (a score moves by `delta`).
     * Nothing has to be renamed in a stored widget or on the wire.
     */
    case 'item.toggle':
      moveRow(w, 1);
      return { widget: w };
    case 'item.add':
      moveRow(w, action.delta);
      return { widget: w };
    /**
     * The generic step (widget-types.md §4.2), one op over every domain. A row with no
     * value is not a transition: forward, it pushes the row's child view when the row
     * has one, and a row whose only effect is a plugin action is the caller's to run.
     */
    case 'value.next':
    case 'value.prev': {
      const dir = action.op === 'value.next' ? 1 : -1;
      if (!moveRow(w, dir, action.itemId) && dir > 0) openChild(w, action.itemId);
      return { widget: w };
    }
    case 'value.set': {
      const at = rowAt(w, action.itemId);
      const it = w.items?.[at];
      if (!it) return { widget: w };
      const domain = rowDomain(w, it);
      // A value the domain cannot hold is not written: a plugin that sets 120 on a 0..99
      // range gets the clamped value, and one that sets "thursday" on an enum is ignored.
      const next = domain ? coerceIn(domain, action.value) : action.value;
      if (next !== undefined) setItemValue(it, next);
      return { widget: w };
    }
    case 'view.open': {
      // A row of the sidebar opens into the sidebar's own region and nowhere else: the
      // peek shows the prose in place, over the list the wearer is already looking at
      // (§4.7). It replaces any peek already there, because the stack is one deep.
      // A row is named, or the op is pointed at the panel: the peek, or the page the row asked
      // for. `target` overrides what the row declares, a row that declares nothing opens in the
      // panel, and an op that names no row means the panel's first row — where its border sits
      // when the panel opens, so a press without a row is the press on the bordered one.
      //
      // An op that names an *item* is about the card and not the panel's rows: it opens that
      // card's own prose, which is how a deck's press reads an answer, and it replaces whatever
      // peek was showing rather than stacking a second one.
      if (action.row != null || (action.itemId == null && action.target === 'sidebar')) {
        openPeek(w, action.row ?? 0, action.target);
        return { widget: w };
      }
      openChild(w, action.itemId);
      return { widget: w };
    }
    case 'view.close':
      // Popping restores the list exactly: `selected` was never touched while the child
      // was open, which is the whole reason the child is state and not a screen.
      if (action.target === 'sidebar') {
        delete w.peek;
        return { widget: w };
      }
      delete w.child;
      return { widget: w };
    case 'selection.move': {
      // The border moves in the widget rather than in the firmware, because the text host
      // has no list container for the firmware to put a border on (§4.5).
      const rows = selectionRows(w);
      if (!rows || !action.delta) return { widget: w };
      const from = w.type === 'counter' ? itemRow(w, w.selected ?? 0) : (w.selected ?? 0);
      // `delta` is how far the border moves: the lens sends ±1, and a caller that jumps a
      // page says so in the same field rather than a second op.
      return { widget: withSelection(w, from + action.delta) };
    }
    case 'data.refresh':
      // Asking the source again is the caller's work (the backend re-reads the plugin,
      // the lens resyncs); nothing in the widget's own state moves, so the op carries
      // the vocabulary without inventing a state for it.
      return { widget: w };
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
        if (it) {
          const from = itemValue(it);
          const domain = itemDomain(it);
          const n = typeof from === 'number' ? from : 0;
          const next = domain ? coerceIn(domain, n - last.delta) : n - last.delta;
          if (next !== undefined) setItemValue(it, next);
        }
      }
      return { widget: w };
    }
    case 'page.next':
    case 'page.prev': {
      const step = action.op === 'page.next' ? 1 : -1;
      if (w.peek) {
        // The wearer is reading the peek, so the turn is the peek's: the body keeps its own
        // page and the panel's rows keep the border they had when it opened (§4.7).
        const pages = peekPages(w).length;
        w.peek = { ...w.peek, page: Math.min(pages - 1, Math.max(0, (w.peek.page ?? 0) + step)) };
        return { widget: w };
      }
      if (w.child) {
        // An open child turns its own pages; the widget's page is kept for the return.
        const pages = childPages(w).length;
        w.child = { ...w.child, page: Math.min(pages - 1, Math.max(0, (w.child.page ?? 0) + step)) };
        return { widget: w };
      }
      // A stopwatch's pages are its laps, so the same transition steps through them: the
      // wearer moves up to older laps and down towards the newest one.
      if (figureMode(w) === 'stopwatch') {
        const total = w.countdown?.stopwatch?.laps?.length ?? 0;
        if (!total) return { widget: w };
        w.page = Math.min(total - 1, Math.max(0, (w.page ?? total - 1) + step));
        return { widget: w };
      }
      const total = readerPages(w).length;
      w.page = Math.min(total - 1, Math.max(0, (w.page ?? 0) + step));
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
