import { describe, expect, it } from 'vitest';
import { Usage, type Model, type ModelRequest, type ModelResponse } from '@openai/agents';
import { WidgetSchema, applyOp, withDefaults } from '@lod/widget-spec';
import gmail from '@lod/plugin-gmail';
import tasks from '@lod/plugin-tasks';
import { buildAgent, cleanTriggers, refineWidget, requestWidget } from '../src/agent.js';

/**
 * Runs the real Agents SDK loop with a scripted model (no network): turn 1 calls
 * the Google Tasks tool, turn 2 returns the widget as structured output.
 */
class ScriptedModel implements Model {
  requests: ModelRequest[] = [];
  constructor(private turns: ModelResponse['output'][]) {}
  async getResponse(req: ModelRequest): Promise<ModelResponse> {
    this.requests.push(req);
    const output = this.turns.shift() ?? [];
    return { usage: new Usage(), output, responseId: `r${this.requests.length}` };
  }
  // eslint-disable-next-line require-yield
  async *getStreamedResponse(): AsyncIterable<never> {
    throw new Error('not used');
  }
}

const fakeFetch: typeof fetch = async (url) => {
  expect(String(url)).toContain('/lists/L1/tasks');
  return new Response(JSON.stringify({ items: [{ id: 't1', title: 'eggs', status: 'needsAction' }, { id: 't2', title: 'milk', status: 'completed' }] }));
};

