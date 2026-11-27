import { LIMITS, SELECTED_COUNTER, type Action, type Gesture, type Widget } from './schema.js';
import { itemDomain, itemValue } from './domains.js';

/**
 * Lens design rules (LENS-6 section 3). The renderer and apps/lens read these
 * instead of magic numbers. Glyphs were checked against the G2 font in the
 * Even Hub simulator 0.9.5: ✓ (U+2713) and ✕ (U+2715) have no glyph, so done
 * and error use ● and × instead.
 */

/** textColor levels: 4 the one focal value, 3 content, 2 secondary, 1 chrome. */
export const BRIGHTNESS = { focal: 4, content: 3, secondary: 2, chrome: 1, off: 0 } as const;
export type Brightness = (typeof BRIGHTNESS)[keyof typeof BRIGHTNESS];

/** Whole rows the body may hold; never render a partial row. */
export const MAX_BODY_ROWS = 6;

/**
 * The green a lens pixel shows for each brightness level, read off the
 * simulator's framebuffer (v0.9.5 exports a constant green with the level in
 * alpha: 255 / 230 / 197 / 179 over black). Previews and mocks draw these
 * instead of inventing their own greens, so a preview frame can be compared
 * with a glass frame pixel for pixel.
 */
export const LENS_GREEN: Record<Brightness, string> = {
  4: '#00ff00',
  3: '#00e600',
  2: '#00c500',
  1: '#00b300',
  0: '#000000',
};

/** Non-selected list rows: the firmware dims them to a fixed level (alpha 131), whatever textColor they carry. */
export const LENS_DIM_GREEN = '#008300';

export function greenFor(level: number | undefined): string {
  const clamped = Math.min(BRIGHTNESS.focal, Math.max(BRIGHTNESS.off, Math.round(level ?? BRIGHTNESS.content)));
  return LENS_GREEN[clamped as Brightness];
}

/** Glyphs the G2 font renders, with the ASCII word to use where a glyph can't go. */
export const GLYPHS = {
  press: { glyph: 'tap', ascii: 'tap' },
  swipeUp: { glyph: '↑', ascii: 'up' },
  swipeDown: { glyph: '↓', ascii: 'dn' },
  /**
   * The page indicator's triangles (glasses-interaction.md §1). Measured in the Even
   * Hub simulator 0.9.5 and in @evenrealities/pretext 0.1.4: the font has both, with a
   * 20 px advance each against 4 px for a codepoint it lacks, and the simulator draws
   * them as filled triangles rather than its placeholder box. That is evidence, not
   * proof — the simulator re-implements font rendering — so the ASCII fallbacks stay
   * beside them, and a glass-side surprise is this table's edit, not the renderer's.
   */
  triUp: { glyph: '▲', ascii: '^' },
  triDown: { glyph: '▼', ascii: 'v' },
  doublePress: { glyph: '2×', ascii: '2x' },
  hold: { glyph: 'hold', ascii: 'hold' },
  done: { glyph: '●', ascii: '[x]' },
  open: { glyph: '○', ascii: '[ ]' },
  error: { glyph: '×', ascii: 'x' },
  listening: { glyph: '●', ascii: '*' },
  thinking: { glyph: '…', ascii: '...' },
  ellipsis: { glyph: '…', ascii: '...' },
  railOn: { glyph: '━', ascii: '=' },
  railOff: { glyph: '─', ascii: '-' },
  /**
   * The border's stand-in in a text host (widget-types.md §4.5): a text body has no
   * firmware selection, so the selected row carries our own mark instead. It is a
   * single angle quote rather than an arrow or a tick, so it reads as "you are here"
   * and cannot be mistaken for the page indicator's triangles.
   *
   * Measured, not assumed (the ✓/✕ mistake): @evenrealities/pretext gives it an 8 px
   * advance against 4 px for a codepoint the font lacks, and the Even Hub simulator 0.9.5
   * draws it — LVGL logs `glyph dsc. not found` for U+25B8, U+2715 and U+2713 in the same
   * frame and never for U+203A. `>` stays beside it, as every glyph here does, so a glass
   * surprise is a table edit.
   */
  cursor: { glyph: '›', ascii: '>' },
} as const;
export type GlyphName = keyof typeof GLYPHS;

export function glyph(name: GlyphName, ascii = false): string {
  return ascii ? GLYPHS[name].ascii : GLYPHS[name].glyph;
}

