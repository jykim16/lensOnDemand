import { z } from 'zod';
import {
  FIGURE_MODES, GESTURES, LIMITS, SIDEBAR_SELECT_FIELDS, WIDGET_TYPES, WidgetSchema, connectLabel,
  type Action, type Domain, type Sidebar, type ViewRef, type Widget,
} from './schema.js';
import { createWidget } from './ops.js';
import { withDefaults } from './defaults.js';
import { hintVerb } from './lens-style.js';

/**
 * The agent's outputType.
 *
 * OpenAI structured outputs in strict mode want every property required (use
 * null for "absent"), no open-ended records, and an object at the root. The
 * runtime WidgetSchema has optional fields, a record of bindings and free-form
 * plugin args, so the agent fills this stricter twin and toWidget() converts
 * it. The backend then re-checks the result with WidgetSchema.
 */

const n = <T extends z.ZodType>(t: T) => t.nullable();

/**
 * The formats a row may name (widget-types.md §4.3), as the model's own menu. It is the
 * registry's key list and a test holds the two together: a name the output type accepts but
 * `formats.ts` does not draw would be a cell that silently falls back, and a format the
 * registry draws but the model cannot name is an experience only a fixture can reach.
 */
export const AGENT_FORMATS = [
  'glyphPair', 'integer', 'pips', 'letter', 'bar', 'clock', 'duration', 'percent', 'enumLabel',
] as const;

/** A value the strict twin can carry: the same union the runtime row holds. */
const AgentValueSchema = z.union([z.string(), z.number(), z.boolean()]);

/**
 * A row's domain (§4.1), flattened for strict mode: one object, `kind` picking the shape, and
 * every field present so the model always emits it. `min`/`max`/`step` belong to `range`,
 * `options` to `enum`, and `wrap` to either — the conversion in `toWidget` reads only the
 * fields the kind owns, so an irrelevant null costs the widget nothing.
 */
export const AgentDomainSchema = z.object({
  kind: z.enum(['bool', 'range', 'enum']).describe(
    'bool: a check or a switch. range: a number between min and max, moved by step. enum: a closed menu of options',
  ),
  min: n(z.number()).describe('range only; null otherwise'),
  max: n(z.number()).describe('range only; null otherwise'),
  step: n(z.number()).describe('range only, above zero; null otherwise'),
  wrap: n(z.boolean()).describe('range or enum: past the last value, continue at the first; null to stop at the end'),
  options: n(
    z.array(
      z.object({
        id: z.string().describe('the value the row holds'),
        label: z.string().describe('what the option is called on glass'),
        glyph: n(z.string()).describe('one character to draw instead of the word, when the font has it; null otherwise'),
      }),
    ),
  ).describe('enum only: the menu, in order; null otherwise'),
});
export type AgentDomain = z.infer<typeof AgentDomainSchema>;

/**
 * The prose a row opens (§4.4, and a sidebar row's peek §4.7): the child view's own text, so
 * nothing has to be fetched to open it. `pages` is how a reader is authored one page at a
 * time; `body` is one block of prose.
 */
export const AgentViewRefSchema = z.object({
  title: n(z.string()).describe('the title band while the prose shows; null keeps the widget’s title'),
  body: n(z.string()).describe('one page of prose; null when pages is set'),
  pages: n(z.array(z.string())).describe('the prose one page at a time; null when body is set'),
  target: n(z.enum(['sidebar', 'body'])).describe(
    'where a press shows this prose: "sidebar" puts it in the panel (a deck answers on the card), "body" replaces the page; null is the page',
  ),
});
export type AgentViewRef = z.infer<typeof AgentViewRefSchema>;

