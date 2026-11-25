import type { Widget, WidgetType } from './schema.js';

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

/** Bindings the widget sets win; gaps are filled from the defaults. */
export function withDefaults(w: Widget): Widget {
  return { ...w, bindings: { ...DEFAULT_BINDINGS[w.type], ...w.bindings } };
}
