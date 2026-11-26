import type { Action, LensPage, Widget } from '@lod/widget-spec';
import { IDLE_EXAMPLES } from './hints.js';
import type { Home } from './library.js';

/**
 * Everything on glass that belongs to the identity that put it there: the widget and
 * the page it is drawn as, the library home was built from, the row that widget was
 * launched from, a prompt still waiting, and an open sidebar. All of it was module
 * scope with no reset path, so a token change left the previous wearer's widget and
 * library names on glass (JON-101).
 *
 * Making it one object is what makes one reset possible: `resetForToken` rebuilds the
 * whole thing, so a field added here cannot be forgotten by the swap.
 */
export type Confirm = { widgetId: string } & (
  | { gesture: 'press' | 'doublePress' | 'swipeUp' | 'swipeDown'; menuItemId?: undefined; op?: undefined; sidebarRow?: undefined }
  | { menuItemId: number; gesture?: undefined; op?: undefined; sidebarRow?: undefined }
  | { op: Action; gesture?: undefined; menuItemId?: undefined; sidebarRow?: undefined }
  | { sidebarRow: number; gesture?: undefined; menuItemId?: undefined; op?: undefined }
) & {
  label?: string;
  /** The prompt waits on Reset, which the lens applies itself once it is answered. */
  reset?: boolean;
};

export type Session = {
  /** The one UI on glass; null is the home page. */
  widget: Widget | null;
  /** The widget as drawn, selection anchor included: its row order is what is on glass. */
  page: Widget | null;
  /** An index into widget.items: the item a press acts on. */
  selected: number;
  /** The display row the firmware's selection border is on; the wearer acts there. */
  row: number;
  /**
   * The library row the widget on glass was launched from. A launched widget carries a
   * session id of its own, so this is the only thing that says which row to put home's
   * border back on when it closes.
   */
  launchedFrom: { widgetId: string; rowId: string } | null;
  /** The widget the wearer just closed, so a late frame for it cannot pull it back on screen. */
  closedId: string | null;
  /**
   * The page on glass and the widget it was drawn for: the frame plan (render/frames.ts)
   * compares the next page against this one, so a change that keeps the containers is a
   * text upgrade and nothing rebuilds.
   */
  shown: LensPage | null;
  shownId: string;
  /** The widget's sidebar drawn over the body, and the row its border is on. */
  sidebarOpen: boolean;
  sidebarSel: number;
  /**
   * The prose a sidebar row opened, as the server answered it, and the region to draw it in.
   * It is a drawing of that answer, never a state change: nothing about the widget moved.
   */
  peek: { widget: Widget; region: 'sidebar' | 'body' } | null;
  /** A prompt waiting on the next gesture, and the widget that asked for it. */
  pendingConfirm: Confirm | null;
  /** Home's library, and the page identity it was drawn as (the border is absent on purpose). */
  home: Home;
  homeKey: string;
  /** Server clock offset, the hero number on glass, and whether the page carries digits. */
  clockOffset: number;
  /** The number in the image container on glass; null when the page has no digits. */
  shownHero: number | null;
  /** The body text on glass, so a tick that changes nothing pushes nothing. */
  shownBody: string;
  pageHasDigits: boolean;
  expiredOnGlass: boolean;
  /** The mic is open, and a live +1m echo holds the status slot until its time. */
  listening: boolean;
  echo: { status: string; until: number } | null;
  /** Home's rotating example sentence, and the ticker's chain and pulse count. */
  idleIndex: number;
  pulses: number;
  tickGeneration: number;
};

/** The lens before any identity has put anything on glass. */
export function freshSession(): Session {
  return {
    widget: null,
    page: null,
    selected: 0,
    row: 0,
    launchedFrom: null,
    closedId: null,
    shown: null,
    shownId: '',
    sidebarOpen: false,
    sidebarSel: 0,
    peek: null,
    pendingConfirm: null,
    home: { rows: [], border: null, ask: IDLE_EXAMPLES[0] },
    homeKey: '',
    clockOffset: 0,
    shownHero: null,
    shownBody: '',
    pageHasDigits: false,
    expiredOnGlass: false,
    listening: false,
    echo: null,
    idleIndex: 0,
    pulses: 0,
    tickGeneration: 0,
  };
}

export type ResetIO = {
  /** Write the credential the lens presents from here on. An empty token clears it. */
  store(token: string): void;
  /** Stop the old socket before anything new is fetched with the new token. */
  closeSocket(): void;
};

/**
 * The one path a token changes. The socket goes first, so no frame for the old identity
 * can land in the new state; then the token is written; then every piece of state is
 * replaced wholesale rather than cleared field by field, so nothing the last wearer put
 * on glass — widget, page, library, border, prompt, panel — can survive the swap.
 *
 * The caller re-creates the socket and re-fetches; this function is the part that must
 * not be forgotten, so it lives where a test can drive it without a browser.
 */
export function resetForToken(lens: Session, token: string, io: ResetIO): Session {
  io.closeSocket();
  io.store(token);
  return Object.assign(lens, freshSession());
}
