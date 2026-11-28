import {
  AudioInputSource, CreateStartUpPageContainer, ImageContainerProperty, ImageRawDataUpdate, ImageRawDataUpdateResult,
  ListContainerProperty, ListItemContainerProperty, MenuContainerProperty, MenuItemProperty, OsEventTypeList,
  RebuildPageContainer, StartUpPageCreateResult, TextContainerProperty, TextContainerUpgrade, waitForEvenAppBridge,
  type EvenAppBridge, type EvenHubEvent,
} from '@evenrealities/even_hub_sdk';
import { drawLensPage, IDS, type LensPage } from '@lod/widget-spec';
import type { Gesture } from '@lod/widget-spec';

/** Normalized input from the glasses (or the browser preview). */
export type LensInput =
  | { kind: 'gesture'; gesture: Gesture; selected?: number }
  | { kind: 'select'; selected: number }
  | { kind: 'menu'; itemId: number }
  | { kind: 'listenStart' }
  | { kind: 'listenEnd' }
  | { kind: 'foreground' };

export interface Display {
  /**
   * Full page: first call creates the startup page, later calls rebuild (flickers).
   * Resolves false when the page carried an image the glasses did not paint, which
   * is how the lens learns to draw its timer as text instead.
   */
  show(page: LensPage): Promise<boolean>;
  /** Flicker-free text update for one container. */
  setText(containerId: number, content: string, textColor?: number): Promise<void>;
  /**
   * Replace one image container's pixels. Resolves false if it did not land
   * within `budgetMs` (the glass needs about 800 ms per image), so a caller can
   * fall back instead of waiting.
   */
  setImage(containerId: number, data: Uint8Array, budgetMs?: number): Promise<boolean>;
  onInput(cb: (i: LensInput) => void): void;
  /** Start or stop the mic; PCM frames (16 kHz s16le mono) go to onAudio. */
  mic(on: boolean): Promise<void>;
  onAudio(cb: (pcm: Uint8Array) => void): void;
  /** Typed fallback when there is no mic (browser preview). */
  readonly typedAsk?: () => string | null;
}

const NAMES: Record<number, string> = {
  [IDS.title]: 'title', [IDS.body]: 'body', [IDS.hint]: 'hint', [IDS.digits]: 'digits',
};

/** How long the glass gets to swallow one image before the lens stops waiting for it. */
export const IMAGE_BUDGET_MS = 1600;

/** `work`, or `fallback` once `ms` has passed: an image update must never block the ticker. */
function withBudget<T>(work: Promise<T>, fallback: T, ms: number): Promise<T> {
  if (!ms) return work;
  return new Promise<T>((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    work.then(
      (v) => { clearTimeout(timer); resolve(v); },
      () => { clearTimeout(timer); resolve(fallback); },
    );
  });
}

/**
 * The bytes one image container should be given: the frame, cropped to the width the
 * container declares.
 *
 * A gray8 frame is one byte per pixel, row-major, so its own length over the container's
 * height says how wide it is; the renderer builds a figure at the frame's full width
 * whichever rectangle the container ended up with. While the panel is open the body's
 * containers stop where the panel starts (widget-types.md §3), so the digits' container can
 * be narrower than the frame drawn for it — and a buffer wider than its container is a
 * defect whether the firmware clips it or refuses it, which is not an answer the lens should
 * have to know. The leading columns are the ones kept: a container only ever gives up its
 * right edge, so every pixel stays where it was, and a frame that already fits is sent as it
 * is.
 */
export function frameFor(box: { width: number; height: number }, data: Uint8Array): Uint8Array {
  const frameWidth = box.height ? data.length / box.height : box.width;
  if (!Number.isInteger(frameWidth) || frameWidth <= box.width) return data;
  const out = new Uint8Array(box.width * box.height);
  for (let y = 0; y < box.height; y++) {
    out.set(data.subarray(y * frameWidth, y * frameWidth + box.width), y * box.width);
  }
  return out;
}

