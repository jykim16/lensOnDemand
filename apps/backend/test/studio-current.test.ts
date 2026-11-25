import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DeviceRegistry } from '../src/registry.js';
import { signInitData } from '../src/telegram.js';
import { sqlStorage } from './sql.js';

// index.ts re-exports the DO class, which imports `cloudflare:workers`; this test
// runs the Hono app with a stubbed DEVICE binding, so that module is never loaded.
vi.mock('../src/device.js', () => ({ DeviceObject: class {} }));

const { default: app } = await import('../src/index.js');

const BOT = '123456:TEST-token';
const OWNER_ID = '42';

type Stub = { getCurrent: () => Promise<unknown> };

function env(getCurrent: Stub['getCurrent']) {
  const stub: Stub = { getCurrent: vi.fn(getCurrent) };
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

const call = (e: object, authorization?: string) =>
  app.request('/studio/api/current', authorization ? { headers: { authorization } } : {}, e as never);

const widget = { id: 'w1', type: 'list', title: 'Inbox', sections: [] };

describe('GET /studio/api/current', () => {
  beforeEach(() => vi.clearAllMocks());

  it('rejects a request with no initData without touching the Durable Object', async () => {
    const e = env(async () => ({ widget: null, serverNow: 1 }));
    const res = await call(e);
    expect(res.status).toBe(401);
    expect(e.stub.getCurrent).not.toHaveBeenCalled();
  });

  it('returns a null widget with 200 when nothing has been sent', async () => {
    const e = env(async () => ({ widget: null, serverNow: 1_764_000_000_000 }));
    const res = await call(e, `tma ${await initData()}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ widget: null, serverNow: 1_764_000_000_000 });
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('passes a widget through with the DO serverNow', async () => {
    const e = env(async () => ({ widget, serverNow: 1_764_000_000_001 }));
    const res = await call(e, `tma ${await initData()}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ widget, serverNow: 1_764_000_000_001 });
  });

  it('answers 503, not 500, when getCurrent rejects', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    const e = env(async () => {
      throw new Error('DO unreachable');
    });
    const res = await call(e, `tma ${await initData()}`);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'device unavailable' });
    expect(res.headers.get('cache-control')).toBe('no-store');
    quiet.mockRestore();
  });
});
