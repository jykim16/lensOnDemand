import {
  BRIGHTNESS, HOME_HINT, HOME_HINT_ROWS, HOME_LIBRARY_MAX, HOME_STATE_SAVED, HOME_TITLE,
} from './lens-style.js';
import {
  BANDS, bandLine, bodyRows, CANVAS, centre, fitRowLabel, fitWords, glyphFor, IDS, INNER_W, LIST_ROW_PX, listRows,
  titleText, type LensPage, type TextBox,
} from './render.js';

/**
 * The home page (glasses-interaction.md §3, "Home with a library"). Home is not a
 * widget: no bindings, no menu, no sidebar, no lifecycle, so nothing here routes
 * through `renderPage` and its body is drawn from the library instead of a widget's.
 * The bands are the anatomy's three, at the anatomy's geometry.
 */
export type HomeRow = { id: string; name: string };

export type HomeState = {
  /** The saved library as the payload gave it. Ordering and the cap are this module's job. */
  rows: readonly HomeRow[];
  /** How many widgets are saved in all, when the payload's rows were capped below that. */
  count?: number;
  /** The widget the border is on, by id: a refresh cannot slide it onto a neighbour. */
  border: string | null;
  /** Row ids in the order on glass. Absent or stale means name order anchored on the border. */
  order?: readonly string[];
  /** The sentence home shows while nothing is saved, centred on the body's middle row. */
  ask?: string;
  /** Session state for the title band's right slot, such as `offline`. */
  status?: string;
};

const PAD = 4;
const NAMES = { title: 'title', body: 'body', hint: 'hint' } as const;

