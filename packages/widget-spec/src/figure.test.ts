import { describe, expect, it } from 'vitest';
import { getTextWidth } from '@evenrealities/pretext';
import {
  applyOp, bodyText, createWidget, diffPage, DIGITS_FRAME, figureExpired, figureLive, figureMode, figureReading,
  figureRunning, glyphFor, hintText, IDS, INNER_W, minuteFrame, progressRail, renderPage, stateIndicator, usesImageDigits,
  WidgetSchema, type Widget,
} from './index.js';

/**
 * The figure (widget-types.md §4.3, acceptance 5): one presenter, three modes as data.
 * The number is the page in all three, the line under it carries what moves too fast to
 * redraw, and duration decides how often the image is pushed rather than whether it
 * exists.
 */

const now = Date.parse('2026-11-25T12:00:00Z');
/** Seconds from `now` as an ISO deadline: the fixtures read as "12:00 left" and the like. */
const endsIn = (sec: number) => new Date(now + sec * 1000).toISOString();

const build = (spec: Record<string, unknown>): Widget =>
  createWidget(WidgetSchema.parse({ bindings: {}, ...spec }));

const timer = (sec = 720) => build({
  id: 't', type: 'countdown', title: 'pasta', countdown: { endsAt: endsIn(sec), durationSec: sec },
});

const stopwatch = (elapsedMs: number, laps?: number[], extra: Record<string, unknown> = {}) => build({
  id: 's', type: 'countdown', title: 'splits',
  countdown: { mode: 'stopwatch', stopwatch: { elapsedMs, ...(laps ? { laps } : {}) } },
  ...extra,
});

const clock = () => build({ id: 'c', type: 'countdown', title: 'now', countdown: { mode: 'clock' } });

describe('the figure is one presenter in three modes', () => {
  it('reads a stored timer with no mode as a countdown', () => {
    const stored = build({ id: 'o', type: 'countdown', title: 'tea', countdown: { endsAt: endsIn(300), durationSec: 300 } });
    expect(figureMode(stored)).toBe('countdown');
    expect(figureReading(stored, now)).toMatchObject({ seconds: 300, unit: 'minutes', number: 5, sub: ':00' });
  });

  it.each([
    ['countdown', () => timer(720)],
    ['stopwatch', () => stopwatch(432_000)],
    ['clock', () => clock()],
  ])('gives the %s the hero digits, and the lines under them', (_mode, make) => {
    const w = make();
    const page = renderPage(w, now);
    const image = page.imageObject?.[0];
    expect(image?.containerID).toBe(IDS.digits);
    expect(image?.data).toHaveLength(DIGITS_FRAME.width * DIGITS_FRAME.height);
    expect(usesImageDigits(w)).toBe(true);
    const lines = bodyText(w, now).split('\n');
    expect(lines[0]!.trim()).toMatch(/^:\d\d/);
    expect(getTextWidth(lines[0]!.trim())).toBeLessThanOrEqual(INNER_W);
  });

  it('asks for text only when the caller does', () => {
    const w = timer(720);
    expect(usesImageDigits(w, { digits: 'text' })).toBe(false);
    expect(renderPage(w, now, 0, { digits: 'text' }).imageObject).toBeUndefined();
  });
});

