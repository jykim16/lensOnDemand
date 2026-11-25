import { BRIGHTNESS, TIMES_UP_PULSE } from '../lens-style.js';
import type { FigureMode, Stopwatch, Widget } from '../schema.js';
import { DIGITS_FRAME, minuteFrame } from '../digits.js';
import type { Component, TextBox, ViewState } from './regions.js';
import { IDS, LINE_HEIGHT, PAD, REGIONS, innerWidth, textRowsIn } from './regions.js';
import { centre, glyphFor } from './text.js';
import type { Region } from './regions.js';

/**
 * The figure component (widget-types.md §4.3): one value at hero size, and the part that
 * changes too often to redraw on a line beneath it. The number is the page, in all three
 * of its variants — a countdown (minutes left), a stopwatch (minutes taken) and a clock
 * (the hour) — because the mode is data on the figure (`countdown.mode`), not a type.
 *
 * Nothing here decides *when* to push: the variant decides which unit the two digit cells
 * hold, and the unit decides how often the number moves. Duration never decides whether
 * there are digits at all.
 */

/** Where the digits and their two lines under them sit, inside the region. */
const DIGITS_TOP = LINE_HEIGHT;
const DIGITS_GAP = 3;
/** What the digits block needs: the frame, the two lines under it, and the space above. */
const DIGITS_BLOCK_H = DIGITS_TOP + DIGITS_FRAME.height + DIGITS_GAP + 2 * LINE_HEIGHT;

/**
 * The two digit cells hold two digits, so the minutes in them stop at 59: from an hour up
 * the hour takes the cells and the minutes move under it. That is why no duration can
 * need a third digit, and why `99` never appears as minutes.
 */
const MINUTES_UNIT_MAX = 60;

/** The hero digits' rectangle on today's template: centred in the body, one line below the title. */
export const DIGITS_BOX = {
  xPosition: REGIONS.body.x + Math.round((REGIONS.body.width - DIGITS_FRAME.width) / 2),
  yPosition: REGIONS.body.y + DIGITS_TOP,
  width: DIGITS_FRAME.width,
  height: DIGITS_FRAME.height,
} as const;

/** Which of the three clocks this figure is. Absent mode is every timer stored before it. */
export function figureMode(w: Widget): FigureMode {
  return w.countdown?.mode ?? 'countdown';
}

/** Seconds left, using the server clock offset (serverNow - localNow) taken at fetch. */
export function remainingSec(w: Widget, now = Date.now(), clockOffsetMs = 0): number {
  const c = w.countdown;
  if (!c || figureMode(w) !== 'countdown') return 0;
  if (c.paused) return c.paused.remainingSec;
  if (!c.endsAt) return 0;
  return Math.max(0, (Date.parse(c.endsAt) - (now + clockOffsetMs)) / 1000);
}

/** Seconds taken: what earlier runs banked plus the run in progress. */
export function stopwatchSec(w: Widget, now = Date.now()): number {
  const sw: Stopwatch | undefined = w.countdown?.stopwatch;
  const banked = sw?.elapsedMs ?? 0;
  const since = sw?.since ? Date.parse(sw.since) : NaN;
  return Math.max(0, (banked + (Number.isFinite(since) ? Math.max(0, now - since) : 0)) / 1000);
}

/**
 * Seconds since midnight in the zone the figure was pointed at (widget-types.md §4.7,
 * "timezones": home · here · the two cities this wearer cares about). Without one it is the
 * device's own clock; a zone name this runtime does not know falls back to the device's
 * rather than drawing a wrong hour silently.
 */
function secondsOfDay(now: number, timezone?: string): number {
  if (timezone) {
    try {
      const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: timezone, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
      }).formatToParts(new Date(now));
      const at = (kind: string) => Number(parts.find((p) => p.type === kind)?.value ?? NaN);
      const [h, m, sec] = [at('hour') % 24, at('minute'), at('second')];
      if ([h, m, sec].every(Number.isFinite)) return h * 3600 + m * 60 + sec;
    } catch {
      // Not a zone: the device's own clock is still the truth about the wearer's day.
    }
  }
  const d = new Date(now);
  return d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds();
}

/**
 * The figure's own format names (widget-types.md §4.7): 24-hour or 12-hour, with or without
 * the seconds under the cells. A name the figure does not know draws the 24-hour clock it
 * has always drawn.
 */
