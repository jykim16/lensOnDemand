import {
  centre, fitWords, hintVerb, INNER_W, LIFECYCLE_LABELS, LIFECYCLE_RESULT, LIMITS, normalize, startState, withDefaults,
  type Gesture, type Widget,
} from '@lod/widget-spec';
import { HttpError } from './live.js';

/**
 * The create screen's draft logic, with no DOM: what the drafter suggested, what a
 * phrase may be, and the rehearsal of a widget's buttons.
 *
 * Three things come from the backend (the studio-authoring endpoints, agreed with
 * the Worker's own thread): a draft carries `triggers`, a refine takes the draft
 * widget itself, and a draft action applies one input to that widget without
 * touching the glasses. Everything here is shaped around those three answers so
 * the screen only draws.
 */

// ---------- answers ----------

export type DraftAnswer = {
  widget: Widget;
  error?: string;
  /** Spoken phrases for this widget. Absent means an older Worker: seed the fallback. */
  triggers?: string[];
  /** The draft in one sentence, when the drafter wrote one. */
  description?: string | null;
};

export type RefineAnswer = {
  widget: Widget;
  /** The change in one sentence; null or absent falls back to the instruction. */
  description?: string | null;
  /** Phrases for the revised widget, for a draft nobody has edited by hand yet. */
  triggers?: string[];
  error?: string;
};

export type ActionAnswer = {
  /** The resulting widget. The route sends the unchanged draft with `closed`, never null. */
  widget: Widget | null;
  needsConfirm?: boolean;
  /** The call was rehearsed and nothing ran. */
  dryRun?: boolean;
  /** The widget closed: a Close row, an unbound double press, or a cancelled timer. */
  closed?: boolean;
  /** The action exists but could not run, and the draft is unchanged. */
  error?: string;
  wouldCall?: {
    plugin: string;
    tool: string;
    args: Record<string, unknown>;
    /** The tool would reject these arguments; the glaring failure a rehearsal can catch. */
    issue?: string;
  };
};

export type ActionBody = {
  widget: Widget;
  gesture?: Gesture;
  menuItemId?: number;
  selected?: number;
  confirmed?: boolean;
};

/** A saved widget, as far as phrase collisions care. */
export type LibraryItem = { id: string; name: string; triggers: string[] };

export const UNSUPPORTED = 'This host does not have this part of the draft flow yet.';

export function unsupported(e: unknown): boolean {
  return e instanceof HttpError && (e.status === 404 || e.status === 405 || e.status === 501);
}

/**
 * A failed draft action, in the person's words. The draft itself is never the
 * casualty of one: every caller keeps the widget it had.
 */
export function walkError(e: unknown): string {
  if (unsupported(e)) return UNSUPPORTED;
  return e instanceof Error ? e.message : String(e);
}

// ---------- phrases ----------

/** One breath, the same budget as a widget's name: a longer phrase never matches a transcript. */
const PHRASE_CHARS = LIMITS.titleChars;

/**
 * A phrase as the lens hears it (widget-spec normalize: lowercase, punctuation
 * gone, one space between words), cut to a phrase's length at a word boundary.
 * The home page matches this exact text, so this is the form we store.
 */
export function spokenPhrase(raw: string): string {
  const n = normalize(raw);
  if (n.length <= PHRASE_CHARS) return n;
  const cut = n.slice(0, PHRASE_CHARS).replace(/\s+\S*$/, '');
  return cut || n.slice(0, PHRASE_CHARS);
}

/** The saved widget that already answers to this phrase, if any. */
export function collisionFor(phrase: string, library: LibraryItem[], selfId?: string): string | null {
  const p = normalize(phrase);
  if (!p) return null;
  for (const s of library) {
    if (s.id === selfId) continue;
    if ([s.name, ...s.triggers].some((said) => normalize(said) === p)) return s.name;
  }
  return null;
}

/** Ten is the saved-widget schema's cap; the eleventh phrase can't be stored. */
export const MAX_TRIGGERS = 10;

export type PhraseEdit =
  | { ok: true; phrases: string[] }
  | { ok: false; reason: string };

