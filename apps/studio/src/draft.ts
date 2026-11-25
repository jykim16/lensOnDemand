import {
  fitWords, hintVerb, INDICATOR_MAX_PX, INNER_W, isScoredList, LIMITS, normalize, withDefaults,
  type Gesture, type SavedWidget, type Widget,
} from '@lod/widget-spec';
import { getTextWidth } from '@evenrealities/pretext';
import { HttpError } from './live.js';

/** The gap the title band keeps between the name and its state indicator, in the renderer's font. */
const SPACE_PX = getTextWidth(' ') || 5;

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
 * The widest state indicator this widget's type can put in the title band. A checklist
 * can grow to the whole item cap and a countdown says "time's up" when it runs out, so
 * those are the renderer's own words; a leader's name and score are bounded only by the
 * indicator's share of the band, so they are measured against a sample wider than it.
 */
function widestIndicator(w: Widget): string {
  switch (w.type) {
    case 'countdown':
      return "time's up";
    case 'checklist':
    case 'reader':
      return `${LIMITS.items}/${LIMITS.items}`;
    case 'list':
      return isScoredList(w) ? INDICATOR_SAMPLE : `${LIMITS.items}/${LIMITS.items}`;
    case 'counter':
      return INDICATOR_SAMPLE;
    default:
      return '';
  }
}

/** A label-and-score indicator longer than the band allows, so its measurement is the cap. */
const INDICATOR_SAMPLE = 'playersregistry champion 123456';

/**
 * The room the title band leaves a name, in the lens's own pixels: the band, less the
 * state indicator's widest appearance (never more than its 40% cap), less the gap the
 * band keeps between the two. The space width is the renderer's, from the same font.
 */
export function titleRoom(w: Widget): number {
  const widest = Math.min(getTextWidth(widestIndicator(w)), INDICATOR_MAX_PX);
  return INNER_W - widest - SPACE_PX;
}

/**
 * The name the title band can draw whole. Without a widget this measures against the
 * indicator's full cap, which every type is bounded by; with one, against the widest
 * indicator that widget can actually show. A name that would be cut is refused here
 * rather than saved and truncated on glass.
 */
export function fitsTitle(name: string, w?: Widget): boolean {
  const n = name.trim();
  if (!n || n.length > LIMITS.titleChars) return false;
  return fitWords(n, w ? titleRoom(w) : INNER_W - INDICATOR_MAX_PX - SPACE_PX) === n;
}

/** The longest leading words of a name that the band would draw whole. */
export function fitsAsMuchAs(name: string, w: Widget): string {
  let out = '';
  for (const word of name.trim().split(/\s+/)) {
    const next = out ? `${out} ${word}` : word;
    if (!fitsTitle(next, w)) break;
    out = next;
  }
  return out;
}

/**
 * The saved widget whose name this one would take. One name opens one widget, in the
 * library, on the home page and by voice, so a rename onto a name another entry holds
 * is refused rather than silently making two widgets answer to it.
 */
export function nameClash(name: string, library: LibraryItem[], selfId: string): string | null {
  const n = normalize(name);
  if (!n) return null;
  return library.find((s) => s.id !== selfId && normalize(s.name) === n)?.name ?? null;
}

/**
 * The old name, offered after a rename: the wearer has been asking for this widget by
 * that name, so it is worth keeping as a phrase — but offered, never kept silently,
 * and only while no other widget answers to it.
 */
export function oldNameOffer(
  oldName: string,
  name: string,
  phrases: string[],
  library: LibraryItem[],
  selfId: string,
): string | null {
  const p = spokenPhrase(oldName);
  if (!p || p === normalize(name) || phrases.includes(p)) return null;
  return collisionFor(p, library, selfId) ? null : p;
}

// ---------- saving ----------

/** What the studio posts to save an edit: always the entry it opened. */
export type SaveBody = {
  id: string;
  name: string;
  triggers: string[];
  description: string;
  params: [];
  spec: Record<string, unknown>;
};

export type SavePlan =
  | { ok: true; body: SaveBody; changed: boolean }
  | { ok: false; field: 'name' | 'phrase'; reason: string };

/**
 * A widget as a library entry stores it: session state out (a saved widget opens at
 * its own start), and the saved name written into the title. The glasses draw the
 * spec's title beside the state indicator while voice matches the entry's name, so
 * the two must be the same text or a renamed widget would answer to a name it does
 * not show.
 */
export function definitionFor(w: Widget, name: string): Record<string, unknown> {
  const { id: _id, start: _start, undo: _undo, selected: _selected, savedFrom: _savedFrom, ...spec } = w;
  return { ...spec, title: name.trim() };
}

/** A value as text that does not depend on the order its keys were written in. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/**
 * Would this save write what the editor was handed? A version that climbs on a save the
 * wearer cannot see the difference in makes the library's history lie, so an unchanged
 * edit is not written at all.
 *
 * The comparison is against the definition the editor opened, not the entry's stored
 * spec: opening a widget fills its parameter defaults and its default bindings, so the
 * stored spec and the filled one differ in shape while the widget is the same one.
 */
