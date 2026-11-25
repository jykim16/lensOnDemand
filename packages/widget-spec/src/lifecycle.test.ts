import { describe, expect, it } from 'vitest';
import {
  applyOp, createWidget, fillParams, LIFECYCLE_LABELS, LIFECYCLE_RESULT, startState, hintVerb, SAVE_REFUSAL,
  SavedWidgetSchema, WidgetSchema, withStart, type Widget,
} from './index.js';

/**
 * The three lifecycle ops of glasses-interaction.md section 3 and the creation
 * snapshot of section 5, at the pure-function level: Close ends the widget like
 * timer.cancel does, Save leaves it alone (the backend persists), and Reset puts
 * back the state the widget was constructed with — on every widget, always.
 */

const scoreboard = (): Widget =>
  createWidget(
    WidgetSchema.parse({
      id: 'w-score',
      type: 'counter',
      title: 'game night',
      bindings: {},
      counters: [
        { id: 'c0', label: 'me', value: 0 },
        { id: 'c1', label: 'sam', value: 0 },
      ],
    }),
  );

const checklist = (): Widget =>
  createWidget(
    WidgetSchema.parse({
      id: 'w-shop',
      type: 'checklist',
      title: 'Groceries',
      bindings: {},
      items: [
        { id: 'i0', label: 'eggs', done: false },
        { id: 'i1', label: 'milk', done: false },
      ],
    }),
  );

const reader = (): Widget =>
  createWidget(
    WidgetSchema.parse({
      id: 'w-read',
      type: 'reader',
      title: 'Morning mail',
      bindings: {},
      pages: ['one', 'two', 'three'],
      page: 0,
    }),
  );

const card = (): Widget =>
  createWidget(WidgetSchema.parse({ id: 'w-card', type: 'text', title: 'Receipt', body: 'paid', bindings: {} }));

const timer = (): Widget =>
  createWidget(
    WidgetSchema.parse({
      id: 'w-timer',
      type: 'countdown',
      title: 'pasta',
      bindings: {},
      countdown: { endsAt: '2026-11-25T12:12:00.000Z', durationSec: 720 },
    }),
  );

const inbox = (): Widget =>
  createWidget(
    WidgetSchema.parse({
      id: 'w-inbox',
      type: 'list',
      title: 'Inbox',
      bindings: {},
      items: [
        { id: 'i0', label: 'priya · invoice', ref: 'm1' },
        { id: 'i1', label: 'sam · lunch', ref: 'm2' },
      ],
    }),
  );

const values = (w: Widget | null) => w?.counters?.map((c) => c.value);

describe('widget.close', () => {
  it('closes the widget exactly the way timer.cancel does', () => {
    expect(applyOp(scoreboard(), { op: 'widget.close' })).toEqual({ widget: null, closed: true });
    expect(applyOp(scoreboard(), { op: 'widget.close' })).toEqual(applyOp(scoreboard(), { op: 'timer.cancel' }));
  });
});

describe('widget.save', () => {
  it('changes nothing: the backend is what persists', () => {
    const w = scoreboard();
    expect(applyOp(w, { op: 'widget.save' })).toEqual({ widget: w });
  });
});

describe('widget.reset', () => {
  /** One widget of every type, with the change a session can make to it. */
  const changed: [string, () => Widget, (w: Widget) => Widget][] = [
    ['text', card, (w) => w],
    ['countdown', timer, (w) => applyOp(w, { op: 'timer.add', seconds: 60 }).widget!],
    ['checklist', checklist, (w) => applyOp({ ...w, selected: 1 }, { op: 'item.toggle' }).widget!],
    ['counter', scoreboard, (w) => applyOp(w, { op: 'counter.add', counterId: 'c0', delta: 3 }).widget!],
    ['list', inbox, (w) => ({ ...w, selected: 1 })],
    ['reader', reader, (w) => applyOp(w, { op: 'page.next' }).widget!],
  ];

  it('puts every type back to the widget it was constructed as', () => {
    for (const [name, make, change] of changed) {
      const opened = make();
      const r = applyOp(change(opened), { op: 'widget.reset' });

      expect(r.widget, name).toEqual(opened);
      expect(Object.keys(r), name).toEqual(['widget']);
    }
  });

  it('answers with the widget on every type, never with a refusal', () => {
    for (const [name, make] of changed) {
      expect(applyOp(make(), { op: 'widget.reset' }), name).toEqual({ widget: make() });
    }
  });

  it('gives the identical widget a second time, so a double reset changes nothing', () => {
    const opened = checklist();
    const once = applyOp({ ...opened, selected: 1 }, { op: 'widget.reset' }).widget!;
    const twice = applyOp(once, { op: 'widget.reset' }).widget!;

    expect(twice).toEqual(once);
    expect(Object.keys(twice)).not.toContain('nothingToReset');
  });

  it('drops the undo ring the session built and keeps everything that is not session state', () => {
    const opened = scoreboard();
    const scored = applyOp(
      applyOp(opened, { op: 'counter.add', counterId: 'c0', delta: 2 }).widget!,
      { op: 'counter.add', counterId: 'c1', delta: 1 },
    ).widget!;
    expect(values(scored)).toEqual([2, 1]);
    expect(scored.undo).toHaveLength(2);

    const r = applyOp(scored, { op: 'widget.reset' });

    expect(values(r.widget)).toEqual([0, 0]);
    expect(r.widget?.undo).toBeUndefined();
    expect(r.widget?.id).toBe(opened.id);
    expect(r.widget?.title).toBe('game night');
    expect(r.widget?.start).toEqual(opened.start);
  });

  it('clears a selection the session made', () => {
    // counter.add stores the player it moved, so the session's selection is on the
    // widget; the widget was constructed without one, so Reset takes it away again.
    const scored = applyOp(scoreboard(), { op: 'counter.add', counterId: 'c1', delta: 1 }).widget!;
    expect(scored.selected).toBe(1);

    expect(applyOp(scored, { op: 'widget.reset' }).widget?.selected).toBeUndefined();
  });
});