/** Order gestures appear in the hint band. */
export const HINT_ORDER: readonly Gesture[] = ['press', 'swipeUp', 'swipeDown', 'doublePress'];
/**
 * One pair per gesture at most, which is the four the band may advertise
 * (glasses-interaction.md §4). The width loop still drops pairs a band cannot hold, so
 * this is a bound rather than a promise: a figure declares four, a list one.
 */
export const MAX_HINT_PAIRS = 4;
export const HINT_SEPARATOR = '  ·  ';

/**
 * One lowercase verb (or short value) per op, for `glyph verb` hint pairs.
 *
 * Where the op's effect depends on the widget's own state, the verb follows that
 * state and not the op: a press bound to timer.pause resumes a paused timer, a
 * toggle unchecks the item the wearer is already on, and a point names the player
 * it goes to. Every surface asks here, so the hint band and the studio's gesture
 * keys cannot disagree.
 */
export function hintVerb(action: Action, w?: Widget): string {
  switch (action.op) {
    case 'timer.pause':
    case 'timer.resume': return w?.countdown?.paused ? 'resume' : 'pause';
    /** The stopwatch's one press says what it will do: start from rest, resume, or stop. */
    case 'timer.toggle': {
      const sw = w?.countdown?.stopwatch;
      if (sw?.since) return 'pause';
      return (sw?.elapsedMs ?? 0) > 0 ? 'resume' : 'start';
    }
    case 'timer.lap': return 'lap';
    case 'timer.cancel': return 'cancel';
    case 'timer.add': {
      const s = action.seconds;
      const v = s % 60 === 0 ? `${Math.abs(s / 60)}m` : `${Math.abs(s)}s`;
      return (s < 0 ? '-' : '+') + v;
    }
    /** A preset names the duration it sets, not a delta: `set 5m`. */
    case 'timer.set': {
      const s = action.seconds;
      return `set ${s % 60 === 0 ? `${s / 60}m` : `${s}s`}`;
    }
    case 'item.toggle': return w?.items?.[w.selected ?? 0]?.done ? 'uncheck' : 'check';
    case 'item.open':
    case 'view.open': return 'open';
    case 'view.close': return 'back';
    /**
     * The generic step names whatever the domain makes it: a bool checks or unchecks
     * (the press follows the value the wearer can see), a range says the step it takes,
     * and an enum goes to the next option or back to the previous one.
     */
    case 'value.next':
    case 'value.prev': {
      const item = w?.items?.[w.selected ?? 0];
      const domain = item ? itemDomain(item) : undefined;
      const forward = action.op === 'value.next';
      if (domain?.kind === 'bool') return item && itemValue(item) === true ? 'uncheck' : 'check';
      if (domain?.kind === 'range') {
        const step = forward ? domain.step : -domain.step;
        return step < 0 ? String(step) : `+${step}`;
      }
      return forward ? 'next' : 'back';
    }
    case 'value.set': return 'set';
    case 'selection.move': return action.delta < 0 ? 'up' : 'down';
    case 'data.refresh': return 'refresh';
    /** The unconnected widget's one press: it opens the connection its row names. */
    case 'plugin.connect': return 'connect';
    case 'item.add': return action.delta < 0 ? String(action.delta) : `+${action.delta}`;
    case 'counter.add': {
      const base = action.delta < 0 ? String(action.delta) : `+${action.delta}`;
      // Name the player the point goes to, when the action names one: "+1 priya".
      const counters = w?.counters ?? [];
      const at = action.counterId === SELECTED_COUNTER ? (w?.selected ?? 0) : counters.findIndex((c) => c.id === action.counterId);
      const label = (at != null ? counters[at]?.label : undefined)?.trim();
      return label ? `${base} ${label}` : base;
    }
    case 'counter.undo': return 'undo';
    /**
     * A page turn is a page turn: `prev` and `next`, never `back`. `back` is the way out
     * of a child view (view.close) and nothing else, because a reader that says `↑ back`
     * advertises a swipe that reads as an arrow pointing off the widget
     * (widget-types.md §4.5: no back arrow is ever drawn). On a stopwatch the pages are
     * its laps, newest at the bottom, so up is back in time.
     */
    case 'page.next': return w?.countdown?.mode === 'stopwatch' ? 'older' : 'next';
    case 'page.prev': return w?.countdown?.mode === 'stopwatch' ? 'newer' : 'prev';
    case 'widget.save': return 'save';
    case 'widget.reset': return 'reset';
    case 'widget.close': return 'close';
    case 'plugin.call': return 'run';
    case 'sidebar.more': return 'more';
  }
}

