import { MAX_BODY_ROWS } from '../lens-style.js';
import type { Action, Widget } from '../schema.js';

/**
 * The region model (widget-types.md §1): the canvas, the named rectangles a screen
 * is assembled from, and the container shapes a component draws. Nothing in here
 * knows what a widget type is; nothing in a type module reads it except to describe
 * today's template by name.
 *
 * A region is a rectangle *and* the firmware container it fills, because a component
 * that only knew its pixels could not say which container its drawing goes into. The
 * template picks the rectangles and the ids; the component draws inside them.
 */

export const CANVAS = { width: 576, height: 288 } as const;
export const BANDS = {
  title: { y: 0, height: 36 },
  body: { y: 36, height: 216 },
  hint: { y: 252, height: 36 },
} as const;
export const IDS = { title: 1, body: 2, hint: 3, digits: 4, sidebar: 5 } as const;
export const PAD = 4;
export const LINE_HEIGHT = 27;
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

/**
 * How much of the title band the state indicator may take (glasses-interaction.md §1).
 * The cap is why an indicator never crowds the name off the band, and why the name is
 * the thing that truncates when the two cannot both fit.
 */
export const INDICATOR_MAX_PX = Math.floor(INNER_W * 0.4);

/** A named rectangle on the canvas, and the container drawn in it. */
export type Region = {
  x: number;
  y: number;
  width: number;
  height: number;
  containerID: number;
  containerName: string;
};

/**
 * Today's template (widget-types.md §1): three bands, plus the sidebar's overlay.
 * A second template is a different set of these, not a renderer change.
 */
export const REGIONS = {
  title: { x: 0, y: BANDS.title.y, width: CANVAS.width, height: BANDS.title.height, containerID: IDS.title, containerName: 'title' },
  body: { x: 0, y: BANDS.body.y, width: CANVAS.width, height: BANDS.body.height, containerID: IDS.body, containerName: 'body' },
  hint: { x: 0, y: BANDS.hint.y, width: CANVAS.width, height: BANDS.hint.height, containerID: IDS.hint, containerName: 'hint' },
  sidebar: { x: SIDEBAR.x, y: SIDEBAR.y, width: SIDEBAR.width, height: SIDEBAR.height, containerID: IDS.sidebar, containerName: 'sidebar' },
} as const satisfies Record<string, Region>;

/** What a region's text has to lay out in: its width minus the container's padding. */
export function innerWidth(region: Region): number {
  return region.width - 2 * PAD;
}

/** Whole text rows a region holds. A shorter region holds fewer; never a partial row. */
export function textRowsIn(region: Region): number {
  return Math.max(1, Math.min(MAX_BODY_ROWS, Math.floor(region.height / LINE_HEIGHT)));
}

/** Whole list rows a region holds: its height is sized down to a multiple of the row. */
export function listRowsIn(region: Region): number {
  return Math.max(1, Math.min(MAX_BODY_ROWS, Math.floor(region.height / LIST_ROW_PX)));
}

/** Whole rows of prose today's body holds. */
export function bodyRows(): number {
  return textRowsIn(REGIONS.body);
}

/** Whole list rows today's body holds. */
export function listRows(): number {
  return listRowsIn(REGIONS.body);
}

export type TextBox = {
  xPosition: number; yPosition: number; width: number; height: number;
  containerID: number; containerName: string; content: string;
  textColor?: number; isEventCapture: 0 | 1; paddingLength?: number;
  /** The SDK's `z_order_index`: which container draws over which when two share a pixel. */
  zOrderIndex?: number;
};
/**
 * A greyscale pixel block: the SDK's image container, plus the bytes to fill it.
 * `data` is one grey byte per pixel, row-major (the Gray8 form the host takes).
 */
export type ImageBox = {
  xPosition: number; yPosition: number; width: number; height: number;
  containerID: number; containerName: string;
  data: Uint8Array;
  /** The SDK's `z_order_index`; see TextBox. */
  zOrderIndex?: number;
};
export type ListBox = {
  xPosition: number; yPosition: number; width: number; height: number;
  containerID: number; containerName: string; isEventCapture: 0 | 1;
  itemContainer: { itemCount: number; itemName: string[]; isItemSelectBorderEn?: number };
  /** The SDK's `z_order_index`; see TextBox. */
  zOrderIndex?: number;
};
/** One menu row: the label the panel draws and the action a pick on it means. */
export type MenuRow = { label: string; action: Action };

/** A text container filling `region`, inset by the standard padding. */
export function textBoxIn(region: Region, content: string, textColor: number, capture: boolean): TextBox {
  return {
    xPosition: region.x, yPosition: region.y, width: region.width, height: region.height,
    containerID: region.containerID, containerName: region.containerName,
    content, textColor, isEventCapture: capture ? 1 : 0, paddingLength: PAD,
  };
}

/** The page a component hands back: one container of each kind at most, all inside its region. */
export type ComponentDrawing = {
  text?: TextBox;
  list?: ListBox;
  image?: ImageBox;
};

/** Everything a component may read: the widget (which carries the state) and the clock. */
export type ViewState = {
  widget: Widget;
  now: number;
  clockOffsetMs: number;
  opts: PageOptions;
};

/**
 * A component (widget-types.md §1): draw into a region, knowing nothing about the
 * screen it is on. Its opinions are its own content's: `session` is something
 * happening to the widget right now (paused, time's up), `state` is the value it
 * computes across its content, and `overflow` is which way that content continues
 * past the region. Keeping them here means no other module switches over widget
 * types to say what the title band or the gutter shows.
 */
export type Component = {
  session?(state: ViewState): string;
  state(state: ViewState): string;
  overflow?(state: ViewState, region: Region): [boolean, boolean];
  draw(region: Region, state: ViewState): ComponentDrawing;
};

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
  /**
   * The prose the sidebar is hosting for the moment: a peek a row opened, or a summary the
   * widget carries. Set, the panel draws this component instead of the rows, and the body
   * is untouched (widget-types.md §3, §4.7).
   */
  sidebarPeek?: Widget | null;
  /**
   * The prose a `region: 'body'` row opened: it replaces the page rather than the panel,
   * which is the rare case and has to be visible in the data (§4.7). The band describes
   * it the way it describes a peek, because it is the same kind of thing on a bigger
   * rectangle.
   */
  bodyPeek?: Widget | null;
};