describe('agent loop', () => {
  it('calls a plugin tool and returns a valid checklist widget', async () => {
    const model = new ScriptedModel([
      [{ type: 'function_call', callId: 'c1', name: 'tasks_list_tasks', arguments: '{"list":"L1"}', status: 'completed' }],
      [{
        type: 'message', role: 'assistant', status: 'completed',
        content: [{
          type: 'output_text',
          text: JSON.stringify({
            kind: 'widget', saved: null, triggers: ['show my groceries', 'what do I need'], description: 'A shopping list.',
            widget: {
              type: 'checklist', title: 'Groceries', body: null, pages: null, countdownSeconds: null, figureMode: null, counters: null, menu: null,
              sidebar: null,
              items: [{ label: 'eggs', done: false, ref: 't1', value: null, domain: null, format: null, open: null, action: null, rows: null }, { label: 'milk', done: true, ref: 't2', value: null, domain: null, format: null, open: null, action: null, rows: null }],
              bindings: [], source: { plugin: 'tasks', tool: 'list_tasks', argsJson: '{"list":"L1"}', ttlSec: null },
            },
          }),
        }],
      }],
    ]);
    let n = 0;
    const { widget, triggers, description, error } = await requestWidget(
      'show my grocery list',
      {
        apiKey: 'unused', model: 'unused', mode: 'lens', library: [], current: null, modelOverride: model,
        connected: [{ manifest: tasks, ctx: async () => ({ credential: 'tok', fetch: fakeFetch }) }],
      },
      () => `w${++n}`,
    );
    expect(error).toBeUndefined();
    expect(widget.type).toBe('checklist');
    expect(widget.items?.map((i) => i.done)).toEqual([false, true]);
    expect(widget.bindings.press).toEqual({ op: 'item.toggle' }); // default filled in
    expect(widget.source?.args).toEqual({ list: 'L1' });
    expect(triggers).toEqual(['show my groceries', 'what do I need']);
    expect(description).toBe('A shopping list.');

    // Only read-only tools are offered to the model; writes go on the widget as plugin.call.
    const toolNames = model.requests[0]!.tools.map((t) => ('name' in t ? t.name : ''));
    expect(toolNames).toEqual(['tasks_list_lists', 'tasks_list_tasks']);
    expect(model.requests[0]!.outputType).not.toBe('text');
  });

  const reader = (body: string): ModelResponse['output'] => [{
    type: 'message', role: 'assistant', status: 'completed',
    content: [{
      type: 'output_text',
      text: JSON.stringify({
        kind: 'widget', saved: null, triggers: ['quiz me', 'maths flashcards'], description: null,
        widget: {
          type: 'reader', title: 'Math flashcards', body, pages: null, countdownSeconds: null, figureMode: null, items: null, counters: null,
          menu: null, source: null, sidebar: null,
          bindings: [{ gesture: 'swipeDown', action: { op: 'page.next' } }, { gesture: 'swipeUp', action: { op: 'page.prev' } }],
        },
      }),
    }],
  }];

  it('makes each blank-line block of a reader a page, so one paragraph waits a swipe away', async () => {
    const model = new ScriptedModel([reader('Q: what is 7 × 8?\n\nA: 56\n\nQ: what is 12 + 19?\n\nA: 31')]);
    const { widget } = await requestWidget(
      'make math flashcards',
      { apiKey: 'x', model: 'x', mode: 'lens', library: [], current: null, modelOverride: model, connected: [] },
      () => 'w1',
    );

    expect(widget.type).toBe('reader');
    expect(widget.pages).toEqual(['Q: what is 7 × 8?', 'A: 56', 'Q: what is 12 + 19?', 'A: 31']);
    // Prose's default map (widget-types.md §4.5): the press turns the page forward, up
    // and down turn pages, and the double click undoes the last forward turn.
    expect(widget.bindings).toEqual({
      press: { op: 'page.next' },
      doublePress: { op: 'page.prev' },
      swipeDown: { op: 'page.next' },
      swipeUp: { op: 'page.prev' },
    });

    const flipped = applyOp(widget, { op: 'page.next' }).widget!;
    expect(flipped.page).toBe(1);
    expect(flipped.pages?.[flipped.page!]).toBe('A: 56');
  });

  it('leaves a reader with one paragraph on one page', async () => {
    const model = new ScriptedModel([reader('The kitchen closes at nine.')]);
    const { widget } = await requestWidget(
      'when does the kitchen close',
      { apiKey: 'x', model: 'x', mode: 'lens', library: [], current: null, modelOverride: model, connected: [] },
      () => 'w1',
    );

    expect(widget.pages).toBeUndefined();
    expect(widget.body).toBe('The kitchen closes at nine.');
  });

  it('sends question-and-answer requests to a deck with answer rows, and item.open only to a sourced list', () => {
    const agent = buildAgent({ apiKey: 'x', model: 'x', mode: 'lens', library: [], current: null, connected: [] });
    // Wrapping is the instruction array's, not the prompt's: compare with the lines flattened.
    const instructions = String(agent.instructions ?? '').replace(/\s+/g, ' ');

    expect(instructions).toMatch(/What a sentence becomes\. The ask decides the shape, never a noun inside it/);
    expect(instructions).toMatch(/make flashcards", "quiz me", "study cards", "drill me", "test me on Spanish verbs" \| a list of cards/);
    expect(instructions).toMatch(/"explain flashcards", "teach me about X", "what is the water cycle"/);
    expect(instructions).toMatch(/A deck is a list of cards, four to eight of them/);
    expect(instructions).toMatch(/choose an everyday one — arithmetic, capitals — and write the cards: never a card asking the wearer what to study/);
    expect(instructions).toMatch(/its answer is the card's own open, open\.body \(open\.pages when it runs long\) with open\.target "sidebar"/);
    expect(instructions).toMatch(/Give a card items\[\]\.rows only when the card carries several actions instead of an answer/);
    expect(instructions).toMatch(/never a column of answers, and never a row labelled "Answer"/i);
    expect(instructions).toMatch(/never a plugin ref or a tool call/);
    expect(instructions).toMatch(/A widget with a panel owns the double click both ways: bind no doublePress on it/);
    expect(instructions).toMatch(/Keep the reader for long prose/);
    // A panel that lists prose by the widget's rows is the fallback, not the deck's shape.
    expect(instructions).toMatch(/A widget's own panel is sidebar\.rows/);
    expect(instructions).toMatch(/every item carries a ref from a tool and the widget has a source/);
    expect(instructions).toMatch(/so never bind item\.open on it/);
  });

  it('sends every tally to a scored list and never teaches a counter widget', () => {
    const instructions = buildAgent({ apiKey: 'x', model: 'x', mode: 'lens', library: [], current: null, connected: [] }).instructions ?? '';

    expect(instructions).toMatch(/Never author\s+a counter widget/);
    expect(instructions).toMatch(/one item per player with a start value, press bound to \{op:"item\.add",delta:1\}/);
    expect(instructions).toMatch(/doublePress to\s*\{op:"item\.add",delta:-1\}/);
    expect(instructions).not.toMatch(/counter \(2 to 4 counters\)/);
    expect(instructions).not.toMatch(/A counter with 3 or 4 players/);
  });

  it('falls back to a text widget when the model returns junk', async () => {
    const model = new ScriptedModel([[{ type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'not json' }] }]]);
    const { widget, error } = await requestWidget(
      'make me a sandwich',
      { apiKey: 'x', model: 'x', mode: 'lens', library: [], current: null, modelOverride: model, connected: [] },
      () => 'w1',
    );
    expect(error).toBeTruthy();
    expect(widget).toMatchObject({ type: 'text', title: "Couldn't build that", body: 'make me a sandwich' });
  });

  it('describes the request that failed, not the one before it', async () => {
    const junk: ModelResponse['output'] = [
      { type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'not json' }] },
    ];
    const model = new ScriptedModel([junk, junk]);
    const deps = { apiKey: 'x', model: 'x', mode: 'lens' as const, library: [], current: null, modelOverride: model, connected: [] };
    const failed = 'Show my Google tasks.';
    const first = await requestWidget('12-minute pasta timer', deps, () => 'w1');
    const second = await requestWidget(failed, deps, () => 'w2');
    expect(first.widget.body).toBe('12-minute pasta timer');
    expect(second.widget.body).toBe(failed);
    expect(second.widget.id).toBe('w2');
  });
});

