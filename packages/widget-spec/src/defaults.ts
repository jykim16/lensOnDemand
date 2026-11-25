import { COUNTER_LIST_MIN, type Gesture, type Widget, type WidgetType } from './schema.js';

/** Default gesture bindings per type, from the design doc's render table. */
export const DEFAULT_BINDINGS: Record<WidgetType, Widget['bindings']> = {
  countdown: {
    press: { op: 'timer.pause' }, // the lens flips pause/resume
    swipeUp: { op: 'timer.add', seconds: 60 },
    doublePress: { op: 'timer.cancel' },
  },
  checklist: { press: { op: 'item.toggle' } },
  counter: {
    swipeUp: { op: 'counter.add', counterId: 'c0', delta: 1 },
    swipeDown: { op: 'counter.add', counterId: 'c1', delta: 1 },
    doublePress: { op: 'counter.undo' },
  },
  list: { press: { op: 'item.open' } },
  reader: { swipeDown: { op: 'page.next' }, swipeUp: { op: 'page.prev' } },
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
 * one back. The wearer's own bindings still win, and an unscored list keeps
 * press = open.
 */
function listDefaults(w: Widget): Widget['bindings'] {
  const scored = !!w.items?.some((it) => it.value != null);
  if (!scored) return DEFAULT_BINDINGS.list;
  return {
    press: { op: 'item.add', delta: 1 },
    doublePress: { op: 'item.add', delta: -1 },
  };
}

/** Bindings the widget sets win; gaps are filled from the defaults. */
export function withDefaults(w: Widget): Widget {
  const bindings = w.type === 'counter'
    ? mergeCounter(w)
    : { ...(w.type === 'list' ? listDefaults(w) : DEFAULT_BINDINGS[w.type]), ...w.bindings };
  return { ...w, bindings };
}
