import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Usage, type Model, type ModelRequest, type ModelResponse } from '@openai/agents';
import type { Widget } from '@lod/widget-spec';
import { DeviceObject } from '../src/device.js';
import { DRAFT_ATTEMPTS } from '../src/agent.js';
import { sqlStorage } from './sql.js';

/**
 * The lens request path's bounded retry, driven through the real device object: the real
 * request(), the real draftWithRetries() and requestWidget(), and only the model scripted.
 *
 * The demo defect this pins: on the build Jonathan demoed, roughly one "make math
 * flashcards" in five answered "Couldn't build that" with no cards while the retries right
 * after it worked. A transient bad pass must not be the wearer's first answer, and it must
 * not cost a good request anything either.
 */

const env = {
  OPENAI_API_KEY: 'test', OPENAI_MODEL: 'test', DEEPGRAM_API_KEY: 'test', DEEPGRAM_MODEL: 'test',
  GOOGLE_CLIENT_ID: 'client', GOOGLE_CLIENT_SECRET: 'secret', TELEGRAM_BOT_TOKEN: 'test',
  TELEGRAM_OWNER_ID: '1', DEVICE_TOKEN: 'test', CONNECTIONS_KEY: 'k', PUBLIC_BASE_URL: 'http://localhost:8787',
};

/** The agent's final answer, as the SDK hands it over: one structured-output message. */
const widgetOutput = (title: string, cards: string[]): ModelResponse['output'] => [{
  type: 'message', role: 'assistant', status: 'completed',
  content: [{
    type: 'output_text',
    text: JSON.stringify({
      kind: 'widget', saved: null, triggers: ['quiz me'], description: `A ${title} deck.`,
      widget: {
        type: 'list', title, body: null, pages: null, countdownSeconds: null, figureMode: null,
        counters: null, bindings: [], sidebar: null, menu: null, source: null,
        items: cards.map((label) => ({
          label, done: null, ref: null, value: null, domain: null, format: null, action: null, rows: null,
          open: { title: null, body: `Answer: ${label}`, pages: null, target: 'sidebar' },
        })),
      },
    }),
  }],
}] as ModelResponse['output'];

/** A pass that "succeeded" with nothing on it: no body, no rows, nothing to look at. */
const emptyOutput = (): ModelResponse['output'] => [{
  type: 'message', role: 'assistant', status: 'completed',
  content: [{
    type: 'output_text',
    text: JSON.stringify({
      kind: 'widget', saved: null, triggers: null, description: null,
      widget: {
        type: 'text', title: 'Maths', body: null, pages: null, countdownSeconds: null, figureMode: null,
        counters: null, bindings: [], sidebar: null, menu: null, source: null, items: null,
      },
    }),
  }],
}] as ModelResponse['output'];

type Answer = ModelResponse['output'] | Error | Promise<ModelResponse['output']>;

/** The model, scripted per pass, so a "flaky pass" is an Error and a held one is a Promise. */
class StatefulModel implements Model {
  calls = 0;
  constructor(private answer: (n: number) => Answer) {}
  async getResponse(_req: ModelRequest): Promise<ModelResponse> {
    const n = ++this.calls;
    const answer = this.answer(n);
    if (answer instanceof Error) throw answer;
    return { usage: new Usage(), output: await answer, responseId: `r${n}` };
  }
  // eslint-disable-next-line require-yield
  async *getStreamedResponse(): AsyncIterable<never> {
    throw new Error('not used');
  }
}

/** The DO surface these tests drive; agentDeps is private on the class but reachable at runtime. */
type Device = {
  request(text: string): Promise<Widget>;
  draft(description: string): Promise<{ widget: Widget; error?: string }>;
  getCurrent(): Promise<{ widget: Widget | null; serverNow: number }>;
  saveWidget(input: { name: string; triggers: string[]; description: string; params: never[]; spec: unknown }): unknown;
  agentDeps: (mode: 'lens' | 'studio', library: unknown[]) => Promise<unknown>;
};

/**
 * The real object over a real SQLite, with only the agent wired to a scripted model: the
 * pass, the retry, the widget conversion and the fallback card are all the shipped code.
 */