describe('suggested triggers', () => {
  it('keeps 2 to 4 phrases, dropping blanks, repeats and the widget title', () => {
    expect(cleanTriggers(['keep score', 'Keep Score', '  ', 'four player scorer', 'new game', 'undo the last point', 'fifth']))
      .toEqual(['keep score', 'four player scorer', 'new game', 'undo the last point']);
    expect(cleanTriggers(['Game Night'], 'game night')).toEqual([]);
    expect(cleanTriggers(null)).toEqual([]);
    expect(cleanTriggers([' quiz me '])).toEqual(['quiz me']);
  });

  it('comes back empty, not missing, when the model offers none', async () => {
    const model = new ScriptedModel([[
      { type: 'message', role: 'assistant', status: 'completed', content: [{
        type: 'output_text',
        text: JSON.stringify({
          kind: 'widget', saved: null, triggers: null, description: null,
          widget: {
            type: 'text', title: 'Kitchen', body: 'Closes at nine.', pages: null, countdownSeconds: null, figureMode: null, items: null,
            counters: null, menu: null, bindings: [], source: null, sidebar: null,
          },
        }),
      }] },
    ]]);
    const { widget, triggers, description } = await requestWidget(
      'when does the kitchen close',
      { apiKey: 'x', model: 'x', mode: 'studio', library: [], current: null, modelOverride: model, connected: [] },
      () => 'w1',
    );
    expect(widget.type).toBe('text');
    expect(triggers).toEqual([]);
    expect(description).toBeNull();
  });

  it('asks the model for phrases about this widget, and to keep a refinement narrow', () => {
    const deps = { apiKey: 'x', model: 'x', mode: 'studio' as const, library: [], current: null, connected: [] };
    expect(buildAgent(deps).instructions).toMatch(/Fill triggers with 2 to 4 short things the wearer could say/);
    expect(buildAgent({ ...deps, refine: true }).instructions).toMatch(/This is a refinement of that draft, not a new widget/);
  });
});

