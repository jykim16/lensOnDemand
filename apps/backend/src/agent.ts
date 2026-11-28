import { Agent, OpenAIProvider, Runner, tool, type Model } from '@openai/agents';
import {
  AgentOutputSchema, LIMITS, toWidget, fillParams, fallbackWidget, withDefaults, connectWidget, unbackedClaim,
  unfilledArgs, readArgs,
  type AgentOutput, type AgentWidget, type SavedWidget, type Widget,
} from '@lod/widget-spec';
import type { PluginManifest, ToolContext } from '@lod/plugin-kit';

/**
 * The agent loop (OpenAI Agents SDK). One Agent: the widget guide as
 * instructions, each connected plugin's read-only tools as function tools, and
 * the strict widget schema as outputType. Write tools (archive, complete, ...)
 * are never called by the agent directly; it puts them on the widget as
 * plugin.call actions, which run on a press (with a confirm press when needed).
 */

export type AgentDeps = {
  apiKey: string;
  model: string;
  /** Plugins with a working connection, and how to get a credential for each. */
  connected: { manifest: PluginManifest; ctx: () => Promise<ToolContext> }[];
  library: SavedWidget[];
  current: Widget | null;
  mode: 'lens' | 'studio';
  /** `current` is an unsaved studio draft to revise, not what the glasses show. */
  refine?: boolean;
  /** Test hook: a fake Model instead of the OpenAI API. */
  modelOverride?: Model;
};