function makeDevice(model: Model): Device {
  const sql = sqlStorage(new DatabaseSync(':memory:'));
  const device = new DeviceObject({ storage: { sql } } as never, env as never) as unknown as Device;
  device.agentDeps = async (mode) => ({
    apiKey: 'unused', model: 'unused', connected: [], library: [], current: null, mode, modelOverride: model,
  });
  return device;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('a lens request that fails', () => {
  it('retries a failed pass and puts the good widget on glass', async () => {
    const model = new StatefulModel((n) => (n === 1 ? new Error('model blew up') : widgetOutput('Maths', ['7 × 8', '12 + 19'])));
    const device = makeDevice(model);

    const w = await device.request('make math flashcards');

    expect(model.calls).toBe(2);
    expect(w.title).toBe('Maths');
    expect(w.items?.map((i) => i.label)).toEqual(['7 × 8', '12 + 19']);
    expect((await device.getCurrent()).widget?.title).toBe('Maths');
  });

  it('costs a good first pass exactly the one agent call it costs today', async () => {
    const model = new StatefulModel(() => widgetOutput('Maths', ['7 × 8']));
    const device = makeDevice(model);

    const w = await device.request('make math flashcards');

    expect(model.calls).toBe(1);
    expect(w.title).toBe('Maths');
  });

  it('retries a pass that answered with a widget that has nothing on it', async () => {
    const model = new StatefulModel((n) => (n === 1 ? emptyOutput() : widgetOutput('Maths', ['7 × 8'])));
    const device = makeDevice(model);

    const w = await device.request('make math flashcards');

    expect(model.calls).toBe(2);
    expect(w.title).toBe('Maths');
  });

  it("ends on the fallback card after exactly three attempts, and logs each one's reason", async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const model = new StatefulModel((n) => new Error(`pass ${n} blew up`));
    const device = makeDevice(model);

    const w = await device.request('make math flashcards');

    expect(model.calls).toBe(DRAFT_ATTEMPTS);
    expect(model.calls).toBe(3);
    expect(w.title).toBe("Couldn't build that");
    expect(w.body).toBe('make math flashcards');
    expect((await device.getCurrent()).widget?.title).toBe("Couldn't build that");
    const lines = warned.mock.calls.map((c) => c.join(' '));
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain('lens draft failed on attempt 1/3 (pass 1 blew up), retrying');
    expect(lines[1]).toContain('attempt 2/3 (pass 2 blew up), retrying');
    expect(lines[2]).toContain('attempt 3/3 (pass 3 blew up), using the fallback');
  });

  it('does not retry a saved widget the request already matched', async () => {
    const model = new StatefulModel(() => widgetOutput('Maths', ['7 × 8']));
    const device = makeDevice(model);
    device.saveWidget({
      name: 'math flashcards', triggers: [], description: '', params: [],
      spec: { type: 'text', title: 'math flashcards', body: 'Q: 7 × 8 · A: 56', bindings: {} },
    });

    const w = await device.request('start math flashcards');

    expect(model.calls).toBe(0);
    expect(w.title).toBe('math flashcards');
  });

  it('never publishes an older retry that finishes after a newer request', async () => {
    const logged = vi.spyOn(console, 'info').mockImplementation(() => {});
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let inSecondPass!: () => void;
    const secondPass = new Promise<void>((resolve) => { inSecondPass = resolve; });
    const model = new StatefulModel((n) => {
      if (n === 1) return new Error('first pass blew up');
      if (n === 2) {
        inSecondPass();
        return held.then(() => widgetOutput('Maths', ['old card']));
      }
      return widgetOutput('Pasta', ['9 minutes']);
    });
    const device = makeDevice(model);

    const older = device.request('make math flashcards');
    await secondPass;

    const newer = await device.request('pasta timer 9');
    expect(newer.title).toBe('Pasta');

    release();
    const answered = await older;

    expect(answered.title).toBe('Pasta');
    expect((await device.getCurrent()).widget?.title).toBe('Pasta');
    expect(logged.mock.calls.map((c) => c.join(' ')).join('\n')).toContain('a newer request owns the screen');
  });
});

describe('a studio draft that fails', () => {
  it('retries behind the same helper, so a transient bad pass is not a red error', async () => {
    const model = new StatefulModel((n) => (n === 1 ? new Error('model blew up') : widgetOutput('Maths', ['7 × 8'])));
    const device = makeDevice(model);

    const r = await device.draft('a deck of math flashcards');

    expect(model.calls).toBe(2);
    expect(r.error).toBeUndefined();
    expect(r.widget.title).toBe('Maths');
  });

  it('still reports the failure after the last attempt', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const model = new StatefulModel(() => new Error('model blew up'));
    const device = makeDevice(model);

    const r = await device.draft('a deck of math flashcards');

    expect(model.calls).toBe(3);
    expect(r.error).toBe('model blew up');
  });
});