export const FIGURE_FORMATS = ['clock24', 'clock12', 'clock24s', 'clock12s'] as const;
export type FigureFormat = (typeof FIGURE_FORMATS)[number];

export function figureFormat(w: Widget): FigureFormat {
  const key = (w.format ?? '').replace(/[-_\s]+/g, '').toLowerCase();
  return FIGURE_FORMATS.find((name) => name.toLowerCase() === key) ?? 'clock24';
}

/**
 * The instant a figure may draw from. A figure whose source has not confirmed what is on
 * glass holds the second it last knew, because a stale second drawn ticking is a second
 * claimed as live (widget-types.md §2). A clock is exempt: its source is the device.
 */
function confirmedNow(w: Widget, now: number): number {
  if (figureMode(w) === 'clock') return now;
  const state = w.dataState?.state;
  if (state !== 'refreshing' && state !== 'stale') return now;
  const asOf = w.dataState?.asOf ? Date.parse(w.dataState.asOf) : NaN;
  return Number.isFinite(asOf) ? Math.min(now, asOf) : now;
}

/** What the two digit cells and the line under them carry, at one instant. */
export type FigureReading = {
  /** The seconds the figure's clock reads: time left, time taken, or the time of day. */
  seconds: number;
  /** Which unit took the two cells: minutes under the hour, the hour from it up. */
  unit: 'minutes' | 'hours';
  /** The number in the cells: `12`, `59`, `01`, or a clock's `14`. */
  number: number;
  /** The line under the cells: `:42`, `:41:12`, or a clock's `:05`. */
  sub: string;
  /** The whole clock as one line, for the text fallback: `12:42`, `1:41:12`, `14:05`. */
  whole: string;
};

/**
 * One reading of one figure. A countdown and a stopwatch share a rule: minutes in the
 * cells under the hour, the hour in them from an hour up, with the smaller units moving
 * under the cells. A 100-minute timer therefore reads `01` over `:40:00` — never three
 * digits of minutes, and never a fall back to text, whatever its duration.
 */
export function figureReading(w: Widget, now = Date.now(), clockOffsetMs = 0): FigureReading {
  const mode = figureMode(w);
  const at = confirmedNow(w, now);
  // A server deadline and a server-stamped start are both read on the server's clock: the
  // offset is added once, here, so a stopwatch started by the backend does not run fast by
  // however far the lens's own clock has drifted.
  const seconds = mode === 'clock'
    ? secondsOfDay(at, w.timezone)
    : mode === 'stopwatch' ? stopwatchSec(w, at + clockOffsetMs) : remainingSec(w, at, clockOffsetMs);
  return { seconds, ...cells(seconds, mode, mode === 'clock' ? figureFormat(w) : 'clock24') };
}

function cells(seconds: number, mode: FigureMode, format: FigureFormat = 'clock24'): Omit<FigureReading, 'seconds'> {
  const s = Math.max(0, Math.round(seconds));
  if (mode === 'clock') {
    const ofDay = s % 86_400;
    const hour24 = Math.floor(ofDay / 3600);
    const m = Math.floor((ofDay % 3600) / 60);
    const sec = ofDay % 60;
    // 12-hour is the wearer's format, not the panel's: the cells hold the hour they read and
    // the line under them holds the minutes (and the seconds, when they asked for those).
    const hour = format.startsWith('clock12') ? (hour24 % 12 === 0 ? 12 : hour24 % 12) : hour24;
    const withSeconds = format.endsWith('s');
    const sub = withSeconds ? `:${pad(m)}:${pad(sec)}` : `:${pad(m)}`;
    return { unit: 'hours', number: hour, sub, whole: `${hour}${sub}` };
  }
  if (digitMinutes(s) < MINUTES_UNIT_MAX) {
    return { unit: 'minutes', number: digitMinutes(s), sub: secondsText(s), whole: fmtClock(s) };
  }
  const h = Math.floor(s / 3600);
  const rest = s % 3600;
  const mm = Math.floor(rest / 60);
  const ss = rest % 60;
  return { unit: 'hours', number: h, sub: `:${pad(mm)}:${pad(ss)}`, whole: `${h}:${pad(mm)}:${pad(ss)}` };
}

