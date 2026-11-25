import { isLifecycle, menuRows, type Action, type MenuRow, type SidebarRow, type Widget } from '@lod/widget-spec';

/**
 * The voice matcher (glasses-interaction.md §4): what the mic heard becomes one
 * action on the widget that is open.
 *
 * It matches on the widget's own vocabulary — its plugin rows, its menu labels and
 * the three lifecycle ops, with the synonym table below — and never on free-text
 * similarity. A verb the widget has no action for is a non-match, not a guess, so a
 * widget that is open never silently becomes a different widget; the only escape is
 * an explicit create intent, which closes first.
 */
export type VoiceTurn =
  /** Home: build whatever was said. With a widget open: the explicit escape, close then create. */
  | { kind: 'create'; text: string }
  /** A menu row: a plugin action, or Save, Reset, Close. */
  | { kind: 'row'; row: MenuRow }
  /** A sidebar row, while the panel is open: its labels are the vocabulary first (§2). */
  | { kind: 'sidebar'; at: number; row: SidebarRow }
  /** A bound widget op the menu has no row for: a number said to a countdown. */
  | { kind: 'op'; action: Action }
  /** Yes or no to the confirm prompt that is waiting. */
  | { kind: 'confirm'; answer: boolean }
  /** Nothing here acts on that: the widget stays as it is. */
  | { kind: 'none' };

/** Words that carry no action, so a label or a phrase is matched on the rest. */
const STOPWORDS = new Set(['a', 'an', 'the', 'it', 'this', 'that', 'to', 'as', 'of', 'on', 'my', 'now', 'please']);

/** Every word of a phrase, in any order, and tolerant of a plural: "archive it" hits "Archive". */
function hasPhrase(said: string[], phrase: readonly string[]): boolean {
  return phrase.every((want) => said.some((token) => sameWord(token, want)));
}

const sameWord = (said: string, want: string) =>
  said === want || said === `${want}s` || want === `${said}s` || said === `${want}ed` || said === `${want}ing`;