function guide(deps: AgentDeps): string {
  const writeTools = deps.connected.flatMap(({ manifest }) =>
    manifest.tools.filter((t) => !t.readOnly).map((t) => `- ${manifest.name}.${t.name}${t.destructive ? ' (destructive: confirm=true)' : ''}: ${t.description}`),
  );
  const lib = deps.library.map((s) => `- ${s.id}: "${s.name}" ${s.description} params=${JSON.stringify(s.params.map((p) => p.name))}`);
  return [
    'You turn one spoken request into ONE widget for Even Realities G2 glasses (576x288 green text, one fixed font).',
    'Never write UI code. Fill the output schema. Use null for fields that do not apply.',
    'Widget types: countdown (countdownSeconds), checklist (items), list (items, one per row), reader (pages, or one',
    'body block; the swipes page it), text (short answer in body). Never author a counter widget: a list with a per-row',
    'value is the tally.',
    'What a sentence becomes. The ask decides the shape, never a noun inside it:',
    '| they say | author | because |',
    '| "make flashcards", "quiz me", "study cards", "drill me", "test me on Spanish verbs" | a list of cards, each with its answer behind it in the panel | a question-and-answer set is cards, however plainly it is asked |',
    '| "flashcards with the answers in the sidebar" | that same deck, unchanged | naming the panel asks for nothing new |',
    '| "explain flashcards", "teach me about X", "what is the water cycle", an article, a note | reader, or text for a short answer | the ask is for prose, even when the noun is cards |',
    '| "my inbox", "unread mail" | a gmail-sourced list, each row opening the message | |',
    '| "my tasks", "groceries", "packing list" | checklist | |',
    '| "keep score", "me vs Sam", "tally" | a list with a count cell per row | |',
    '| "rate these", "how good was" | a list with a range domain and format pips | |',
    '| "set a timer", "time me", "what time is it" | a countdown, its mode from the words | |',
    '| "how busy is", "who is free" | a list with an enum cell per row | |',
    'A row that carries something carries a value and a domain: {kind:"bool"} for a check, {kind:"range",min,max,step}',
    'for a score or a rating, {kind:"enum",options:[{id,label,glyph}]} for a grade, a status or any closed set. Name a',
    'format only when the domain default is not what the wearer should read: glyphPair, integer, pips, letter, bar,',
    'clock, duration, percent, enumLabel; null lets the domain pick. done is the checklist\'s old spelling of a bool value.',
    'A widget\'s name is the wearer\'s own words for the thing, in lowercase: never Title Case, capitalising only a',
    'proper noun (Sam, Australia, a place or a brand). "keep score, me vs Sam" names the widget "score, me vs sam",',
    'while a card about Canberra may name it "capital of australia".',
    // A title is a claim about the fetch, and the live probes of Nov 27 shipped two overclaims:
    // "my tasks due this week" over tasks.list_tasks called with {list} alone (nine unfiltered
    // rows), and "emails waiting on a reply" over `in:anywhere -from:me`, which is "mail not from
    // me". unbackedClaim() refuses both, so the line has to teach the args that back each claim.
    'A widget\'s title states only what its source\'s arguments apply; never name a filter the tool call does not carry:',
    '"my tasks due this week" is tasks.list_tasks with dueWithinDays, "waiting on a reply" is gmail.search with',
    '"is:unread -from:me", and when the args cannot carry the filter the title drops it and names what the source reads.',
    'A countdown widget is the same figure in three modes, chosen by figureMode: "countdown" (the default:',
    'countdownSeconds left), "stopwatch" (time taken, no duration) and "clock" (the time of day). "What time is it"',
    'is a clock; "start a stopwatch" is a stopwatch.',
    'A list opens the selected row only when every item carries a ref from a tool and the widget has a source;',
    'bind press to {op:"item.open"} only then. A list you write yourself has no refs, so never bind item.open on it.',
    'A widget whose source you cannot read is a connection, not content. When the ask needs a plugin you have no tools',
    'for, that plugin is not connected and you have nothing to put in it: author the connection instead. The widget',
    'keeps its source and carries one row, an action row labelled "connect gmail" (lowercase, the plugin\'s own name)',
    'whose action is {op:"plugin.connect",plugin:"gmail"}, with press bound to that same action and nothing else in the',
    'widget. Never invent rows to fill it: "Unread message 1" with nothing behind it is a lie that looks like data and',
    'answers nothing, which is worse than an empty list. The backend marks the widget not connected and the screen draws',
    'that one row until the wearer connects it.',
    'A deck is a list of cards, four to eight of them, every card written out. When the ask names no subject ("quiz me",',
    '"make flashcards"), choose an everyday one — arithmetic, capitals — and write the cards: never a card asking the wearer',
    'what to study. A card answers itself: its label is the question, or the question\'s few words, and its answer is the',
    'card\'s own open, open.body (open.pages when it runs long) with open.target "sidebar", so one press turns the card',
    'over in the panel and the border never moves. That bare open is the deck\'s one answer surface: never a column of',
    'answers, and never a row labelled "Answer", because a label that names the panel names nothing the wearer is looking',
    'at. Give a card items[].rows only when the card carries several actions instead of an answer (a message\'s reply,',
    'forward and archive), never as well as its answer: the panel draws one or the other, so a card with both hides its',
    'rows behind its prose. Author the panel for a deck; one that appears only when it is asked for is one the wearer never',
    'finds.',
    'Put the answer\'s prose inline in open, never a plugin ref or a tool call: a row that points at a tool opens nothing.',
    'A widget with a panel owns the double click both ways: bind no doublePress on it, because the double click opens',
    'and closes the panel, and the type\'s old double-click action moves into the panel\'s first row only when no other',
    'remaining gesture reaches it — so do not add that action as a row either. Keep the reader for long prose that will',
    'not fit one panel (an article, notes, a summary), never for cards.',
    'A widget\'s own panel is sidebar.rows, and every row is exactly one of: a command (action), a peek (open, with',
    'region "body" only for the rare row that deliberately replaces the page), or a row that points the body at a field',
    'when the panel names one: sidebar.hook.select "selected", "filter", "sort" or "format" on a list, "page" or "format"',
    'on prose, "timezone" or "format" on a figure, with row.value naming what it points at (contents rows, filters,',
    'timezones). A row that peeks runs nothing; a row that selects needs no action. A row with both an action and an open',
    'is refused outright and the wearer gets no widget at all, so one row never carries both.',
    'A figure\'s presets and ramps are panel rows: {op:"timer.set",seconds} starts a countdown over at that duration,',
    '{op:"timer.add",seconds} moves it by that much, negative to take time off. A stopwatch\'s lap is {op:"timer.lap"}.',
    'A reader\'s pages are the text one page at a time; a row with open shows its prose in the panel itself, one level deep.',
    'For a scorekeeper, tally or points board (players, teams, rounds, two names like "keep score, me vs Sam") use a',
    'list: one item per player with a start value, press bound to {op:"item.add",delta:1} and doublePress to',
    '{op:"item.add",delta:-1}. item.add acts on the row the wearer has selected and the lens moves that selection',
    'itself, so every tally of two to four names is one scored list, never a counter with one number per name.',
    `Limits: title ${LIMITS.titleChars} chars, body ${LIMITS.bodyChars} chars, ${LIMITS.items} items, menu ${LIMITS.menuItems} items of 32 bytes.`,
    'A list or checklist you author always has at least one item: an empty one is a widget the lens refuses.',
    'Gestures: press, doublePress, swipeUp, swipeDown. Long press is reserved for voice. A row\'s gesture follows its',
    'cell\'s domain: a range cell binds {op:"item.add",delta} (or {op:"value.next"} and {op:"value.prev"}), a bool cell',
    '{op:"item.toggle"}, and an enum cell {op:"value.next"} and {op:"value.prev"} — item.add on a row with nothing to',
    'count advertises an increment the row cannot do, and the hint band is the only instruction the wearer gets.',
    'One gesture per action: the press carries the widget\'s primary action, and a second gesture bound to the same',
    'action is a wasted affordance — the band spends its width saying one thing twice and the wearer learns nothing.',
    'Bind doublePress only when it does something the press cannot, such as taking back what the press just did.',
    'For data, call the read-only tools first, then build the widget from their results. Put each item\'s plugin id in ref.',
    'For a list or checklist built from a tool, set source to that tool and its args so the lens can refresh, open and tick',
    'items: source is {plugin, tool, argsJson, ttlSec}, with ttlSec copied from the tool\'s own hint when it has one and',
    'null when what it returns does not decay. An inbox is a gmail-sourced list with one item per message, each ref the',
    'message id; a task list is tasks.list_tasks the same way.',
    writeTools.length ? `Write tools you may attach as plugin.call actions (argsJson may use "$selected.ref"):\n${writeTools.join('\n')}` : '',
    deps.current ? `The widget on screen now (for follow-ups like "add a minute"): ${JSON.stringify(deps.current)}` : '',
    deps.refine
      ? 'This is a refinement of that draft, not a new widget. Change only what the instruction names and return the whole ' +
        'widget again. Keep its type, its bindings, its sidebar rows, its menu actions, its source and its item refs exactly ' +
        'as they are unless the instruction changes what the widget does, and keep every label and value nobody asked ' +
        'about. If the instruction cannot apply to this widget, return it unchanged and say why in description.'
      : '',
    'Fill triggers with 2 to 4 short things the wearer could say to ask for this widget ("keep score", "quiz me",',
    '"ten minute timer"): they must fit this widget and its content, never its type in general, and never repeat its',
    'title. Fill description with one sentence about the widget. Use null when nothing honest fits.',
    lib.length ? `Saved widgets. Prefer one that fits; answer kind=saved with its id and params:\n${lib.join('\n')}` : '',
    deps.mode === 'studio'
      ? 'Studio mode: the user is designing a widget to save. You may use longer lists, custom bindings and menus, within the limits.'
      : 'Lens mode: keep it to one glance.',
  ].filter(Boolean).join('\n');
}