export const AgentActionSchema = z.discriminatedUnion('op', [
  z.object({ op: z.enum(['timer.pause', 'timer.resume', 'timer.cancel']) }),
  z.object({ op: z.literal('timer.toggle') }).describe('a stopwatch’s one press: starts it, pauses it, resumes it'),
  z.object({ op: z.literal('timer.add'), seconds: z.number().int() }).describe(
    'moves a countdown by seconds, negative to take time off: the ramp (+1m, -1m)',
  ),
  z.object({ op: z.literal('timer.set'), seconds: z.number().int() }).describe(
    'starts a countdown over at this duration: a preset row (1 min, 5 min, 25 min)',
  ),
  z.object({ op: z.literal('timer.lap') }).describe('a stopwatch records a lap at the press'),
  z.object({ op: z.enum(['item.toggle', 'item.open']) }),
  z.object({ op: z.literal('item.add'), delta: z.number().int() }).describe(
    'adds delta to the selected row\'s value: press delta 1, doublePress delta -1',
  ),
  z.object({ op: z.enum(['value.next', 'value.prev']) }).describe(
    'moves the selected row forward or back inside its domain: checks a bool, +/- step a range, next/previous an enum',
  ),
  z.object({ op: z.literal('counter.add'), counterIndex: z.number().int(), delta: z.number().int() }).describe(
    'legacy counter widgets only; score a list row with item.add instead',
  ),
  z.object({ op: z.literal('counter.undo') }),
  z.object({ op: z.enum(['page.next', 'page.prev']) }),
  z.object({ op: z.literal('data.refresh') }).describe('asks the widget’s source again: the refresh row of a sidebar'),
  z.object({ op: z.literal('plugin.connect'), plugin: z.string() }).describe(
    'opens a plugin’s connection: the one press of a widget whose source is not connected, never a read',
  ),
  z.object({
    op: z.literal('plugin.call'),
    plugin: z.string(),
    tool: z.string(),
    argsJson: z.string().describe('JSON object of tool args; may use "$selected.ref"'),
    confirm: z.boolean(),
  }),
]);
export type AgentAction = z.infer<typeof AgentActionSchema>;

export /** A row of the sidebar (§3, §4.7): a command, a peek, or a row that points a field. */
const AgentSidebarRowSchema = z.object({
  label: z.string(),
  action: n(AgentActionSchema).describe('what the press runs; null when the row opens prose or only selects'),
  open: n(AgentViewRefSchema).describe('the prose this row shows in the panel (the peek); null when it acts'),
  region: n(z.enum(['sidebar', 'body'])).describe(
    'where that prose goes: "sidebar" (the peek) or "body" for the rare row that deliberately replaces the page; null means the sidebar',
  ),
  value: n(AgentValueSchema).describe(
    'what a select row points its field at; null means the row’s place in the panel for page/selected, and clears a named field',
  ),
});

/** One row of a widget's body (§4.1): a label, an optional value in a domain, and what a press does. */
const AgentItemSchema = z.object({
  label: z.string(),
  done: n(z.boolean()).describe('the checklist’s legacy spelling of a bool value; prefer value with a bool domain'),
  ref: n(z.string()).describe('the plugin’s own id for this row, so a press can call a write tool on it; null otherwise'),
  value: n(AgentValueSchema).describe('the value the row carries: the score, the grade, the status; null for a plain row'),
  domain: n(AgentDomainSchema).describe('what values this row may take; null for a row with no cell'),
  format: n(z.enum(AGENT_FORMATS)).describe('how the value is drawn; null lets the domain pick'),
  open: n(AgentViewRefSchema).describe('the prose a press on this row opens; null for a row that does not drill in'),
  action: n(AgentActionSchema).describe('a plugin call or op this row runs; null when the gesture map handles it'),
  /**
   * The panel's rows for this row alone (§4.7): a deck's cards each carry their answer, so the
   * panel follows the border. Null falls back to the widget's own sidebar rows.
   */
  rows: n(z.array(AgentSidebarRowSchema)).describe(
    `this card's own panel rows, ${LIMITS.sidebarRows} max, with the widget's sidebar as the fallback; null when the card has none`,
  ),
});

const AgentSidebarSchema = z.object({
  rows: z.array(AgentSidebarRowSchema).describe(
    `the panel's rows, ${LIMITS.sidebarRows} max, chosen for the bordered item; the fourth becomes more… when actions run past`,
  ),
  hook: n(
    z.object({
      applyTo: n(z.literal('main')).describe('set to "main" when the rows act on the body; null otherwise'),
      select: n(z.enum(SIDEBAR_SELECT_FIELDS)).describe(
        'the field a press points instead: rows → selected, filter, sort, format; prose → page, format; figure → timezone, format',
      ),
    }),
  ).describe('the one hook the rows reach the body through; null is applyTo "main"'),
});
export type AgentSidebar = z.infer<typeof AgentSidebarSchema>;
export type AgentSidebarRow = z.infer<typeof AgentSidebarRowSchema>;
export type AgentItem = z.infer<typeof AgentItemSchema>;