/** Add one phrase, or say why not. The refusal is shown, never a silent drop. */
export function addPhrase(
  phrases: string[],
  raw: string,
  opts: { name: string; library: LibraryItem[]; selfId?: string },
): PhraseEdit {
  const p = spokenPhrase(raw);
  if (!p) return { ok: false, reason: 'Type a phrase first.' };
  if (phrases.length >= MAX_TRIGGERS) return { ok: false, reason: `Ten phrases is the most one widget can keep.` };
  if (phrases.some((t) => normalize(t) === p)) return { ok: false, reason: `“${p}” is already there.` };
  if (normalize(opts.name) === p) return { ok: false, reason: `That's the name: saying it already opens this widget.` };
  const owner = collisionFor(p, opts.library, opts.selfId);
  if (owner) return { ok: false, reason: `“${p}” already opens ${owner}.` };
  return { ok: true, phrases: [...phrases, p] };
}

/** Replace one phrase in place, with the same checks as adding one. */
export function replacePhrase(
  phrases: string[],
  index: number,
  raw: string,
  opts: { name: string; library: LibraryItem[]; selfId?: string },
): PhraseEdit {
  const p = spokenPhrase(raw);
  if (!p) return { ok: false, reason: 'Type a phrase first.' };
  if (phrases.some((t, i) => i !== index && normalize(t) === p)) return { ok: false, reason: `“${p}” is already there.` };
  if (normalize(opts.name) === p) return { ok: false, reason: `That's the name: saying it already opens this widget.` };
  const owner = collisionFor(p, opts.library, opts.selfId);
  if (owner) return { ok: false, reason: `“${p}” already opens ${owner}.` };
  return { ok: true, phrases: phrases.map((t, i) => (i === index ? p : t)) };
}

export type Seed = {
  phrases: string[];
  /** True when these are the drafter's own; false when the studio fell back. */
  fromDrafter: boolean;
};

/**
 * FALLBACK ONLY, and labelled as one wherever it is shown. The phrases a widget
 * should answer to are written by the drafter for that widget; this table is
 * reached only when the host answers without a `triggers` field (an older Worker
 * than the one that added it), and it can only guess at a type's generic verbs.
 */
const FALLBACK_TRIGGERS: Record<Widget['type'], string[]> = {
  countdown: ['start the timer'],
  checklist: ['show my checklist', 'what is left to do'],
  list: ['show my list', 'what is on my list'],
  counter: ['keep score', 'new game'],
  reader: ['show it again'],
  text: ['show it again'],
};

export function fallbackTriggers(w: Widget): string[] {
  const sec = w.countdown?.durationSec ?? 0;
  const out = sec > 0 && w.type === 'countdown'
    ? [sec % 60 === 0 ? `${sec / 60} minute timer` : `${sec} second timer`, ...FALLBACK_TRIGGERS[w.type]]
    : FALLBACK_TRIGGERS[w.type];
  return out;
}

/**
 * The phrases to start from. The drafter's list wins whenever the field is there,
 * even when it is empty: an empty list is the drafter saying none fit, which is
 * not the same answer as a host that has never heard of the field.
 */
export function seedTriggers(answer: Pick<DraftAnswer, 'triggers'>, w: Widget, name: string): Seed {
  const fromDrafter = Array.isArray(answer.triggers);
  const raw = fromDrafter ? answer.triggers! : fallbackTriggers(w);
  const seen = new Set([normalize(name)]);
  const phrases: string[] = [];
  for (const phrase of raw) {
    const p = spokenPhrase(phrase);
    if (!p || seen.has(p)) continue;
    seen.add(p);
    phrases.push(p);
  }
  return { phrases: phrases.slice(0, MAX_TRIGGERS), fromDrafter };
}

// ---------- the name ----------

/**
 * The name the title band can draw whole. The state indicator may claim up to 40%
 * of the band (glasses-interaction.md §1), so the name is measured against what is
 * left with the renderer's own word-boundary fit; a name that would be cut is
 * refused here rather than saved and truncated on glass.
 */
export function fitsTitle(name: string): boolean {
  const n = name.trim();
  if (!n || n.length > LIMITS.titleChars) return false;
  return fitWords(n, INNER_W - Math.round(INNER_W * 0.4)) === n;
}

