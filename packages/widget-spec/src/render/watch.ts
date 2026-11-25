import { BRIGHTNESS, TIMES_UP_PULSE } from '../lens-style.js';
import type { Widget } from '../schema.js';
import { DIGITS_FRAME, minuteFrame } from '../digits.js';
import type { Component, TextBox, ViewState } from './regions.js';
import { IDS, LINE_HEIGHT, PAD, REGIONS, innerWidth, textRowsIn } from './regions.js';
import { centre, glyphFor } from './text.js';
import type { Region } from './regions.js';

/**
 * The watch component (widget-types.md §4, "watch"): one number, read at a glance.
 * Today it draws the countdown — hero minutes in an image container with the seconds
 * and the 24-cell rail beneath, or the whole clock as text when the image would not
 * fit, would not paint, or is out of range.
 *
 * Both layouts are computed from the region, so the same clock draws in a shorter
 * band as a text clock rather than spilling past its edge.
 */

/** The countdown's hero digits: an image container 96 px of ink tall, capped at 288 px wide by the SDK. */
export const IMAGE_MAX_SEC = 99 * 60 + 59;
/** How far below the region's top the digits start, and the gap to the seconds beneath them. */
const DIGITS_TOP = LINE_HEIGHT;
const DIGITS_GAP = 3;
/** What the digits block needs: the frame, the two lines under it, and the space above. */
const DIGITS_BLOCK_H = DIGITS_TOP + DIGITS_FRAME.height + DIGITS_GAP + 2 * LINE_HEIGHT;

/** The hero digits' rectangle on today's template: centred in the body, one line below the title. */
export const DIGITS_BOX = {
  xPosition: REGIONS.body.x + Math.round((REGIONS.body.width - DIGITS_FRAME.width) / 2),
  yPosition: REGIONS.body.y + DIGITS_TOP,
  width: DIGITS_FRAME.width,
  height: DIGITS_FRAME.height,
} as const;

/** Seconds left, using the server clock offset (serverNow - localNow) taken at fetch. */
export function remainingSec(w: Widget, now = Date.now(), clockOffsetMs = 0): number {
  if (!w.countdown) return 0;
  if (w.countdown.paused) return w.countdown.paused.remainingSec;
  return Math.max(0, (Date.parse(w.countdown.endsAt) - (now + clockOffsetMs)) / 1000);
}

export function fmtClock(totalSec: number): string {
  const s = Math.max(0, Math.round(totalSec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${String(m).padStart(2, '0')}:${ss}`;
}

/** 24 cells of ━ and ─ for the time left, so the timer reads at a glance. */
export const RAIL_CELLS = 24;
export function progressRail(leftSec: number, durationSec: number): string {
  const frac = durationSec > 0 ? Math.min(1, Math.max(0, leftSec / durationSec)) : 0;
  const on = Math.round(RAIL_CELLS * frac);
  return glyphFor('railOn').repeat(on) + glyphFor('railOff').repeat(RAIL_CELLS - on);
}

/**
 * Does this countdown draw its minutes as hero digits? Not when the caller asked
 * for text, and not for a timer too long to say in two digits. Time's up keeps
 * them: 00 in the 96 px frame with the seconds and the rail under it, instead of
 * shrinking the whole clock to one 27 px text line.
 */
export function usesImageDigits(w: Widget, opts: ViewState['opts'] = {}): boolean {
  if (w.type !== 'countdown' || opts.digits === 'text') return false;
  return (w.countdown?.durationSec ?? 0) <= IMAGE_MAX_SEC;
}

/** The image frame's word: the minutes left, two digits, as the frame's glyphs. */
export function digitMinutes(totalSec: number): number {
  return Math.floor(Math.max(0, Math.round(totalSec)) / 60);
}

/** The seconds under the hero digits: ":42", so the pair reads as one clock. */
export function secondsText(totalSec: number): string {
  return `:${String(Math.max(0, Math.round(totalSec)) % 60).padStart(2, '0')}`;
}

/** Brightness for one step of the time's-up pulse: 4 ↔ 1, never 0, so the digits stay readable. */
export function pulseBrightness(step: number): number {
  return step % 2 ? TIMES_UP_PULSE.off : TIMES_UP_PULSE.on;
}

/**
 * Something happening to the whole widget right now. It outranks any count, because a
 * paused timer's total or a finished page's number would describe the wrong moment.
 */
function sessionState(w: Widget, now: number, clockOffsetMs: number): string {
  if (w.type !== 'countdown' || !w.countdown) return '';
  if (w.countdown.paused) return 'paused';
  return remainingSec(w, now, clockOffsetMs) > 0.5 ? '' : "time's up";
}

/** Old data is drawn at secondary brightness, so it reads as readable and as old. */
function ink(w: Widget, color: number): number {
  return w.dataState?.state === 'stale' ? BRIGHTNESS.secondary : color;
}

/** The whole clock as text, held on the region's last lines: minutes over the rail. */
function textClock(region: Region, clock: string, rail: string, color: number): TextBox {
  const rows = textRowsIn(region);
  const width = innerWidth(region);
  return {
    xPosition: region.x, yPosition: region.y, width: region.width, height: region.height,
    containerID: region.containerID, containerName: region.containerName,
    content: '\n'.repeat(Math.max(0, rows - 3)) + centre(clock, width) + '\n' + centre(rail, width),
    textColor: color, isEventCapture: 1, paddingLength: PAD,
  };
}

export const watchComponent: Component = {
  /** `paused` or `time's up` outrank every count: an idle clock's time is the body. */
  session({ widget: w, now, clockOffsetMs }) {
    return sessionState(w, now, clockOffsetMs);
  },
  /** Nothing: a countdown's remaining time is the body, so the slot stays empty when idle. */
  state() {
    return '';
  },
  draw(region, { widget: w, now, clockOffsetMs, opts }) {
    const width = innerWidth(region);
    if ((w.dataState?.state ?? 'ready') === 'loading') {
      // Start-state data: the structure of the clock with what the definition knows —
      // its duration, or an empty clock — and a rail with nothing on it yet.
      const duration = w.countdown?.durationSec ?? 0;
      return { text: textClock(region, duration ? fmtClock(duration) : '--:--', progressRail(0, duration), ink(w, BRIGHTNESS.focal)) };
    }
    const left = remainingSec(w, now, clockOffsetMs);
    const rail = progressRail(left, w.countdown?.durationSec ?? 0);
    if (usesImageDigits(w, opts) && region.width >= DIGITS_FRAME.width && region.height >= DIGITS_BLOCK_H) {
      // With the minutes in the image, the band underneath carries only the seconds,
      // the rail keeping its 24 cells in the digits' column.
      const seconds: TextBox = {
        xPosition: region.x, yPosition: region.y + DIGITS_TOP + DIGITS_FRAME.height + DIGITS_GAP,
        width: region.width, height: 2 * LINE_HEIGHT,
        containerID: region.containerID, containerName: region.containerName,
        content: centre(secondsText(left), width) + '\n' + centre(rail, width),
        textColor: ink(w, BRIGHTNESS.content), isEventCapture: 1, paddingLength: PAD,
      };
      return {
        image: {
          xPosition: region.x + Math.round((region.width - DIGITS_FRAME.width) / 2),
          yPosition: region.y + DIGITS_TOP,
          width: DIGITS_FRAME.width, height: DIGITS_FRAME.height,
          containerID: IDS.digits, containerName: 'digits',
          data: minuteFrame(digitMinutes(left)),
        },
        text: seconds,
      };
    }
    return { text: textClock(region, fmtClock(left), rail, ink(w, BRIGHTNESS.focal)) };
  },
};