describe('duration decides how often the frame is pushed, not whether there are digits', () => {
  it('draws a 12-minute timer at hero size, above the old ten-minute habit', () => {
    const w = timer(720);
    expect(figureReading(w, now)).toMatchObject({ unit: 'minutes', number: 12, sub: ':00' });
    expect(renderPage(w, now).imageObject?.[0]?.data).toEqual(minuteFrame(12));
  });

  it('keeps the minutes under the hour and gives the hour the cells from it', () => {
    const almost = build({ id: 'a', type: 'countdown', title: 'broth', countdown: { endsAt: endsIn(3599), durationSec: 3660 } });
    expect(figureReading(almost, now)).toMatchObject({ unit: 'minutes', number: 59, sub: ':59' });

    const hour = build({ id: 'b', type: 'countdown', title: 'broth', countdown: { endsAt: endsIn(3600), durationSec: 3660 } });
    expect(figureReading(hour, now)).toMatchObject({ unit: 'hours', number: 1, sub: ':00:00' });
    expect(renderPage(hour, now).imageObject?.[0]?.data).toEqual(minuteFrame(1));
    expect(bodyText(hour, now).split('\n')[0]!.trim()).toBe(':00:00');
  });

  it('draws a 100-minute timer as 01 over :40:00, with its digits, all the way down', () => {
    const hundred = build({ id: 'h', type: 'countdown', title: 'broth', countdown: { endsAt: endsIn(6000), durationSec: 6000 } });
    expect(usesImageDigits(hundred)).toBe(true);
    expect(figureReading(hundred, now)).toMatchObject({ unit: 'hours', number: 1, sub: ':40:00' });
    expect(renderPage(hundred, now).imageObject?.[0]?.data).toEqual(minuteFrame(1));
    // Ten minutes later it is still hours: the unit is picked by the figure's size, not by
    // the second that happens to be on glass, so the number never flashes between units.
    expect(figureReading(hundred, now + 600_000)).toMatchObject({ unit: 'hours', number: 1, sub: ':30:00' });
  });

  it('keeps the hour in the cells for a stopwatch that passes 100 minutes', () => {
    const long = stopwatch(6_000_000); // 100:00 exactly
    expect(figureReading(long, now)).toMatchObject({ unit: 'hours', number: 1, sub: ':40:00' });
  });
});

describe('a countdown', () => {
  it('keeps its 24-cell rail, filled by the share of the duration left', () => {
    const body = bodyText(timer(720), now).split('\n');
    expect(body).toHaveLength(2);
    expect(body[1]!.trim()).toBe(progressRail(720, 720));
    const half = build({ id: 'h', type: 'countdown', title: 'pasta', countdown: { endsAt: endsIn(360), durationSec: 720 } });
    expect(bodyText(half, now).split('\n')[1]!.trim()).toBe(progressRail(360, 720));
  });

  it("holds its digits at 00 through time's up", () => {
    const up = build({ id: 'u', type: 'countdown', title: 'tea', countdown: { endsAt: endsIn(-5), durationSec: 600 } });
    expect(figureExpired(up, now)).toBe(true);
    expect(stateIndicator(up, now)).toBe("time's up");
    expect(renderPage(up, now).imageObject?.[0]?.data).toEqual(minuteFrame(0));
    expect(bodyText(up, now).split('\n')[0]!.trim()).toBe(':00');
  });

  it('never ticks a stale second as if it were live', () => {
    const fetched = new Date(now - 30_000).toISOString();
    const stale = build({
      id: 's', type: 'countdown', title: 'oven', countdown: { endsAt: endsIn(600), durationSec: 690 },
      dataState: { state: 'stale', asOf: fetched },
    });
    expect(figureLive(stale, now)).toBe(false);
    // 630 s were left when the deadline was last confirmed, and that is what stays on glass
    // however long the refresh keeps failing.
    const first = figureReading(stale, now);
    expect(first.seconds).toBeCloseTo(630, 5);
    expect(figureReading(stale, now + 60_000).seconds).toBeCloseTo(first.seconds, 5);
    expect(stateIndicator(stale, now)).toMatch(/^stale · 30s$/);
    expect(renderPage(stale, now).textObject[1]!.textColor).toBe(2);
  });

  it('holds a refreshing second too, and says so in the one slot', () => {
    const refreshing = build({
      id: 'r', type: 'countdown', title: 'oven', countdown: { endsAt: endsIn(600), durationSec: 690 },
      dataState: { state: 'refreshing', asOf: new Date(now - 10_000).toISOString() },
    });
    expect(figureLive(refreshing, now)).toBe(false);
    expect(figureReading(refreshing, now).seconds).toBeCloseTo(610, 5);
    expect(stateIndicator(refreshing, now)).toBe('refreshing');
  });

  it('pauses in the title without a rebuild, so the digits cannot blink', () => {
    const running = timer(720);
    const paused = applyOp(running, { op: 'timer.pause' }, now).widget!;
    expect(stateIndicator(paused, now)).toBe('paused');
    const plan = diffPage(renderPage(running, now), renderPage(paused, now));
    // A pause is a text upgrade: the title and the band change, no container does, so the
    // image frame the glasses already hold is never cleared and re-pushed.
    expect(plan.rebuild).toBe(false);
    expect(plan.text.map((t) => t.containerName).sort()).toEqual(['hint', 'title']);
    expect(renderPage(paused, now).imageObject?.[0]?.data).toEqual(renderPage(running, now).imageObject?.[0]?.data);
  });
});

