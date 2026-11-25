import { getTextWidth, measureTextWrap } from '@evenrealities/pretext';
import { withDefaults } from './defaults.js';
import { DIGITS_FRAME, minuteFrame } from './digits.js';
import {
  BRIGHTNESS, GLYPHS, HINT_ORDER, HINT_SEPARATOR, LIFECYCLE_LABELS, MAX_BODY_ROWS, MAX_HINT_PAIRS,
  TIMES_UP_PULSE, glyph, hintVerb, type GlyphName,
} from './lens-style.js';
import { COUNTER_LIST_MIN, type Action, type Gesture, type Item, type Sidebar, type Widget } from './schema.js';

/**
 * Pure renderer: widget -> one lens page. It returns plain objects in the same
 * shape as the Even Hub SDK's container properties, so apps/lens can pass them
 * straight to createStartUpPageContainer / rebuildPageContainer, and the studio
 * can draw the same page for a preview. No SDK import here on purpose.
 *
 * The rules it enforces are LENS-6 section 3: title left with a status slot on
 * the right, hints generated from the widget's bindings, whole rows only, and
 * measured ellipses (never "...").
 */

export const CANVAS = { width: 576, height: 288 } as const;
export const BANDS = {
  title: { y: 0, height: 36 },
  body: { y: 36, height: 216 },
  hint: { y: 252, height: 36 },
} as const;
export const IDS = { title: 1, body: 2, hint: 3, digits: 4, sidebar: 5 } as const;
const NAMES = { title: 'title', body: 'body', hint: 'hint', digits: 'digits', sidebar: 'sidebar' } as const;
const PAD = 4;
const LINE_HEIGHT = 27;
/** What the firmware gives one list row; list containers must be a whole multiple of it. */
export const LIST_ROW_PX = 40;

/**
 * The sidebar's fixed rectangle (glasses-interaction.md §2): 176 px on the right edge,
 * exactly the body band, four 40 px rows at the top of it. It never resizes, scrolls or
 * moves, so the same place holds the same kind of thing on every widget.
 */
export const SIDEBAR = {
  width: 176,
  x: CANVAS.width - 176,
  y: BANDS.body.y,
  /** The band it occupies; the rows are drawn at the top of it. */
  height: BANDS.body.height,
  rowPx: LIST_ROW_PX,
  /** Rows the panel holds: the widget's own actions, or three of them plus `more…`. */
  rows: 4,
} as const;
/** Width available to text inside the 4 px container padding. */
export const INNER_W = CANVAS.width - 2 * PAD;

export type TextBox = {
  xPosition: number; yPosition: number; width: number; height: number;
  containerID: number; containerName: string; content: string;
  textColor?: number; isEventCapture: 0 | 1; paddingLength?: number;
};
/**
 * A greyscale pixel block: the SDK's image container, plus the bytes to fill it.
 * `data` is one grey byte per pixel, row-major (the Gray8 form the host takes).
 */
export type ImageBox = {
  xPosition: number; yPosition: number; width: number; height: number;
  containerID: number; containerName: string;
  data: Uint8Array;
};
export type ListBox = {
  xPosition: number; yPosition: number; width: number; height: number;
  containerID: number; containerName: string; isEventCapture: 0 | 1;
  itemContainer: { itemCount: number; itemName: string[]; isItemSelectBorderEn?: number };
};
/** One menu row: the label the panel draws and the action a pick on it means. */
export type MenuRow = { label: string; action: Action };

/**
 * Save, Reset, Close: always present, always in this order, always last three.
 * Close is last so a reflex menu-press-then-click cannot close the widget, and
 * there are no headers, because the panel's menu is a flat list. The labels are
 * lens-style.ts's, so the menu and the hint band spell them the same way.
 */
export const LIFECYCLE_ROWS: readonly MenuRow[] = [
  { label: LIFECYCLE_LABELS[0], action: { op: 'widget.save' } },
  { label: LIFECYCLE_LABELS[1], action: { op: 'widget.reset' } },
  { label: LIFECYCLE_LABELS[2], action: { op: 'widget.close' } },
];

/** The menu as data: the widget's own rows in widget.menu order, then Save, Reset, Close. */
export function menuRows(w: Widget): MenuRow[] {
  return [...(w.menu ?? []).map((m) => ({ label: m.label, action: m.action })), ...LIFECYCLE_ROWS];
}

/** True for the three lifecycle ops, which act on the widget rather than on its content. */
export function isLifecycle(action: Action): boolean {
  return action.op === 'widget.save' || action.op === 'widget.reset' || action.op === 'widget.close';
}

/** One row of a widget's sidebar: a label and the action a click on it runs. */
export type SidebarRow = Sidebar['rows'][number];

/** The gesture that toggles the sidebar, in both directions. Fixed behaviour, not a field. */
export const SIDEBAR_GESTURE = 'doublePress' as const;

/** The row that sends the wearer to the menu, drawn last and only when an action does not fit. */
export const MORE_LABEL = 'more…';

