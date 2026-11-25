import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { remainingSec, type Widget } from '@lod/widget-spec';
import { HttpError, LivePoll, type LiveFrame } from '../src/live.js';

const countdown: Widget = {
  id: 'pasta',
  type: 'countdown',
  title: 'Pasta timer',
  countdown: { endsAt: '2026-11-25T13:02:00.000Z', durationSec: 720 },
  bindings: {},
};

const gmail: Widget = {
  id: 'gmail',
  type: 'list',
  title: 'From Priya',
  items: [
    { id: 'm1', label: 'Invoice for October', ref: '18f0' },
    { id: 'm2', label: 'Re: launch plan', ref: '18f1' },
  ],
  bindings: {},
};

const frame = (widget: Widget | null, serverNow = Date.now()): LiveFrame => ({ widget, serverNow });

function pollOf(fetchFrame: () => Promise<LiveFrame>, intervalMs?: number) {
  const states: string[] = [];
  const poll = new LivePoll({ fetchFrame, intervalMs, onChange: (s) => states.push(s.status) });
  return { poll, states };
}

/** Let the fetch's own promise settle without moving the timer. */
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('Live poll', () => {
  it('polls at once, then once a second, and stops when the view goes away', async () => {
    const fetchFrame = vi.fn(async () => frame(countdown));
    const { poll, states } = pollOf(fetchFrame);

    poll.start();
    expect(fetchFrame).toHaveBeenCalledTimes(1);
    await settle();
    expect(states).toEqual(['live']);

    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchFrame).toHaveBeenCalledTimes(2);

    poll.stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchFrame).toHaveBeenCalledTimes(2);
    expect(poll.running).toBe(false);
  });

  it('skips a tick while the previous request is still in flight', async () => {
    let answer: (f: LiveFrame) => void = () => {};
    const fetchFrame = vi.fn(() => new Promise<LiveFrame>((resolve) => (answer = resolve)));
    const { poll } = pollOf(fetchFrame);

    poll.start();
    await vi.advanceTimersByTimeAsync(3000);
    expect(fetchFrame).toHaveBeenCalledTimes(1);

    answer(frame(gmail));
    await settle();
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchFrame).toHaveBeenCalledTimes(2);
    poll.stop();
  });

  it('polls again straight away when the view comes back', async () => {
    const fetchFrame = vi.fn(async () => frame(gmail));
    const { poll } = pollOf(fetchFrame);

    poll.start();
    await settle();
    poll.stop();
    poll.start();
    expect(fetchFrame).toHaveBeenCalledTimes(2);
    poll.stop();
  });

  it('reports an empty glasses screen when nothing has been sent', async () => {
    const { poll } = pollOf(async () => frame(null));
    poll.start();
    await settle();
    expect(poll.state.status).toBe('empty');
    expect(poll.state.widget).toBeNull();
    poll.stop();
  });
});

describe('Live poll failures', () => {
  it('keeps the last frame on a 503 and recovers on its own', async () => {
    let down = false;
    const fetchFrame = async () => {
      if (down) throw new HttpError(503, 'the glasses are unreachable');
      return frame(gmail);
    };
    const { poll, states } = pollOf(fetchFrame);

    poll.start();
    await settle();
    expect(poll.state.status).toBe('live');

    down = true;
    await vi.advanceTimersByTimeAsync(1000);
    expect(poll.state.status).toBe('reconnecting');
    expect(poll.state.widget).toEqual(gmail);
    expect(poll.running).toBe(true);

    down = false;
    await vi.advanceTimersByTimeAsync(1000);
    expect(poll.state.status).toBe('live');
    expect(states).toEqual(['live', 'reconnecting', 'live']);
    poll.stop();
  });

  it('treats a 401 as a stale session and stops instead of reconnecting forever', async () => {
    const fetchFrame = vi.fn(async () => {
      throw new HttpError(401, 'initData expired');
    });
    const { poll, states } = pollOf(fetchFrame);

    poll.start();
    await settle();
    expect(poll.state.status).toBe('stale');
    expect(poll.running).toBe(false);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchFrame).toHaveBeenCalledTimes(1);
    expect(states).toEqual(['stale']);
  });
});

describe('the server clock', () => {
  it('takes the offset from serverNow and counts down the seconds the lens would show', async () => {
    // The Worker's clock runs 30 s ahead of this browser's, and keeps running.
    const endsAt = new Date(Date.now() + 30_000 + 90_000).toISOString();
    const widget: Widget = { ...countdown, countdown: { endsAt, durationSec: 720 } };
    const { poll } = pollOf(async () => frame(widget, Date.now() + 30_000));

    poll.start();
    await settle();
    expect(poll.state.offsetMs).toBe(30_000);

    const shown = () => remainingSec(poll.state.widget!, Date.now(), poll.state.offsetMs);
    expect(Math.round(shown())).toBe(90);

    // Local time moves, the answer does not: the mirror still shows 89, 88, ...
    await vi.advanceTimersByTimeAsync(1000);
    expect(Math.round(shown())).toBe(89);
    await vi.advanceTimersByTimeAsync(1000);
    expect(Math.round(shown())).toBe(88);

    poll.stop();
  });
});
