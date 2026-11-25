import { describe, expect, it } from 'vitest';
import { OsEventTypeList, type EvenAppBridge, type EvenHubEvent } from '@evenrealities/even_hub_sdk';
import { EvenDisplay, type LensInput } from '../src/display.js';

function route(...events: EvenHubEvent[]): LensInput[] {
  let handler: (e: EvenHubEvent) => void = () => {};
  const bridge = { onEvenHubEvent: (cb: (e: EvenHubEvent) => void) => { handler = cb; return () => {}; } } as unknown as EvenAppBridge;
  const got: LensInput[] = [];
  new EvenDisplay(bridge).onInput((i) => got.push(i));
  for (const e of events) handler(e);
  return got;
}

describe('EvenDisplay.route', () => {
  it('treats a sysEvent with no eventType as a press', () => {
    expect(route({ sysEvent: { eventSource: 1 } }, { sysEvent: {} })).toEqual([
      { kind: 'gesture', gesture: 'press' },
      { kind: 'gesture', gesture: 'press' },
    ]);
  });
  it('ignores a sysEvent with no eventType but another payload', () => {
    expect(route({ sysEvent: { imuData: { x: 1, y: 0, z: 0 } } }, { sysEvent: { systemExitReasonCode: 2 } })).toEqual([]);
  });
  it('treats list and text events with no eventType as a press', () => {
    expect(route({ listEvent: { currentSelectItemIndex: 2 } }, { textEvent: { containerID: 2 } })).toEqual([
      { kind: 'gesture', gesture: 'press', selected: 2 },
      { kind: 'gesture', gesture: 'press' },
    ]);
  });
  it('maps typed sysEvents to gestures', () => {
    const t = OsEventTypeList;
    expect(route(
      { sysEvent: { eventType: t.DOUBLE_CLICK_EVENT, eventSource: 1 } },
      { sysEvent: { eventType: t.SCROLL_TOP_EVENT } },
      { sysEvent: { eventType: t.SCROLL_BOTTOM_EVENT } },
      { sysEvent: { eventType: t.LONG_PRESS_EVENT, eventSource: 1 } },
      { sysEvent: { eventType: t.LONG_PRESS_RELEASE_EVENT, eventSource: 1 } },
      { sysEvent: { eventType: t.FOREGROUND_ENTER_EVENT } },
      { sysEvent: { eventType: t.FOREGROUND_EXIT_EVENT } },
    )).toEqual([
      { kind: 'gesture', gesture: 'doublePress' },
      { kind: 'gesture', gesture: 'swipeUp' },
      { kind: 'gesture', gesture: 'swipeDown' },
      { kind: 'listenStart' },
      { kind: 'listenEnd' },
      { kind: 'foreground' },
    ]);
  });
  it('tracks list selection on scroll without emitting a swipe', () => {
    expect(route({ listEvent: { eventType: OsEventTypeList.SCROLL_BOTTOM_EVENT, currentSelectItemIndex: 1 } })).toEqual([
      { kind: 'select', selected: 1 },
    ]);
  });
  it('routes menu clicks', () => {
    expect(route({ menuItemClickEvent: { itemID: 7 } } as EvenHubEvent)).toEqual([{ kind: 'menu', itemId: 7 }]);
  });
});
