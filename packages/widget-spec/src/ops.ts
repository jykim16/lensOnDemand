import { measureTextWrap } from '@evenrealities/pretext';
import type { Action, Widget } from './schema.js';
import { BANDS, remainingSec } from './render.js';

/**
 * Built-in ops, applied the same way on the lens (at once, optimistically) and
 * on the backend (authoritative). plugin.call and item.open are not handled
 * here: the backend runs those.
 */

export type OpResult = { widget: Widget | null; closed?: boolean };
const clone = <T>(v: T): T => structuredClone(v);

export function applyOp(w0: Widget, action: Action, now = Date.now()): OpResult {
  const w = clone(w0);
  switch (action.op) {
    case 'timer.pause':
    case 'timer.resume': {
      if (!w.countdown) return { widget: w };
      if (w.countdown.paused) {
        w.countdown.endsAt = new Date(now + w.countdown.paused.remainingSec * 1000).toISOString();
        delete w.countdown.paused;
      } else if (action.op === 'timer.pause') {
        w.countdown.paused = { remainingSec: Math.round(remainingSec(w, now)) };
      }
      return { widget: w };
    }
    case 'timer.add': {
      if (!w.countdown) return { widget: w };
      if (w.countdown.paused) w.countdown.paused.remainingSec = Math.max(0, w.countdown.paused.remainingSec + action.seconds);
      else {
        const base = Math.max(now, Date.parse(w.countdown.endsAt));
        w.countdown.endsAt = new Date(base + action.seconds * 1000).toISOString();
      }
      w.countdown.durationSec = Math.max(1, w.countdown.durationSec + action.seconds);
      return { widget: w };
    }
    case 'timer.cancel':
      return { widget: null, closed: true };
    case 'item.toggle': {
      const it = w.items?.[w.selected ?? 0];
      if (it) it.done = !it.done;
      return { widget: w };
    }
    case 'counter.add': {
      const c = w.counters?.find((x) => x.id === action.counterId);
      if (c) {
        c.value += action.delta;
        w.undo = [...(w.undo ?? []), { counterId: c.id, delta: action.delta }].slice(-50);
      }
      return { widget: w };
    }
    case 'counter.undo': {
      const last = w.undo?.pop();
      const c = last && w.counters?.find((x) => x.id === last.counterId);
      if (c && last) c.value -= last.delta;
      return { widget: w };
    }
    case 'page.next':
    case 'page.prev': {
      const total = w.pages?.length ?? 1;
      const p = (w.page ?? 0) + (action.op === 'page.next' ? 1 : -1);
      w.page = Math.min(total - 1, Math.max(0, p));
      return { widget: w };
    }
    default:
      return { widget: w };
  }
}

/** Split long text into pages that fit the body band. */
export function paginate(text: string, maxPages = 10): string[] {
  const width = 568;
  const maxLines = Math.floor(BANDS.body.height / 27);
  const words = text.split(/(\s+)/);
  const pages: string[] = [];
  let cur = '';
  for (const word of words) {
    const next = cur + word;
    if (cur && measureTextWrap(next.trim(), width).lineCount > maxLines) {
      pages.push(cur.trim());
      cur = word.trimStart();
      if (pages.length >= maxPages) break;
    } else cur = next;
  }
  if (cur.trim() && pages.length < maxPages) pages.push(cur.trim());
  return pages.length ? pages.map((p) => p.slice(0, 600)) : [''];
}
