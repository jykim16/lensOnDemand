import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DeviceRegistry } from '../src/registry.js';
import { signInitData } from '../src/telegram.js';
import { sqlStorage } from './sql.js';

// index.ts re-exports the DO class, which imports `cloudflare:workers`; these tests
// run the Hono app with a stubbed DEVICE binding, so that module is never loaded.
vi.mock('../src/device.js', () => ({ DeviceObject: class {} }));

const { default: app } = await import('../src/index.js');

const BOT = '123456:TEST-token';
const OWNER_ID = '42';

type Stub = {
  draft: (description: string) => Promise<unknown>;
  refine: (widget: unknown, instruction: string) => Promise<unknown>;
  draftAction: (widget: unknown, input: unknown) => Promise<unknown>;
};

function env(over: Partial<Stub> = {}) {
  const stub: Stub = {
    draft: vi.fn(async () => ({})),
    refine: vi.fn(async () => ({})),
    draftAction: vi.fn(async () => ({})),
    ...over,
  };
  // The studio's door is the control object's users table now, so each env gets a real one.
  const registry = new DeviceRegistry(
    { storage: { sql: sqlStorage(new DatabaseSync(':memory:')) } } as never,
    { TELEGRAM_OWNER_ID: OWNER_ID } as never,
  );
  return {
    TELEGRAM_BOT_TOKEN: BOT,
    TELEGRAM_OWNER_ID: OWNER_ID,
    DEVICE: { idFromName: (n: string) => n, get: () => stub },
    CONTROL: { idFromName: (n: string) => n, get: () => registry },
    stub,
  };
}

async function initData(userId = Number(OWNER_ID)) {
  return signInitData(
    { auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: userId, first_name: 'J' }) },
    BOT,
  );
}

const post = async (path: string, body: unknown, e: object, auth?: string) =>
  app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(auth ? { authorization: auth } : {}) },
    body: JSON.stringify(body),
  }, e as never);

const widget = { id: 'w1', type: 'text', title: 'Hi', body: 'there', bindings: {} };

describe('the studio authoring routes', () => {
  beforeEach(() => vi.clearAllMocks());

  it('reject every authoring route without initData, without touching the device', async () => {
    const e = env();
    for (const [path, body] of [
      ['/studio/api/draft', { description: 'a scorer for four players' }],
      ['/studio/api/draft/refine', { widget, instruction: 'add a fifth player' }],
      ['/studio/api/draft/action', { widget, gesture: 'press' }],
    ] as const) {
      expect((await post(path, body, e)).status).toBe(401);
    }
    expect(e.stub.draft).not.toHaveBeenCalled();
    expect(e.stub.refine).not.toHaveBeenCalled();
    expect(e.stub.draftAction).not.toHaveBeenCalled();
  });

  it('returns the draft with its triggers, keeping widget and error where they were', async () => {
    const e = env({
      draft: vi.fn(async () => ({ widget, triggers: ['keep score', 'new game'], description: 'A scorer.', error: undefined })),
    });
    const res = await post('/studio/api/draft', { description: 'a scorer for four players' }, e, `tma ${await initData()}`);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ widget, triggers: ['keep score', 'new game'], description: 'A scorer.' });
    expect(e.stub.draft).toHaveBeenCalledWith('a scorer for four players');
  });

  it('keeps an empty triggers list, so an old worker is still distinguishable', async () => {
    const e = env({ draft: vi.fn(async () => ({ widget, triggers: [] })) });
    const res = await post('/studio/api/draft', { description: 'anything' }, e, `tma ${await initData()}`);
    expect(await res.json()).toEqual({ widget, triggers: [] });
  });

  it('refines the widget the caller sends, not one the server holds', async () => {
    const refined = { id: 'w1', type: 'countdown', title: 'ten minutes', countdown: { durationSec: 600, endsAt: '2026-11-25T09:00:00Z' }, bindings: {} };
    const e = env({ refine: vi.fn(async () => ({ widget: refined, triggers: ['ten minute timer'], description: 'Ten minutes now.' })) });

    const res = await post('/studio/api/draft/refine', { widget, instruction: 'make the timer ten minutes' }, e, `tma ${await initData()}`);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ widget: refined, triggers: ['ten minute timer'], description: 'Ten minutes now.' });
    expect(e.stub.refine).toHaveBeenCalledWith(widget, 'make the timer ten minutes');
  });

  it('answers 400 when the caller sends no usable widget to refine', async () => {
    const e = env({ refine: vi.fn(async () => ({ error: "that widget isn't valid: type invalid" })) });
    const res = await post('/studio/api/draft/refine', { widget: { type: 'nope' }, instruction: 'tidy it' }, e, `tma ${await initData()}`);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "that widget isn't valid: type invalid" });
  });

  it('runs a draft action and passes the dry-run marker through untouched', async () => {
    const reply = {
      widget, dryRun: true,
      wouldCall: { plugin: 'gmail', tool: 'archive', args: { id: 'm1' }, destructive: true },
    };
    const e = env({ draftAction: vi.fn(async () => reply) });

    const res = await post('/studio/api/draft/action', { widget, menuItemId: 1, selected: 0 }, e, `tma ${await initData()}`);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(reply);
    // dryRun is absent from the request, so the device decides: the safe default is its own.
    expect(e.stub.draftAction).toHaveBeenCalledWith(widget, { widget, menuItemId: 1, selected: 0 });
  });

  it('answers 400 for a menu id the draft does not have', async () => {
    const e = env({ draftAction: vi.fn(async () => ({ widget, badMenu: 'menuItemId 9 is not on this widget' })) });
    const res = await post('/studio/api/draft/action', { widget, menuItemId: 9 }, e, `tma ${await initData()}`);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'menuItemId 9 is not on this widget' });
  });

  it('answers 400 when the draft is not a widget at all', async () => {
    const e = env({ draftAction: vi.fn(async () => ({ widget: null, error: "that widget isn't valid: items Required" })) });
    const res = await post('/studio/api/draft/action', { widget: { type: 'list' }, gesture: 'press' }, e, `tma ${await initData()}`);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "that widget isn't valid: items Required" });
  });

  it('hands an actionless request the draft back unchanged', async () => {
    const e = env({ draftAction: vi.fn(async () => ({ widget })) });
    const res = await post('/studio/api/draft/action', { widget }, e, `tma ${await initData()}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ widget });
  });
});