/**
 * One sidebar row as the panel draws it. `action` is null only for `more…`, which is not
 * an Action: the app cannot open the firmware menu (§2), so it closes the panel and says
 * where the complete list is; the lens owns what that means on glass.
 */
export type SidebarRowView = { label: string; action: Action | null };

/**
 * The one way anything reads a widget's sidebar. An empty row list is no sidebar: the
 * schema already rejects it, and a panel with nothing in it would draw nothing.
 */
export function sidebarOf(w: Widget): Sidebar | null {
  return w.sidebar?.rows.length ? w.sidebar : null;
}

/**
 * A widget that carries a sidebar cannot also bind its double click: that would leave the
 * wearer no way in or out, and the schema rejects it. If such a widget ever reaches the
 * lens, the sidebar still wins (it is fixed behaviour) and this says so, rather than a
 * tie-break hidden in the renderer.
 */
export function sidebarConflict(w: Widget): boolean {
  return !!sidebarOf(w) && !!w.bindings[SIDEBAR_GESTURE];
}

/**
 * The rows the sidebar draws. Four actions fit, so a widget with four or fewer draws them
 * all and no `more…`; one with more gives up the fourth row to `more…` and leaves the rest
 * to the menu, which is the complete list. Rows arrive already carrying the action the
 * widget's double click gave up (schema `withDefaults`), so nothing is inserted here.
 */
export function sidebarRows(w: Widget): SidebarRowView[] {
  const s = sidebarOf(w);
  if (!s) return [];
  return s.rows.length > SIDEBAR.rows
    ? [...s.rows.slice(0, SIDEBAR.rows - 1), { label: MORE_LABEL, action: null }]
    : s.rows.map((r) => ({ label: r.label, action: r.action }));
}

export type LensPage = {
  containerTotalNum: number;
  textObject: TextBox[];
  listObject?: ListBox[];
  imageObject?: ImageBox[];
  menuObject?: { menuItems: { itemName: string; itemID: number }[] };
  /** menu itemID -> the row it draws, so a pick needs no re-derivation on the way back */
  menuMap: Record<number, MenuRow>;
  /** display row -> index in widget.items, for a checklist drawn in windowed order */
  itemOrder: number[];
};

/** Transient overrides the lens passes in: a timer echo, a confirm prompt, or the timer's digits. */
export type PageOptions = {
  /** Replaces the computed title status for a moment ("+1m"). */
  status?: string;
  /** Menu label awaiting confirmation; the hint band names its action. */
  confirm?: string | null;
  /**
   * `image` (the default) draws a countdown's minutes as hero digits in an image
   * container; `text` keeps the 27 px text timer. The lens asks for `text` when
   * the glasses would not take an image, and for time's up, which pulses text.
   */
  digits?: 'image' | 'text';
  /**
   * Whether the page carries a menu. A widget always does; the home page is not a
   * widget, so it has no menu at all: a menu press on home does nothing.
   */
  menu?: boolean;
  /** Draw the widget's sidebar open over the body. The lens holds which row is bordered. */
  sidebar?: boolean;
};

/** Where the hero digits sit: an image container across the body band, 96 px of ink. */
export const DIGITS_BOX = {
  xPosition: Math.round((CANVAS.width - DIGITS_FRAME.width) / 2),
  yPosition: 63,
  width: DIGITS_FRAME.width,
  height: DIGITS_FRAME.height,
} as const;
/** The seconds and the rail under the digits: two rows, centred in the same column. */
const DIGITS_TEXT_BAND = { y: 170, height: 54 } as const;
/** A timer longer than 99:59 cannot say its minutes in the image: the text timer stands. */
export const IMAGE_MAX_SEC = 99 * 60 + 59;

/** Width the firmware gives a codepoint its font lacks; ✕ is one of them (lens-style.ts). */
const MISSING_GLYPH_PX = getTextWidth('\u2715');
const SPACE_PX = getTextWidth(' ') || 5;

/** A glyph from the table, or its ASCII fallback if the firmware font can't draw it. */
export function glyphFor(name: GlyphName): string {
  const { glyph: g, ascii } = GLYPHS[name];
  const drawn = [...g].every((ch) => ch <= '\u007f' || getTextWidth(ch) > MISSING_GLYPH_PX);
  return drawn ? g : ascii;
}

const GESTURE_GLYPH: Record<Gesture, GlyphName> = {
  press: 'press', swipeUp: 'swipeUp', swipeDown: 'swipeDown', doublePress: 'doublePress',
};

/** Cut to a pixel budget on the last whole word, ending with the measured ellipsis. */
export function fitWords(text: string, maxPx: number): string {
  const line = text.trim();
  if (getTextWidth(line) <= maxPx) return line;
  const ell = glyphFor('ellipsis');
  const budget = maxPx - getTextWidth(ell);
  if (budget <= 0) return '';
  const words = line.replace(/\s+/g, ' ').split(' ');
  let out = '';
  for (const word of words) {
    const next = out ? `${out} ${word}` : word;
    if (getTextWidth(next) > budget) break;
    out = next;
  }
  return out ? out + ell : hardCut(line, budget) + ell;
}