/** Name order, ties broken by id so the same library always draws the same way. */
function byName(a: HomeRow, b: HomeRow): number {
  const left = a.name.trim().toLowerCase();
  const right = b.name.trim().toLowerCase();
  if (left !== right) return left < right ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** The library in name order, capped at HOME_LIBRARY_MAX: one row per widget. */
export function homeRows(home: HomeState): HomeRow[] {
  return [...home.rows]
    .filter((r) => !!r.id && !!r.name?.trim())
    .sort(byName)
    .slice(0, HOME_LIBRARY_MAX);
}

/** Name order rotated so `border` draws first; SDK 0.0.16 puts a rebuilt list's border on row 1. */
function anchored(ids: string[], border: string | null): string[] {
  const at = Math.max(0, ids.indexOf(border ?? ''));
  return [...ids.slice(at), ...ids.slice(0, at)];
}

/**
 * The row ids in the order they are on glass. The order a page was built with is
 * kept while it still describes this library, because the firmware's border moves
 * through those rows without a rebuild; otherwise the library is name order
 * anchored on the border, which is how a page comes back from a widget.
 */
export function homeOrderIds(home: HomeState): string[] {
  const ids = homeRows(home).map((r) => r.id);
  const seen = home.order ?? [];
  if (seen.length === ids.length && ids.every((id) => seen.includes(id))) return [...seen];
  return anchored(ids, home.border);
}

/** Indices into homeRows in drawn order. */
export function homeOrder(home: HomeState): number[] {
  const rows = homeRows(home);
  return homeOrderIds(home).map((id) => rows.findIndex((r) => r.id === id));
}

/** The same home, re-anchored: the border on `id`, and the rows drawn from there. */
export function anchorHome(home: HomeState, id: string | null): HomeState {
  const ids = homeRows(home).map((r) => r.id);
  const border = id && ids.includes(id) ? id : ids[0] ?? null;
  return { ...home, border, order: anchored(ids, border) };
}

/** The row the firmware's border is on, 0-based in drawn order. */
export function homeBorderRow(home: HomeState): number {
  return Math.max(0, homeOrderIds(home).indexOf(home.border ?? ''));
}

/** The widget at one drawn row: what a press on that row launches. */
export function homeRowAt(home: HomeState, row: number): HomeRow | null {
  const rows = homeRows(home);
  const id = homeOrderIds(home)[Math.min(Math.max(0, row), rows.length - 1)];
  return rows.find((r) => r.id === id) ?? null;
}

/** Session state first, then the count of saved widgets, then nothing at all. */
export function homeStatus(home: HomeState): string {
  if (home.status) return home.status;
  const rows = homeRows(home);
  // The count is the library's, not this screen's: twenty rows can stand for thirty widgets.
  const count = Math.max(rows.length, home.count ?? 0);
  return count ? HOME_STATE_SAVED(count) : '';
}

/** Home's band: verbs with rows, the ask posture without. */
export function homeHintText(home: HomeState): string {
  return homeRows(home).length ? HOME_HINT_ROWS : HOME_HINT;
}

/**
 * The page indicator for home's gutter, from the border's place in the window the
 * firmware scrolls: the same `▲` / `▼` / `▲ ▼` a list widget uses.
 */
export function homePageIndicator(home: HomeState): string {
  const total = homeRows(home).length;
  const rows = listRows();
  if (total <= rows) return '';
  const start = Math.min(Math.max(0, homeBorderRow(home) - (rows - 1)), total - rows);
  return [start > 0 ? glyphFor('triUp') : '', start + rows < total ? glyphFor('triDown') : ''].filter(Boolean).join(' ');
}

/** The band line: hint verbs on the left, page indicator flush right, fitted to what it leaves. */
export function homeHintBand(home: HomeState): string {
  const indicator = homePageIndicator(home);
  if (!indicator) return fitWords(homeHintText(home), INNER_W);
  return bandLine(homeHintText(home), indicator);
}

/** The empty home's body: one example sentence, centred on the middle row. */
export function homeAskBody(ask: string): string {
  const line = centre(fitWords(ask, INNER_W));
  return '\n'.repeat(Math.max(0, Math.floor(bodyRows() / 2) - 1)) + line;
}

function titleBox(home: HomeState): TextBox {
  return {
    xPosition: 0, yPosition: BANDS.title.y, width: CANVAS.width, height: BANDS.title.height,
    containerID: IDS.title, containerName: NAMES.title,
    content: titleText(HOME_TITLE, homeStatus(home)),
    textColor: BRIGHTNESS.content, isEventCapture: 0, paddingLength: PAD,
  };
}

function hintBox(home: HomeState): TextBox {
  return {
    xPosition: 0, yPosition: BANDS.hint.y, width: CANVAS.width, height: BANDS.hint.height,
    containerID: IDS.hint, containerName: NAMES.hint, content: homeHintBand(home),
    textColor: BRIGHTNESS.chrome, isEventCapture: 0, paddingLength: PAD,
  };
}

/**
 * Home's page: the name and the state indicator, the library as a list body (or the
 * ask sentence when nothing is saved), and the hint band. No menu, and nothing to
 * derive one from: a menu press on home does nothing and says nothing.
 */
export function homePage(home: HomeState): LensPage {
  const rows = homeRows(home);
  const order = homeOrder(home);
  const page: LensPage = { containerTotalNum: 3, textObject: [titleBox(home), hintBox(home)], menuMap: {}, itemOrder: [] };
  if (!rows.length) {
    page.textObject.splice(1, 0, {
      xPosition: 0, yPosition: BANDS.body.y, width: CANVAS.width, height: BANDS.body.height,
      containerID: IDS.body, containerName: NAMES.body, content: homeAskBody(home.ask ?? ''),
      textColor: BRIGHTNESS.content, isEventCapture: 1, paddingLength: PAD,
    });
    return page;
  }
  page.listObject = [{
    xPosition: 0, yPosition: BANDS.body.y, width: CANVAS.width, height: listRows() * LIST_ROW_PX,
    containerID: IDS.body, containerName: NAMES.body, isEventCapture: 1,
    itemContainer: {
      itemCount: order.length,
      itemName: order.map((i) => fitRowLabel(rows[i]!.name)),
      isItemSelectBorderEn: 1,
    },
  }];
  return page;
}
