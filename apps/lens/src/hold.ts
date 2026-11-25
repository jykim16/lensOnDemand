import type { Gesture } from '@lod/widget-spec';

/**
 * Gestures made while a widget change is on its way.
 *
 * The backend answers an action only for the widget it still holds, and drops one sent
 * for a widget it has already replaced. The lens learns a widget is coming from two
 * places - its own request before it is answered, and the "thinking" state frame the
 * Durable Object broadcasts while the agent runs - and the new page costs a rebuild after
 * that. A swipe landing anywhere in that gap was sent against the widget about to
 * disappear, so the backend discarded it and the wearer's first gesture was lost. Holding
 * those gestures for the length of the gap and delivering them once the new page is on
 * glass keeps the first gesture a wearer makes after asking for something.
 */
export class GestureHold {
  private open = false;
  private held: Gesture[] = [];

  /** A widget change is on its way: gestures wait for it. */
  expect() {
    this.open = true;
  }

  /** Take the gesture if a change is expected; false means deliver it now. */
  offer(gesture: Gesture): boolean {
    if (!this.open) return false;
    this.held.push(gesture);
    return true;
  }

  /** The new page is on glass: deliver what waited, in the order it was made. */
  deliver(send: (gesture: Gesture) => void) {
    this.open = false;
    const held = this.held;
    this.held = [];
    for (const gesture of held) send(gesture);
  }

  /** Nothing is coming (offline, a lost turn): drop what waited instead of replaying it much later. */
  clear() {
    this.open = false;
    this.held = [];
  }
}