function noChange(entry: SavedWidget, opened: Record<string, unknown>, body: SaveBody): boolean {
  return entry.name === body.name
    && entry.description === body.description
    && canonical(entry.triggers) === canonical(body.triggers)
    && canonical(entry.params) === canonical(body.params)
    && canonical(opened) === canonical(body.spec);
}

/**
 * What an edit saves, or the one reason it cannot. The body carries the entry's own
 * id, which is what makes this an update of that entry — a save without it would take
 * over whichever entry shares the name, or make a second one — and every refusal is
 * checked before anything is written, so nothing is ever half-saved.
 */
export function planSave(opts: {
  entry: SavedWidget;
  /** The definition the editor opened, so an untouched screen is known to be untouched. */
  opened: Record<string, unknown>;
  name: string;
  triggers: string[];
  description: string;
  widget: Widget;
  library: LibraryItem[];
}): SavePlan {
  const name = opts.name.trim();
  if (!name) {
    return { ok: false, field: 'name', reason: 'Give this widget a name: it is what your glasses answer to.' };
  }
  if (!fitsTitle(name, opts.widget)) {
    const fits = fitsAsMuchAs(name, opts.widget);
    return {
      ok: false,
      field: 'name',
      reason: fits
        ? `The glasses would cut this name short. “${fits}” is as much as fits beside the widget's state.`
        : "The glasses would cut this name short. Try a shorter one.",
    };
  }
  const twin = nameClash(name, opts.library, opts.entry.id);
  if (twin) {
    return {
      ok: false,
      field: 'name',
      reason: `There's already a widget called “${twin}”. One name opens one widget, so give this one a different name.`,
    };
  }
  for (const phrase of opts.triggers) {
    const owner = collisionFor(phrase, opts.library, opts.entry.id);
    if (owner) {
      return { ok: false, field: 'phrase', reason: `“${phrase}” already opens ${owner}. Remove it, or rename that widget.` };
    }
  }
  const body: SaveBody = {
    id: opts.entry.id,
    name,
    triggers: opts.triggers,
    description: opts.description,
    params: [],
    spec: definitionFor(opts.widget, name),
  };
  return { ok: true, body, changed: !noChange(opts.entry, opts.opened, body) };
}

// ---------- the widget's own actions ----------

/** One of the widget's own menu rows. `menuItemId` is the row number the lens sends. */
export type MenuRow = { label: string; menuItemId: number };

/**
 * The widget's own actions, in the order the glasses list them. Only these are a
 * rehearsal: Save, Reset and Close are the widget's life, they belong to the lens and
 * to the studio's own Save button, and testing them here would say nothing about what
 * this draft does.
 */
export function widgetActions(w: Widget): MenuRow[] {
  return (w.menu ?? []).map((m, i) => ({ label: m.label, menuItemId: i + 1 }));
}

// ---------- the rehearsal ----------

export type Pending = {
  /** The word the confirm prompt names ("Archive"). */
  label: string;
  /** What the confirming press repeats. */
  again: WalkInput;
};

export type WalkState = {
  /** The draft as the rehearsal left it. There is no other page to be on: no close. */
  widget: Widget;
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
      // The lens would go home here. There is no home in this view, so it ends at the
      // draft, with the draft untouched.
      return {
        state: { widget: state.widget, pending: null },
        notice: 'On the glasses that closes the widget. Your draft is still here.',
      };
    }
    const issue = answer.wouldCall?.issue;
    return {
      state: { widget: answer.widget ?? state.widget, pending: null },
      notice: answer.dryRun
        ? `Dry run: ${label} was rehearsed, nothing ran.${issue ? ` The tool would reject these arguments: ${issue}.` : ''}`
        : undefined,
    };
  } catch (e) {
    // The widget the person had is still the widget they have.
    return { state: { ...state, pending: null }, error: walkError(e), unsupported: unsupported(e) };
  }
}

/**
 * One input, applied to the draft: a gesture or one of the widget's own rows, always
 * through the backend's stateless draft-action route, which is the only place that
 * knows how a plugin call resolves.
 *
 * Nothing here throws and nothing here loses the draft: a failed call comes back as
 * the state it was called with, plus the reason, and an action that would close the
 * widget on the glasses ends at the draft instead.
 */
export async function walk(state: WalkState, input: WalkInput, send: SendAction): Promise<WalkStep> {
  // A confirm takes the press that answers it — the pad, or the row itself again —
  // and a double press cancels it, which is exactly what the band's prompt promises.
  const answersConfirm = (input.kind === 'gesture' && input.gesture === 'press')
    || (input.kind === 'menu' && input.row.label === state.pending?.label);
  const cancelsConfirm = input.kind === 'gesture' && input.gesture === 'doublePress';
  if (state.pending) {
    if (answersConfirm) return sendStep(state, state.pending.again, send, true);
    if (cancelsConfirm) return { state: { ...state, pending: null } };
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
