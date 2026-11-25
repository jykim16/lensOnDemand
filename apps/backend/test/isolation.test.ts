import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Widget } from '@lod/widget-spec';
import { DeviceObject } from '../src/device.js';
import { DeviceRegistry } from '../src/registry.js';
import { LEGACY_OWNER, encodeOwnerState, ownerForTelegram, ownerFromState } from '../src/owner.js';
import { signInitData } from '../src/telegram.js';
import { sqlStorage, type TestSql } from './sql.js';

/**
 * Two people, two lenses, one deployment. Every assertion here is a way a request for
 * one owner could reach another's: a token that resolves to the wrong object, a pairing
 * code that mints for the issuer's account and no one else, a widget that shows up in
 * someone else's library, a Google state that lands in the wrong object.
 *
 * The real Hono app over real DeviceObjects (one per owner, each with its own SQLite,
 * exactly as the deployed Worker names them) and the real control object for tokens.
 * Only Google's token endpoint is stubbed.
 */

const BOT = '123456:TEST-token';
const KEY = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));

/** A: the legacy account, which must keep the object named `owner`. B: a second, invited user. C: nobody. */
const A = 1;
const B = 2;
const C = 3;
const LEGACY_TOKEN = 'legacy-device-token';

const ENV = {
  OPENAI_API_KEY: 'test', OPENAI_MODEL: 'test', DEEPGRAM_API_KEY: 'test', DEEPGRAM_MODEL: 'test',
  GOOGLE_CLIENT_ID: 'client', GOOGLE_CLIENT_SECRET: 'secret', TELEGRAM_BOT_TOKEN: BOT,
  TELEGRAM_OWNER_ID: String(A),
  DEVICE_TOKEN: LEGACY_TOKEN, CONNECTIONS_KEY: KEY, PUBLIC_BASE_URL: 'http://localhost:8787',
};

const { default: app } = await import('../src/index.js');

/** The pasta timer A builds in her studio and sends to her glasses. */
const pasta = {
  name: 'Pasta',
  triggers: ['pasta timer'],
  description: 'nine minutes',
  params: [],
  spec: { type: 'text', title: 'Pasta', body: '9:00', bindings: {} },
};

type Device = {
  getCurrent(): Promise<{ widget: Widget | null }>;
  listSaved(): { id: string; name: string }[];
  listConnections(): { plugin: string; status: string }[];
  home(): { widgets: { id: string; name: string }[]; total: number };
};

type Obj = { device: Device; sql: TestSql };

function harness() {
  const registrySql = sqlStorage(new DatabaseSync(':memory:'));
  const registry = new DeviceRegistry({ storage: { sql: registrySql } } as never, ENV as never);
  // B is a registered person, not an allowlisted one: the row is the one redeeming a code
  // writes (invites.test.ts drives that path over HTTP; here B just has to be in).
  registrySql.exec(
    'INSERT INTO users (telegram_id, created, source, admin) VALUES (?, ?, ?, 0)', String(B), Date.now(), 'invite',
  );
  const objects = new Map<string, Obj>();
  /** Every object name the app asked for, so "touched no object" is checkable. */
  const touched: string[] = [];

  const objectFor = (name: string): Obj => {
    touched.push(name);
    let o = objects.get(name);
    if (!o) {
      const sql = sqlStorage(new DatabaseSync(':memory:'));
      const device = new DeviceObject({ storage: { sql } } as never, ENV as never) as unknown as Device;
      o = { device, sql };
      objects.set(name, o);
    }
    return o;
  };

  const env = {
    ...ENV,
    DEVICE: { idFromName: (n: string) => n, get: (n: string) => objectFor(n).device },
    CONTROL: { idFromName: (n: string) => n, get: () => registry },
  };

  const json = (init: RequestInit) => ({ 'content-type': 'application/json', ...init.headers });
  const studio = async (telegramId: number, path: string, init: RequestInit = {}) =>
    app.request(path, {
      ...init,
      headers: {
        ...json(init),
        authorization: `tma ${await signInitData(
          { auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: telegramId, first_name: 'J' }) },
          BOT,
        )}`,
      },
    }, env as never);
  const lens = (token: string, path: string, init: RequestInit = {}) =>
    app.request(path, { ...init, headers: { ...json(init), authorization: `Bearer ${token}` } }, env as never);
  const pair = (code: string) =>
    app.request('/api/lens/pair', { method: 'POST', headers: json({}), body: JSON.stringify({ code }) }, env as never);
  /** A request nothing authenticates, such as Google's callback. */
  const raw = (path: string) => app.request(path, {}, env as never);

  /** A saved widget's id, as the studio that saved it knows it. */
  const save = async (telegramId: number, body: object = pasta): Promise<string> =>
    (await (await studio(telegramId, '/studio/api/saved', { method: 'POST', body: JSON.stringify(body) })).json() as { id: string }).id;

  return { registry, registrySql, objects, touched, studio, lens, pair, raw, save };
}