function tokens(text: string): string[] {
  return text.toLowerCase().replace(/[^\p{L}\p{N}' ]+/gu, ' ').split(/\s+/).filter(Boolean);
}

/** The three constants, as the type the synonym table is keyed by. */
type Lifecycle = 'widget.save' | 'widget.reset' | 'widget.close';

/** The extra things people say for the three constants; the labels themselves match too. */
const LIFECYCLE_SYNONYMS: Record<Lifecycle, readonly (readonly string[])[]> = {
  'widget.save': [['save'], ['keep'], ['store']],
  'widget.reset': [['reset'], ['restart'], ['start', 'over'], ['clear']],
  'widget.close': [['close'], ['dismiss'], ['done'], ['back'], ['exit']],
};

/** An explicit request for a different widget: the one way a widget open may stop being that widget. */
const CREATE_INTENT: readonly (readonly string[])[] = [
  ['new'], ['another'], ['instead'], ['something', 'else'], ['one', 'more'], ['different'],
];

/** Confirmation phrases answer the pending confirm the way a click does. */
const YES: readonly (readonly string[])[] = [['yes'], ['yeah'], ['yep'], ['again'], ['do', 'it'], ['confirm'], ['ok'], ['okay'], ['sure']];
const NO: readonly (readonly string[])[] = [['no'], ['nope'], ['cancel'], ['stop'], ['never', 'mind'], ['forget', 'it']];

function confirmAnswer(said: string[]): boolean | null {
  if (YES.some((p) => hasPhrase(said, p))) return true;
  if (NO.some((p) => hasPhrase(said, p))) return false;
  return null;
}

const NUMBERS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fortyfive: 45, fifty: 50, sixty: 60, ninety: 90,
};
const UNITS: Record<string, number> = { second: 1, sec: 1, minute: 60, min: 60, hour: 3600, hr: 3600 };
/** Says the number is a subtraction: "two minutes less", "minus a minute". */
const SUBTRACT = ['less', 'minus', 'shorten', 'subtract', 'off', 'remove', 'fewer'];

/**
 * A number said to a countdown is a timer change ("two more minutes" → +120 s),
 * because that is the one widget family where the number is the action. Nothing
 * else on glass takes a bare number, so a number anywhere else is a non-match.
 */
function timerChange(said: string[], w: Widget): number | null {
  if (w.type !== 'countdown') return null;
  const digits = said.find((t) => /^\d+$/.test(t));
  const word = said.find((t) => NUMBERS[t] != null);
  const amount = digits != null ? Number(digits) : word != null ? NUMBERS[word]! : null;
  if (amount == null) return null;
  const unitToken = said.find((t) => Object.keys(UNITS).some((u) => sameWord(t, u)));
  if (!unitToken) return null;
  const unit = UNITS[Object.keys(UNITS).find((u) => sameWord(unitToken, u))!]!;
  const seconds = Math.round(amount * unit);
  return SUBTRACT.some((t) => said.includes(t)) ? -seconds : seconds;
}

function labelMatches(said: string[], label: string): boolean {
  const words = tokens(label).filter((w) => !STOPWORDS.has(w));
  return words.length > 0 && hasPhrase(said, words);
}

/** The row a transcript names: the widget's own commands first, then Save, Reset and Close. */
function matchRow(said: string[], w: Widget): MenuRow | null {
  for (const row of menuRows(w)) {
    if (!isLifecycle(row.action) && labelMatches(said, row.label)) return row;
  }
  for (const row of menuRows(w)) {
    if (!isLifecycle(row.action)) continue;
    const synonyms = LIFECYCLE_SYNONYMS[row.action.op as Lifecycle];
    if (labelMatches(said, row.label) || synonyms.some((p) => hasPhrase(said, p))) return row;
  }
  return null;
}

/**
 * The row a transcript names while the sidebar is open. Its actions come first because
 * this is the surface the wearer opened. `more…` is the exception and is matched last of
 * everything (§4 order, plus it here): "more" is an ordinary word — "one more" is a create
 * intent, not a trip to the menu — so the overflow row only answers an utterance nothing
 * else claimed.
 */
function matchSidebarRow(said: string[], rows: SidebarRow[]): { at: number; row: SidebarRow } | null {
  for (const row of rows) {
    if (row.action?.op !== 'sidebar.more' && labelMatches(said, row.label)) return { at: rows.indexOf(row), row };
  }
  return null;
}

/** The overflow row, when the utterance names nothing else. */
function matchMore(said: string[], rows: SidebarRow[]): { at: number; row: SidebarRow } | null {
  const more = rows.find((r) => r.action?.op === 'sidebar.more');
  return more && labelMatches(said, more.label) ? { at: rows.indexOf(more), row: more } : null;
}

/**
 * One utterance against the UI that is open. On home every utterance creates; with a
 * widget open it is scoped to that widget, in the order §4 puts them: the pending
 * confirm, then the sidebar's own rows while it is open (§2), a countdown's number, an
 * explicit create intent, then the widget's own vocabulary.
 */
export function matchVoice(
  text: string,
  w: Widget | null,
  opts: { confirming?: boolean; sidebar?: SidebarRow[] } = {},
): VoiceTurn {
  const said = tokens(text);
  if (!said.length) return { kind: 'none' };
  if (!w) return { kind: 'create', text };
  if (opts.confirming) {
    const answer = confirmAnswer(said);
    if (answer != null) return { kind: 'confirm', answer };
  }
  const panel = opts.sidebar ? matchSidebarRow(said, opts.sidebar) : null;
  if (panel) return { kind: 'sidebar', ...panel };
  const seconds = timerChange(said, w);
  if (seconds != null) return { kind: 'op', action: { op: 'timer.add', seconds } };
  if (CREATE_INTENT.some((p) => hasPhrase(said, p))) return { kind: 'create', text };
  const row = matchRow(said, w);
  if (row) return { kind: 'row', row };
  const more = opts.sidebar ? matchMore(said, opts.sidebar) : null;
  return more ? { kind: 'sidebar', ...more } : { kind: 'none' };
}
