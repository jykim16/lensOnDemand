import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { Widget } from '@lod/widget-spec';
import { DeviceObject } from '../src/device.js';
import { DeviceRegistry, INVITE_ATTEMPT_WINDOW_MS, INVITE_ATTEMPTS, INVITE_TTL_MS } from '../src/registry.js';
import { LEGACY_OWNER } from '../src/owner.js';
import { signInitData } from '../src/telegram.js';
import { sqlStorage, type TestSql } from './sql.js';

/**
 * The door, end to end: the real Hono app over a real control object and a real
 * DeviceObject per owner. One rule — a row in the users table — admits the operator,
 * an allowlisted id and a redeemed invitee alike, and every test here is a way that
 * rule could be widened by accident: a var naming someone the table does not,
 * a code spent for the wrong account, a code spent twice, a guess with no cost.
 */

const BOT = '123456:TEST-token';
const KEY = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));

/** 1 is the operator and the only admin. 3 is allowlisted, seeded as an ordinary user. */
const OWNER = 1;
const LISTED = 3;
/** 9 and 10 have no row until an invite is redeemed. */
const INVITEE = 9;
const OTHER = 10;

const ENV = {
  OPENAI_API_KEY: 'test', OPENAI_MODEL: 'test', DEEPGRAM_API_KEY: 'test', DEEPGRAM_MODEL: 'test',
  GOOGLE_CLIENT_ID: 'client', GOOGLE_CLIENT_SECRET: 'secret', TELEGRAM_BOT_TOKEN: BOT,
  TELEGRAM_OWNER_ID: String(OWNER), TELEGRAM_ALLOWED_IDS: String(LISTED),
  DEVICE_TOKEN: 'legacy-device-token', CONNECTIONS_KEY: KEY, PUBLIC_BASE_URL: 'http://localhost:8787',
};

const { default: app } = await import('../src/index.js');

const pasta = {
  name: 'Pasta',
  triggers: ['pasta timer'],
  description: 'nine minutes',
  params: [],
  spec: { type: 'text', title: 'Pasta', body: '9:00', bindings: {} },
};

type Device = {
  listSaved(): { id: string; name: string }[];
};

function harness() {
  const registrySql = sqlStorage(new DatabaseSync(':memory:'));
  const registry = new DeviceRegistry({ storage: { sql: registrySql } } as never, ENV as never);
  const objects = new Map<string, { device: Device; sql: TestSql }>();
  /** Every device object name the app asked for, so "no object touched" is checkable. */
  const touched: string[] = [];

  const env = {
    ...ENV,
    DEVICE: {
      idFromName: (n: string) => n,
      get: (n: string) => {
        touched.push(n);
        let o = objects.get(n);
        if (!o) {
          const sql = sqlStorage(new DatabaseSync(':memory:'));
          o = { device: new DeviceObject({ storage: { sql } } as never, ENV as never) as unknown as Device, sql };
          objects.set(n, o);
        }
        return o.device;
      },
    },
    CONTROL: { idFromName: (n: string) => n, get: () => registry },
  };

  const studio = async (telegramId: number, path: string, init: RequestInit = {}) =>
    app.request(path, {
      ...init,
      headers: {
        'content-type': 'application/json',
        authorization: `tma ${await signInitData(
          { auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: telegramId, first_name: 'J' }) },
          BOT,
        )}`,
        ...init.headers,
      },
    }, env as never);

  const mint = async (telegramId = OWNER) => {
    const res = await studio(telegramId, '/studio/api/invites', { method: 'POST' });
    return { res, body: await res.json() as { code?: string; expiresAt?: number; error?: string; reason?: string } };
  };
  const redeem = async (telegramId: number, code: string, extra: object = {}) => {
    const res = await studio(telegramId, '/studio/api/invite/redeem', {
      method: 'POST', body: JSON.stringify({ code, ...extra }),
    });
    return { res, body: await res.json() as { reason?: string; alreadyRegistered?: boolean; retryAfterMs?: number } };
  };
  const users = () => registrySql.exec<{ telegram_id: string; source: string; admin: number }>(
    'SELECT telegram_id, source, admin FROM users ORDER BY telegram_id',
  ).toArray();
  const invites = () => registrySql.exec<{ code_hash: string; expires: number; redeemed_by: string | null }>(
    'SELECT code_hash, expires, redeemed_by FROM invites',
  ).toArray();

  return { registry, registrySql, objects, touched, studio, mint, redeem, users, invites };
}