/** Cut to a pixel budget mid-word, for a single word wider than the line. */
function hardCut(text: string, maxPx: number): string {
  const chars = [...text];
  let lo = 0, hi = chars.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (getTextWidth(chars.slice(0, mid).join('')) <= maxPx) lo = mid; else hi = mid - 1;
  }
  return chars.slice(0, lo).join('');
}

/** Left pad with spaces so a line sits in the middle of the band. */
export function centre(line: string, width = INNER_W): string {
  const pad = Math.max(0, Math.floor((width - getTextWidth(line)) / 2 / SPACE_PX));
  return ' '.repeat(pad) + line;
}

/**
 * One band line: text on the left, an indicator flush right. The gap is measured in
 * pixels, never written as a fixed column, and the left text is fitted to the room the
 * indicator leaves, so a long name or a long hint can never push the indicator off.
 */
function bandLine(left: string, right: string, width = INNER_W): string {
  const rightW = getTextWidth(right);
  const text = fitWords(left, Math.max(0, width - rightW - SPACE_PX));
  // The gap is written in whole spaces, so it is rounded down and then walked back
  // until the line really fits: a space is 5 px and the band is a fixed 568.
  let pad = Math.max(1, Math.floor((width - getTextWidth(text) - rightW) / SPACE_PX));
  while (pad > 1 && getTextWidth(text + ' '.repeat(pad) + right) > width) pad--;
  return text + ' '.repeat(pad) + right;
}

/**
 * How much of the title band the state indicator may take (glasses-interaction.md §1).
 * The cap is why an indicator never crowds the name off the band, and why the name is
 * the thing that truncates when the two cannot both fit.
 */
export const INDICATOR_MAX_PX = Math.floor(INNER_W * 0.4);

/**
 * Title on the left, one state indicator flush right. The indicator stays whole — a
 * partial number is a lie and a partial name is not — so the name truncates at a word
 * boundary first, and the indicator itself is only fitted when it alone exceeds the cap.
 */
export function titleText(title: string, indicator = '', width = INNER_W): string {
  if (!indicator) return fitWords(title, width);
  const right = fitWords(indicator, Math.min(INDICATOR_MAX_PX, Math.floor(width * 0.4)));
  return bandLine(title, right, width);
}