describe('refining a draft', () => {
  const revised = (widget: Record<string, unknown>, extra: Record<string, unknown> = {}): ModelResponse['output'] => [{
    type: 'message', role: 'assistant', status: 'completed',
    content: [{
      type: 'output_text',
      text: JSON.stringify({
        kind: 'widget', saved: null,
        triggers: ['ten minute timer'], description: 'The timer now runs for ten minutes.',
        widget: {
          type: 'countdown', title: 'pasta', body: null, pages: null, countdownSeconds: 600, figureMode: null, items: null,
          counters: null,
          menu: null, source: null, sidebar: null, bindings: [{ gesture: 'press', action: { op: 'timer.pause' } }],
          ...widget,
        },
        ...extra,
      }),
    }],
  }];

  const deps = (model: Model) => ({
    apiKey: 'x', model: 'x', mode: 'studio' as const, library: [], current: null, connected: [], modelOverride: model,
  });

  const pasta = withDefaults(WidgetSchema.parse({
    id: 'draft1',
    type: 'countdown',
    title: 'pasta',
    countdown: { durationSec: 300, endsAt: new Date(Date.now() + 300_000).toISOString() },
    bindings: {},
  }));

  it('keeps the draft id, type and bindings when only one thing changes', async () => {
    const model = new ScriptedModel([revised({})]);
    const r = await refineWidget(pasta, 'make the timer ten minutes', deps(model));

    expect(r.error).toBeUndefined();
    expect(r.widget.id).toBe('draft1');
    expect(r.widget.type).toBe('countdown');
    expect(r.widget.countdown?.durationSec).toBe(600);
    expect(r.widget.bindings).toEqual({
      press: { op: 'timer.pause' },
      swipeUp: { op: 'timer.add', seconds: 60 },
      swipeDown: { op: 'timer.add', seconds: -60 },
      doublePress: { op: 'widget.reset' },
    });
    expect(r.triggers).toEqual(['ten minute timer']);
    expect(r.description).toBe('The timer now runs for ten minutes.');
    // The draft travels as the thing being revised, and the instruction as the request.
    expect(model.requests[0]!.systemInstructions).toMatch(/draft1/);
    expect(JSON.stringify(model.requests[0]!.input)).toContain('make the timer ten minutes');
  });

  it('keeps a sourced list linked when the rows come back with their refs', async () => {
    const sourced = withDefaults(WidgetSchema.parse({
      id: 'draft2', type: 'list', title: 'Inbox', bindings: {},
      items: [
        { id: 'i0', label: 'priya · invoice', ref: 'm1' },
        { id: 'i1', label: 'sam · lunch', ref: 'm2' },
        { id: 'i2', label: 'ada · standup', ref: 'm3' },
      ],
      source: { plugin: 'gmail', tool: 'search', args: { query: 'in:inbox', max: 5 } },
    }));
    const model = new ScriptedModel([[
      { type: 'message', role: 'assistant', status: 'completed', content: [{
        type: 'output_text',
        text: JSON.stringify({
          kind: 'widget', saved: null, triggers: null, description: 'Shows the three newest messages.',
          widget: {
            type: 'list', title: 'Newest mail', body: null, pages: null, countdownSeconds: null, figureMode: null, counters: null, menu: null,
            source: null, sidebar: null, bindings: [],
            items: [{ label: 'priya · invoice', done: null, ref: 'm1', value: null, domain: null, format: null, open: null, action: null, rows: null }, { label: 'sam · lunch', done: null, ref: 'm2', value: null, domain: null, format: null, open: null, action: null, rows: null }],
          },
        }),
      }] },
    ]]);

    // The widget on screen carries gmail rows, so gmail is connected: a source that could not be
    // read is the connection drawing, never a list of rows (widget-types.md §2).
    const r = await refineWidget(sourced, 'show the two newest', {
      ...deps(model), connected: [{ manifest: gmail, ctx: async () => ({ credential: 'tok', fetch: fakeFetch }) }],
    });

    expect(r.error).toBeUndefined();
    expect(r.widget.items?.map((i) => i.ref)).toEqual(['m1', 'm2']);
    expect(r.widget.source).toEqual(sourced.source);
  });

  it('hands back the caller\'s own draft when the pass fails', async () => {
    const model = new ScriptedModel([[
      { type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'not json' }] },
    ]]);
    const r = await refineWidget(pasta, 'add a fifth player', deps(model));
    expect(r.widget).toEqual(pasta);
    expect(r.error).toBeTruthy();
    expect(r.triggers).toEqual([]);
  });

  it('refuses a library widget as a refinement', async () => {
    const model = new ScriptedModel([[
      { type: 'message', role: 'assistant', status: 'completed', content: [{
        type: 'output_text',
        text: JSON.stringify({ kind: 'saved', widget: null, saved: { id: 's1', paramsJson: '{}' }, triggers: null, description: null }),
      }] },
    ]]);
    const r = await refineWidget(pasta, 'make it the pasta one', deps(model));
    expect(r.widget).toEqual(pasta);
    expect(r.error).toMatch(/a refinement has to return the widget itself/);
  });
});