export function buildAgent(deps: AgentDeps) {
  const tools = deps.connected.flatMap(({ manifest, ctx }) =>
    manifest.tools
      .filter((t) => t.readOnly)
      .map((t) =>
        tool({
          name: `${manifest.name}_${t.name}`,
          description: t.description,
          parameters: t.input,
          execute: async (args) => JSON.stringify(await t.run(args as never, await ctx())),
        }),
      ),
  );
  return new Agent({
    name: 'Lens on Demand',
    instructions: guide(deps),
    tools,
    outputType: AgentOutputSchema,
    ...(deps.modelOverride ? { model: deps.modelOverride } : {}),
  });
}

/**
 * The agent's output has no pages field, so a reader arrives as body text, and the
 * wearer flips a reader one page at a time. The guidance can still write prose as blocks
 * separated by blank lines, so make each block a page: a paragraph then waits a swipe
 * away instead of sitting on screen under the one before it. Cards are not written this
 * way any more — a deck's answers live in its sidebar, where a page cannot reach them.
 */
function readerPages(w: Widget): Widget {
  if (w.type !== 'reader' || !w.body || w.pages?.length) return w;
  const blocks = w.body.split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean);
  if (blocks.length < 2) return w;
  return { ...w, pages: blocks.map((b) => b.slice(0, LIMITS.bodyChars)), page: 0 };
}