const stubGoogle = () =>
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({
    access_token: 'access-token', expires_in: 3600, refresh_token: 'refresh-token', scope: 'gmail.modify tasks',
  }), { status: 200, headers: { 'content-type': 'application/json' } }));

afterEach(() => vi.unstubAllGlobals());

describe('owner ids', () => {
  it('maps the legacy Telegram account to the object the single-owner build wrote, and everyone else by id', () => {
    expect(ownerForTelegram(A, String(A))).toBe(LEGACY_OWNER);
    expect(ownerForTelegram(B, String(A))).toBe('tg:2');
    // Nothing else may name an object: a state with a path or a JSON blob in it is refused.
    expect(ownerFromState(`${encodeOwnerState('tg:2')}.abc`)).toBe('tg:2');
    expect(ownerFromState(`${btoa('../../etc')}.abc`)).toBeNull();
    expect(ownerFromState('nope')).toBeNull();
  });

});

describe('the studio door', () => {
  it('opens the object named owner for the legacy account', async () => {
    const h = harness();
    expect((await h.studio(A, '/studio/api/saved')).status).toBe(200);
    expect([...h.objects.keys()]).toEqual([LEGACY_OWNER]);
  });

  it('gives a second registered account its own object, empty', async () => {
    const h = harness();
    await h.save(A);
    const res = await h.studio(B, '/studio/api/saved');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
    expect([...h.objects.keys()].sort()).toEqual([LEGACY_OWNER, 'tg:2'].sort());
  });

  it('answers 403 to an account with no users row and touches no object', async () => {
    const h = harness();
    expect((await h.studio(C, '/studio/api/saved')).status).toBe(403);
    expect(h.touched).toEqual([]);
  });
});

describe('device tokens', () => {
  it('keeps the legacy DEVICE_TOKEN working, mapped to the legacy owner', async () => {
    const h = harness();
    const id = await h.save(A);
    await h.studio(A, `/studio/api/saved/${id}/send`, { method: 'POST' });
    const res = await h.lens(LEGACY_TOKEN, '/api/lens/widget');
    expect(res.status).toBe(200);
    expect((await res.json() as { widget: Widget }).widget.title).toBe('Pasta');
    expect([...new Set(h.touched)]).toEqual([LEGACY_OWNER]);
  });

  it('refuses a token that was never minted, without touching an object', async () => {
    const h = harness();
    const res = await h.lens('made-up-token', '/api/lens/home');
    expect(res.status).toBe(401);
    expect(h.touched).toEqual([]);
  });

  it('stores only the token hash', async () => {
    const h = harness();
    const code = (await (await h.studio(B, '/studio/api/devices/pairing', { method: 'POST' })).json() as { code: string }).code;
    const token = (await (await h.pair(code)).json() as { token: string }).token;
    const stored = h.registrySql.exec<{ token_hash: string }>('SELECT token_hash FROM devices').toArray();
    expect(stored).toHaveLength(1);
    expect(stored[0]!.token_hash).not.toBe(token);
    expect(JSON.stringify(h.registrySql.exec('SELECT * FROM devices').toArray())).not.toContain(token);
  });

  it('lists only live lenses: a revoked one leaves the list and its token stops working', async () => {
    const h = harness();
    const pairOne = async () =>
      (await (await h.studio(B, '/studio/api/devices/pairing', { method: 'POST' })).json() as { code: string }).code;
    const first = await (await h.pair(await pairOne())).json() as { token: string; deviceId: string };
    const second = await (await h.pair(await pairOne())).json() as { token: string; deviceId: string };
    expect(await (await h.studio(B, '/studio/api/devices')).json() as unknown[]).toHaveLength(2);

    expect((await h.studio(B, `/studio/api/devices/${first.deviceId}`, { method: 'DELETE' })).status).toBe(200);

    const listed = await (await h.studio(B, '/studio/api/devices')).json() as { id: string }[];
    expect(listed.map((d) => d.id)).toEqual([second.deviceId]);
    expect((await h.lens(first.token, '/api/lens/home')).status).toBe(401);
    expect((await h.lens(second.token, '/api/lens/home')).status).toBe(200);
  });

  it('stops resolving a revoked token on the next request', async () => {
    const h = harness();
    const issued = await (await h.studio(B, '/studio/api/devices/pairing', { method: 'POST' })).json() as { code: string };
    const { token, deviceId } = await (await h.pair(issued.code)).json() as { token: string; deviceId: string };
    expect((await h.lens(token, '/api/lens/home')).status).toBe(200);

    expect((await h.studio(B, `/studio/api/devices/${deviceId}`, { method: 'DELETE' })).status).toBe(200);

    expect((await h.lens(token, '/api/lens/home')).status).toBe(401);
  });
});