describe('the creation snapshot', () => {
  it('is recorded by construction on every widget, even one with no session state', () => {
    expect(card().start).toEqual({});
    expect(scoreboard().start).toEqual({ counters: scoreboard().counters });
    expect(reader().start).toEqual({ page: 0 });
    expect(timer().start).toEqual({ countdown: timer().countdown });
    // Gesture defaults are filled in, and they are not state: the snapshot holds only
    // what an op can move.
    expect(card().bindings).toEqual({});
    expect(timer().bindings.press).toEqual({ op: 'timer.pause' });
  });

  it('keeps the first snapshot when the session moves the widget on', () => {
    const opened = scoreboard();
    const moved = applyOp(opened, { op: 'counter.add', counterId: 'c0', delta: 5 }).widget!;
    expect(withStart(moved).start).toEqual(opened.start);
  });

  it('lets a saved widget reset to the parameters it was filled with', () => {
    const saved = SavedWidgetSchema.parse({
      id: 's-shop', name: 'groceries', triggers: ['shopping list'], description: 'a list', version: 1,
      params: [{ name: 'first', type: 'string', default: 'eggs' }],
      spec: {
        type: 'checklist', title: 'groceries', bindings: {},
        items: [{ id: 'i0', label: { $param: 'first' } }, { id: 'i1', label: 'milk' }],
      },
    });
    const filled = fillParams(saved, 'w-shop', { first: 'bread' });
    expect(filled.start).toEqual({ items: filled.items });

    const ticked = applyOp({ ...filled, selected: 0 }, { op: 'item.toggle' }).widget!;
    expect(ticked.items?.[0]?.done).toBe(true);

    const reset = applyOp(ticked, { op: 'widget.reset' }).widget!;
    expect(reset.items?.[0]).toEqual({ id: 'i0', label: 'bread' });
    expect(reset).toEqual(filled);
  });

  it('parses a widget stored before the snapshot existed and backfills one when it opens', () => {
    // Exactly what the widget table held before this change: no start field anywhere.
    const stored = {
      id: 'old', type: 'countdown', title: 'Pasta', bindings: {},
      countdown: { endsAt: '2026-11-25T12:12:00.000Z', durationSec: 720 },
    };
    const legacy = WidgetSchema.parse(stored);
    expect(legacy.start).toBeUndefined();

    const opened = WidgetSchema.parse(JSON.parse(JSON.stringify(withStart(legacy))));
    expect(opened.start?.countdown).toEqual(legacy.countdown);
    expect(applyOp(opened, { op: 'widget.reset' }).widget).toEqual(opened);

    // A stored widget with nothing an op can move gets an empty snapshot rather than
    // staying an exception Reset has to think about.
    const oldCard = WidgetSchema.parse({ id: 'c', type: 'text', title: 'Receipt', body: 'paid', bindings: {} });
    expect(withStart(oldCard).start).toEqual({});
    expect(applyOp(withStart(oldCard), { op: 'widget.reset' }).widget).toEqual(withStart(oldCard));
  });
});

describe('lifecycle vocabulary', () => {
  it('names the three rows in menu order and says what each did', () => {
    expect(LIFECYCLE_LABELS).toEqual(['Save', 'Reset', 'Close']);
    expect(LIFECYCLE_RESULT.saved('Pasta')).toBe('saved · Pasta');
    expect(LIFECYCLE_RESULT.savedAgain('Pasta')).toBe('saved again · Pasta');
    // Reset never reports: the vocabulary has no line for a reset that refused.
    expect('nothingToReset' in LIFECYCLE_RESULT).toBe(false);
    expect(JSON.stringify(LIFECYCLE_RESULT)).not.toContain('nothing to reset');
    expect(LIFECYCLE_RESULT.nothingToSave).toBe("can't save this · it's empty");
    expect(LIFECYCLE_RESULT.liveView).toBe("can't save this · it's a live view");
  });

  it("maps a refused save's reason code to its own line", () => {
    expect(SAVE_REFUSAL).toEqual({
      no_widget: 'nothing is open to save',
      nothing_to_save: "can't save this · it's empty",
      live_view: "can't save this · it's a live view",
    });
  });

  it('has a hint verb for each row', () => {
    expect(hintVerb({ op: 'widget.save' })).toBe('save');
    expect(hintVerb({ op: 'widget.reset' })).toBe('reset');
    expect(hintVerb({ op: 'widget.close' })).toBe('close');
  });
});
