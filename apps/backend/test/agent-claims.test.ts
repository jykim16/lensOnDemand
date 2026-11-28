import { describe, expect, it, vi } from 'vitest';
import { Usage, type Model, type ModelRequest, type ModelResponse } from '@openai/agents';
import gmail from '@lod/plugin-gmail';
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

/**
 * The source is the call the widget makes again (JON-131). On c3f6ab3f, one live draft in three
 * of "show me emails from github" kept its ten filtered rows while its `argsJson` failed to parse,
 * so `source.args` was `{}` and a refresh would read the whole mailbox under a sender title. The
 * rule is structural: a source must satisfy the tool's own schema, and its required arguments must
 * not be empty. No vocabulary of filters is involved.
 */
const gmailFetch: typeof fetch = async (url) => {
  const u = String(url);
  if (/\/messages\/[^/?]+\?/.test(u)) {
    return new Response(JSON.stringify({
      id: 'gh1', threadId: 'gh1',
      payload: { headers: [{ name: 'From', value: 'GitHub <noreply@github.com>' }, { name: 'Subject', value: 'notification 1' }] },
    }));
  }
  return new Response(JSON.stringify({ messages: Array.from({ length: 10 }, (_, i) => ({ id: `gh${i}` })) }));
};

/** A draft that read ten github rows with the right query but wrote no args back onto the widget. */
function gmailDraft(argsJson: string): ScriptedModel {
  return new ScriptedModel([
    [{ type: 'function_call', callId: 'c1', name: 'gmail_search', arguments: '{"query":"from:github","max":10}', status: 'completed' }],
    [{
      type: 'message', role: 'assistant', status: 'completed',
      content: [{
        type: 'output_text',
        text: JSON.stringify({
          kind: 'widget', saved: null, triggers: ['emails from github'], description: null,
          widget: {
            type: 'list', title: 'emails from github', body: null, pages: null, countdownSeconds: null, figureMode: null,
            counters: null, menu: null, sidebar: null,
            items: [{ label: 'notification 0 — GitHub', done: null, ref: 'gh0', value: null, domain: null, format: null, open: null, action: null, rows: null }],
            bindings: [],
            source: { plugin: 'gmail', tool: 'search', argsJson, ttlSec: 60 },
          },
        }),
      }],
    }],
  ]);
}

const gmailDeps = (model: Model) => ({
  apiKey: 'unused', model: 'unused', mode: 'lens' as const, library: [], current: null, modelOverride: model,
  connected: [{ manifest: gmail, ctx: async () => ({ credential: 'tok', fetch: gmailFetch }) }],
});

describe('a source that would refetch without its own arguments', () => {
  it('refuses a gmail source whose argsJson never parsed, instead of shipping the filtered rows', async () => {
    const { widget, error } = await requestWidget('show me emails from github', gmailDeps(gmailDraft('')), () => 'w3');
    expect(error).toContain('gmail.search');
    expect(error).toContain('query');
    expect(widget.title).toBe("Couldn't build that");
  });

  it('refuses a query left blank, which is the whole mailbox under any title', async () => {
    const { error } = await requestWidget('show me emails from github', gmailDeps(gmailDraft('{"query":"  ","max":10}')), () => 'w4');
    expect(error).toContain('leaving query empty');
  });

  it('logs the argsJson it could not read, so the log answers how often this happens', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await requestWidget('show me emails from github', gmailDeps(gmailDraft('')), () => 'w6');
      expect(warn.mock.calls.flat().join(' ')).toContain('argsJson did not parse');
    } finally {
      warn.mockRestore();
    }
  });

  it('publishes the same draft when the source carries the call it was built from', async () => {
    const { widget, error } = await requestWidget('show me emails from github', gmailDeps(gmailDraft('{"query":"from:github","max":10}')), () => 'w5');
    expect(error).toBeUndefined();
    expect(widget.source?.args).toEqual({ query: 'from:github', max: 10 });
  });
});