// ---------- the menu ----------

/** One row of the glasses' menu. `menuItemId` is the widget's own row number. */
export type MenuRow = {
  label: string;
  kind: 'plugin' | 'save' | 'reset' | 'close';
  menuItemId?: number;
};

/**
 * The menu in the lens's order (glasses-interaction.md §4): the widget's own
 * actions first, then Save, Reset, Close. The studio owns the last three, because
 * they are about the widget's life and not about what it holds.
 */
export function rehearsalMenu(w: Widget): MenuRow[] {
  const [save, reset, close] = LIFECYCLE_LABELS;
  return [
    ...(w.menu ?? []).map((m, i): MenuRow => ({ label: m.label, kind: 'plugin', menuItemId: i + 1 })),
    { label: save, kind: 'save' },
    { label: reset, kind: 'reset' },
    { label: close, kind: 'close' },
  ];
}

/** The band's words after a lifecycle action are the lens's own (`LIFECYCLE_RESULT` in widget-spec). */
export const BAND = LIFECYCLE_RESULT;

/** The lens's home page, drawn by the same renderer so a rehearsed Close lands on the real thing. */
export function homeWidget(): Widget {
  const line = centre(fitWords('say what you want, like “12-minute pasta timer”', INNER_W));
  return { id: 'home', type: 'text', title: 'lens on demand', body: `\n\n${line}`, bindings: {} };
}

// ---------- the rehearsal ----------

export type Pending = {
  /** The word the confirm prompt names ("Archive", "Reset"). */
  label: string;
  /** What the confirming press repeats. */
  again: WalkInput | 'reset';
};

export type WalkState = {
  /** What the frame shows, or null for the home page a Close lands on. */
  widget: Widget | null;
  /** What Reset restores: the draft as the drafter last built it. */
  start: Widget;
  /** The confirm the next press answers. */
  pending: Pending | null;
};

export type WalkInput =
  | { kind: 'gesture'; gesture: Gesture }
  | { kind: 'menu'; row: MenuRow };

export type WalkStep = {
  state: WalkState;
  /** A confirm the band is drawing ("tap again to archive"); the caller passes it to the renderer. */
  confirm?: string;
  /** A transient band line. */
  line?: string;
  /** Save is the studio's own: the caller saves, then the band says `saved · <name>`. */
  save?: boolean;
  /** Studio-only words for what glass can't show, such as a dry run. */
  notice?: string;
  error?: string;
  /** The host has no draft-action route: the draft is fine, the rehearsal is not. */
  unsupported?: boolean;
};

export type SendAction = (body: ActionBody) => Promise<ActionAnswer>;

/** The verb a press would perform, for the confirm prompt's grammar. */
function actionLabel(w: Widget, gesture: Gesture): string {
  const bound = withDefaults(w).bindings;
  const action = bound[gesture];
  return action ? hintVerb(action, w) : gesture;
}

function bodyFor(input: WalkInput, confirmed: boolean): Omit<ActionBody, 'widget' | 'selected'> {
  return input.kind === 'menu'
    ? { menuItemId: input.row.menuItemId, confirmed }
    : { gesture: input.gesture, confirmed };
}

/** The word a confirm prompt names for this input. */
function labelFor(w: Widget, input: WalkInput): string {
  return input.kind === 'menu' ? input.row.label : actionLabel(w, input.gesture);
}

async function sendStep(state: WalkState, input: WalkInput, send: SendAction, confirmed = false): Promise<WalkStep> {
  const w = state.widget;
  if (!w) return { state };
  const label = labelFor(w, input);
  try {
    const answer = await send({ widget: w, selected: w.selected ?? 0, ...bodyFor(input, confirmed) });
    if (answer.needsConfirm) {
      return { state: { ...state, pending: { label, again: input } }, confirm: label };
    }
    if (answer.error) {
      // The action is on the draft but cannot run: the draft stays, the reason shows.
      return { state: { ...state, pending: null, widget: answer.widget ?? state.widget }, error: answer.error };
    }
    if (answer.closed) {
      return {
        state: { widget: null, start: state.start, pending: null },
        notice: 'Close puts the home page on the glasses. Your draft is still here.',
      };
    }
    const issue = answer.wouldCall?.issue;
    return {
      state: { widget: answer.widget, start: state.start, pending: null },
      notice: answer.dryRun
        ? `Dry run: ${label} was rehearsed, nothing ran.${issue ? ` The tool would reject these arguments: ${issue}.` : ''}`
        : undefined,
    };
  } catch (e) {
    // The widget the person had is still the widget they have.
    return { state: { ...state, pending: null }, error: walkError(e), unsupported: unsupported(e) };
  }
}