describe('minting', () => {
  it('returns one plaintext code and its expiry to the admin row, and to nobody else', async () => {
    const h = harness();
    const { res, body } = await h.mint();
    expect(res.status).toBe(200);
    expect(body.code).toMatch(/^[0-9A-Z]{4}(-[0-9A-Z]{4}){3}$/);
    expect(body.expiresAt).toBeGreaterThan(Date.now() + INVITE_TTL_MS - 60_000);

    // An allowlisted id is an ordinary user row: seeded, admitted, and not a co-admin.
    const listed = await h.mint(LISTED);
    expect(listed.res.status).toBe(403);
    expect(listed.body.reason).toBe('not_admin');

    // An account with no row never reaches the route at all, and says so with its own reason.
    const stranger = await h.mint(INVITEE);
    expect(stranger.res.status).toBe(403);
    expect(stranger.body.reason).toBe('invite_required');
  });

  it('stores only the hash of the code, never the code', async () => {
    const h = harness();
    const { body } = await h.mint();
    const rows = h.invites();
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(body.code!.replace(/-/g, ''));
    expect(rows[0]!.expires).toBe(body.expiresAt);
  });
});

describe('redeeming', () => {
  it('opens the door for the account that redeemed and lands it in its own object', async () => {
    const h = harness();
    // Before: the whole studio API is shut, and no device object is created to find that out.
    const before = await h.studio(INVITEE, '/studio/api/saved');
    expect(before.status).toBe(403);
    expect(await before.json()).toEqual({ error: 'invite required', reason: 'invite_required' });
    expect((await h.studio(INVITEE, '/studio/api/devices/pairing', { method: 'POST' })).status).toBe(403);
    expect(h.touched).toEqual([]);

    const { body } = await h.mint();
    // The body cannot name an account: the id comes from the verified initData only.
    const { res, body: redeemed } = await h.redeem(INVITEE, body.code!, { telegramId: String(OWNER), userId: OWNER });
    expect(res.status).toBe(200);
    expect(redeemed).toMatchObject({ userId: INVITEE, registered: true, alreadyRegistered: false });
    expect(h.users().map((u) => u.telegram_id)).toEqual(['1', '3', '9']);

    // After: the same routes the operator uses, on this account's own object.
    expect((await h.studio(INVITEE, '/studio/api/saved')).status).toBe(200);
    const me = await (await h.studio(INVITEE, '/studio/api/me')).json() as Record<string, unknown>;
    expect(me).toEqual({ userId: INVITEE, owner: 'tg:9', admin: false, source: 'invite' });

    const saved = await (await h.studio(INVITEE, '/studio/api/saved', {
      method: 'POST', body: JSON.stringify(pasta),
    })).json() as { id: string; name: string };
    expect(saved.name).toBe('Pasta');
    expect([...h.objects.keys()]).toEqual(['tg:9']);
    // In the invitee's own object, not the operator's: the object's name is the tenant.
    expect(h.objects.get('tg:9')!.sql.exec('SELECT id FROM saved_widgets').toArray()).toHaveLength(1);
    // The operator's library is untouched by all of it.
    expect(await (await h.studio(OWNER, '/studio/api/saved')).json()).toEqual([]);
  });

  it('refuses a used code for a second account and changes nothing', async () => {
    const h = harness();
    const { body } = await h.mint();
    expect((await h.redeem(INVITEE, body.code!)).res.status).toBe(200);

    const again = await h.redeem(OTHER, body.code!);
    expect(again.res.status).toBe(409);
    expect(again.body.reason).toBe('invite_used');
    expect(h.users().map((u) => u.telegram_id)).toEqual(['1', '3', '9']);
    expect(h.invites()[0]!.redeemed_by).toBe('9');
    expect(await (await h.studio(OTHER, '/studio/api/saved')).json())
      .toEqual({ error: 'invite required', reason: 'invite_required' });
  });

  it('takes a double tap as one registration and burns one code', async () => {
    const h = harness();
    const first = (await h.mint()).body.code!;
    const second = (await h.mint()).body.code!;

    expect((await h.redeem(INVITEE, first)).body.alreadyRegistered).toBe(false);
    const tapAgain = await h.redeem(INVITEE, first);
    expect(tapAgain.res.status).toBe(200);
    expect(tapAgain.body.alreadyRegistered).toBe(true);

    // Tapping a second code while already in does not spend it either.
    const other = await h.redeem(INVITEE, second);
    expect(other.res.status).toBe(200);
    expect(other.body.alreadyRegistered).toBe(true);
    const unused = h.invites().find((i) => i.redeemed_by == null);
    expect(unused).toBeDefined();

    // And that code is still good for the account it was meant for.
    expect((await h.redeem(OTHER, second)).res.status).toBe(200);
  });

  it('refuses an expired code with a 410 and registers nobody', async () => {
    const h = harness();
    // Minted by the registry with no time left: the code is real, its window is not.
    const { code } = await h.registry.mintInvite(String(OWNER), -1) as { code: string };
    const { res, body } = await h.redeem(INVITEE, code);
    expect(res.status).toBe(410);
    expect(body.reason).toBe('invite_expired');
    expect(h.users().map((u) => u.telegram_id)).toEqual(['1', '3']);
    expect(h.invites()[0]!.redeemed_by).toBeNull();
  });

  it('refuses an unknown code with a 404 and its own reason', async () => {
    const h = harness();
    const { res, body } = await h.redeem(INVITEE, 'ZZZZ-ZZZZ-ZZZZ-ZZZZ');
    expect(res.status).toBe(404);
    expect(body.reason).toBe('invite_unknown');
    expect(h.users().map((u) => u.telegram_id)).toEqual(['1', '3']);
  });

  it('makes a guessing account wait out its window, and lets a real code through after it', async () => {
    const h = harness();
    const { code } = (await h.mint()).body;

    for (let i = 0; i < INVITE_ATTEMPTS; i++) {
      const guess = await h.redeem(INVITEE, `ZZZZ-ZZZZ-ZZZZ-ZZZ${i}`);
      expect(guess.res.status).toBe(404);
    }

    // The real code is refused too while the window is open, and it is not spent.
    const blocked = await h.redeem(INVITEE, code!);
    expect(blocked.res.status).toBe(429);
    expect(blocked.body.reason).toBe('invite_rate_limited');
    expect(blocked.body.retryAfterMs).toBeGreaterThan(0);
    expect(blocked.res.headers.get('retry-after')).toBe(String(Math.ceil(blocked.body.retryAfterMs! / 1000)));
    expect(h.invites()[0]!.redeemed_by).toBeNull();

    // Another account is unaffected: the window is keyed on the Telegram id.
    expect((await h.redeem(OTHER, code!)).res.status).toBe(200);

    // Move this account's window back in time, the way a wait would.
    h.registrySql.exec(
      'UPDATE invite_attempts SET window_start = window_start - ? WHERE telegram_id = ?',
      INVITE_ATTEMPT_WINDOW_MS + 1, String(INVITEE),
    );
    const second = (await h.mint()).body.code!;
    expect((await h.redeem(INVITEE, second)).res.status).toBe(200);
  });
});

