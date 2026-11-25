import type { Widget } from '@lod/widget-spec';

/**
 * The Live view's poll loop. `/studio/api/current` is the Worker's answer to
 * "what is on the glasses right now", and the glasses' clock is the Worker's:
 * every answer carries `serverNow`, so the offset taken at each poll lets the
 * studio tick a countdown off the local clock and still show the same seconds
 * the lens shows.
 *
 * No DOM here: the loop takes its fetch and a state callback, so a test can
 * drive it with timers it controls.
 */

export type LiveFrame = { widget: Widget | null; serverNow: number };

/** A failed poll, carrying the HTTP status the Worker answered with, and its `reason`
 * when the Worker sent one (the 403s that mean different things share a status). */
export class HttpError extends Error {
  constructor(readonly status: number, message: string, readonly reason?: string) {
    super(message);
    this.name = 'HttpError';
  }
}

export type LiveState = {
  /** loading: no answer yet. live: a widget is on screen. empty: the glasses have nothing. */
  status: 'loading' | 'live' | 'empty' | 'reconnecting' | 'stale';
  widget: Widget | null;
  /** serverNow - localNow, from the last answer that arrived. */
  offsetMs: number;
};

export type LivePollOptions = {
  fetchFrame: () => Promise<LiveFrame>;
  onChange: (state: LiveState) => void;
  /** Time between polls while the view is open. */
  intervalMs?: number;
};

export class LivePoll {
  readonly #fetchFrame: () => Promise<LiveFrame>;
  readonly #onChange: (state: LiveState) => void;
  readonly #intervalMs: number;
  #timer: ReturnType<typeof setInterval> | undefined;
  #inFlight = false;
  #generation = 0;
  #state: LiveState = { status: 'loading', widget: null, offsetMs: 0 };

  constructor(opts: LivePollOptions) {
    this.#fetchFrame = opts.fetchFrame;
    this.#onChange = opts.onChange;
    this.#intervalMs = opts.intervalMs ?? 1000;
  }

  get state(): LiveState {
    return this.#state;
  }

  get running(): boolean {
    return this.#timer !== undefined;
  }

  /** Poll at once, then every interval. The last frame stays in hand across a stop. */
  start() {
    if (this.#timer !== undefined) return;
    void this.#poll();
    this.#timer = setInterval(() => void this.#poll(), this.#intervalMs);
  }

  /** Stop polling: the view went away, or the session no longer works. */
  stop() {
    if (this.#timer === undefined) return;
    clearInterval(this.#timer);
    this.#timer = undefined;
    this.#generation++; // a fetch still in flight must not land after this
  }

  async #poll() {
    // One request at a time: a slow answer skips ticks instead of stacking them.
    if (this.#inFlight) return;
    this.#inFlight = true;
    const generation = this.#generation;
    try {
      const frame = await this.#fetchFrame();
      if (generation !== this.#generation) return;
      const offsetMs = frame.serverNow - Date.now();
      this.#emit({ status: frame.widget ? 'live' : 'empty', widget: frame.widget, offsetMs });
    } catch (e) {
      if (generation !== this.#generation) return;
      // A 401 means Telegram's initData went stale: reloading the Mini App is the
      // only fix, so stop rather than reconnecting against a session that can't work.
      if (e instanceof HttpError && e.status === 401) {
        this.#emit({ status: 'stale', widget: this.#state.widget, offsetMs: this.#state.offsetMs });
        this.stop();
        return;
      }
      // Anything else (503 from the Durable Object, a dropped network): keep the
      // last frame and keep trying quietly.
      this.#emit({ status: 'reconnecting', widget: this.#state.widget, offsetMs: this.#state.offsetMs });
    } finally {
      this.#inFlight = false;
    }
  }

  #emit(state: LiveState) {
    this.#state = state;
    this.#onChange(state);
  }
}
