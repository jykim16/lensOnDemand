import { describe, expect, it } from 'vitest';
import { Usage, type Model, type ModelRequest, type ModelResponse } from '@openai/agents';
import tasks from '@lod/plugin-tasks';
import { requestWidget } from '../src/agent.js';

/**
 * JON-130 at the draft boundary: a title that names a filter the tool call does not carry is
 * refused (so draftWithRetries asks again) rather than published. The live probe of Nov 27
 * shipped nine unfiltered rows under "my tasks due this week", and this is the half that holds
 * when the drafter writes the title without the argument.
 */

class ScriptedModel implements Model {
  constructor(private turns: ModelResponse['output'][]) {}
  async getResponse(_req: ModelRequest): Promise<ModelResponse> {
    return { usage: new Usage(), output: this.turns.shift() ?? [], responseId: 'r' };
  }
  // eslint-disable-next-line require-yield
  async *getStreamedResponse(): AsyncIterable<never> {
    throw new Error('not used');
  }
}

const fakeFetch: typeof fetch = async (url) => {
  expect(String(url)).toContain('/lists/L1/tasks');
  return new Response(JSON.stringify({
    items: [
      { id: 't1', title: 'file taxes', status: 'needsAction', due: new Date().toISOString() },
      { id: 't2', title: 'someday', status: 'needsAction' },
    ],
  }));
};

/** One agent pass: call list_tasks with `args`, then answer with a list titled `title`. */
function draft(title: string, args: Record<string, unknown>): ScriptedModel {
  const call = JSON.stringify(args);
  return new ScriptedModel([
    [{ type: 'function_call', callId: 'c1', name: 'tasks_list_tasks', arguments: call, status: 'completed' }],
    [{
      type: 'message', role: 'assistant', status: 'completed',
      content: [{
        type: 'output_text',
        text: JSON.stringify({
          kind: 'widget', saved: null, triggers: ['my tasks'], description: null,
          widget: {
            type: 'list', title, body: null, pages: null, countdownSeconds: null, figureMode: null,
            counters: null, menu: null, sidebar: null,
            items: [{ label: 'file taxes', done: false, ref: 't1', value: null, domain: null, format: null, open: null, action: null, rows: null }],
            bindings: [],
            source: { plugin: 'tasks', tool: 'list_tasks', argsJson: call, ttlSec: null },
          },
        }),
      }],
    }],
  ]);
}

const deps = (model: Model) => ({
  apiKey: 'unused', model: 'unused', mode: 'lens' as const, library: [], current: null, modelOverride: model,
  connected: [{ manifest: tasks, ctx: async () => ({ credential: 'tok', fetch: fakeFetch }) }],
});

describe('a title naming a filter its call does not carry', () => {
  it('refuses "my tasks due this week" over an unfiltered call instead of publishing it', async () => {
    const { widget, error } = await requestWidget('my tasks due this week', deps(draft('my tasks due this week', { list: 'L1' })), () => 'w1');
    expect(error).toContain('due or date filter');
    expect(widget.title).toBe("Couldn't build that");
  });

  it('publishes the same title when the call carries the due window', async () => {
    const { widget, error } = await requestWidget('my tasks due this week', deps(draft('my tasks due this week', { list: 'L1', dueWithinDays: 7 })), () => 'w2');
    expect(error).toBeUndefined();
    expect(widget.title).toBe('my tasks due this week');
    expect(widget.source?.args).toEqual({ list: 'L1', dueWithinDays: 7 });
  });
});
