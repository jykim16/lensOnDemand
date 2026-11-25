import { Agent, OpenAIProvider, Runner, tool, type Model } from '@openai/agents';
import {
  AgentOutputSchema, LIMITS, toWidget, fillParams, fallbackWidget, withDefaults,
  type AgentOutput, type SavedWidget, type Widget,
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
    'Widget types: countdown (countdownSeconds), checklist (items with done), counter (2 to 4 counters),',
    'list (items), reader (body or pages; the swipes page it), text (short answer in body).',
    'A list opens the selected row only when every item carries a ref from a tool and the widget has a source;',
    'bind press to {op:"item.open"} only then. A list you write yourself has no refs, so leave its press empty.',
    'Flashcards, study cards and quizzes are question-and-answer pairs: a reader with one page per side, so a',
    'question is one block and its answer is the next block ("Q: what is 7 × 8?" then "A: 56" as its own block),',
    'then the next question. A blank line separates pages, so never put a question and its answer in the same',
    'block. Bind swipeDown to {op:"page.next"} and swipeUp to {op:"page.prev"}: a swipe turns the card over.',
    'Never send only the questions or only the answers.',
    'For a scorekeeper, tally or points board (players, teams, rounds) use a list: one item per player with a',
    'start value, press bound to {op:"item.add",delta:1} and doublePress to {op:"item.add",delta:-1}. item.add',
    'acts on the row the wearer has selected and the lens moves that selection itself, so a score per player',
    'never needs one counter per player.',
    `Limits: title ${LIMITS.titleChars} chars, body ${LIMITS.bodyChars} chars, ${LIMITS.items} items, menu ${LIMITS.menuItems} items of 32 bytes.`,
    'Gestures: press, doublePress, swipeUp, swipeDown. Long press is reserved for voice. Leave bindings empty to get the defaults.',
    'A counter with 3 or 4 players is a list on the lens: the swipes pick a player and tap adds a point, so leave its bindings empty.',
    'For data, call the read-only tools first, then build the widget from their results. Put each item\'s plugin id in ref.',
    'For a list or checklist built from a tool, set source to that tool and its args so the lens can refresh, open and tick items.',
    writeTools.length ? `Write tools you may attach as plugin.call actions (argsJson may use "$selected.ref"):\n${writeTools.join('\n')}` : '',
    deps.current ? `The widget on screen now (for follow-ups like "add a minute"): ${JSON.stringify(deps.current)}` : '',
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
 * wearer flips a reader one page at a time. The guidance writes a flashcard as blocks
 * separated by blank lines, so make each block a page: the answer then waits a swipe
 * away instead of sitting on screen under its question.
 */
function readerPages(w: Widget): Widget {
  if (w.type !== 'reader' || !w.body || w.pages?.length) return w;
  const blocks = w.body.split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean);
  if (blocks.length < 2) return w;
  return { ...w, pages: blocks.map((b) => b.slice(0, LIMITS.bodyChars)), page: 0 };
}

/** Run the agent and always come back with a valid widget (the fallback on any failure). */
export async function requestWidget(
  request: string,
  deps: AgentDeps,
  newId: () => string,
): Promise<{ widget: Widget; output: AgentOutput | null; error?: string }> {
  const id = newId();
  try {
    const runner = new Runner({
      modelProvider: new OpenAIProvider({ apiKey: deps.apiKey }),
      model: deps.modelOverride ?? deps.model,
      tracingDisabled: true,
    });
    const result = await runner.run(buildAgent(deps), request, { maxTurns: 6 });
    const out = AgentOutputSchema.parse(result.finalOutput);
    if (out.kind === 'saved' && out.saved) {
      const saved = deps.library.find((s) => s.id === out.saved!.id);
      if (!saved) throw new Error(`unknown saved widget ${out.saved.id}`);
      return { widget: withDefaults(fillParams(saved, id, JSON.parse(out.saved.paramsJson || '{}'))), output: out };
    }
    if (!out.widget) throw new Error('agent returned no widget');
    return { widget: withDefaults(readerPages(toWidget(out.widget, { id }))), output: out };
  } catch (e) {
    return { widget: fallbackWidget(id, request), output: null, error: e instanceof Error ? e.message : String(e) };
  }
}