export function fmtClock(totalSec: number): string {
  const s = Math.max(0, Math.round(totalSec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${String(m).padStart(2, '0')}:${ss}`;
}

/**
 * Does this countdown draw its minutes as hero digits? Not when the caller asked
 * for text, and not for a timer too long to say in two digits. Time's up keeps
 * them: 00 in the 96 px frame with the seconds and the rail under it, instead of
 * shrinking the whole clock to one 27 px text line.
 */
export function usesImageDigits(w: Widget, opts: PageOptions = {}): boolean {
  if (w.type !== 'countdown' || opts.digits === 'text') return false;
  return (w.countdown?.durationSec ?? 0) <= IMAGE_MAX_SEC;
}

/** The image frame's word: the minutes left, two digits, as the frame's glyphs. */
export function digitMinutes(totalSec: number): number {
  return Math.floor(Math.max(0, Math.round(totalSec)) / 60);
}

/** The seconds under the hero digits: ":42", so the pair reads as one clock. */
export function secondsText(totalSec: number): string {
  return `:${String(Math.max(0, Math.round(totalSec)) % 60).padStart(2, '0')}`;
}

/** Seconds left, using the server clock offset (serverNow - localNow) taken at fetch. */
export function remainingSec(w: Widget, now = Date.now(), clockOffsetMs = 0): number {
  if (!w.countdown) return 0;
  if (w.countdown.paused) return w.countdown.paused.remainingSec;
  return Math.max(0, (Date.parse(w.countdown.endsAt) - (now + clockOffsetMs)) / 1000);
}

/** 24 cells of ━ and ─ for the time left, so the timer reads at a glance. */
export const RAIL_CELLS = 24;
export function progressRail(leftSec: number, durationSec: number): string {
  const frac = durationSec > 0 ? Math.min(1, Math.max(0, leftSec / durationSec)) : 0;
  const on = Math.round(RAIL_CELLS * frac);
  return glyphFor('railOn').repeat(on) + glyphFor('railOff').repeat(RAIL_CELLS - on);
}

/**
 * A list whose rows carry scores is a scoreboard: a tap moves the value on the row
 * the wearer is on (defaults.ts binds item.add), so its rows keep the scored row on
 * the border the way a counter board's do.
 */
export function isScoredList(w: Widget): boolean {
  return w.type === 'list' && !!w.items?.some((it) => it.value != null);
}

/**
 * Display order of a checklist. The list anchors on the item the wearer is on
 * (widget.selected, an index in widget.items): row 1 is the next open item after
 * it, the rest of the open items follow, and done items come last, starting with
 * the one just finished. So the firmware's selection border lands on the next
 * thing to do and nothing looks lost when a row is ticked. Plain lists keep their
 * order; a scored list is a scoreboard and follows counterOrder's rule instead.
 *
 * `selected` is an item index, not a row: main.ts maps the firmware's row through
 * rowToItem() on the way in and is stored back as an item index.
 */
export function itemOrder(w: Widget): number[] {
  if (w.type === 'counter') return counterOrder(w);
  const items = w.items ?? [];
  const indexes = items.map((_, i) => i);
  if (isScoredList(w)) return scoreboardOrder(items.length, w.selected ?? 0);
  if (w.type !== 'checklist' || !items.length) return indexes;
  const anchor = Math.min(items.length - 1, Math.max(0, w.selected ?? 0));
  const open = indexes.filter((i) => !items[i]?.done);
  const done = indexes.filter((i) => items[i]?.done);
  const rotateAt = (group: number[]) => {
    const at = group.findIndex((i) => i >= anchor);
    return at < 0 ? group : [...group.slice(at), ...group.slice(0, at)];
  };
  return [...rotateAt(open), ...rotateAt(done)];
}

/** Display row -> index in widget.items. */
export function rowToItem(w: Widget, row: number): number {
  const order = itemOrder(w);
  return order[Math.min(order.length - 1, Math.max(0, row))] ?? row;
}

/** Index in widget.items -> the display row it is drawn on. */
export function itemRow(w: Widget, index: number): number {
  const order = itemOrder(w);
  const at = order.indexOf(index);
  return at < 0 ? 0 : at;
}

/** Whole rows of prose the body holds. */
export function bodyRows(): number {
  return Math.min(MAX_BODY_ROWS, Math.floor(BANDS.body.height / LINE_HEIGHT));
}

/** Whole list rows the body holds: the band is sized down to a multiple of the row height. */
export function listRows(): number {
  return Math.max(1, Math.min(MAX_BODY_ROWS, Math.floor(BANDS.body.height / LIST_ROW_PX)));
}

/** The one glyph that marks the leader (lens-style: a filled dot, never ✓ or ✕). */
const LEADER = glyphFor('done');

/**
 * Whether a widget's body is the firmware list rather than a text block. The
 * lens has to rebuild the page instead of setting text when this is true, and a
 * three- or four-player scoreboard is a list for the same reason a checklist is.
 */
export function usesListBody(w: Widget): boolean {
  return w.type === 'checklist' || w.type === 'list' || (w.type === 'counter' && (w.counters?.length ?? 0) >= COUNTER_LIST_MIN);
}

/** Rows a selection points at: a widget's items, or a scoreboard's players. */
export function selectionRows(w: Widget): number {
  return w.type === 'counter' ? (w.counters?.length ?? 0) : (w.items?.length ?? 0);
}

/**
 * Which way the content continues past the current view: `[above, below]`. A list
 * scrolls only as far as it must to keep the border on screen, so its window starts
 * where the firmware would have to put it. A reader moves one page at a time.
 */
function overflow(w: Widget): [boolean, boolean] {
  if (usesListBody(w)) {
    const total = itemOrder(w).length;
    const rows = listRows();
    if (total <= rows) return [false, false];
    const border = itemRow(w, w.selected ?? 0);
    const start = Math.min(Math.max(0, border - (rows - 1)), total - rows);
    return [start > 0, start + rows < total];
  }
  if (w.type === 'reader') {
    const pages = readerPages(w).length;
    const page = Math.min(pages - 1, Math.max(0, w.page ?? 0));
    return [page > 0, page < pages - 1];
  }
  return [false, false];
}

/**
 * The page indicator at the bottom right of the hint band (glasses-interaction.md §1):
 * `▲` for content above, `▼` for content below, `▲ ▼` for both, nothing when the whole
 * widget fits. It describes scroll position, not pages, and it never animates.
 */
export function pageIndicator(w: Widget): string {
  const [above, below] = overflow(w);
  return [above ? glyphFor('triUp') : '', below ? glyphFor('triDown') : ''].filter(Boolean).join(' ');
}

/**
 * Scoreboard rows: player name on the left, score flush right in a column
 * measured with getTextWidth, and a single ● on the one player in front. The
 * column keeps its width when nobody leads, so scores never shift sideways as
 * they change, and a tie marks nobody.
 */
export function counterRows(w: Widget, width = INNER_W): string[] {
  const counters = w.counters ?? [];
  if (!counters.length) return [];
  // One space of slack for the space-quantised gap, so a full row still fits.
  const markPx = getTextWidth(LEADER) + 2 * SPACE_PX;
  return scoreRows(counters, Math.max(0, width - markPx));
}

/**
 * The same rows for a list body. A firmware row holds 63 bytes, which a column
 * at the screen edge cannot reach once the padding is written out as spaces, so
 * a list's column sits one gap past the longest name instead.
 */
export function counterListRows(w: Widget): string[] {
  const counters = w.counters ?? [];
  if (!counters.length) return [];
  const labelW = Math.max(...counters.map((c) => getTextWidth(c.label)));
  const valueW = Math.max(...counters.map((c) => getTextWidth(String(c.value))));
  const rows = scoreRows(counters, labelW + 2 * SPACE_PX + valueW, labelW);
  return counterOrder(w).map((i) => rows[i] ?? '');
}

/**
 * Display order of a scoreboard's rows: the selected row is row 1, the rest follow
 * in the order they were given. The firmware puts the selection border on row 1 and
 * 0.0.16 has no call to move it, so a rebuilt list would otherwise jump back to the
 * first row after every point and the border would disagree with the hint. Everyone
 * else keeps their cyclic order rather than reshuffling.
 */
export function counterOrder(w: Widget): number[] {
  return scoreboardOrder(w.counters?.length ?? 0, w.selected ?? 0);
}

/** Rows in scoreboard order: the selected one first, then the rest cyclically. */
function scoreboardOrder(count: number, selected: number): number[] {
  const indexes = [...Array(count).keys()];
  if (!count) return indexes;
  const at = Math.min(count - 1, Math.max(0, selected));
  return [...indexes.slice(at), ...indexes.slice(0, at)];
}

/** valueRight is where every score's right edge sits; labelPx is the name's budget. */
function scoreRows(counters: NonNullable<Widget['counters']>, valueRight: number, labelPx?: number): string[] {
  const valueW = Math.max(...counters.map((c) => getTextWidth(String(c.value))));
  const top = Math.max(...counters.map((c) => c.value));
  const leads = counters.filter((c) => c.value === top).length === 1;
  // Without a given budget, leave room for the gap and the mark under a long name.
  const budget = Math.max(1, labelPx ?? valueRight - valueW - 2 * SPACE_PX);
  return counters.map((c) => {
    const value = String(c.value);
    const label = fitWords(c.label, budget);
    const gap = Math.max(1, Math.round((valueRight - getTextWidth(label) - getTextWidth(value)) / SPACE_PX));
    return label + ' '.repeat(gap) + value + (leads && c.value === top ? ' ' + LEADER : '');
  });
}

function lineCount(text: string): number {
  return measureTextWrap(text, INNER_W).lineCount;
}

/** Trim text to whole rows, with an ellipsis when something was dropped. */
export function fitRows(text: string, rows = bodyRows()): string {
  const clean = text.replace(/\r\n/g, '\n').trim();
  if (lineCount(clean) <= rows) return clean;
  const ell = glyphFor('ellipsis');
  const words = clean.split(/(\s+)/);
  while (words.length > 1 && lineCount(words.join('').trimEnd() + ell) > rows) words.pop();
  const kept = words.join('').trimEnd();
  if (lineCount(kept + ell) <= rows) return kept + ell;
  // One unbreakable token wider than the whole band: cut it to leave the ellipsis its
  // room, so that overflow is still told rather than looking like the end of the text.
  return hardCut(kept, Math.max(0, INNER_W - getTextWidth(ell))) + ell;
}

/** Split text into pages that hold whole rows, so a long reader page pages instead of clipping. */
export function paginateText(text: string, rows = bodyRows()): string[] {
  const clean = text.replace(/\r\n/g, '\n').trim();
  if (!clean) return [''];
  if (lineCount(clean) <= rows) return [clean];
  const pages: string[] = [];
  let cur = '';
  const flush = () => {
    const page = cur.trim();
    cur = '';
    if (!page) return;
    if (lineCount(page) > rows) pages.push(...splitByRows(page, rows));
    else pages.push(page);
  };
  for (const token of clean.split(/(\s+)/)) {
    if (cur.trim() && lineCount(cur + token) > rows) {
      flush();
      cur = token.trimStart();
    } else cur += token;
  }
  flush();
  return pages.length ? pages : [''];
}

/** Last resort for a single token taller than a page. */
function splitByRows(text: string, rows: number): string[] {
  const chars = [...text];
  const out: string[] = [];
  let start = 0;
  while (start < chars.length) {
    let lo = start + 1, hi = chars.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (lineCount(chars.slice(start, mid).join('')) <= rows) lo = mid; else hi = mid - 1;
    }
    out.push(chars.slice(start, lo).join(''));
    start = lo;
  }
  return out;
}

/** The reader's pages, from its pages or its body, re-split so every page holds whole rows. */
export function readerPages(w: Widget): string[] {
  const raw = w.pages?.length ? w.pages : [w.body ?? ''];
  const pages = raw.flatMap((p) => paginateText(p));
  return pages.length ? pages : [''];
}

/**
 * Something happening to the whole widget right now. It outranks any count, because a
 * paused timer's total or a finished page's number would describe the wrong moment.
 */
function sessionState(w: Widget, now: number, clockOffsetMs: number): string {
  if (w.type !== 'countdown' || !w.countdown) return '';
  if (w.countdown.paused) return 'paused';
  return remainingSec(w, now, clockOffsetMs) > 0.5 ? '' : "time's up";
}

/** A leader's name and score, or nothing when nobody leads: a tie names nobody. */
function leaderOf(entries: { label: string; value?: number }[]): string {
  const scored = entries.filter((e) => e.value != null);
  if (!scored.length) return '';
  const top = Math.max(...scored.map((e) => e.value!));
  const at = scored.filter((e) => e.value === top);
  if (at.length !== 1) return '';
  const score = String(top);
  const name = fitWords(at[0]!.label, Math.max(0, INDICATOR_MAX_PX - getTextWidth(score) - SPACE_PX));
  return name ? `${name} ${score}` : score;
}

/**
 * The title band's one state indicator (glasses-interaction.md §1): the widget's own
 * session state first, else a value computed across all its items, else a value read
 * off the bordered row. It is data, never a label for the input, and it never repeats
 * what the body already says in full — a running countdown's time is the body, so an
 * idle countdown shows nothing up here.
 */
export function stateIndicator(w: Widget, now = Date.now(), clockOffsetMs = 0): string {
  const session = sessionState(w, now, clockOffsetMs);
  if (session) return session;
  switch (w.type) {
    case 'countdown':
      return '';
    case 'checklist': {
      const items = w.items ?? [];
      return items.length ? `${items.filter((i) => i.done).length}/${items.length}` : '';
    }
    case 'reader': {
      const pages = readerPages(w);
      return `${Math.min(pages.length, Math.max(0, w.page ?? 0) + 1)}/${pages.length}`;
    }
    case 'counter':
      return leaderOf((w.counters ?? []).map((c) => ({ label: c.label, value: c.value })));
    case 'list': {
      // A scored list is a scoreboard, so the leader is the value worth a glance; a
      // plain list carries no tag of its own, so the border's place in it is the value.
      const items = w.items ?? [];
      if (isScoredList(w)) return leaderOf(items.map((it) => ({ label: it.label, value: it.value })));
      return items.length ? `${Math.min(items.length, itemRow(w, w.selected ?? 0) + 1)}/${items.length}` : '';
    }
    default:
      return '';
  }
}

export function bodyText(w: Widget, now = Date.now(), clockOffsetMs = 0, opts: PageOptions = {}): string {
  switch (w.type) {
    case 'countdown': {
      const left = remainingSec(w, now, clockOffsetMs);
      const rail = progressRail(left, w.countdown?.durationSec ?? 0);
      // With the minutes in the image above, the band only carries the seconds:
      // the rail keeps its 24 cells and both lines stay in the digits' column.
      if (usesImageDigits(w, opts)) return centre(secondsText(left)) + '\n' + centre(rail);
      return '\n'.repeat(bodyRows() - 3) + centre(fmtClock(left)) + '\n' + centre(rail);
    }
    case 'counter':
      return counterRows(w).join('\n');
    case 'reader': {
      const pages = readerPages(w);
      return pages[Math.min(pages.length - 1, Math.max(0, w.page ?? 0))] ?? '';
    }
    default:
      return fitRows(w.body ?? '');
  }
}

/** A confirm prompt names what the action will do: "tap again to archive  ·  2× cancel". */
export function confirmHint(label: string, width = INNER_W): string {
  const verb = label.trim().toLowerCase() || 'do that';
  return fitWords(`${glyphFor('press')} again to ${verb}${HINT_SEPARATOR}${glyphFor('doublePress')} cancel`, width);
}

/** An action with nothing to act on gets no hint: an undo with no history would advertise a no-op. */
function showsHint(action: Action, w: Widget, now: number, clockOffsetMs: number): boolean {
  if (action.op === 'counter.undo') return !!w.undo?.length;
  // Nor does pausing a timer that has already run out: what is left then is adding
  // a minute or cancelling, and the band should name only what the press would do.
  if (action.op === 'timer.pause' || action.op === 'timer.resume') {
    return !!w.countdown?.paused || remainingSec(w, now, clockOffsetMs) > 0.5;
  }
  return true;
}

/**
 * The hint band, generated from the widget's bindings in a fixed order
 * (tap, ↑, ↓, 2×), at most three pairs. The verb is the renderer's, read from the
 * widget's state (lens-style hintVerb), so a paused timer says resume. A widget
 * with nothing bound falls back to the one gesture that always works: hold to ask.
 */
export function hintText(w: Widget, opts: PageOptions = {}, now = Date.now(), clockOffsetMs = 0, width = INNER_W): string {
  if (opts.confirm) return confirmHint(opts.confirm, width);
  // Open, the band describes the sidebar rather than the widget: its rows move, go and
  // close, and a row that needs a confirm says so through the same grammar a menu row does.
  if (opts.sidebar) {
    return fitWords([
      `${glyphFor('swipeUp')} ${glyphFor('swipeDown')}`,
      `${glyphFor('press')} go`,
      `${glyphFor('doublePress')} close`,
    ].join(HINT_SEPARATOR), width);
  }
  const bound = withDefaults(w).bindings;
  const sidebar = sidebarOf(w);
  const own = HINT_ORDER
    // On a widget with a sidebar the double click is the panel's, not a binding of its own.
    .filter((g) => (!sidebar || g !== SIDEBAR_GESTURE) && bound[g] && showsHint(bound[g]!, w, now, clockOffsetMs))
    .map((g) => `${glyphFor(GESTURE_GLYPH[g])} ${hintVerb(bound[g]!, w)}`);
  // A widget with a sidebar always advertises the way in: the wearer has to be able to see
  // that there is a second surface (§2), so `2× actions` keeps its place and the widget's
  // own verbs give up the last slot to it rather than pushing it off the band.
  const pairs = sidebar
    ? [...own.slice(0, MAX_HINT_PAIRS - 1), `${glyphFor(GESTURE_GLYPH[SIDEBAR_GESTURE])} actions`]
    : own.slice(0, MAX_HINT_PAIRS);
  if (!pairs.length) return fitWords(`${glyphFor('hold')} ask`, width);
  const keep = sidebar ? 1 : 0;
  while (pairs.length > 1 && getTextWidth(pairs.join(HINT_SEPARATOR)) > width) pairs.splice(pairs.length - 1 - keep, 1);
  return fitWords(pairs.join(HINT_SEPARATOR), width);
}

/**
 * The whole hint band (glasses-interaction.md §1): the gesture verbs, or a transient
 * line, on the left, and the page indicator flush right. The verbs are fitted to the
 * room the indicator's gutter leaves, and whole pairs are dropped rather than cut, so
 * an indicator can never push a hint off the band or leave a verb half-written.
 */
export function hintBand(w: Widget, opts: PageOptions = {}, now = Date.now(), clockOffsetMs = 0): string {
  const indicator = pageIndicator(w);
  if (!indicator) return hintText(w, opts, now, clockOffsetMs);
  const room = Math.max(0, INNER_W - getTextWidth(indicator) - SPACE_PX);
  return bandLine(hintText(w, opts, now, clockOffsetMs, room), indicator);
}

/** Width one list row gives its text: the container inset plus the firmware's row inset. */
const ROW_W = INNER_W - 16;
/** A firmware list row holds 63 bytes, the same cap the schema puts on an item label. */
const ROW_BYTES = 63;

const utf8Bytes = (s: string) => new TextEncoder().encode(s).length;

/** Cut to a byte budget on the last whole word, ending with the measured ellipsis. */
function fitBytes(text: string, maxBytes: number): string {
  if (utf8Bytes(text) <= maxBytes) return text;
  const ell = glyphFor('ellipsis');
  const budget = maxBytes - utf8Bytes(ell);
  if (budget <= 0) return '';
  const words = text.replace(/\s+/g, ' ').split(' ');
  let out = '';
  for (const word of words) {
    const next = out ? `${out} ${word}` : word;
    if (utf8Bytes(next) > budget) break;
    out = next;
  }
  if (out) return out + ell;
  const chars = [...text];
  let n = 0;
  while (n < chars.length && utf8Bytes(chars.slice(0, n + 1).join('')) <= budget) n++;
  return chars.slice(0, n).join('') + ell;
}

/**
 * One row: the label and, for a scored item, its value. The value's right edge
 * sits on the list's single `column`, one gap past the longest name, so scores
 * line up down the list the way the scoreboard's do and a four-player board still
 * reads at a glance. The label is fitted to the space left before the column and
 * to the row's 63-byte cap, so the score never falls off the row.
 */
function listRow(w: Widget, it: Item | undefined, score: string, column: number): string {
  if (!it) return '';
  const mark = w.type === 'checklist' ? `${glyphFor(it.done ? 'done' : 'open')} ` : '';
  const markPx = getTextWidth(mark);
  if (!score) return mark + fitWords(it.label, ROW_W - markPx);
  const scorePx = getTextWidth(score);
  const room = ROW_BYTES - utf8Bytes(mark) - utf8Bytes(score) - 2;
  const label = fitBytes(fitWords(it.label, Math.max(0, column - markPx - scorePx - 2 * SPACE_PX)), room);
  const fill = Math.round((column - markPx - getTextWidth(label) - scorePx) / SPACE_PX);
  const fits = ROW_BYTES - utf8Bytes(mark) - utf8Bytes(label) - utf8Bytes(score);
  return mark + label + ' '.repeat(Math.max(2, Math.min(fill, fits))) + score;
}

/**
 * The one score column a list body uses, measured over every scored item so the
 * numbers line up and no row spends its byte cap padding out to the screen edge.
 */
function listLabels(w: Widget): string[] {
  if (w.type === 'counter') return counterListRows(w);
  const items = w.items ?? [];
  const order = itemOrder(w);
  const scores = items.map((it) => (it.value == null ? '' : String(it.value)));
  if (!scores.some(Boolean)) return order.map((i) => listRow(w, items[i], '', 0));
  const labelPx = Math.max(...items.map((it) => getTextWidth(it.label)));
  const valuePx = Math.max(...scores.map((s) => getTextWidth(s)));
  const column = Math.min(ROW_W, labelPx + 2 * SPACE_PX + valuePx);
  return order.map((i) => listRow(w, items[i], scores[i] ?? '', column));
}

export function renderPage(w: Widget, now = Date.now(), clockOffsetMs = 0, opts: PageOptions = {}): LensPage {
  const usesList = usesListBody(w);
  const imageDigits = !usesList && usesImageDigits(w, opts);
  const status = opts.status ?? stateIndicator(w, now, clockOffsetMs);
  const title: TextBox = {
    xPosition: 0, yPosition: BANDS.title.y, width: CANVAS.width, height: BANDS.title.height,
    containerID: IDS.title, containerName: NAMES.title,
    content: titleText(w.title, status),
    textColor: BRIGHTNESS.content, isEventCapture: 0, paddingLength: PAD,
  };
  const hint: TextBox = {
    xPosition: 0, yPosition: BANDS.hint.y, width: CANVAS.width, height: BANDS.hint.height,
    containerID: IDS.hint, containerName: NAMES.hint, content: hintBand(w, opts, now, clockOffsetMs),
    textColor: BRIGHTNESS.chrome, isEventCapture: 0, paddingLength: PAD,
  };
  const page: LensPage = {
    containerTotalNum: imageDigits ? 4 : 3, textObject: [title, hint], menuMap: {}, itemOrder: itemOrder(w),
  };

  if (usesList) {
    const names = listLabels(w);
    const rows = listRows();
    page.listObject = [{
      xPosition: 0, yPosition: BANDS.body.y, width: CANVAS.width, height: rows * LIST_ROW_PX,
      containerID: IDS.body, containerName: NAMES.body, isEventCapture: 1,
      itemContainer: { itemCount: names.length, itemName: names, isItemSelectBorderEn: 1 },
    }];
  } else {
    page.textObject.splice(1, 0, {
      xPosition: 0, yPosition: imageDigits ? DIGITS_TEXT_BAND.y : BANDS.body.y, width: CANVAS.width,
      height: imageDigits ? DIGITS_TEXT_BAND.height : BANDS.body.height,
      containerID: IDS.body, containerName: NAMES.body, content: bodyText(w, now, clockOffsetMs, opts),
      textColor: imageDigits ? BRIGHTNESS.content : w.type === 'countdown' ? BRIGHTNESS.focal : BRIGHTNESS.content,
      isEventCapture: 1, paddingLength: PAD,
    });
  }

  if (opts.sidebar) {
    // The overlay draws above the body and takes the border while it is open; the body
    // keeps rendering to its left, with nothing dimmed.
    for (const box of page.textObject) if (box.containerID === IDS.body) box.isEventCapture = 0;
    if (page.listObject?.[0]) page.listObject[0].isEventCapture = 0;
    const rows = sidebarRows(w).map((r) => fitWords(r.label, SIDEBAR.width - 2 * PAD - 16));
    page.listObject = [...(page.listObject ?? []), {
      xPosition: SIDEBAR.x, yPosition: SIDEBAR.y, width: SIDEBAR.width,
      height: rows.length * SIDEBAR.rowPx,
      containerID: IDS.sidebar, containerName: NAMES.sidebar, isEventCapture: 1,
      itemContainer: { itemCount: rows.length, itemName: rows, isItemSelectBorderEn: 1 },
    }];
    page.containerTotalNum += 1;
  }

  if (imageDigits) {
    page.imageObject = [{
      xPosition: DIGITS_BOX.xPosition, yPosition: DIGITS_BOX.yPosition, width: DIGITS_BOX.width, height: DIGITS_BOX.height,
      containerID: IDS.digits, containerName: NAMES.digits,
      data: minuteFrame(digitMinutes(remainingSec(w, now, clockOffsetMs))),
    }];
  }

  const rows = menuRows(w);
  if (opts.menu !== false && rows.length) {
    page.menuObject = { menuItems: rows.map((row, i) => ({ itemName: row.label, itemID: i + 1 })) };
    rows.forEach((row, i) => { page.menuMap[i + 1] = row; });
  }
  return page;
}

/**
 * The home page's hint: the one place the band names menu press, because home is
 * the only screen where the wearer has nothing else to learn (§2). A widget never
 * advertises menu or hold again.
 */
export function homeHint(): string {
  return fitWords(`${glyphFor('hold')} ask${HINT_SEPARATOR}menu`, INNER_W);
}

/** Brightness for one step of the time's-up pulse: 4 ↔ 1, never 0, so the digits stay readable. */
export function pulseBrightness(step: number): number {
  return step % 2 ? TIMES_UP_PULSE.off : TIMES_UP_PULSE.on;
}
