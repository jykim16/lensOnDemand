import { getTextWidth, measureTextWrap, pxTruncate } from '@evenrealities/pretext';
import { BRIGHTNESS } from './lens-style.js';
import type { Widget } from './schema.js';

/**
 * Pure renderer: widget -> one lens page. It returns plain objects in the same
 * shape as the Even Hub SDK's container properties, so apps/lens can pass them
 * straight to createStartUpPageContainer / rebuildPageContainer, and the studio
 * can draw the same page for a preview. No SDK import here on purpose.
 */

export const CANVAS = { width: 576, height: 288 } as const;
export const BANDS = {
  title: { y: 0, height: 36 },
  body: { y: 36, height: 216 },
  hint: { y: 252, height: 36 },
} as const;
export const IDS = { title: 1, body: 2, hint: 3 } as const;
const NAMES = { title: 'title', body: 'body', hint: 'hint' } as const;
const PAD = 4;
const LINE_HEIGHT = 27;
const INNER_W = CANVAS.width - 2 * PAD;

export type TextBox = {
  xPosition: number; yPosition: number; width: number; height: number;
  containerID: number; containerName: string; content: string;
  textColor?: number; isEventCapture: 0 | 1; paddingLength?: number;
};
export type ListBox = {
  xPosition: number; yPosition: number; width: number; height: number;
  containerID: number; containerName: string; isEventCapture: 0 | 1;
  itemContainer: { itemCount: number; itemName: string[]; isItemSelectBorderEn?: number };
};
export type LensPage = {
  containerTotalNum: number;
  textObject: TextBox[];
  listObject?: ListBox[];
  menuObject?: { menuItems: { itemName: string; itemID: number }[] };
  /** menu itemID -> index in widget.menu, or 'close' */
  menuMap: Record<number, number | 'close'>;
};

/** Left pad with spaces so a line sits in the middle of the band. */
export function centre(line: string, width = INNER_W): string {
  const w = getTextWidth(line);
  const space = getTextWidth(' ') || 6;
  const pad = Math.max(0, Math.floor((width - w) / 2 / space));
  return ' '.repeat(pad) + line;
}

export function fmtClock(totalSec: number): string {
  const s = Math.max(0, Math.round(totalSec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${String(m).padStart(2, '0')}:${ss}`;
}

/** Seconds left, using the server clock offset (serverNow - localNow) taken at fetch. */
export function remainingSec(w: Widget, now = Date.now(), clockOffsetMs = 0): number {
  if (!w.countdown) return 0;
  if (w.countdown.paused) return w.countdown.paused.remainingSec;
  return Math.max(0, (Date.parse(w.countdown.endsAt) - (now + clockOffsetMs)) / 1000);
}

/** Cut text to what fits the body band; the reader pages the rest. */
export function fitBody(text: string): string {
  const maxLines = Math.floor(BANDS.body.height / LINE_HEIGHT);
  if (measureTextWrap(text, INNER_W).lineCount <= maxLines) return text;
  let lo = 0, hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (measureTextWrap(text.slice(0, mid) + '...', INNER_W).lineCount <= maxLines) lo = mid; else hi = mid - 1;
  }
  return text.slice(0, lo) + '...';
}

export function bodyText(w: Widget, now = Date.now(), clockOffsetMs = 0): string {
  switch (w.type) {
    case 'countdown': {
      const left = remainingSec(w, now, clockOffsetMs);
      const mid = Math.floor(BANDS.body.height / LINE_HEIGHT / 2) - 1;
      const status = w.countdown?.paused ? 'paused' : left <= 0 ? "time's up" : '';
      return '\n'.repeat(mid) + centre(fmtClock(left)) + (status ? '\n' + centre(status) : '');
    }
    case 'counter':
      return (w.counters ?? []).map((c) => `${pxTruncate(c.label, 380)}  ${c.value}`).join('\n');
    case 'reader': {
      const pages = w.pages ?? [w.body ?? ''];
      return fitBody(pages[w.page ?? 0] ?? '');
    }
    default:
      return fitBody(w.body ?? '');
  }
}

export function hintText(w: Widget): string {
  switch (w.type) {
    case 'countdown': return 'tap pause · up +1m · hold to ask';
    case 'checklist': return 'tap check · swipe move';
    case 'counter': {
      const [a, b] = w.counters ?? [];
      return `up: ${a?.label ?? '1'} · down: ${b?.label ?? '2'} · 2x undo`;
    }
    case 'list': return 'tap open';
    case 'reader': {
      const total = w.pages?.length ?? 1;
      return `${(w.page ?? 0) + 1}/${total} · swipe page`;
    }
    case 'text': return 'hold to ask';
  }
}

function listLabels(w: Widget): string[] {
  return (w.items ?? []).map((it) =>
    pxTruncate(w.type === 'checklist' ? `${it.done ? '[x]' : '[ ]'} ${it.label}` : it.label, INNER_W - 16),
  );
}

export function renderPage(w: Widget, now = Date.now(), clockOffsetMs = 0): LensPage {
  const usesList = w.type === 'checklist' || w.type === 'list';
  const title: TextBox = {
    xPosition: 0, yPosition: BANDS.title.y, width: CANVAS.width, height: BANDS.title.height,
    containerID: IDS.title, containerName: NAMES.title,
    content: pxTruncate(w.savedFrom ? `${w.title} (saved)` : w.title, INNER_W),
    textColor: BRIGHTNESS.content, isEventCapture: 0, paddingLength: PAD,
  };
  const hint: TextBox = {
    xPosition: 0, yPosition: BANDS.hint.y, width: CANVAS.width, height: BANDS.hint.height,
    containerID: IDS.hint, containerName: NAMES.hint, content: pxTruncate(hintText(w), INNER_W),
    textColor: BRIGHTNESS.chrome, isEventCapture: 0, paddingLength: PAD,
  };
  const page: LensPage = { containerTotalNum: 3, textObject: [title, hint], menuMap: {} };

  if (usesList) {
    const names = listLabels(w);
    page.listObject = [{
      xPosition: 0, yPosition: BANDS.body.y, width: CANVAS.width, height: BANDS.body.height,
      containerID: IDS.body, containerName: NAMES.body, isEventCapture: 1,
      itemContainer: { itemCount: names.length, itemName: names, isItemSelectBorderEn: 1 },
    }];
  } else {
    page.textObject.splice(1, 0, {
      xPosition: 0, yPosition: BANDS.body.y, width: CANVAS.width, height: BANDS.body.height,
      containerID: IDS.body, containerName: NAMES.body, content: bodyText(w, now, clockOffsetMs),
      textColor: w.type === 'countdown' ? BRIGHTNESS.focal : BRIGHTNESS.content, isEventCapture: 1, paddingLength: PAD,
    });
  }

  const items: { itemName: string; itemID: number }[] = [];
  (w.menu ?? []).forEach((m, i) => {
    items.push({ itemName: m.label, itemID: i + 1 });
    page.menuMap[i + 1] = i;
  });
  items.push({ itemName: 'Close', itemID: 99 });
  page.menuMap[99] = 'close';
  page.menuObject = { menuItems: items };
  return page;
}