/** Reset back to the draft as it was built: the studio's answer to the lens's Reset. */
function reset(state: WalkState): WalkStep {
  return { state: { widget: state.start, start: state.start, pending: null } };
}

/**
 * One input, applied to the draft. Gestures and the widget's own menu rows go to
 * the backend's stateless draft-action route, which is the only place that knows
 * how a plugin call resolves; Save, Reset and Close are the studio's, because they
 * are the widget's life rather than its content.
 *
 * Nothing here throws and nothing here loses the draft: a failed call comes back
 * as the state it was called with, plus the reason.
 */
export async function walk(state: WalkState, input: WalkInput, send: SendAction): Promise<WalkStep> {
  const resetLabel = LIFECYCLE_LABELS[1];

  // A confirm takes the press that answers it — the pad, or the row itself again —
  // and a double press cancels it, which is exactly what the band's prompt promises.
  const answersConfirm = (input.kind === 'gesture' && input.gesture === 'press')
    || (input.kind === 'menu' && input.row.label === state.pending?.label);
  const cancelsConfirm = input.kind === 'gesture' && input.gesture === 'doublePress';
  if (state.pending) {
    if (answersConfirm) {
      if (state.pending.again === 'reset') return reset(state);
      return sendStep(state, state.pending.again, send, true);
    }
    if (cancelsConfirm) return { state: { ...state, pending: null } };
  }

  if (input.kind === 'menu') {
    const { row } = input;
    if (row.kind === 'save') return { state, save: true };
    if (row.kind === 'close') {
      return {
        state: { widget: null, start: state.start, pending: null },
        notice: 'Close puts the home page on the glasses. Your draft is still here.',
      };
    }
    if (row.kind === 'reset') {
      // What Reset restores is the state the draft opened with, so "nothing to reset"
      // means that state has not moved — the same comparison the lens makes.
      const moved = state.widget && JSON.stringify(startState(state.widget)) !== JSON.stringify(startState(state.start));
      if (!moved) return { state, line: BAND.nothingToReset };
      return { state: { ...state, pending: { label: resetLabel, again: 'reset' } }, confirm: resetLabel };
    }
    return sendStep(state, input, send);
  }

  return sendStep(state, input, send);
}

/** The row a tap on the preview moves the border to: selection is not an action. */
export function selectRow(w: Widget, row: number): Widget {
  return { ...w, selected: row };
}

// ---------- refine ----------

export type SendRefine = (body: { widget: Widget; instruction: string }) => Promise<RefineAnswer>;

export type RefineOutcome =
  | { ok: true; widget: Widget; sentence: string; triggers?: string[] }
  | { ok: false; widget: Widget; error: string; unsupported: boolean };

/**
 * One sentence in, one sentence out. The draft comes back revised, or the draft
 * comes back exactly as it was with the reason: a failed refine is a message, not
 * a lost draft. The sentence is the backend's own restatement where it gives one,
 * because the studio cannot write a fair summary of a widget it did not build.
 */
export async function refine(current: Widget, instruction: string, send: SendRefine): Promise<RefineOutcome> {
  try {
    const answer = await send({ widget: current, instruction });
    if (answer.error || !answer.widget) {
      return { ok: false, widget: current, error: answer.error ?? 'The revision came back empty.', unsupported: false };
    }
    return {
      ok: true,
      widget: answer.widget,
      sentence: answer.description?.trim() || instruction.trim(),
      triggers: answer.triggers,
    };
  } catch (e) {
    return { ok: false, widget: current, error: walkError(e), unsupported: unsupported(e) };
  }
}