describe('a stopwatch', () => {
  it('counts up, and says nothing in the slot while it runs', () => {
    const running = stopwatch(0, [], { countdown: { mode: 'stopwatch', stopwatch: { elapsedMs: 0, since: new Date(now - 432_000).toISOString() } } });
    expect(figureRunning(running, now)).toBe(true);
    expect(figureReading(running, now)).toMatchObject({ unit: 'minutes', number: 7, sub: ':12' });
    expect(stateIndicator(running, now)).toBe('');
  });

  it('shows paused and the lap it is on, newest first', () => {
    const stopped = stopwatch(302_000, [60_000, 182_000, 302_000]);
    expect(figureRunning(stopped, now)).toBe(false);
    expect(stateIndicator(stopped, now)).toBe('paused');
    const body = bodyText(stopped, now).split('\n');
    expect(body).toEqual([expect.stringContaining(':02'), expect.stringContaining('lap 3 · 02:00')]);
    // It has no rail: a stopwatch has no duration to be a share of.
    expect(bodyText(stopped, now)).not.toContain(glyphFor('railOn'));
  });

  it('steps back through its laps, newest at the bottom', () => {
    const stopped = stopwatch(302_000, [60_000, 182_000, 302_000]);
    const back = applyOp(stopped, { op: 'page.prev' }, now).widget!;
    expect(bodyText(back, now)).toContain('lap 2 · 02:02');
    const more = applyOp(back, { op: 'page.prev' }, now).widget!;
    expect(bodyText(more, now)).toContain('lap 1 · 01:00');
    // There is nothing below the newest lap, and nothing above the first.
    const bottom = applyOp(more, { op: 'page.next' }, now).widget!;
    expect(bodyText(bottom, now)).toContain('lap 2 · 02:02');
    expect(renderPage(more, now).textObject.find((t) => t.containerName === 'hint')?.content).toContain(glyphFor('triDown'));
  });

  it('draws no lap line until there is a lap', () => {
    expect(bodyText(stopwatch(90_000), now).split('\n')).toHaveLength(1);
  });
});

describe('a clock', () => {
  it('reads the device clock, whatever the server offset says', () => {
    const w = clock();
    const local = new Date(now);
    const reading = figureReading(w, now, 3_600_000);
    expect(reading.number).toBe(local.getHours());
    expect(reading.sub).toBe(`:${String(local.getMinutes()).padStart(2, '0')}`);
    expect(renderPage(w, now).imageObject?.[0]?.data).toEqual(minuteFrame(local.getHours()));
  });

  it('draws one line beneath and no rail, because a day has no progress to show', () => {
    const body = bodyText(clock(), now);
    expect(body.split('\n')).toHaveLength(1);
    expect(body).not.toContain(glyphFor('railOn'));
    expect(body).not.toContain(glyphFor('railOff'));
  });

  it('has no data state to refresh, so it can never say refreshing', () => {
    expect(() => WidgetSchema.parse({
      id: 'c', type: 'countdown', title: 'now', bindings: {}, countdown: { mode: 'clock' },
      dataState: { state: 'refreshing' },
    })).toThrow(/no source and no data state/);
  });

  it('answers no gesture at all, and the band says nothing about one', () => {
    const w = clock();
    expect(w.bindings).toEqual({});
    expect(hintText(w, {}, now)).toBe(`${glyphFor('hold')} ask`);
    // Click, double click, up and down leave a clock exactly as they found it.
    for (const op of ['timer.pause', 'timer.resume', 'timer.toggle', 'timer.lap', 'timer.add'] as const) {
      const action = op === 'timer.add' ? { op, seconds: 60 } : { op };
      expect(applyOp(w, action, now).widget?.countdown).toEqual(w.countdown);
    }
    expect(figureRunning(w, now)).toBe(true);
    expect(figureExpired(w, now)).toBe(false);
  });
});