/** The number of whole minutes a figure has on its clock. */
export function digitMinutes(totalSec: number): number {
  return Math.floor(Math.max(0, Math.round(totalSec)) / 60);
}

/** The seconds under the cells: ":42", so the pair reads as one clock. */
export function secondsText(totalSec: number): string {
  return `:${pad(Math.round(totalSec) % 60)}`;
}

const pad = (n: number): string => String(Math.max(0, n)).padStart(2, '0');

export function fmtClock(totalSec: number): string {
  const s = Math.max(0, Math.round(totalSec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = pad(s % 60);
  return h > 0 ? `${h}:${pad(m)}:${ss}` : `${pad(m)}:${ss}`;
}

/** 24 cells of ━ and ─ for the time left, so the timer reads at a glance. */
export const RAIL_CELLS = 24;
export function progressRail(leftSec: number, durationSec: number): string {
  const frac = durationSec > 0 ? Math.min(1, Math.max(0, leftSec / durationSec)) : 0;
  const on = Math.round(RAIL_CELLS * frac);
  return glyphFor('railOn').repeat(on) + glyphFor('railOff').repeat(RAIL_CELLS - on);
}

/**
 * Does this figure draw its number as hero digits? Every variant does — the cells hold
 * minutes up to 99 and the hour past that — unless the caller asked for text because the
 * glasses would not take an image. Duration never decides: it decides how often the frame
 * is re-pushed, not whether there is a frame.
 */
export function usesImageDigits(w: Widget, opts: ViewState['opts'] = {}): boolean {
  return opts.digits !== 'text' && !!w.countdown;
}

/** Is the figure's clock advancing? A paused timer, a stopped stopwatch and their laps are not. */
export function figureRunning(w: Widget, now = Date.now(), clockOffsetMs = 0): boolean {
  const mode = figureMode(w);
  if (mode === 'clock') return true;
  if (mode === 'stopwatch') return !!w.countdown?.stopwatch?.since;
  return !w.countdown?.paused && remainingSec(w, now, clockOffsetMs) > 0.5;
}

/** Has a countdown run out? A clock and a stopwatch never do. */
export function figureExpired(w: Widget, now = Date.now(), clockOffsetMs = 0): boolean {
  return figureMode(w) === 'countdown' && !w.countdown?.paused && remainingSec(w, now, clockOffsetMs) <= 0.5;
}

/**
 * Is the figure drawing from a confirmed instant? A figure whose source is mid-refresh or
 * has gone stale is not: it holds the second it last knew rather than ticking on as if
 * that second were live. A clock is always live — its source is the device.
 */
export function figureLive(w: Widget, now = Date.now()): boolean {
  return confirmedNow(w, now) === now;
}

/** The lap the wearer is looking at: the newest until they step back through the list. */
export function lapIndex(w: Widget): number {
  const laps = w.countdown?.stopwatch?.laps ?? [];
  if (!laps.length) return 0;
  return Math.min(laps.length - 1, Math.max(0, w.page ?? laps.length - 1));
}

/** The lap line: which lap, and the split it took — `lap 2 · 0:47`. */
function lapLine(w: Widget): string {
  const laps = w.countdown?.stopwatch?.laps ?? [];
  if (!laps.length) return '';
  const at = lapIndex(w);
  const split = laps[at]! - (at > 0 ? laps[at - 1]! : 0);
  return `lap ${at + 1} · ${fmtClock(split / 1000)}`;
}

/** The lines under the hero digits: the ticking part first, then what the mode adds. */
function beneath(w: Widget, reading: FigureReading): string[] {
  const lines = [reading.sub];
  switch (figureMode(w)) {
    case 'countdown':
      // A day has no progress to show, so only a countdown gets the rail.
      lines.push(progressRail(reading.seconds, w.countdown?.durationSec ?? 0));
      break;
    case 'stopwatch': {
      const lap = lapLine(w);
      if (lap) lines.push(lap);
      break;
    }
    default:
      break;
  }
  return lines;
}

/** What a figure says before its data has arrived: its own structure, never a spinner. */
function startState(w: Widget): string[] {
  switch (figureMode(w)) {
    case 'clock': return ['--:--'];
    case 'stopwatch': return [fmtClock(0)];
    default: {
      const duration = w.countdown?.durationSec ?? 0;
      return [duration ? fmtClock(duration) : '--:--', progressRail(0, duration)];
    }
  }
}

/** The whole figure as text, held on the region's last lines: what the image would have said. */
function textFigure(region: Region, lines: string[], color: number): TextBox {
  const rows = textRowsIn(region);
  const width = innerWidth(region);
  // Bottom-aligned with one row to spare, which is where the text timer has always sat.
  const blank = Math.max(0, rows - lines.length - 1);
  return {
    xPosition: region.x, yPosition: region.y, width: region.width, height: region.height,
    containerID: region.containerID, containerName: region.containerName,
    content: '\n'.repeat(blank) + lines.map((line) => centre(line, width)).join('\n'),
    textColor: color, isEventCapture: 1, paddingLength: PAD,
  };
}

/** Brightness for one step of the time's-up pulse: 4 ↔ 1, never 0, so the digits stay readable. */
export function pulseBrightness(step: number): number {
  return step % 2 ? TIMES_UP_PULSE.off : TIMES_UP_PULSE.on;
}

/**
 * Something happening to the whole figure right now, which outranks any count: a paused
 * clock would otherwise describe the wrong moment. A clock has nothing to pause, so its
 * slot stays empty and the band says nothing about a press.
 */
function sessionState(w: Widget, now: number, clockOffsetMs: number): string {
  switch (figureMode(w)) {
    case 'clock': return '';
    case 'stopwatch':
      if (w.countdown?.stopwatch?.since) return '';
      return stopwatchSec(w, now + clockOffsetMs) > 0 ? 'paused' : '';
    default:
      if (w.countdown?.paused) return 'paused';
      return figureExpired(w, now, clockOffsetMs) ? "time's up" : '';
  }
}

/** Old data is drawn at secondary brightness, so it reads as readable and as old. */
function ink(w: Widget, color: number): number {
  return w.dataState?.state === 'stale' ? BRIGHTNESS.secondary : color;
}

export const watchComponent: Component = {
  /** `paused` or `time's up` outrank every count: an idle clock's time is the body. */
  session({ widget: w, now, clockOffsetMs }) {
    return sessionState(w, now, clockOffsetMs);
  },
  /** Nothing: a figure's own number is the body, so the slot stays empty when idle. */
  state() {
    return '';
  },
  /** A stopwatch's laps continue past the one on glass; a clock's day does not. */
  overflow({ widget: w }) {
    const laps = w.countdown?.stopwatch?.laps ?? [];
    if (figureMode(w) !== 'stopwatch' || laps.length < 2) return [false, false];
    const at = lapIndex(w);
    return [at > 0, at < laps.length - 1];
  },
  draw(region, { widget: w, now, clockOffsetMs, opts }) {
    const width = innerWidth(region);
    if ((w.dataState?.state ?? 'ready') === 'loading') {
      return { text: textFigure(region, startState(w), ink(w, BRIGHTNESS.focal)) };
    }
    const reading = figureReading(w, now, clockOffsetMs);
    const lines = beneath(w, reading);
    if (usesImageDigits(w, opts) && region.width >= DIGITS_FRAME.width && region.height >= DIGITS_BLOCK_H) {
      // The hero number is an image the glass paints slowly, so the lines under it carry
      // everything that moves faster than the cells do.
      const under: TextBox = {
        xPosition: region.x, yPosition: region.y + DIGITS_TOP + DIGITS_FRAME.height + DIGITS_GAP,
        width: region.width, height: 2 * LINE_HEIGHT,
        containerID: region.containerID, containerName: region.containerName,
        content: lines.map((line) => centre(line, width)).join('\n'),
        textColor: ink(w, BRIGHTNESS.content), isEventCapture: 1, paddingLength: PAD,
      };
      return {
        image: {
          xPosition: region.x + Math.round((region.width - DIGITS_FRAME.width) / 2),
          yPosition: region.y + DIGITS_TOP,
          width: DIGITS_FRAME.width, height: DIGITS_FRAME.height,
          containerID: IDS.digits, containerName: 'digits',
          data: minuteFrame(reading.number),
        },
        text: under,
      };
    }
    return { text: textFigure(region, [reading.whole, ...lines.slice(1)], ink(w, BRIGHTNESS.focal)) };
  },
};
