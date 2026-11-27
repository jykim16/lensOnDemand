import { getTextWidth } from '@evenrealities/pretext';
import { bindingsFor } from '../defaults.js';
import { BRIGHTNESS, HINT_ORDER, HINT_SEPARATOR, MAX_HINT_PAIRS, SIDEBAR_VERBS, hintVerb, type GlyphName } from '../lens-style.js';
import type { Action, Gesture, Widget } from '../schema.js';
import { componentFor, view } from './components.js';
import type { Component, PageOptions, Region, TextBox, ViewState } from './regions.js';
import { INDICATOR_MAX_PX, INNER_W, REGIONS, innerWidth, textBoxIn } from './regions.js';
import { SPACE_PX, bandLine, fitWords, glyphFor } from './text.js';
import { childPage, childPages } from './child.js';
import { SIDEBAR_GESTURE, sidebarOf } from './sidebar.js';
import { remainingSec } from './watch.js';

/**
 * The shared chrome every widget wears: the title band with its state indicator, the
 * hint band with the page indicator's gutter, and the lines they are written in. None
 * of it knows which type it is drawing for — the type's component answers what goes in
 * the slot and which way its content runs.
 */

const GESTURE_GLYPH: Record<Gesture, GlyphName> = {
  press: 'press', swipeUp: 'swipeUp', swipeDown: 'swipeDown', doublePress: 'doublePress',
};

/**
 * Which gesture speaks for a group of gestures that reach the same action: the
 * directional one before the click, because a swipe is discoverable without
 * instruction and a click on a page of text is not, and the click before the double
 * click, which is the last of the four a wearer learns. Up before down, because up is
 * the one that leaves a page (glasses-interaction.md §4). Lower wins.
 */
const GESTURE_PREFERENCE: Record<Gesture, number> = {
  swipeUp: 0, swipeDown: 1, press: 2, doublePress: 3,
};

/**
 * Two bindings are the same action when their actions serialise the same: the press and
 * the down swipe hand back equal but separate objects, so they are compared by value and
 * never by identity. Key order is settled first, so an action written with its keys in
 * another order still matches.
 */