describe('pairing', () => {
  it('gives a lens the token for the account whose studio issued the code, and only that one', async () => {
    const h = harness();
    const id = await h.save(A);
    await h.studio(A, `/studio/api/saved/${id}/send`, { method: 'POST' });

    const issued = await (await h.studio(A, '/studio/api/devices/pairing', { method: 'POST' })).json() as { code: string; expiresAt: number };
    expect(issued.code).toMatch(/^[0-9A-Z]{8}$/);
    expect(issued.expiresAt).toBeGreaterThan(Date.now());

    const res = await h.pair(issued.code);
    expect(res.status).toBe(200);
    const { token } = await res.json() as { token: string };

    // The token opens A's state: her widget is on glass and her library has the row.
    const current = await (await h.lens(token, '/api/lens/widget')).json() as { widget: Widget };
    expect(current.widget.title).toBe('Pasta');
    expect((await (await h.lens(token, '/api/lens/home')).json() as { total: number }).total).toBe(1);

    // And it is A's device, not B's.
    expect(await (await h.studio(A, '/studio/api/devices')).json() as unknown[]).toHaveLength(1);
    expect(await (await h.studio(B, '/studio/api/devices')).json() as unknown[]).toHaveLength(0);
  });

  it('accepts a code the wearer typed back with different case and a dash', async () => {
    const h = harness();
    const { code } = await (await h.studio(B, '/studio/api/devices/pairing', { method: 'POST' })).json() as { code: string };
    const typed = `${code.slice(0, 4).toLowerCase()}-${code.slice(4)}`;
    expect((await h.pair(typed)).status).toBe(200);
  });

  it('redeems a code once: the second pair is a 409', async () => {
    const h = harness();
    const { code } = await (await h.studio(A, '/studio/api/devices/pairing', { method: 'POST' })).json() as { code: string };
    expect((await h.pair(code)).status).toBe(200);
    const again = await h.pair(code);
    expect(again.status).toBe(409);
    expect((await again.json() as { reason: string }).reason).toBe('used');
  });

  it('refuses an expired code with a 410 and an unknown one with a 404', async () => {
    const h = harness();
    // Minted a moment ago with no time left: the code is real, its window is not.
    const { code } = await h.registry.createPairing(LEGACY_OWNER, -1);
    const expired = await h.pair(code);
    expect(expired.status).toBe(410);
    expect((await expired.json() as { reason: string }).reason).toBe('expired');
    expect((await h.pair('ZZZZZZZZ')).status).toBe(404);
  });

  it('never lets a code mint a token for an owner other than the one it was issued to', async () => {
    const h = harness();
    await h.save(A);
    // B's studio asks for a code; redeeming it reaches B's object, which is empty.
    const { code } = await (await h.studio(B, '/studio/api/devices/pairing', { method: 'POST' })).json() as { code: string };
    const { token } = await (await h.pair(code)).json() as { token: string };
    expect((await (await h.lens(token, '/api/lens/home')).json() as { total: number }).total).toBe(0);
    expect((await (await h.lens(token, '/api/lens/widget')).json() as { widget: Widget | null }).widget).toBeNull();
  });
});

