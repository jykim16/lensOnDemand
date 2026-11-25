import {
  AudioInputSource, CreateStartUpPageContainer, ListContainerProperty, ListItemContainerProperty,
  MenuContainerProperty, MenuItemProperty, OsEventTypeList, RebuildPageContainer, StartUpPageCreateResult,
  TextContainerProperty, TextContainerUpgrade, waitForEvenAppBridge,
  type EvenAppBridge, type EvenHubEvent,
} from '@evenrealities/even_hub_sdk';
import { IDS, type LensPage } from '@lod/widget-spec';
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
  /** Full page: first call creates the startup page, later calls rebuild (flickers). */
  show(page: LensPage): Promise<void>;
  /** Flicker-free text update for one container. */
  setText(containerId: number, content: string, textColor?: number): Promise<void>;
  onInput(cb: (i: LensInput) => void): void;
  /** Start or stop the mic; PCM frames (16 kHz s16le mono) go to onAudio. */
  mic(on: boolean): Promise<void>;
  onAudio(cb: (pcm: Uint8Array) => void): void;
  /** Typed fallback when there is no mic (browser preview). */
  readonly typedAsk?: () => string | null;
}

const NAMES: Record<number, string> = { [IDS.title]: 'title', [IDS.body]: 'body', [IDS.hint]: 'hint' };

// ---------------- inside the Even app ----------------
export class EvenDisplay implements Display {
  private created = false;
  private inputCbs: ((i: LensInput) => void)[] = [];
  private audioCbs: ((p: Uint8Array) => void)[] = [];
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

  async show(page: LensPage) {
    // The SDK takes its own model classes; the renderer's plain objects have the same fields.
    const payload = {
      containerTotalNum: page.containerTotalNum,
      textObject: page.textObject.map((t) => new TextContainerProperty(t)),
      ...(page.listObject
        ? { listObject: page.listObject.map((l) => new ListContainerProperty({ ...l, itemContainer: new ListItemContainerProperty(l.itemContainer) })) }
        : {}),
      ...(page.menuObject
        ? { menuObject: new MenuContainerProperty({ menuItems: page.menuObject.menuItems.map((m) => new MenuItemProperty(m)) }) }
        : {}),
    };
    if (!this.created) {
      const r = await this.bridge.createStartUpPageContainer(new CreateStartUpPageContainer(payload));
      if (r !== StartUpPageCreateResult.success) console.warn('createStartUpPageContainer', r);
      this.created = true;
    } else {
      const ok = await this.bridge.rebuildPageContainer(new RebuildPageContainer(payload));
      if (!ok) console.warn('rebuildPageContainer failed');
    }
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
    if (!ev) return logUnknown(e);
    // CLICK_EVENT is 0, and protobuf JSON drops zero values, so a missing eventType
    // is a press, unless a sysEvent carries some other payload. The simulator sends a
    // text-body press as `{ sysEvent: { eventSource: 1 } }`.
    const otherPayload = ev === e.sysEvent && (e.sysEvent.imuData != null || e.sysEvent.systemExitReasonCode != null);
    const type = ev.eventType ?? (otherPayload ? undefined : OsEventTypeList.CLICK_EVENT);
    const selected = e.listEvent?.currentSelectItemIndex;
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
        return logUnknown(e);
    }
  }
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

  async show(page: LensPage) {
    this.page = structuredClone(page);
    this.selected = 0;
    this.draw();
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
    const shade = (c?: number) => `rgba(60,255,60,${0.3 + 0.175 * (c ?? 4)})`;
    const html: string[] = [];
    for (const t of this.page.textObject) {
      html.push(`<div class="band" style="top:${t.yPosition}px;height:${t.height}px;color:${shade(t.textColor)}">${esc(t.content)}</div>`);
    }
    for (const l of this.page.listObject ?? []) {
      const rows = l.itemContainer.itemName.map((n, i) => `<div class="${i === this.selected ? 'sel' : ''}">${esc(n)}</div>`).join('');
      html.push(`<div class="band" style="top:${l.yPosition}px;height:${l.height}px">${rows}</div>`);
    }
    this.el.innerHTML = html.join('');
  }
}

const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);
