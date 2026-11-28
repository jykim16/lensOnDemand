import { describe, expect, it } from 'vitest';
import { OsEventTypeList, type EvenAppBridge, type EvenHubEvent } from '@evenrealities/even_hub_sdk';
import { IDS, renderPage, WidgetSchema, withDefaults } from '@lod/widget-spec';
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
  it('reads the row out of the raw payload when the list model has none', () => {
    const t = OsEventTypeList;
    expect(route({ listEvent: { eventType: t.SCROLL_TOP_EVENT }, jsonData: { currentSelectItemIndex: 3 } }))
      .toEqual([{ kind: 'select', selected: 3 }]);
    // The host's shape: the row is only in `jsonData`, and there is no list model at all.
    expect(route({ jsonData: { containerID: 2, containerName: 'body', currentSelectItemIndex: 3 } }))
      .toEqual([{ kind: 'select', selected: 3 }]);
    // A click is a click: the press wins over the row the payload also carries.
    expect(route({ listEvent: { eventType: t.CLICK_EVENT, currentSelectItemIndex: 2 }, jsonData: { currentSelectItemIndex: 3 } }))
      .toEqual([{ kind: 'gesture', gesture: 'press', selected: 2 }]);
    // A payload with no row still says nothing.
    expect(route({ jsonData: { containerID: 2 } })).toEqual([]);
  });

  it('tracks the border on any list event that names a row', () => {
    // The firmware moved its border and said which row; the kind of move is the firmware's
    // vocabulary to choose, and a row it names is a row the bands have to count.
    const t = OsEventTypeList;
    expect(route({ listEvent: { eventType: t.SCROLL_TOP_EVENT, currentSelectItemIndex: 3 } }))
      .toEqual([{ kind: 'select', selected: 3 }]);
    expect(route({ listEvent: { eventType: t.SCROLL_BOTTOM_EVENT, currentSelectItemIndex: 1 } }))
      .toEqual([{ kind: 'select', selected: 1 }]);
    expect(route({ listEvent: { eventType: 99 as unknown as OsEventTypeList, currentSelectItemIndex: 4 } }))
      .toEqual([{ kind: 'select', selected: 4 }]);
    // A row-naming event with no index still says nothing about the border.
    expect(route({ listEvent: { eventType: 99 as unknown as OsEventTypeList } })).toEqual([]);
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

/** A bridge that records what it was asked to draw, with a knob for the image path. */
function imageBridge(result: 'success' | 'failed' | 'never') {
  const texts: { containerID: number; content: string }[] = [];
  const images: number[] = [];
  let pages = 0;
  const bridge = {
    onEvenHubEvent: () => () => {},
    createStartUpPageContainer: async () => { pages++; return 0; },
    rebuildPageContainer: async () => { pages++; return true; },
    textContainerUpgrade: async (u: { containerID: number; content: string }) => { texts.push(u); },
    updateImageRawData: (u: { containerID: number }) => {
      images.push(u.containerID);
      if (result === 'never') return new Promise(() => {});
      return Promise.resolve(result);
    },
  } as unknown as EvenAppBridge;
  return { display: new EvenDisplay(bridge), texts, images, pages: () => pages };
}

describe('EvenDisplay images', () => {
  const page = renderPage(withDefaults(WidgetSchema.parse({
    id: 't', type: 'countdown', title: 'pasta', bindings: {},
    countdown: { endsAt: new Date(Date.now() + 6 * 60_000).toISOString(), durationSec: 720 },
  })));

  it('paints the digits image after the page, and says so', async () => {
    const b = imageBridge('success');
    expect(page.imageObject).toHaveLength(1);
    await expect(b.display.show(page)).resolves.toBe(true);
    expect(b.images).toEqual([page.imageObject![0]!.containerID]);
  });

  it('reports a page whose image did not land, so the lens can fall back to text', async () => {
    await expect(imageBridge('failed').display.show(page)).resolves.toBe(false);
  });

  it('gives up on an image that never comes back inside its budget', async () => {
    const b = imageBridge('never');
    await expect(b.display.setImage(page.imageObject![0]!.containerID, page.imageObject![0]!.data, 60)).resolves.toBe(false);
  });

  it('has nothing to paint for a text-timer page', async () => {
    const b = imageBridge('failed');
    const text = renderPage(withDefaults(WidgetSchema.parse({
      id: 't', type: 'countdown', title: 'pasta', bindings: {},
      countdown: { endsAt: new Date(Date.now() + 6 * 60_000).toISOString(), durationSec: 720 },
    })), Date.now(), 0, { digits: 'text' });
    await expect(b.display.show(text)).resolves.toBe(true);
    expect(b.images).toEqual([]);
  });
});

/** A bridge that keeps the page it was handed, so the containers it carried can be read. */
function pageBridge() {
  const pages: { textObject?: { containerID?: number; zOrderIndex?: number }[]; listObject?: { containerID?: number; zOrderIndex?: number }[]; imageObject?: { containerID?: number; zOrderIndex?: number }[] }[] = [];
  const bridge = {
    onEvenHubEvent: () => () => {},
    createStartUpPageContainer: async (p: (typeof pages)[number]) => { pages.push(p); return 0; },
    rebuildPageContainer: async (p: (typeof pages)[number]) => { pages.push(p); return true; },
    updateImageRawData: () => Promise.resolve(true),
  } as unknown as EvenAppBridge;
  return { display: new EvenDisplay(bridge), pages };
}

describe('EvenDisplay stacking order', () => {
  const now = Date.parse('2026-11-27T18:04:00Z');
  const countdown = withDefaults(WidgetSchema.parse({
    id: 't', type: 'countdown', title: 'pasta', bindings: {},
    countdown: { endsAt: new Date(now + 1_471_000).toISOString(), durationSec: 1_500 },
    sidebar: { rows: [{ label: 'pause', action: { op: 'timer.pause' } }] },
  }));

  const zOf = (page: { textObject?: { containerID?: number; zOrderIndex?: number }[]; listObject?: { containerID?: number; zOrderIndex?: number }[]; imageObject?: { containerID?: number; zOrderIndex?: number }[] }) =>
    [...(page.textObject ?? []), ...(page.listObject ?? []), ...(page.imageObject ?? [])]
      .map((box) => ({ id: box.containerID, z: box.zOrderIndex }));

  it('puts the panel above title, body, hint and digits, and numbers every container once', async () => {
    const b = pageBridge();
    await b.display.show(renderPage(countdown, now, 0, { sidebar: true }));
    const sent = zOf(b.pages[0]!);
    const z = (id: number) => sent.find((box) => box.id === id)!.z!;
    expect(sent.map((box) => box.z).sort((x, y) => x! - y!)).toEqual(sent.map((_, i) => i));
    expect(z(IDS.title)).toBeLessThan(z(IDS.body));
    expect(z(IDS.body)).toBeLessThan(z(IDS.hint));
    expect(z(IDS.hint)).toBeLessThan(z(IDS.digits));
    expect(z(IDS.sidebar)).toBe(Math.max(...sent.map((box) => box.z!)));
  });

  it('numbers the same page the same way, panel open or closed', async () => {
    const open = pageBridge();
    const shut = pageBridge();
    await open.display.show(renderPage(countdown, now, 0, { sidebar: true }));
    await shut.display.show(renderPage(countdown, now, 0));
    expect(zOf(shut.pages[0]!).every((box) => box.z != null)).toBe(true);
    expect(zOf(open.pages[0]!).filter((box) => box.id !== IDS.sidebar))
      .toEqual(zOf(shut.pages[0]!));
  });
});