describe('the door is the users table', () => {
  it('admits an allowlisted id with no invite at all', async () => {
    const h = harness();
    expect((await h.studio(LISTED, '/studio/api/saved')).status).toBe(200);
    expect(await (await h.studio(LISTED, '/studio/api/me')).json())
      .toEqual({ userId: LISTED, owner: 'tg:3', admin: false, source: 'operator' });
    expect(h.users()).toContainEqual({ telegram_id: '3', source: 'operator', admin: 0 });
  });

  it('admits the operator and an invitee by the same rule: delete the row and it is the same 403', async () => {
    const h = harness();
    const { code } = (await h.mint()).body;
    await h.redeem(INVITEE, code!);

    // Both are in, through one middleware and with one row shape.
    expect((await h.studio(OWNER, '/studio/api/saved')).status).toBe(200);
    expect((await h.studio(INVITEE, '/studio/api/saved')).status).toBe(200);
    const [operator, invitee] = h.users().filter((u) => u.telegram_id !== '3');
    expect(Object.keys(operator!)).toEqual(Object.keys(invitee!));
    expect(operator).toMatchObject({ telegram_id: '1', source: 'operator', admin: 1 });
    expect(invitee).toMatchObject({ telegram_id: '9', source: 'invite', admin: 0 });

    // Remove the operator's row and the operator is nobody: the same 403, the same reason,
    // no device object touched, and no minting either.
    h.registrySql.exec('DELETE FROM users WHERE telegram_id = ?', String(OWNER));
    const shut = h.touched.length;
    const out = await h.studio(OWNER, '/studio/api/saved');
    expect(out.status).toBe(403);
    expect(await out.json()).toEqual({ error: 'invite required', reason: 'invite_required' });
    expect((await h.mint(OWNER)).res.status).toBe(403);
    expect(h.touched).toHaveLength(shut);
    // The invitee, whose row is untouched, is still in.
    expect((await h.studio(INVITEE, '/studio/api/saved')).status).toBe(200);
  });

  it('keeps the three refusals apart: initData, invite, admin', async () => {
    const h = harness();
    const missing = await app.request('/studio/api/saved', {}, {
      ...ENV, CONTROL: { idFromName: (n: string) => n, get: () => h.registry },
    } as never);
    expect(missing.status).toBe(401);
    expect(await missing.json()).toEqual({ error: 'open the studio from Telegram', reason: 'initdata_missing' });

    const tampered = await h.studio(INVITEE, '/studio/api/saved', { headers: { authorization: 'tma auth_date=1&user=%7B%22id%22%3A9%7D&hash=nope' } });
    expect(tampered.status).toBe(401);
    expect((await tampered.json() as { reason: string }).reason).toBe('initdata_bad_hash');

    expect((await h.studio(INVITEE, '/studio/api/saved')).status).toBe(403);
    expect((await h.mint(LISTED)).body.reason).toBe('not_admin');
  });

  it("leaves the owner's own data alone throughout", async () => {
    const h = harness();
    const own = await (await h.studio(OWNER, '/studio/api/saved', {
      method: 'POST', body: JSON.stringify(pasta),
    })).json() as { id: string };
    expect([...h.objects.keys()]).toEqual([LEGACY_OWNER]);

    const { code } = (await h.mint()).body;
    await h.redeem(INVITEE, code!);
    await h.redeem(OTHER, code!);
    await h.studio(INVITEE, '/studio/api/saved', { method: 'POST', body: JSON.stringify({ ...pasta, name: 'Judge' }) });

    const mine = await (await h.studio(OWNER, '/studio/api/saved')).json() as { id: string; name: string }[];
    expect(mine.map((w) => w.id)).toEqual([own.id]);
    expect(mine[0]!.name).toBe('Pasta');
    expect(new Set(h.touched)).toEqual(new Set([LEGACY_OWNER, 'tg:9']));
  });
});