export const AgentWidgetSchema = z.object({
  type: z.enum(WIDGET_TYPES),
  title: z.string().describe(`One line, ${LIMITS.titleChars} chars max`),
  body: n(z.string()).describe(`text and reader only, ${LIMITS.bodyChars} chars max; null when pages carries the prose`),
  pages: n(z.array(z.string())).describe(
    `reader only: the prose one page at a time, each ${LIMITS.bodyChars} chars max, so an article's sections are one each; null otherwise. A deck of cards is a list, never a reader`,
  ),
  countdownSeconds: n(z.number().int()).describe(
    'a countdown’s duration in seconds; null for a stopwatch and a clock',
  ),
  figureMode: n(z.enum(FIGURE_MODES)).describe(
    'countdown widget only: "countdown" (the default), "stopwatch" (counts up, no duration) or "clock" (the time of day); null otherwise',
  ),
  items: n(z.array(AgentItemSchema)).describe(
    `checklist and list only, ${LIMITS.items} max; a list whose items carry values is a scoreboard that item.add scores`,
  ),
  counters: n(z.array(z.object({ label: z.string(), value: z.number().int() }))).describe(
    'legacy counter widgets only, 2 to 4; never set this: a tally is a list with a value per row',
  ),
  bindings: z.array(z.object({ gesture: z.enum(GESTURES), action: AgentActionSchema })),
  /**
   * The panel over the body, opened and closed by a double click. Optional: a widget whose
   * content is the whole of it has none, and every widget the drafter authored before this
   * field existed has none either.
   */
  sidebar: n(AgentSidebarSchema).describe(
    'the widget\'s own actions on a second surface; null for a plain card. A double click opens and closes it, so never bind doublePress on a widget that has one',
  ),
  menu: n(z.array(z.object({ label: z.string(), action: AgentActionSchema }))),
  source: n(
    z.object({
      plugin: z.string().describe('the plugin this widget reads, e.g. gmail or tasks'),
      tool: z.string().describe('its read-only tool, e.g. search or list_tasks'),
      argsJson: z.string().describe('that tool’s args as JSON, the same ones the tool was called with'),
      ttlSec: n(z.number().int()).describe(
        'how long its rows stay fresh, from the tool’s lens hint; null when what it returns does not decay',
      ),
    }),
  ).describe('the read that fills a plugin-backed list, so the lens can refresh it; null for a widget you write yourself'),
});
export type AgentWidget = z.infer<typeof AgentWidgetSchema>;

export const AgentOutputSchema = z.object({
  kind: z.enum(['widget', 'saved']),
  widget: n(AgentWidgetSchema).describe('set when kind is widget'),
  saved: n(z.object({ id: z.string(), paramsJson: z.string() })).describe(
    'set when kind is saved: the saved widget id and its params as a JSON object',
  ),
  /**
   * Additive, so an older reader of this schema keeps working: the studio fills
   * its "Say" chips from these instead of a per-type phrase table, and the
   * description is the one line the create flow shows about the widget it made.
   */
  triggers: n(z.array(z.string())).describe(
    '2 to 4 short phrases the wearer could say to ask for this exact widget, in their own words and distinct from its title; null when none fit',
  ),
  description: n(z.string()).describe(
    'one sentence, 120 chars max: what the widget does, or for a refinement what changed; null if unsure',
  ),
});
export type AgentOutput = z.infer<typeof AgentOutputSchema>;

/**
 * The args object a drafter wrote, or null when the JSON cannot be read as one. `toWidget` builds
 * a widget from `parseArgs`'s answer, which is `{}` for anything it cannot read, so this is the
 * half that can still say the loss happened: the draft path logs it, and that log is how often a
 * model writes an `argsJson` that does not parse (one draft in three of "show me emails from
 * github" on c3f6ab3f, which shipped ten filtered rows over an empty source — JON-131).
 */