function actionKey(action: Action): string {
  return JSON.stringify(action, (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
      : value,
  );
}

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

/**
 * The data state's word for the title slot (widget-types.md §2). It is dated when it
 * is stale, because "the list hasn't synced since I left the house" and "the glasses
 * are broken" are different facts, and `ready` says nothing at all. `unconnected` reads
 * as the fact the wearer can act on, not as the state's own name.
 */
export function dataStateLabel(w: Widget, now = Date.now()): string {
  const data = w.dataState;
  if (!data || data.state === 'ready') return '';
  if (data.state === 'unconnected') return 'not connected';
  if (data.state !== 'stale') return data.state;
  const age = data.asOf ? now - Date.parse(data.asOf) : NaN;
  return Number.isFinite(age) ? `stale · ${ageText(Math.max(0, age))}` : 'stale';
}

/** How old stale data is, in the shortest unit that still says it: `45s`, `2m`, `3h`. */
function ageText(ms: number): string {
  const sec = Math.round(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.round(sec / 60);
  return min < 60 ? `${min}m` : `${Math.round(min / 60)}h`;
}

/**
 * The title band's one state indicator (glasses-interaction.md §1, widget-types.md §2):
 * something happening to the widget first, then the data's state, then the value the
 * type computes across its content. One value, never two, and nothing when the data is
 * fine and the type has nothing to add.
 */
export function stateIndicator(w: Widget, now = Date.now(), clockOffsetMs = 0): string {
  const state = view(w, now, clockOffsetMs);
  const component = componentFor(w);
  return component.session?.(state) || dataStateLabel(w, now) || component.state(state);
}

/** The title band: the widget's name on the left, its one indicator flush right. */
export function titleBand(region: Region, state: ViewState): TextBox {
  const status = state.opts.status ?? stateIndicator(state.widget, state.now, state.clockOffsetMs);
  return textBoxIn(region, titleText(state.widget.title, status, innerWidth(region)), BRIGHTNESS.content, false);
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
 * The child view's band (widget-types.md §4.4): the tap turns the page and the double
 * click is the way back. No back arrow is drawn anywhere, because there is no back
 * button — `2× back` is the whole of the way out, and saying `↑ back` would advertise a
 * swipe that reads as an arrow pointing at nothing.
 */
export function childHint(w: Widget, width = INNER_W): string {
  const pages = childPages(w).length;
  // The tap names a page it will actually turn: on the last page there is no `next` to
  // advertise, so the band says only the way back rather than a verb that does nothing.
  const more = childPage(w) < pages - 1;
  const pairs = [
    ...(more ? [`${glyphFor('press')} next`] : []),
    `${glyphFor('doublePress')} back`,
  ];
  return fitWords(pairs.join(HINT_SEPARATOR), width);
}

/**
 * The hint band, generated from the widget's bindings in a fixed order
 * (tap, ↑, ↓, 2×), at most `MAX_HINT_PAIRS` pairs. The verb is the renderer's, read from
 * the widget's state (lens-style hintVerb), so a paused timer says resume. A widget
 * with nothing bound falls back to the one gesture that always works: hold to ask.
 */
export function hintText(w: Widget, opts: PageOptions = {}, now = Date.now(), clockOffsetMs = 0, width = INNER_W): string {
  if (opts.confirm) return confirmHint(opts.confirm, width);
  // A child view is prose with its own gestures: the press turns the page and the double
  // click pops it, so the band describes that rather than the widget's own bindings.
  if (w.child) return childHint(w, width);
  // Open, the band describes the sidebar rather than the widget: its rows move, go and
  // close, and a row that needs a confirm says so through the same grammar a menu row does.
  const nav = `${glyphFor('swipeUp')} ${glyphFor('swipeDown')}`;
  const back = [nav, `${glyphFor('doublePress')} ${SIDEBAR_VERBS.back}`];
  // A peek is prose at either size: the same band in the panel and when a row replaced the
  // page, because it is the same kind of surface to read.
  // The peek is state, so the band describes it from the widget itself; the options are the
  // override for a caller that already projected it (a page a row replaced).
  if (opts.sidebarPeek || opts.bodyPeek || w.peek) return fitWords(back.join(HINT_SEPARATOR), width);
  if (opts.sidebar) {
    return fitWords([nav, `${glyphFor('press')} ${SIDEBAR_VERBS.go}`, `${glyphFor('doublePress')} ${SIDEBAR_VERBS.close}`]
      .join(HINT_SEPARATOR), width);
  }
  const bound = bindingsFor(w);
  const sidebar = sidebarOf(w);
  const reachable = HINT_ORDER
    // On a widget with a sidebar the double click is the panel's, not a binding of its own.
    .filter((g) => (!sidebar || g !== SIDEBAR_GESTURE) && bound[g] && showsHint(bound[g]!, w, now, clockOffsetMs));
  // One gesture per action: when several reach the same resolved action, the band names
  // only the one a wearer finds without being told, and the rest stay working aliases.
  // Deduping here rather than at each binding keeps it a property of the band: a widget
  // advertises what it can do, once, whatever its bindings happen to double up on.
  const speaker = new Map<string, Gesture>();
  for (const g of reachable) {
    const key = actionKey(bound[g]!);
    const chosen = speaker.get(key);
    if (!chosen || GESTURE_PREFERENCE[g] < GESTURE_PREFERENCE[chosen]) speaker.set(key, g);
  }
  const advertised = new Set(speaker.values());
  const own = HINT_ORDER
    .filter((g) => advertised.has(g))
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
 * Which way the content continues past the region the component drew in
 * (glasses-interaction.md §1): `[above, below]`. The component answers for its own
 * content, so a list's window and a reader's page are counted in one place each.
 */
export function pageIndicatorFor(component: Component, state: ViewState, region: Region): string {
  const [above, below] = component.overflow?.(state, region) ?? [false, false];
  return [above ? glyphFor('triUp') : '', below ? glyphFor('triDown') : ''].filter(Boolean).join(' ');
}

/** The page indicator today's template draws, from the component's opinion of its body. */
export function pageIndicator(w: Widget): string {
  return pageIndicatorFor(componentFor(w), view(w), REGIONS.body);
}

/**
 * The band line: the hint verbs, or a transient line, on the left, and the page
 * indicator flush right. The verbs are fitted to the room the indicator's gutter
 * leaves, and whole pairs are dropped rather than cut, so an indicator can never push
 * a hint off the band or leave a verb half-written.
 */
function hintLine(w: Widget, opts: PageOptions, now: number, clockOffsetMs: number, width: number, indicator: string): string {
  if (!indicator) return hintText(w, opts, now, clockOffsetMs, width);
  const room = Math.max(0, width - getTextWidth(indicator) - SPACE_PX);
  return bandLine(hintText(w, opts, now, clockOffsetMs, room), indicator, width);
}

/** The whole hint band today's template draws: the verbs and the gutter, fitted to the band. */
export function hintBand(w: Widget, opts: PageOptions = {}, now = Date.now(), clockOffsetMs = 0): string {
  return hintLine(w, opts, now, clockOffsetMs, INNER_W, pageIndicator(w));
}

/** The hint band as a container in `region`, with `indicator` in its bottom-right gutter. */
export function hintBandBox(region: Region, state: ViewState, indicator: string): TextBox {
  const line = hintLine(state.widget, state.opts, state.now, state.clockOffsetMs, innerWidth(region), indicator);
  return textBoxIn(region, line, BRIGHTNESS.chrome, false);
}
