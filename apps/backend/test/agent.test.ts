import { describe, expect, it } from 'vitest';
import { Usage, type Model, type ModelRequest, type ModelResponse } from '@openai/agents';
import tasks from '@lod/plugin-tasks';
import { requestWidget } from '../src/agent.js';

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
            kind: 'widget', saved: null,
            widget: {
              type: 'checklist', title: 'Groceries', body: null, countdownSeconds: null, counters: null, menu: null,
              items: [{ label: 'eggs', done: false, ref: 't1', value: null }, { label: 'milk', done: true, ref: 't2', value: null }],
              bindings: [], source: { plugin: 'tasks', tool: 'list_tasks', argsJson: '{"list":"L1"}' },
            },
          }),
        }],
      }],
    ]);
    let n = 0;
    const { widget, error } = await requestWidget(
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

    // Only read-only tools are offered to the model; writes go on the widget as plugin.call.
    const toolNames = model.requests[0]!.tools.map((t) => ('name' in t ? t.name : ''));
    expect(toolNames).toEqual(['tasks_list_lists', 'tasks_list_tasks']);
    expect(model.requests[0]!.outputType).not.toBe('text');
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
