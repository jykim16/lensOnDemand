import { describe, expect, it } from 'vitest';
import {
  applyOp, LIFECYCLE_LABELS, LIFECYCLE_RESULT, hintVerb, SAVE_REFUSAL, startState, WidgetSchema, withDefaults, withStart,
  type Widget,
} from './index.js';

/**
 * The three lifecycle ops of glasses-interaction.md section 3, at the pure-function
 * level: Close ends the widget like timer.cancel does, Save leaves it alone (the
 * backend persists), and Reset puts back the state the widget opened with.
 */

const scoreboard = (): Widget =>
  withDefaults(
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
  withDefaults(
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
  withDefaults(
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
  WidgetSchema.parse({ id: 'w-card', type: 'text', title: 'Receipt', body: 'paid', bindings: {} });

const timer = (): Widget =>
  withDefaults(
    WidgetSchema.parse({
      id: 'w-pasta',
      type: 'countdown',
      title: 'Pasta',
      bindings: {},
      countdown: { endsAt: '2026-11-25T12:12:00.000Z', durationSec: 720 },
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
  it('puts a scoreboard back to the tally it opened with and drops the undo ring', () => {
    const opened = withStart(scoreboard());
    const scored = applyOp(
      applyOp(opened, { op: 'counter.add', counterId: 'c0', delta: 2 }).widget!,
      { op: 'counter.add', counterId: 'c1', delta: 1 },
    ).widget!;
    expect(values(scored)).toEqual([2, 1]);
    expect(scored.undo).toHaveLength(2);

    const r = applyOp(scored, { op: 'widget.reset' });

    expect(r.nothingToReset).toBeUndefined();
    expect(values(r.widget)).toEqual([0, 0]);
    expect(r.widget?.undo).toBeUndefined();
    // Everything that is not session state survives: the id, the title, the start.
    expect(r.widget?.id).toBe(opened.id);
    expect(r.widget?.title).toBe('game night');
    expect(r.widget?.start).toEqual(opened.start);
  });

  it('unchecks a checklist back to the rows it opened with', () => {
    const opened = withStart(checklist());
    const both = { ...opened, items: opened.items!.map((it) => ({ ...it, done: true })) };

    const r = applyOp(both, { op: 'widget.reset' });

    expect(r.widget?.items?.map((it) => it.done)).toEqual([false, false]);
  });

  it('returns a reader to the page it opened on', () => {
    const paged = applyOp(applyOp(withStart(reader()), { op: 'page.next' }).widget!, { op: 'page.next' }).widget!;
    expect(paged.page).toBe(2);

    expect(applyOp(paged, { op: 'widget.reset' }).widget?.page).toBe(0);
  });

  it('clears a selection the session made', () => {
    // counter.add stores the player it moved, so the session's selection is on the
    // widget; the widget opened with none, so Reset takes it away again.
    const scored = applyOp(withStart(scoreboard()), { op: 'counter.add', counterId: 'c1', delta: 1 }).widget!;
    expect(scored.selected).toBe(1);

    expect(applyOp(scored, { op: 'widget.reset' }).widget?.selected).toBeUndefined();
  });

  it('says there is nothing to reset on a widget that opened with no state', () => {
    const w = withStart(card());
    expect(w.start).toBeUndefined();
    expect(applyOp(w, { op: 'widget.reset' })).toEqual({ widget: w, nothingToReset: true });
  });

  it('says so on the second reset too, when nothing changed in between', () => {
    // Reset confirms before it acts, so a row that reports "nothing to reset" only once
    // the widget has been disturbed asks the wearer to confirm a reset that does
    // nothing (acceptance 18).
    const opened = withStart(scoreboard());
    const scored = applyOp(opened, { op: 'counter.add', counterId: 'c0', delta: 3 }).widget!;

    const first = applyOp(scored, { op: 'widget.reset' });
    expect(first.nothingToReset).toBeUndefined();
    expect(values(first.widget)).toEqual([0, 0]);

    expect(applyOp(first.widget!, { op: 'widget.reset' })).toEqual({ widget: first.widget, nothingToReset: true });
  });

  it('ignores a border that moved on its own: a selection is not something to reset', () => {
    const opened = withStart(scoreboard());
    const moved = { ...opened, selected: 1 };

    expect(applyOp(moved, { op: 'widget.reset' })).toEqual({ widget: moved, nothingToReset: true });
  });

  it('ignores the timestamp a pause and resume rewrites, but still sees a longer timer', () => {
    const opened = withStart(timer());
    const at = Date.parse('2026-11-25T12:00:00.000Z');
    const paused = applyOp(opened, { op: 'timer.pause' }, at).widget!;
    const resumed = applyOp(paused, { op: 'timer.resume' }, at + 5_000).widget!;
    // Same length, running again, but endsAt was rewritten from the clock.
    expect(resumed.countdown?.endsAt).not.toBe(opened.countdown?.endsAt);
    expect(applyOp(resumed, { op: 'widget.reset' })).toEqual({ widget: resumed, nothingToReset: true });

    const longer = applyOp(resumed, { op: 'timer.add', seconds: 120 }, at + 6_000).widget!;
    expect(applyOp(longer, { op: 'widget.reset' }).nothingToReset).toBeUndefined();
  });
});

describe('the start a widget carries', () => {
  it('records only the state fields it opened with', () => {
    expect(startState(card())).toEqual({});
    expect(startState(scoreboard())).toEqual({ counters: scoreboard().counters });
    expect(startState(reader())).toEqual({ page: 0 });
  });

  it('keeps the first snapshot when the session moves the widget on', () => {
    const opened = withStart(scoreboard());
    const changed = applyOp(opened, { op: 'counter.add', counterId: 'c0', delta: 5 }).widget!;
    expect(withStart(changed).start).toEqual(opened.start);
  });

  it('parses a widget stored before Reset existed, and gives it a start when it opens', () => {
    // Exactly what the widget table held before this change: no start field anywhere.
    const stored = {
      id: 'old', type: 'countdown', title: 'Pasta', bindings: {},
      countdown: { endsAt: '2026-11-25T12:12:00.000Z', durationSec: 720 },
    };
    const w = WidgetSchema.parse(stored);
    expect(w.start).toBeUndefined();
    expect(applyOp(w, { op: 'widget.reset' }).nothingToReset).toBe(true);

    const opened = WidgetSchema.parse(JSON.parse(JSON.stringify(withStart(w))));
    expect(opened.start?.countdown).toEqual(w.countdown);
    // Nothing has happened yet, so Reset has nothing to put back; once the timer moves,
    // the same snapshot is what it restores.
    expect(applyOp(opened, { op: 'widget.reset' }).nothingToReset).toBe(true);
    const moved = applyOp(opened, { op: 'timer.pause' }, Date.parse('2026-11-25T12:00:00.000Z')).widget!;
    const back = applyOp(moved, { op: 'widget.reset' });
    expect(back.nothingToReset).toBeUndefined();
    expect(back.widget?.countdown).toEqual(opened.countdown);
  });
});

describe('lifecycle vocabulary', () => {
  it('names the three rows in menu order and says what each did', () => {
    expect(LIFECYCLE_LABELS).toEqual(['Save', 'Reset', 'Close']);
    expect(LIFECYCLE_RESULT.saved('Pasta')).toBe('saved · Pasta');
    expect(LIFECYCLE_RESULT.savedAgain('Pasta')).toBe('saved again · Pasta');
    expect(LIFECYCLE_RESULT.nothingToReset).toBe('nothing to reset');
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