// ---------------- inside the Even app ----------------
/**
 * One page as the host takes it, every container carrying its place in the stacking order.
 *
 * The SDK's field is `z_order_index` — `zOrderIndex` on each container property, "controls the
 * front/back stacking of multiple containers" — and the panel shares a rectangle with the body
 * it stops, so which of the two is in front may not be left to the order the renderer happened
 * to emit its arrays in. The order here is the page's own: title, body and hint as drawn, then
 * the sidebar above all of them. The SDK refuses a page where only some containers carry one,
 * so every container gets one and no two share a number.
 */
function pagePayload(page: LensPage): CreateStartUpPageContainer {
  // The SDK takes its own model classes; the renderer's plain objects have the same fields.
  const textObject = page.textObject.map((t) => new TextContainerProperty(t));
  const listObject = (page.listObject ?? []).map(
    (l) => new ListContainerProperty({ ...l, itemContainer: new ListItemContainerProperty(l.itemContainer) }),
  );
  const imageObject = (page.imageObject ?? []).map((i) => new ImageContainerProperty({
    xPosition: i.xPosition, yPosition: i.yPosition, width: i.width, height: i.height,
    containerID: i.containerID, containerName: i.containerName,
  }));
  const panel = (box: { containerID?: number }): boolean => box.containerID === IDS.sidebar;
  const containers = [...textObject, ...listObject, ...imageObject];
  [...containers.filter((box) => !panel(box)), ...containers.filter(panel)]
    .forEach((box, z) => { box.zOrderIndex = z; });
  return new CreateStartUpPageContainer({
    containerTotalNum: page.containerTotalNum,
    textObject,
    ...(page.listObject ? { listObject } : {}),
    ...(page.imageObject ? { imageObject } : {}),
    ...(page.menuObject
      ? { menuObject: new MenuContainerProperty({ menuItems: page.menuObject.menuItems.map((m) => new MenuItemProperty(m)) }) }
      : {}),
  });
}

export class EvenDisplay implements Display {
  private created = false;
  private inputCbs: ((i: LensInput) => void)[] = [];
  private audioCbs: ((p: Uint8Array) => void)[] = [];
  /** Every image container of the page on glass: the width a later frame is cropped to. */
  private frames = new Map<number, { width: number; height: number }>();
  constructor(private bridge: EvenAppBridge) {
    bridge.onEvenHubEvent((e) => this.route(e));
  }

  static async connect(timeoutMs = 2000): Promise<EvenDisplay | null> {
    const w = window as unknown as { flutter_inappwebview?: unknown };
    if (!w.flutter_inappwebview) {
      // The host injects the handler as the page loads; give it a moment before falling back.
      await new Promise((r) => setTimeout(r, timeoutMs));
      if (!w.flutter_inappwebview) return null;
    }
    return new EvenDisplay(await waitForEvenAppBridge());
  }

  async show(page: LensPage): Promise<boolean> {
    this.frames = new Map((page.imageObject ?? []).map((i) => [i.containerID, { width: i.width, height: i.height }]));
    const payload = pagePayload(page);
    if (!this.created) {
      const r = await this.bridge.createStartUpPageContainer(payload);
      if (r !== StartUpPageCreateResult.success) console.warn('createStartUpPageContainer', r);
      this.created = true;
    } else {
      const ok = await this.bridge.rebuildPageContainer(new RebuildPageContainer(payload));
      if (!ok) console.warn('rebuildPageContainer failed');
    }
    // A container arrives empty and a rebuild clears it, so every page that has an
    // image paints it here, whether it is new or a repeat of the last one.
    const painted = await Promise.all(
      (page.imageObject ?? []).map((i) => this.setImage(i.containerID, i.data, IMAGE_BUDGET_MS)),
    );
    return painted.every(Boolean);
  }

