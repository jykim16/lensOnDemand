import {
  COUNTER_LIST_MIN, LIFECYCLE_OPS, LIMITS, SIDEBAR_MORE_LABEL,
  type Action, type Gesture, type Sidebar, type Widget, type WidgetType,
} from './schema.js';
import { CHILD_BINDINGS, PEEK_BINDINGS } from './render/child.js';
import { figureMode } from './render/watch.js';
import { pageTurnsReachable } from './render/reader.js';
import { hintVerb } from './lens-style.js';

/** The countdown's map: start/pause, ±1m, and Reset back to the creation state. */
const COUNTDOWN_BINDINGS: Widget['bindings'] = {
  press: { op: 'timer.pause' }, // the lens flips pause/resume
  swipeUp: { op: 'timer.add', seconds: 60 },
  swipeDown: { op: 'timer.add', seconds: -60 },
  doublePress: { op: 'widget.reset' }, // back to the creation state, not closed
};

function figureDefaults(w: Widget): Widget['bindings'] {
  switch (figureMode(w)) {
    case 'clock':
      return {};
    case 'stopwatch':
      return {
        press: { op: 'timer.toggle' },
        swipeUp: { op: 'page.next' },
        swipeDown: { op: 'page.prev' },
        doublePress: { op: 'timer.lap' },
      };
    default:
      return COUNTDOWN_BINDINGS;
  }
}

/** Default gesture bindings per type, from the design doc's render table. */
export const DEFAULT_BINDINGS: Record<WidgetType, Widget['bindings']> = {
  countdown: COUNTDOWN_BINDINGS,
  checklist: { press: { op: 'item.toggle' } },
  counter: {
    swipeUp: { op: 'counter.add', counterId: 'c0', delta: 1 },
    swipeDown: { op: 'counter.add', counterId: 'c1', delta: 1 },
    doublePress: { op: 'counter.undo' },
  },
  list: { press: { op: 'item.open' } },
  /**
   * Prose (widget-types.md §4.5): up and down turn the pages, the press turns the page
   * forward because a reader with a dead click is a bad reader, and the double click is
   * the undo of the last forward turn. A reader that carries a page action of its own
   * (open, copy, archive) binds `press` to it and keeps it: an authored binding wins
   * here like it does everywhere.
   */
  reader: {
    press: { op: 'page.next' },
    swipeDown: { op: 'page.next' },
    swipeUp: { op: 'page.prev' },
    doublePress: { op: 'page.prev' },
  },
  text: {},
};

/**
 * A scoreboard with three or four players can't give each one a swipe, so it is
 * a firmware list instead: the swipes move the selection, and one tap adds a
 * point to whichever player is selected (`$selected`, resolved in ops.ts).
 */
const COUNTER_LIST_BINDINGS: Widget['bindings'] = {
  press: { op: 'counter.add', counterId: '$selected', delta: 1 },
  doublePress: { op: 'counter.undo' },
};

const SWIPES: readonly Gesture[] = ['swipeUp', 'swipeDown'];

function mergeCounter(w: Widget): Widget['bindings'] {
  const own = w.bindings ?? {};
  if ((w.counters?.length ?? 0) < COUNTER_LIST_MIN) return { ...DEFAULT_BINDINGS.counter, ...own };
  // The list owns the swipes, so a binding that names one fixed counter would
  // add a point to the wrong player: those are dropped rather than advertised.
  const kept = Object.fromEntries(
    Object.entries(own).filter(([g, a]) => !SWIPES.includes(g as Gesture) && a?.op !== 'counter.add'),
  ) as Widget['bindings'];
  return { ...COUNTER_LIST_BINDINGS, ...kept };
}

/**
 * A list whose items carry scores is a scoreboard too, so its gestures are the
 * ones a scoreboard has: tap adds a point to the selected row, double tap takes
 * one back. A row that opens a child view gets the drill-in pair instead: the
 * press pushes the prose and the double click pops it (widget-types.md §4.4), which
 * is what makes the two hosts one list with two things a click can do.
 *
 * A score is a number. A row holding a value is only a scoreboard when that value is
 * one — a range, or a count written without a domain — because an enum's "busy" and a
 * bool's check are cells, not counts: item.add over them advertises "+1" on a row with
 * nothing to increment, and the hint band is the only instruction the wearer gets
 * (the wall's "who is free" list read "tap +1 · 2× -1"). A cell list steps instead, and
 * value.next is the one op every domain answers: next/back an enum, check/uncheck a bool.
 */
function listDefaults(w: Widget): Widget['bindings'] {
  const rows = w.items ?? [];
  if (rows.some((it) => typeof it.value === 'number' || it.domain?.kind === 'range')) {
    return {
      press: { op: 'item.add', delta: 1 },
      doublePress: { op: 'item.add', delta: -1 },
    };
  }
  if (rows.some((it) => it.done != null || it.domain)) {
    return { press: { op: 'value.next' }, doublePress: { op: 'value.prev' } };
  }
  if (rows.some((it) => it.open)) {
    return { press: { op: 'view.open' }, doublePress: { op: 'view.close' } };
  }
  return DEFAULT_BINDINGS.list;
}

/**
 * Two actions are the same action when their shapes match: a sidebar row that
 * carries `item.add -1` already is the double click, whatever it is labelled.
 */