/** A spoken trigger is a phrase, not a paragraph: the chips are read and tapped on a phone. */
const TRIGGER_CHARS = 40;
const TRIGGERS_MAX = 4;
const DESCRIPTION_CHARS = 200;

const plain = (s: string) => s.replace(/\s+/g, ' ').trim();

/**
 * The model's suggested triggers, made safe to save: trimmed, deduplicated
 * case-insensitively, with the widget's own title dropped (saying the title is
 * how you reach it anyway) and the list capped at four. An older worker has no
 * triggers at all, so the caller gets [] rather than nothing it can tell apart.
 */
export function cleanTriggers(raw: string[] | null | undefined, ...exclude: (string | null | undefined)[]): string[] {
  const taken = new Set(exclude.filter((s): s is string => !!s).map((s) => plain(s).toLowerCase()));
  const out: string[] = [];
  for (const phrase of raw ?? []) {
    const text = plain(String(phrase).replace(/^["'“”]+|["'“”]+$/g, '')).slice(0, TRIGGER_CHARS).trim();
    const key = text.toLowerCase();
    if (!key || taken.has(key)) continue;
    taken.add(key);
    out.push(text);
    if (out.length === TRIGGERS_MAX) break;
  }
  return out;
}

/** One readable line about the widget, or nothing: the studio shows it as the change it just made. */
export function cleanDescription(raw: string | null | undefined): string | null {
  const text = plain(String(raw ?? '').replace(/^["'“”]+|["'“”]+$/g, ''));
  return text ? text.slice(0, DESCRIPTION_CHARS) : null;
}

/**
 * The truth behind the connection (widget-types.md §2): a source whose plugin has no working
 * connection has nothing to read, whatever rows were written beside it. The draft becomes the
 * connection itself — one row, the press that opens it — rather than a list of labels that look
 * like an inbox. The drafter is told this shape and usually writes it; this is the half that
 * holds when it does not, because a plausible fabrication is worse than an empty list.
 */
function withConnection(w: Widget, connected: string[]): Widget {
  return w.source && !connected.includes(w.source.plugin) ? connectWidget(w) : w;
}

/** The plugins this run could actually read: the ones with a working connection. */
const readable = (deps: AgentDeps) => deps.connected.map(({ manifest }) => manifest.name);

/** An argument schema, read for the keys it will not accept `undefined` for. */
type ArgSchema = { shape?: Record<string, { safeParse(v: unknown): { success: boolean } }> };

/** The keys a tool's own input schema requires: the ones `undefined` fails. Nothing is hard-coded. */
function requiredArgs(input: unknown): string[] {
  const shape = (input as ArgSchema).shape ?? {};
  return Object.entries(shape).filter(([, s]) => !s.safeParse(undefined).success).map(([name]) => name);
}

/**
 * What the source cannot be called with, by the tool's own schema: arguments the schema refuses,
 * or a required one left empty. A widget is a photograph of one fetch, and its source is the call
 * it makes again — on c3f6ab3f, one draft in three of "show me emails from github" kept its ten
 * filtered rows while its `argsJson` failed to parse, so the refresh would read the whole mailbox
 * under a title naming a sender. The schema is the authority here; there is no list of filters.
 */
function sourceProblem(w: Widget, deps: AgentDeps): string | null {
  const source = w.source;
  if (!source) return null;
  const tool = deps.connected
    .find((c) => c.manifest.name === source.plugin)?.manifest.tools
    .find((t) => t.name === source.tool);
  if (!tool) return null;
  const empty = unfilledArgs(source.args, requiredArgs(tool.input));
  const schema = tool.input as unknown as { safeParse(v: unknown): { success: boolean; error?: { issues: { message: string }[] } } };
  const parsed = schema.safeParse(source.args);
  if (!empty.length && parsed.success) return null;
  return `the source ${source.plugin}.${source.tool} would be refetched with ${JSON.stringify(source.args)}`
    + (empty.length
      ? `, leaving ${empty.join(', ')} empty`
      : `, which the tool's own schema refuses: ${parsed.error?.issues[0]?.message ?? 'invalid args'}`);
}

/**
 * A source the drafter wrote but whose args JSON could not be read: the one loss the refusal
 * cannot see, because `toWidget` has already turned it into `{}`. Logged on the draft path so the
 * Worker log answers how often a live model loses its own arguments instead of a probe answering it.
 */
function lostArgs(widget: AgentWidget): string | null {
  const json = widget.source?.argsJson;
  return json != null && !readArgs(json) ? `the drafter's source argsJson did not parse: ${JSON.stringify(json).slice(0, 120)}` : null;
}

/**
 * What a draft would put on glass that its own fetch does not back. The title is a claim about the
 * fetch (claims.ts) and the source is the fetch itself, so both are refused here and draftWithRetries
 * asks again rather than publishing a screen that tells the wearer something the data does not say.
 * A connection draft is exempt: its one row is the press that connects, not data, and a plugin that
 * is not connected offers no tools for the drafter to learn the call's required arguments from.
 */
function sourceChecked(w: Widget, deps: AgentDeps): Widget {
  if (w.dataState?.state === 'unconnected') return w;
  const problem = sourceProblem(w, deps) ?? unbackedClaim(w);
  if (problem) throw new Error(problem);
  return w;
}

/**
 * A narrow edit must not unlink a tool-backed widget: when the type is unchanged
 * and every row still carries a ref the original had, a dropped source is the
 * model forgetting to copy it, not the widget changing what it reads. A ref no
 * tool returned is a different promise, so that case is left alone.
 */
function keepSource(original: Widget, revised: Widget): Widget {
  if (revised.source || !original.source || revised.type !== original.type) return revised;
  const before = new Set((original.items ?? []).map((it) => it.ref).filter((r): r is string => !!r));
  const after = (revised.items ?? []).map((it) => it.ref).filter((r): r is string => !!r);
  return after.length && after.every((r) => before.has(r)) ? { ...revised, source: original.source } : revised;
}

function runAgent(deps: AgentDeps, request: string) {
  const runner = new Runner({
    modelProvider: new OpenAIProvider({ apiKey: deps.apiKey }),
    model: deps.modelOverride ?? deps.model,
    tracingDisabled: true,
  });
  return runner.run(buildAgent(deps), request, { maxTurns: 6 });
}

/** How many agent passes one draft gets: the first ask and two retries. */
export const DRAFT_ATTEMPTS = 3;

/**
 * Whether a widget has anything to put on glass. An empty one is the same dead end to
 * the wearer as a failed pass — the save path already refuses to keep one — so the
 * draft paths treat it as a failure and try again rather than publish a blank frame.
 */
export function showable(w: Widget): boolean {
  return !!(w.body || w.pages?.length || w.items?.length || w.counters?.length || w.countdown);
}

export type DraftPass = { widget: Widget; error?: string };

/**
 * One agent draft, attempted a bounded number of times. A pass that failed or came
 * back with nothing to show is retried, up to DRAFT_ATTEMPTS; a pass that worked is
 * never retried, so a good request costs exactly the one call it costs today. The
 * caller gets the last attempt's answer whatever happened — nothing is published
 * between attempts, so a retry can never paint a half-finished card over the glass —
 * and every attempt's outcome is logged, so the failure rate is readable from the
 * Worker log instead of being inferred from the glass.
 */
export async function draftWithRetries<T extends DraftPass>(
  kind: 'lens' | 'studio',
  text: string,
  attempt: () => Promise<T>,
  opts: { superseded?: () => boolean } = {},
): Promise<T> {
  const ask = `"${text.slice(0, 80)}"`;
  for (let n = 1; ; n++) {
    const last = n === DRAFT_ATTEMPTS;
    const r = await attempt();
    const failure = r.error ?? (showable(r.widget) ? null : 'the widget has nothing in it');
    if (!failure) {
      if (n > 1) {
        const stale = opts.superseded?.();
        console.info(`${kind} draft succeeded on attempt ${n}/${DRAFT_ATTEMPTS} ${ask}${stale ? ' but a newer request owns the screen' : ''}`);
      }
      return r;
    }
    if (last) {
      console.warn(`${kind} draft failed on attempt ${n}/${DRAFT_ATTEMPTS} (${failure}), using the fallback ${ask}`);
      return r;
    }
    console.warn(`${kind} draft failed on attempt ${n}/${DRAFT_ATTEMPTS} (${failure}), retrying ${ask}`);
    // A request the wearer has already talked over is not worth another agent call:
    // it will not be published, and the newer request owns the screen.
    if (opts.superseded?.()) {
      console.warn(`${kind} draft abandoned after attempt ${n}/${DRAFT_ATTEMPTS} ${ask}: a newer request arrived`);
      return r;
    }
  }
}

/** Run the agent and always come back with a valid widget (the fallback on any failure). */
export async function requestWidget(
  request: string,
  deps: AgentDeps,
  newId: () => string,
): Promise<{ widget: Widget; triggers: string[]; description: string | null; output: AgentOutput | null; error?: string }> {
  const id = newId();
  try {
    const out = AgentOutputSchema.parse((await runAgent(deps, request)).finalOutput);
    const description = cleanDescription(out.description);
    if (out.kind === 'saved' && out.saved) {
      const saved = deps.library.find((s) => s.id === out.saved!.id);
      if (!saved) throw new Error(`unknown saved widget ${out.saved.id}`);
      return {
        widget: withDefaults(fillParams(saved, id, JSON.parse(out.saved.paramsJson || '{}'))),
        triggers: cleanTriggers(out.triggers),
        description,
        output: out,
      };
    }
    if (!out.widget) throw new Error('agent returned no widget');
    const lost = lostArgs(out.widget);
    if (lost) console.warn(`${lost} ("${request.slice(0, 80)}")`);
    const widget = sourceChecked(withConnection(withDefaults(readerPages(toWidget(out.widget, { id }))), readable(deps)), deps);
    return { widget, triggers: cleanTriggers(out.triggers, widget.title), description, output: out };
  } catch (e) {
    return {
      widget: fallbackWidget(id, request),
      triggers: [],
      description: null,
      output: null,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

/**
 * One agent pass over an unsaved studio draft. Anything that goes wrong — a model
 * error, a widget that fails the schema — hands the caller its own draft back with
 * the reason, so the studio never replaces a working preview with a broken one.
 */
export async function refineWidget(
  original: Widget,
  instruction: string,
  deps: AgentDeps,
): Promise<{ widget: Widget; triggers: string[]; description: string | null; error?: string }> {
  try {
    const out = AgentOutputSchema.parse((await runAgent({ ...deps, current: original, refine: true }, instruction)).finalOutput);
    if (!out.widget) throw new Error(out.kind === 'saved' ? 'a refinement has to return the widget itself' : 'agent returned no widget');
    const lost = lostArgs(out.widget);
    if (lost) console.warn(`${lost} ("${instruction.slice(0, 80)}")`);
    // The id stays the draft's own: the studio keys its preview, its test requests and its save on it.
    const widget = sourceChecked(withConnection(
      keepSource(original, withDefaults(readerPages(toWidget(out.widget, { id: original.id })))),
      readable(deps),
    ), deps);
    return { widget, triggers: cleanTriggers(out.triggers, widget.title), description: cleanDescription(out.description) };
  } catch (e) {
    return { widget: original, triggers: [], description: null, error: e instanceof Error ? e.message : String(e) };
  }
}