  async setImage(containerID: number, data: Uint8Array, budgetMs = 0): Promise<boolean> {
    const box = this.frames.get(containerID);
    const image = box ? frameFor(box, data) : data;
    const push = this.bridge
      .updateImageRawData(new ImageRawDataUpdate({ containerID, containerName: NAMES[containerID] ?? '', imageData: image }))
      .then((r) => ImageRawDataUpdateResult.isSuccess(r), () => false);
    return withBudget(push, false, budgetMs);
  }

  async setText(containerID: number, content: string, textColor?: number) {
    await this.bridge.textContainerUpgrade(new TextContainerUpgrade({
      containerID, containerName: NAMES[containerID] ?? '', content,
      ...(textColor != null ? { textColor } : {}),
    }));
  }

  onInput(cb: (i: LensInput) => void) { this.inputCbs.push(cb); }
  onAudio(cb: (p: Uint8Array) => void) { this.audioCbs.push(cb); }

  async mic(on: boolean) {
    const ok = await this.bridge.audioControl(on, AudioInputSource.Glasses);
    if (!ok) console.warn('audioControl', on, 'returned false');
  }

  private emit(i: LensInput) { for (const cb of this.inputCbs) cb(i); }

  private route(e: EvenHubEvent) {
    if (e.audioEvent) {
      for (const cb of this.audioCbs) cb(e.audioEvent.audioPcm);
      return;
    }
    if (e.menuItemClickEvent?.itemID != null) {
      this.emit({ kind: 'menu', itemId: e.menuItemClickEvent.itemID });
      return;
    }
    const ev = e.listEvent ?? e.textEvent ?? e.sysEvent;
    // The bridge hands the raw payload over in `jsonData`, and on some hosts that is where
    // the row is: the event's own list model arrives without `currentSelectItemIndex` while
    // `{"jsonData":{"containerID":2,"currentSelectItemIndex":3}}` has it. A row the payload
    // names is the border's row, so it is read from either place.
    if (!ev) {
      const row = rawRow(e.jsonData);
      return row != null ? this.emit({ kind: 'select', selected: row }) : logUnknown(e);
    }
    // CLICK_EVENT is 0, and protobuf JSON drops zero values, so a missing eventType
    // is a press, unless a sysEvent carries some other payload. The simulator sends a
    // text-body press as `{ sysEvent: { eventSource: 1 } }`.
    const otherPayload = ev === e.sysEvent && (e.sysEvent.imuData != null || e.sysEvent.systemExitReasonCode != null);
    const type = ev.eventType ?? (otherPayload ? undefined : OsEventTypeList.CLICK_EVENT);
    const selected = e.listEvent?.currentSelectItemIndex ?? rawRow(e.jsonData);
    switch (type) {
      case OsEventTypeList.CLICK_EVENT:
        return this.emit({ kind: 'gesture', gesture: 'press', ...(selected != null ? { selected } : {}) });
      case OsEventTypeList.DOUBLE_CLICK_EVENT:
        return this.emit({ kind: 'gesture', gesture: 'doublePress' });
      case OsEventTypeList.SCROLL_TOP_EVENT:
        // In a list the firmware moves the selection itself; we only track the index.
        return e.listEvent
          ? selected != null && this.emit({ kind: 'select', selected })
          : this.emit({ kind: 'gesture', gesture: 'swipeUp' });
      case OsEventTypeList.SCROLL_BOTTOM_EVENT:
        return e.listEvent
          ? selected != null && this.emit({ kind: 'select', selected })
          : this.emit({ kind: 'gesture', gesture: 'swipeDown' });
      case OsEventTypeList.LONG_PRESS_EVENT:
        return this.emit({ kind: 'listenStart' });
      case OsEventTypeList.LONG_PRESS_RELEASE_EVENT:
        return this.emit({ kind: 'listenEnd' });
      case OsEventTypeList.FOREGROUND_ENTER_EVENT:
        return this.emit({ kind: 'foreground' });
      default:
        // A list event is the firmware saying which row its border is on. Whatever kind it
        // calls the move, the border moved, and the bands are the only thing that has to
        // know: dropping the event leaves the title counting the row from the last rebuild
        // while the wearer is four cards down. A press is handled above, so this is a move.
        if (e.listEvent && selected != null) return this.emit({ kind: 'select', selected });
        return logUnknown(e);
    }
  }
}