/**
 * The three lifecycle rows, always present and always last in a widget's menu, in
 * this order (glasses-interaction.md section 3). Close is last so a reflex
 * menu-press-then-click cannot close the widget.
 */
export const LIFECYCLE_LABELS = ['Save', 'Reset', 'Close'] as const;

/**
 * What the hint band says when a lifecycle action finishes. Save names the widget by
 * its title, because that is the name it is stored under: there is no text input on
 * glass, and the studio is where a person renames it. `saved` and `savedAgain` are
 * told apart by whether the widget was already in the library.
 *
 * Save can refuse, and the two refusals are not the same sentence: a widget with
 * nothing in it is `nothingToSave`, while a live read with nothing durable behind it
 * is `liveView` (nothing sends that today; it stays the line if a widget ever does).
 * The route sends a `reason` code and SAVE_REFUSAL below is the map from code to line,
 * so the lens renders the right one instead of one refusal line for both.
 */
export const LIFECYCLE_RESULT = {
  saved: (name: string) => `saved · ${name}`,
  savedAgain: (name: string) => `saved again · ${name}`,
  nothingToSave: "can't save this · it's empty",
  liveView: "can't save this · it's a live view",
} as const;

/** The `reason` a refused Save carries, and the band line each one means. */
export const SAVE_REFUSAL = {
  no_widget: 'nothing is open to save',
  nothing_to_save: LIFECYCLE_RESULT.nothingToSave,
  live_view: LIFECYCLE_RESULT.liveView,
} as const;
export type SaveRefusal = keyof typeof SAVE_REFUSAL;

/** How long a lifecycle result holds the band: a done one for 3 s, a refusal for 4 s. */
export const LIFECYCLE_REPORT_MS = { done: 3000, refused: 4000 } as const;

/**
 * A sidebar row that is not an action: `more…` sends the wearer to the menu, which is the
 * complete list of what the widget can do. It says where to look rather than claiming to
 * open a menu the app cannot open (glasses-interaction.md §2).
 */
export const SIDEBAR_RESULT = { more: `menu${HINT_SEPARATOR}for more actions` } as const;

/**
 * The verbs the open panel's band uses (glasses-interaction.md §2). At the list level the
 * press goes and the double click closes; inside a peek the press pages the prose, which
 * the directional pairs already name, so it is a working alias rather than a second verb
 * on the band, and the double click goes back to the panel's list.
 */
export const SIDEBAR_VERBS = { go: 'go', close: 'close', back: 'back' } as const;

/**
 * A component with no rows to draw: a list whose filter matched nothing. It is not a failure
 * and not a spinner — the wearer chose a filter and the answer is that nothing is in it — so
 * it is one secondary line, the same posture as `loading` (widget-types.md §2).
 */
export const NO_ROWS_LINE = 'nothing here';

/** A widget-open utterance that names no action: the widget is left alone and says so. */
export const NO_MATCH_RESULT = `${GLYPHS.error.glyph} nothing here for that${HINT_SEPARATOR}menu`;

/**
 * The home page (glasses-interaction.md §3, "Home with a library"). Home is not a
 * widget, so its name is a constant rather than a title someone saved, and its band
 * says what a wearer can do there and nothing else: it is the one screen where the
 * hint names hold, because home has no menu to name.
 */
export const HOME_TITLE = 'lens on demand';

/** Saved widgets home draws, at most: the row cap the home payload and the widget schema share. */
export const HOME_LIBRARY_MAX = LIMITS.items;

/** The state indicator when something is saved: the count, never a name (the rows say those). */
export const HOME_STATE_SAVED = (count: number) => `${count} saved`;

/** Home's band with nothing saved: the ask posture, and nothing else to learn. */
export const HOME_HINT = `${GLYPHS.hold.glyph} ask`;

/** Home's band with rows: the border moves, a press opens, hold still asks. */
export const HOME_HINT_ROWS = `${GLYPHS.swipeUp.glyph} ${GLYPHS.swipeDown.glyph}${HINT_SEPARATOR}${GLYPHS.press.glyph} open${HINT_SEPARATOR}${GLYPHS.hold.glyph} ask`;