describe('the gestures each mode carries', () => {
  it('binds a countdown to start/pause, ±1m and Reset to its creation state', () => {
    expect(timer(720).bindings).toEqual({
      press: { op: 'timer.pause' },
      swipeUp: { op: 'timer.add', seconds: 60 },
      swipeDown: { op: 'timer.add', seconds: -60 },
      doublePress: { op: 'widget.reset' },
    });
    expect(hintText(timer(720), {}, now)).toContain('2× reset');
  });

  it('resets a countdown to the state it was created in, digits and rail included', () => {
    const fresh = timer(720);
    const paused = applyOp(fresh, { op: 'timer.pause' }, now).widget!;
    const reset = applyOp(paused, { op: 'widget.reset' }, now).widget!;
    expect(reset.countdown).toEqual(fresh.countdown);
    expect(figureReading(reset, now)).toMatchObject({ number: 12, sub: ':00' });
  });

  it('binds a stopwatch to one press, a lap and its lap list', () => {
    expect(stopwatch(0).bindings).toEqual({
      press: { op: 'timer.toggle' },
      swipeUp: { op: 'page.next' },
      swipeDown: { op: 'page.prev' },
      doublePress: { op: 'timer.lap' },
    });
    expect(hintText(stopwatch(0), {}, now)).toBe(
      `${glyphFor('press')} start${'  ·  '}${glyphFor('swipeUp')} older${'  ·  '}${glyphFor('swipeDown')} newer${'  ·  '}${glyphFor('doublePress')} lap`,
    );
  });

  it('starts and stops a stopwatch with the one press, and banks what it ran', () => {
    const w = stopwatch(0);
    const started = applyOp(w, { op: 'timer.toggle' }, now).widget!;
    expect(figureRunning(started, now)).toBe(true);
    const stopped = applyOp(started, { op: 'timer.toggle' }, now + 30_000).widget!;
    expect(figureRunning(stopped, now + 30_000)).toBe(false);
    expect(stopped.countdown?.stopwatch?.elapsedMs).toBe(30_000);
    // Paused, and resuming picks the run back up rather than restarting it.
    const again = applyOp(stopped, { op: 'timer.toggle' }, now + 90_000).widget!;
    expect(figureReading(again, now + 100_000).seconds).toBeCloseTo(40, 5);
  });

  it('reads its start on the server clock, not the lens\'s own', () => {
    // The backend stamps `since`; a lens whose clock is two minutes behind (offset +120 s)
    // must not show two minutes less than the stopwatch has actually run.
    const running = stopwatch(0, [], { countdown: { mode: 'stopwatch', stopwatch: { elapsedMs: 0, since: new Date(now - 60_000).toISOString() } } });
    expect(figureReading(running, now).seconds).toBeCloseTo(60, 5);
    expect(figureReading(running, now, 120_000).seconds).toBeCloseTo(180, 5);
  });

  it('records a lap where the press lands and shows the newest one', () => {
    const running = applyOp(stopwatch(0), { op: 'timer.toggle' }, now).widget!;
    const lap = applyOp(running, { op: 'timer.lap' }, now + 45_000).widget!;
    expect(lap.countdown?.stopwatch?.laps).toEqual([45_000]);
    expect(lap.page).toBe(0);
    expect(bodyText(lap, now + 45_000)).toContain('lap 1 · 00:45');
  });
});