describe('isolation between two owners', () => {
  /** A has a saved widget on her glasses and a Google connection; B has a lens and nothing else. */
  async function twoUsers() {
    const h = harness();
    const pastaId = await h.save(A);
    await h.studio(A, `/studio/api/saved/${pastaId}/send`, { method: 'POST' });
    const aObj = h.objects.get(LEGACY_OWNER)!;
    aObj.sql.exec(
      `INSERT INTO connections (key, kind, scopes, secret, status, last_ok, updated)
       VALUES ('google', 'oauth', '[]', 'sealed-for-a', 'connected', 0, 0)`,
    );
    const bCode = (await (await h.studio(B, '/studio/api/devices/pairing', { method: 'POST' })).json() as { code: string }).code;
    const bToken = (await (await h.pair(bCode)).json() as { token: string }).token;
    return { h, pastaId, bToken };
  }

  it("keeps A's library and home payload out of B's", async () => {
    const { h, bToken } = await twoUsers();
    expect((await (await h.lens(LEGACY_TOKEN, '/api/lens/home')).json() as { total: number }).total).toBe(1);
    const bHome = await (await h.lens(bToken, '/api/lens/home')).json() as { widgets: unknown[]; total: number };
    expect(bHome).toMatchObject({ widgets: [], total: 0 });
    expect(await (await h.studio(B, '/studio/api/saved')).json()).toEqual([]);
  });

  it("keeps A's current widget out of B's", async () => {
    const { h, bToken } = await twoUsers();
    expect((await (await h.lens(LEGACY_TOKEN, '/api/lens/widget')).json() as { widget: Widget }).widget.title).toBe('Pasta');
    expect(await (await h.lens(bToken, '/api/lens/widget')).json()).toMatchObject({ widget: null });
    expect(await (await h.studio(B, '/studio/api/current')).json()).toMatchObject({ widget: null });
  });

  it("refuses B's token launching A's saved id", async () => {
    const { h, pastaId, bToken } = await twoUsers();
    const res = await h.lens(bToken, `/api/lens/saved/${pastaId}/send`, { method: 'POST' });
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ reason: 'missing_saved' });
    // A's own lens still can.
    expect((await h.lens(LEGACY_TOKEN, `/api/lens/saved/${pastaId}/send`, { method: 'POST' })).status).toBe(200);
  });

  it("keeps A's Google connection out of B's connection list", async () => {
    const { h } = await twoUsers();
    const a = await (await h.studio(A, '/studio/api/connections')).json() as { plugin: string; status: string }[];
    const b = await (await h.studio(B, '/studio/api/connections')).json() as { plugin: string; status: string }[];
    expect(a.find((c) => c.plugin === 'gmail')?.status).toBe('connected');
    expect(b.every((c) => c.status === 'not_connected')).toBe(true);
  });

  it("refuses B's studio deleting A's saved widget", async () => {
    const { h, pastaId } = await twoUsers();
    await h.studio(B, `/studio/api/saved/${pastaId}`, { method: 'DELETE' });
    expect(await (await h.studio(A, '/studio/api/saved')).json() as unknown[]).toHaveLength(1);
  });
});

describe('Google sign-in per owner', () => {
  it('records the owner that started the link and connects that owner only', async () => {
    const h = harness();
    const { url } = await (await h.studio(A, '/studio/api/connections/google/start', { method: 'POST' })).json() as { url: string };
    const state = new URL(url).searchParams.get('state')!;
    expect(ownerFromState(state)).toBe(LEGACY_OWNER);

    stubGoogle();
    const res = await h.raw(`/oauth/google/callback?state=${encodeURIComponent(state)}&code=abc`);
    expect(res.status).toBe(200);

    const a = await (await h.studio(A, '/studio/api/connections')).json() as { plugin: string; status: string }[];
    const b = await (await h.studio(B, '/studio/api/connections')).json() as { plugin: string; status: string }[];
    expect(a.find((c) => c.plugin === 'gmail')?.status).toBe('connected');
    expect(b.every((c) => c.status === 'not_connected')).toBe(true);
  });

  it("cannot complete a state minted for A into B's object", async () => {
    const h = harness();
    const { url } = await (await h.studio(A, '/studio/api/connections/google/start', { method: 'POST' })).json() as { url: string };
    const aState = new URL(url).searchParams.get('state')!;

    stubGoogle();
    // B's object exists (B's studio opened it) and is the one a forged state names.
    expect((await h.studio(B, '/studio/api/saved')).status).toBe(200);

    // Rewrite only the owner segment of A's state. The callback then routes to B's object,
    // which holds no such row, so nothing is exchanged and B stays unconnected.
    const forged = `${encodeOwnerState('tg:2')}.${aState.split('.')[1]}`;
    expect((await h.raw(`/oauth/google/callback?state=${encodeURIComponent(forged)}&code=abc`)).status).toBe(400);
    const b = await (await h.studio(B, '/studio/api/connections')).json() as { status: string }[];
    expect(b.every((c) => c.status === 'not_connected')).toBe(true);

    // The object itself refuses too, even handed the state and the owner explicitly.
    type Callback = { googleCallback(owner: string, state: string, code: string): Promise<{ ok: boolean }> };
    const bObject = h.objects.get('tg:2')!.device as unknown as Callback;
    expect(await bObject.googleCallback('tg:2', aState, 'abc')).toMatchObject({ ok: false });

    // A's own object still redeems the state it minted.
    const aObject = h.objects.get(LEGACY_OWNER)!.device as unknown as Callback;
    expect(await aObject.googleCallback(LEGACY_OWNER, aState, 'abc')).toMatchObject({ ok: true });
  });

  it('answers 400 for a state that names no owner, without touching an object', async () => {
    const h = harness();
    expect((await h.raw('/oauth/google/callback?state=garbage&code=abc')).status).toBe(400);
    expect(h.touched).toEqual([]);
  });
});