/**
 * Launching a row whose widget is no longer in the library: the send route answers
 * 404, the lens refreshes the rows and says this in the band. It names the widget,
 * because the wearer pressed a row and that row is the thing that disappeared.
 */
export const LIBRARY_RESULT = {
  gone: (name: string) => `${GLYPHS.error.glyph} ${name} is gone`,
  /**
   * The library could not be read: the route answered something the lens cannot map.
   * Home keeps the rows it has rather than drawing an empty list, because "nothing is
   * saved" is something the wearer did and this is something that broke.
   */
  unreadable: `${GLYPHS.error.glyph} couldn't read your saved widgets`,
} as const;

/**
 * What the hint band says about data that did not arrive (widget-types.md §2). A first
 * load that fails is not an error page: the widget keeps the start-state rows its
 * definition knows and the band names the failure once, for a refusal's 4 s, then the
 * title's `stale` carries it. The reason follows the colon so the actionable half of a
 * plugin's message survives the band's fit ("Gmail needs reconnecting…").
 */
export const DATA_RESULT = {
  loadFailed: (reason: string) => `${GLYPHS.error.glyph} couldn't load${HINT_SEPARATOR}${reason}`,
} as const;

/**
 * The pairing state of home (glasses-interaction.md §3): what home shows when the lens
 * has nothing to launch. It is a state of home, not a fourth screen, so it wears the same
 * bands at the same geometry, and it never advertises hold — hold creates nothing here,
 * and `hold  ask` would be the exact lie the hint language exists to prevent. The glasses
 * have no text input either, so the band says the phone is where the code goes.
 */
export const PAIRING = {
  /** The title's state slot: the most important fact in the slot a wearer already checks. */
  state: 'not paired',
  /** A successful redemption, held in the same slot for a beat so the switch is not silent. */
  paired: 'paired',
  ask: 'pair this device',
  where: 'enter the code in the even app',
  hint: 'waiting for the phone',
} as const;

/**
 * One line per refusal the pair route answers, in the hint band's error grammar (the band
 * adds the glyph, because `✕` has no glyph in the G2 font). `unpaired` is a 401 on a lens
 * that was paired before: a different fact from being offline, and the opposite response.
 */
export const PAIRING_FAILURE = {
  unknown: 'that code doesn\'t exist',
  used: 'that code was already used',
  expired: 'that code expired',
  unpaired: 'this device was unpaired',
  /** The route or the network gave nothing to name: said plainly, never invented. */
  failed: 'couldn\'t reach the studio',
} as const;

/**
 * The phone's side of the same screen (Eyes, 2026-11-25). The Even app's WebView is a
 * phone, so it has a keyboard the glasses do not: the field, not the glass, is where the
 * code is typed. Its result lines match the glass by meaning and not word for word,
 * because the phone has room for the next step and the glass does not. Both surfaces'
 * words live here, under one author, so they cannot drift into saying different things
 * about the same failure.
 */
export const PAIRING_PHONE = {
  heading: 'pair this lens',
  sub: 'Get a code in the Telegram studio, then enter it here.',
  label: 'pair code',
  /** A real Crockford code, so the field teaches the alphabet's shape without a paragraph. */
  placeholder: 'k7qm-2x9d',
  submit: 'pair',
  /** The busy label, with the field disabled: the label is the progress, not a spinner. */
  busy: 'pairing…',
  success: 'Paired. Look at your glasses.',
} as const;

/** What the phone says when a redemption is refused, one line per reason. */
export const PAIRING_PHONE_RESULT = {
  unknown: 'That code doesn\'t exist. Check all eight characters.',
  used: 'That code has already been used. Get a new one from the studio.',
  expired: 'That code expired. Get a new one from the studio.',
  /** A lens that was paired and is not any more: said the moment it happens. */
  unpaired: 'This lens was unpaired. Enter a new code to pair it again.',
  /** The route or the network gave nothing to name; the phone says that rather than nothing. */
  failed: 'Couldn\'t reach the studio. Try again.',
} as const;

/** Time's up: 1 Hz between focal and chrome for 10 s, then steady focal. Never 0, so the digits stay readable. */
export const TIMES_UP_PULSE = {
  on: BRIGHTNESS.focal,
  off: BRIGHTNESS.chrome,
  periodMs: 1000,
  durationMs: 10_000,
  settle: BRIGHTNESS.focal,
} as const;