/** The row a raw payload names, however the host nested it. */
function rawRow(raw: Record<string, any> | undefined): number | undefined {
  const at = raw?.currentSelectItemIndex ?? raw?.listEvent?.currentSelectItemIndex ?? raw?.jsonData?.currentSelectItemIndex;
  return typeof at === 'number' ? at : undefined;
}

function logUnknown(e: EvenHubEvent) {
  if (import.meta.env.DEV) console.debug('unhandled lens event', JSON.stringify(e));
}

// ---------------- plain browser: a DOM stand-in for the lens ----------------
export class PreviewDisplay implements Display {
  private el = document.getElementById('preview')!;
  private page: LensPage | null = null;
  private selected = 0;
  private inputCbs: ((i: LensInput) => void)[] = [];
  private holding = false;

  constructor() {
    this.el.style.display = 'block';
    document.getElementById('keys')!.style.display = 'block';
    addEventListener('keydown', (k) => {
      if (k.repeat) return;
      const list = this.page?.listObject?.[0];
      if (k.key === 'Enter') this.emit({ kind: 'gesture', gesture: 'press', selected: this.selected });
      else if (k.key.toLowerCase() === 'd') this.emit({ kind: 'gesture', gesture: 'doublePress' });
      else if (k.key === 'ArrowUp' || k.key === 'ArrowDown') {
        if (list) {
          const n = list.itemContainer.itemCount;
          this.selected = Math.max(0, Math.min(n - 1, this.selected + (k.key === 'ArrowUp' ? -1 : 1)));
          this.draw();
          this.emit({ kind: 'select', selected: this.selected });
        } else this.emit({ kind: 'gesture', gesture: k.key === 'ArrowUp' ? 'swipeUp' : 'swipeDown' });
      } else if (k.key.toLowerCase() === 'm' && this.page?.menuObject) {
        const items = this.page.menuObject.menuItems;
        const pick = prompt(items.map((m, i) => `${i + 1}. ${m.itemName}`).join('\n'));
        const item = items[Number(pick) - 1];
        if (item) this.emit({ kind: 'menu', itemId: item.itemID });
      } else if (k.key === ' ') {
        k.preventDefault();
        this.holding = true;
        this.emit({ kind: 'listenStart' });
      }
    });
    addEventListener('keyup', (k) => {
      if (k.key === ' ' && this.holding) {
        this.holding = false;
        this.emit({ kind: 'listenEnd' });
      }
    });
  }

  readonly typedAsk = () => prompt('What would you say to the lens?');

  async show(page: LensPage): Promise<boolean> {
    this.page = structuredClone(page);
    this.selected = 0;
    this.draw();
    return true;
  }

  async setImage(containerID: number, data: Uint8Array, _budgetMs = 0): Promise<boolean> {
    const box = this.page?.imageObject?.find((i) => i.containerID === containerID);
    if (!box) return false;
    box.data = data;
    this.draw();
    return true;
  }
  async setText(id: number, content: string, textColor?: number) {
    const box = this.page?.textObject.find((t) => t.containerID === id);
    if (box) { box.content = content; if (textColor != null) box.textColor = textColor; }
    this.draw();
  }
  onInput(cb: (i: LensInput) => void) { this.inputCbs.push(cb); }
  onAudio() { /* no mic in the preview; Space asks for typed text instead */ }
  async mic() {}

  private emit(i: LensInput) { for (const cb of this.inputCbs) cb(i); }
  private draw() {
    if (!this.page) return;
    drawLensPage(this.page, this.el, 1, this.selected);
  }
}