export function readArgs(json: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(json);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function parseArgs(json: string): Record<string, unknown> {
  return readArgs(json) ?? {};
}

function toAction(a: AgentAction, counterIds: string[]): Action {
  switch (a.op) {
    case 'counter.add':
      return { op: 'counter.add', counterId: counterIds[a.counterIndex] ?? counterIds[0] ?? 'c0', delta: a.delta };
    case 'plugin.call':
      return { op: 'plugin.call', plugin: a.plugin, tool: a.tool, args: parseArgs(a.argsJson), confirm: a.confirm };
    default:
      return a;
  }
}

/**
 * A domain, from the flattened strict shape. Each kind reads only its own fields, so the
 * nulls strict mode forces on the other kinds cost nothing. A range without both ends, or
 * an enum without options, is a domain that cannot be moved inside or drawn, so it is a
 * refusal rather than a silently dropped value — the backend's fallback is honest about a
 * lost widget, and a checklist that silently stopped checking would not be.
 */
function toDomain(d: AgentDomain | null): Domain | undefined {
  if (!d) return undefined;
  switch (d.kind) {
    case 'bool':
      return { kind: 'bool' };
    case 'range':
      if (d.min == null || d.max == null) throw new Error('a range domain needs min and max');
      return { kind: 'range', min: d.min, max: d.max, step: d.step && d.step > 0 ? d.step : 1, ...(d.wrap ? { wrap: true } : {}) };
    case 'enum': {
      if (!d.options?.length) throw new Error('an enum domain needs at least one option');
      const options = d.options.map((o) => ({ id: o.id, label: o.label, ...(o.glyph ? { glyph: o.glyph } : {}) }));
      return { kind: 'enum', options, ...(d.wrap ? { wrap: true } : {}) };
    }
  }
}

/** The prose a row opens, cut to the lengths the runtime holds. */
function toViewRef(v: AgentViewRef | null): ViewRef | undefined {
  if (!v) return undefined;
  const ref: ViewRef = {};
  if (v.title != null) ref.title = v.title.slice(0, LIMITS.titleChars);
  if (v.body != null) ref.body = v.body.slice(0, LIMITS.bodyChars);
  if (v.pages?.length) ref.pages = v.pages.map((p) => p.slice(0, LIMITS.bodyChars));
  if (v.target) ref.target = v.target;
  return Object.keys(ref).length ? ref : undefined;
}

/**
 * The drafter's rows, as the runtime's. A row is the prose it opens or the action it runs, and a
 * row that would draw an empty panel is dropped rather than authored: a peek whose prose is
 * missing opens nothing on glass, so it is a row the wearer presses for silence.
 *
 * A row that runs nothing is the same silence one step further, and the schema refuses it, which
 * would cost the whole widget rather than the row. The drafter that writes a deck sometimes also
 * writes its answers down as a column of bare labels ("7 × 8 = 56") beside the cards, or counts
 * at the panel ("Card 1 of 6" as `value: "selected"`); neither is a row that does anything. `bare`
 * is the one place such a row is legal, because a panel under a `select` hook points the body from
 * rows that name their own value and run nothing (§4.7) — which is why the value alone is dropped
 * rather than the row kept: a select row's `value` is its datum, never its behaviour.
 */
function toSidebarRows(a: AgentSidebarRow[] | null, counterIds: string[], bare = false): Sidebar['rows'] {
  const rows: Sidebar['rows'] = [];
  for (const r of (a ?? []).slice(0, LIMITS.sidebarRows)) {
    const label = r.label.trim().slice(0, LIMITS.titleChars);
    if (!label) continue;
    if (r.open) {
      const open = toViewRef(r.open);
      if (!open || (!open.body && !open.pages?.length)) continue;
      rows.push({ label, open, ...(r.region ? { region: r.region } : {}) });
      continue;
    }
    if (!bare && !r.action) continue;
    rows.push({
      label,
      ...(r.action ? { action: toAction(r.action, counterIds) } : {}),
      ...(r.value != null ? { value: r.value } : {}),
    });
  }
  return rows;
}

/**
 * A row that holds no number does not take an increment. The hint band is the only instruction the
 * wearer gets on glass, and `hintVerb` reads the binding rather than the row: item.add over an enum or
 * a bool advertises "+1"/-1 on a row with nothing to count (the wall's "who is free" tile shipped as
 * "tap +1 · 2× -1" over free/busy/maybe). value.next/value.prev is the same gesture the domain can
 * actually make — next/back an enum, check/uncheck a bool, +/- step a range.
 *
 * Refused here, in the drafter's own schema, rather than in the runtime WidgetSchema: a draft's bindings
 * are this prompt's claim about rows the same model wrote, while a hand-authored widget's are a person's
 * own choice and stored widgets must keep answering exactly as they always have.
 */
function refuseCountWithoutNumber(a: AgentWidget): void {
  const rows = a.items ?? [];
  const kindOf = (it: AgentItem) => (it.done != null ? 'bool' : it.domain?.kind);
  const cell = rows.find((it) => kindOf(it) === 'enum' || kindOf(it) === 'bool');
  if (!cell) return;
  const bad = a.bindings.find((b) => b.action.op === 'item.add' || b.action.op === 'counter.add');
  if (!bad) return;
  throw new Error(
    `bindings.${bad.gesture} is ${bad.action.op} on "${cell.label}", a row that holds no number (${kindOf(cell)}): `
    + 'a row\'s gesture follows its cell\'s domain, so bind value.next and value.prev, not an increment',
  );
}

/**
 * Two actions are one action when their shapes match, whatever order their keys were written in.
 */
const canonical = (v: unknown): string =>
  JSON.stringify(v, (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
      : value,
  );

/**
 * One gesture per action (widget-types.md §4.3): the press carries the widget's primary action,
 * and a second gesture bound to the same action is a wasted affordance — the band spends its
 * width saying one thing twice and the wearer learns nothing. The wall shipped both halves of
 * this: a packing tile whose press, swipe up and swipe down were all `item.toggle`, and a
 * ratings tile with two ways to take a point off.
 *
 * Two gestures are the same affordance when they *say* the same thing, not only when their
 * actions match: `item.add -1` and `value.prev` on a range row both take a point off, and the
 * band prints `-1` over each. So a binding is dropped when either its action or the word the
 * band would print for it (hintVerb) is already spoken for.
 *
 * Dropped here rather than refused, because the action is right and only the alias is not: the
 * first gesture that can carry it keeps it, in the order a wearer finds them (press, double
 * press, then the swipes), which is the order the band prefers a speaker in too.
 */
function oneGesturePerAction(bindings: Widget['bindings'], w: Widget): Widget['bindings'] {
  const kept: Widget['bindings'] = {};
  const seen = new Set<string>();
  for (const gesture of GESTURES) {
    const action = bindings[gesture];
    if (!action) continue;
    const key = `verb:${hintVerb(action, w)}`;
    if (seen.has(key) || seen.has(`shape:${canonical(action)}`)) continue;
    seen.add(key);
    seen.add(`shape:${canonical(action)}`);
    kept[gesture] = action;
  }
  return kept;
}

/** Convert the agent's strict output into a runtime widget and validate it. */
export function toWidget(a: AgentWidget, opts: { id: string; now?: Date }): Widget {
  refuseCountWithoutNumber(a);
  const now = opts.now ?? new Date();
  const counterIds = (a.counters ?? []).map((_, i) => `c${i}`);
  const bindings: Widget['bindings'] = {};
  for (const b of a.bindings) bindings[b.gesture] = toAction(b.action, counterIds);
  /** The drafter's claim that its source is not connected: its rows are the connection. */
  const connecting = (a.items ?? []).find((it) => it.action?.op === 'plugin.connect')?.action;

  const draft: Widget = {
    id: opts.id,
    type: a.type,
    title: a.title.slice(0, LIMITS.titleChars),
    bindings,
  };
  // A widget whose rows are the connection is drawn as the connection (widget-types.md §2):
  // its one row, the press that opens it and the `unconnected` state, with nothing of the
  // content the model also wrote. The schema holds the shape; making it here is what keeps
  // the state and the drawing one thing, so a screen cannot say `not connected` over rows.
  if (connecting?.op === 'plugin.connect') {
    const action: Action = { op: 'plugin.connect', plugin: connecting.plugin };
    return createWidget(WidgetSchema.parse({
      ...draft,
      type: 'list',
      items: [{ id: 'connect', label: connectLabel(connecting.plugin), action }],
      selected: 0,
      bindings: { press: action },
      dataState: { state: 'unconnected' },
      // The source is what names the plugin to connect; without one the row is the source.
      source: {
        plugin: connecting.plugin,
        tool: a.source?.tool ?? '',
        args: parseArgs(a.source?.argsJson ?? '{}'),
      },
    }));
  }
  // The double click is the panel's when a widget has one (schema.ts refuses a widget that
  // spends it, and defaults.ts leaves it out), so a binding the model wrote for it is
  // dropped here rather than failing the whole widget: the sidebar has to stay reachable.
  const rows = toSidebarRows(a.sidebar?.rows ?? null, counterIds, !!a.sidebar?.hook?.select);
  if (rows.length) {
    draft.sidebar = { rows };
    if (a.sidebar?.hook?.select) draft.sidebar.hook = { select: a.sidebar.hook.select };
    delete draft.bindings.doublePress;
  }
  if (a.body != null) draft.body = a.body.slice(0, LIMITS.bodyChars);
  // Pages are what the reader's presenter draws one at a time, so they are authored as
  // pages rather than as prose the backend has to guess the breaks in.
  if (a.pages?.length) {
    draft.pages = a.pages.map((p) => p.slice(0, LIMITS.bodyChars));
    draft.page = 0;
  }
  if (a.type === 'countdown') {
    // The figure's mode is data (widget-types.md §4.3): a stopwatch counts from nothing
    // and a clock reads the device, so only a countdown is given a deadline here.
    if (a.figureMode === 'clock') draft.countdown = { mode: 'clock' };
    else if (a.figureMode === 'stopwatch') draft.countdown = { mode: 'stopwatch', stopwatch: { elapsedMs: 0 } };
    else if (a.countdownSeconds != null && a.countdownSeconds > 0) {
      draft.countdown = {
        durationSec: a.countdownSeconds,
        endsAt: new Date(now.getTime() + a.countdownSeconds * 1000).toISOString(),
      };
    }
  }
  if (a.items) {
    draft.items = a.items.slice(0, LIMITS.items).map((it, i) => {
      const domain = toDomain(it.domain);
      const open = toViewRef(it.open);
      const cardRows = toSidebarRows(it.rows, counterIds);
      return {
        id: `i${i}`,
        label: it.label.slice(0, 63),
        ...(it.done != null ? { done: it.done } : {}),
        ...(it.ref != null ? { ref: it.ref } : {}),
        ...(it.value != null ? { value: it.value } : {}),
        ...(domain ? { domain } : {}),
        ...(it.format != null ? { format: it.format } : {}),
        ...(open ? { open } : {}),
        ...(it.action ? { action: toAction(it.action, counterIds) } : {}),
        ...(cardRows.length ? { rows: cardRows } : {}),
      };
    });
    draft.selected = 0;
  }
  if (a.counters) {
    draft.counters = a.counters.slice(0, LIMITS.countersMax).map((c, i) => ({ id: `c${i}`, label: c.label, value: c.value }));
  }
  if (a.menu) {
    draft.menu = a.menu.slice(0, LIMITS.menuItems).map((m) => ({ label: m.label, action: toAction(m.action, counterIds) }));
  }
  // Read last, and over the map with its defaults filled: a type fills a gesture the answer left
  // empty (a scored list's double press), and a duplicate the *defaults* create is as wasted as
  // one the model wrote. The verb is read off the rows too: `-1` is the same word whether it came
  // from `item.add -1` or `value.prev`, and the band must not print it twice.
  draft.bindings = oneGesturePerAction(withDefaults(draft).bindings, draft);
  if (a.source) {
    draft.source = {
      plugin: a.source.plugin,
      tool: a.source.tool,
      args: parseArgs(a.source.argsJson),
      ...(a.source.ttlSec != null ? { ttlSec: a.source.ttlSec } : {}),
    };
  }
  return createWidget(WidgetSchema.parse(draft));
}