const canonical = (v: unknown): string =>
  JSON.stringify(v, (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
      : value,
  );

/**
 * The ops the page already reaches without a row: a press opens a row's prose and the
 * double click that pops it is the prose's own gesture (§4.4), so neither becomes a row
 * when a sidebar takes the widget's double click. Only a capability the panel is the last
 * place to reach — a counter's undo, a score's minus — moves onto a row (§4.7).
 */
const NAVIGATION_OPS: readonly Action['op'][] = ['view.open', 'view.close'];

/**
 * The gestures the screen on glass answers to, which is the widget's defaults unless a
 * child view is open: a child is prose, so the press turns its page and the double click
 * is the way out. One function, read by the renderer's hint band, the lens's routing and
 * the backend's resolver, so all three answer the same press the same way.
 *
 * A reader's page turns are filtered to the ones that can move (reader.ts
 * `pageTurnsReachable`): the screen does not answer to "turn the page" on the last page,
 * so the band must not advertise it, and a press that reaches the resolver as no-op is
 * the same silence either way.
 */
export function bindingsFor(w: Widget): Widget['bindings'] {
  if (w.child) return CHILD_BINDINGS;
  // A peek is prose too, and its double click is the way back to the panel's rows (§4.7),
  // so the screen answers it the same way it answers a child view.
  if (w.peek) return PEEK_BINDINGS;
  const bound = withDefaults(w).bindings;
  return w.type === 'reader' ? pageTurnsReachable(w, bound) : bound;
}

/** Bindings the widget sets win; gaps are filled from the defaults, which a figure takes from its mode. */
export function withDefaults(w: Widget): Widget {
  const base = w.type === 'countdown' ? figureDefaults(w) : DEFAULT_BINDINGS[w.type];
  const bindings = w.type === 'counter'
    ? mergeCounter(w)
    : { ...(w.type === 'list' ? listDefaults(w) : base), ...w.bindings };
  const { doublePress, ...rest } = bindings;
  // The panel exists when there are rows to draw, whether the widget declares them or its cards do
  // (§4.7). A deck is the second kind: every card carries its answer, so the double click is still
  // the panel's and must not be spent on a default of the type's.
  const cardsPanelled = (w.items ?? []).some((it) => it.rows?.length);
  if (!w.sidebar && !cardsPanelled) return { ...w, bindings };
  // The sidebar owns the double click, both ways (glasses-interaction.md section 2),
  // so no default fills it on a widget that has one. The *capability* moves onto the
  // sidebar's first row when the panel is the only place left that reaches it: a counter
  // keeps "undo", a scored list keeps "-1", and only the address changes.
  //
  // It moves only then. When another gesture still performs the same action, the gesture
  // was never the double click's alone and duplicating it in the panel would hand the
  // wearer a second way to do what they already do — a rule §4.7 states outright ("never
  // duplicate a gesture"). A reader is the case that matters: its double click is
  // `page.prev` and its swipe up is `page.prev` too, so a sidebar takes the double click
  // and leaves `prev` on the swipe, with no row spent on repeating it.
  //
  // Save, Reset and Close are the other exception, because they are never sidebar rows: the
  // menu already carries them, in its own constant order, so a countdown's Reset loses its
  // gesture and keeps its home rather than becoming a row the schema refuses.
  const rows = w.sidebar?.rows ?? [];
  const reached = Object.values(rest).some((action) => canonical(action) === canonical(doublePress));
  //
  // And the page's own navigation is never a row: a deck whose press opens a card's prose
  // keeps that prose's double click, so a row for `close` would be a row the widget never
  // had and the wearer never needs.
  const keepable = !!doublePress && !reached && !LIFECYCLE_OPS.includes(doublePress.op)
    && !NAVIGATION_OPS.includes(doublePress.op);
  // A row that peeks carries no action, and the moved double click is always an action, so
  // only a row with one can already be the action being moved.
  // A card's rows are that card's: a default inserted among them would appear on the bordered
  // card and nowhere else, so the move stays within the rows the widget itself declares. The
  // capability is not lost — a deck's press reads the card and its double click is the panel's.
  const moved = keepable && !rows.some((r) => canonical(r.action) === canonical(doublePress))
    ? [{ label: hintVerb(doublePress, w), action: doublePress }, ...rows]
    : rows;
  const next = overflowing(moved);
  // A widget whose only panel rows are its cards' has no sidebar of its own to fill: writing one
  // with no rows would be a panel the schema refuses, and a panel with nothing to draw.
  if (!next.length) return { ...w, bindings: rest };
  // The hook is part of the widget's declaration, so filling rows keeps it.
  return { ...w, bindings: rest, sidebar: { ...w.sidebar, rows: next } };
}

/**
 * The four rows the lens draws. A fifth action is never dropped on the floor: the
 * fourth row becomes `more…`, which closes the sidebar and points the wearer at the
 * menu, so an action is at worst one press further away and never gone.
 */
function overflowing(rows: Sidebar['rows']): Sidebar['rows'] {
  if (rows.length <= LIMITS.sidebarRows) return rows;
  const more: Sidebar['rows'][number] = { label: SIDEBAR_MORE_LABEL, action: { op: 'sidebar.more' } };
  return [...rows.slice(0, LIMITS.sidebarRows - 1), more];
}
