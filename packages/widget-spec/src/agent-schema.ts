import { z } from 'zod';
import { FIGURE_MODES, GESTURES, LIMITS, WIDGET_TYPES, WidgetSchema, type Action, type Widget } from './schema.js';
import { createWidget } from './ops.js';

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

export const AgentActionSchema = z.discriminatedUnion('op', [
  z.object({ op: z.enum(['timer.pause', 'timer.resume', 'timer.cancel']) }),
  z.object({ op: z.literal('timer.add'), seconds: z.number().int() }),
  z.object({ op: z.enum(['item.toggle', 'item.open']) }),
  z.object({ op: z.literal('item.add'), delta: z.number().int() }).describe(
    'adds delta to the selected row\'s value: press delta 1, doublePress delta -1',
  ),
  z.object({ op: z.literal('counter.add'), counterIndex: z.number().int(), delta: z.number().int() }).describe(
    'legacy counter widgets only; score a list row with item.add instead',
  ),
  z.object({ op: z.literal('counter.undo') }),
  z.object({ op: z.enum(['page.next', 'page.prev']) }),
  z.object({
    op: z.literal('plugin.call'),
    plugin: z.string(),
    tool: z.string(),
    argsJson: z.string().describe('JSON object of tool args; may use "$selected.ref"'),
    confirm: z.boolean(),
  }),
]);
export type AgentAction = z.infer<typeof AgentActionSchema>;

export const AgentWidgetSchema = z.object({
  type: z.enum(WIDGET_TYPES),
  title: z.string().describe(`One line, ${LIMITS.titleChars} chars max`),
  body: n(z.string()).describe(`text and reader only, ${LIMITS.bodyChars} chars max`),
  countdownSeconds: n(z.number().int()).describe('countdown only'),
  figureMode: n(z.enum(FIGURE_MODES)).describe(
    'countdown widget only: "countdown" (the default), "stopwatch" (counts up, no duration) or "clock" (the time of day); null otherwise',
  ),
  items: n(
    z.array(
      z.object({
        label: z.string(),
        done: n(z.boolean()),
        ref: n(z.string()),
        value: n(z.number().int()).describe('the score this row keeps, for a scorekeeper; null otherwise'),
      }),
    ),
  ).describe(
    `checklist and list only, ${LIMITS.items} max; a list whose items have values is a scoreboard that item.add scores`,
  ),
  counters: n(z.array(z.object({ label: z.string(), value: z.number().int() }))).describe(
    'legacy counter widgets only, 2 to 4; never set this: a tally is a list with a value per row',
  ),
  bindings: z.array(z.object({ gesture: z.enum(GESTURES), action: AgentActionSchema })),
  menu: n(z.array(z.object({ label: z.string(), action: AgentActionSchema }))),
  source: n(z.object({ plugin: z.string(), tool: z.string(), argsJson: z.string() })),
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

function parseArgs(json: string): Record<string, unknown> {
  try {
    const v = JSON.parse(json);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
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

/** Convert the agent's strict output into a runtime widget and validate it. */
export function toWidget(a: AgentWidget, opts: { id: string; now?: Date }): Widget {
  const now = opts.now ?? new Date();
  const counterIds = (a.counters ?? []).map((_, i) => `c${i}`);
  const bindings: Widget['bindings'] = {};
  for (const b of a.bindings) bindings[b.gesture] = toAction(b.action, counterIds);

  const draft: Widget = {
    id: opts.id,
    type: a.type,
    title: a.title.slice(0, LIMITS.titleChars),
    bindings,
  };
  if (a.body != null) draft.body = a.body.slice(0, LIMITS.bodyChars);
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
    draft.items = a.items.slice(0, LIMITS.items).map((it, i) => ({
      id: `i${i}`,
      label: it.label.slice(0, 63),
      ...(it.done != null ? { done: it.done } : {}),
      ...(it.ref != null ? { ref: it.ref } : {}),
      ...(it.value != null ? { value: it.value } : {}),
    }));
    draft.selected = 0;
  }
  if (a.counters) {
    draft.counters = a.counters.slice(0, LIMITS.countersMax).map((c, i) => ({ id: `c${i}`, label: c.label, value: c.value }));
  }
  if (a.menu) {
    draft.menu = a.menu.slice(0, LIMITS.menuItems).map((m) => ({ label: m.label, action: toAction(m.action, counterIds) }));
  }
  if (a.source) draft.source = { plugin: a.source.plugin, tool: a.source.tool, args: parseArgs(a.source.argsJson) };
  return createWidget(WidgetSchema.parse(draft));
}
