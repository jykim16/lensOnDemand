import { describe, expect, it, vi } from 'vitest';
import { GestureHold } from '../src/hold.js';

/**
 * The first swipe after a widget change used to be lost: the wearer made it while the new
 * page was still on its way, the lens sent it against the widget the backend had already
 * replaced, and the Durable Object discarded it as stale ("ignoring action for stale
 * widget id"), so the page did not move until they swiped again.
 */
describe('a gesture made while a widget change is on its way', () => {
  it('waits for the new page and then takes effect, once', () => {
    const hold = new GestureHold();
    const sent: string[] = [];
    const deliver = () => hold.deliver((g) => sent.push(g));

    hold.expect(); // the request is out, and the page after it is not on glass yet
    expect(hold.offer('swipeDown')).toBe(true);
    expect(sent).toEqual([]); // nothing is sent against the widget being replaced

    deliver(); // the rebuild landed
    expect(sent).toEqual(['swipeDown']);

    // A gesture made after the page is up goes straight out.
    expect(hold.offer('swipeDown')).toBe(false);
  });

  it('sends at once when no widget change is expected', () => {
    const hold = new GestureHold();
    expect(hold.offer('press')).toBe(false);
    const sent: string[] = [];
    hold.deliver((g) => sent.push(g));
    expect(sent).toEqual([]);
  });

  it('delivers several gestures in the order they were made', () => {
    const hold = new GestureHold();
    const sent: string[] = [];
    hold.expect();
    hold.offer('swipeDown');
    hold.offer('swipeDown');
    hold.offer('press');
    hold.deliver((g) => sent.push(g));
    expect(sent).toEqual(['swipeDown', 'swipeDown', 'press']);
  });

  it('drops what waited when the lens goes offline, so it cannot land minutes late', () => {
    const hold = new GestureHold();
    const sent: string[] = [];
    hold.expect();
    hold.offer('swipeDown');
    hold.clear();
    hold.deliver((g) => sent.push(g));
    expect(sent).toEqual([]);
    expect(hold.offer('swipeDown')).toBe(false);
  });

  it('keeps holding across a turn that never answered, until the next page or the socket drops', () => {
    const hold = new GestureHold();
    const sent: string[] = [];
    hold.expect();
    hold.offer('swipeUp');
    hold.expect(); // a second change announced before the first landed
    expect(hold.offer('swipeDown')).toBe(true);
    hold.deliver((g) => sent.push(g));
    expect(sent).toEqual(['swipeUp', 'swipeDown']);
  });
});

describe('the lens wiring', () => {
  it('routes a delivered gesture back through the same input path', () => {
    // main.ts delivers by re-entering onInput, so the replay is routed against the widget
    // on glass now (its own deps, bindings and selection) rather than the stale one.
    const hold = new GestureHold();
    const onInput = vi.fn();
    hold.expect();
    hold.offer('swipeDown');
    hold.deliver((gesture) => onInput({ kind: 'gesture', gesture }));
    expect(onInput).toHaveBeenCalledWith({ kind: 'gesture', gesture: 'swipeDown' });
  });
});
