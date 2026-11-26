import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { Widget } from '@lod/widget-spec';
import { AUDIT_ROWS_MAX, type AuditCaller, type AuditRow, type AuditSource } from '../src/audit.js';
import { DeviceObject } from '../src/device.js';
import { DeviceRegistry } from '../src/registry.js';
import { signInitData } from '../src/telegram.js';
import { sqlStorage } from './sql.js';

/**
 * The audit, driven through the real Hono app, the real DeviceObject and the real control
 * object: every authenticated mutation that can shrink a library or kill a lens writes one
 * row before it happens, and one gated read answers "what happened to my library" without a
 * deploy. What is pinned here is that the row names the entry (id and name before the delete
 * erases it), the credential (an id and a hash, never the initData or a token), the route and
 * the time; that the read is newest first and refuses like every other studio route; and that
 * the table is a ring rather than a log that grows with every save.
 */

const BOT = '123456:TEST-token';
const OWNER = 1;
const STRANGER = 10;
const KEY = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));

const ENV = {
  OPENAI_API_KEY: 'test', OPENAI_MODEL: 'test', DEEPGRAM_API_KEY: 'test', DEEPGRAM_MODEL: 'test',
  GOOGLE_CLIENT_ID: 'client', GOOGLE_CLIENT_SECRET: 'secret', TELEGRAM_BOT_TOKEN: BOT,
  TELEGRAM_OWNER_ID: String(OWNER),
  DEVICE_TOKEN: 'legacy-device-token', CONNECTIONS_KEY: KEY, PUBLIC_BASE_URL: 'http://localhost:8787',
};

const { default: app } = await import('../src/index.js');

const widget = (name: string, body = 'ready'): Record<string, unknown> => ({
  name, triggers: [], description: '', params: [], spec: { type: 'text', title: name, body, bindings: {} },
});

type Device = {
  listSaved(): { id: string; name: string }[];
  home(): { widgets: { id: string; name: string }[]; total: number };
  saveWidget(input: Record<string, unknown>, source?: AuditSource): { id: string; name: string };
  deleteSaved(id: string, source?: AuditSource): void;
  saveCurrent(source?: AuditSource): { widget: Widget; saved: { id: string; name: string } };
  setCurrent(w: Widget | null): Widget | null;
  auditLog(limit?: number): AuditRow[];
};

type Registry = {
  createPairing(owner: string): Promise<{ code: string }>;
  revokeDevice(owner: string, id: string, source?: AuditSource): boolean;
  auditLog(owner: string, limit?: number): AuditRow[];
};

/** Distinct timestamps for rows written back to back, so "newest first" is checkable. */
const tick = () => new Promise((r) => setTimeout(r, 5));

function harness() {
  const registrySql = sqlStorage(new DatabaseSync(':memory:'));
  const registry = new DeviceRegistry({ storage: { sql: registrySql } } as never, ENV as never) as unknown as Registry;
  const objects = new Map<string, Device>();

  /** The owner's object, made on first use so a test can drive it before any route does. */
  const objectFor = (n: string): Device => {
    let d = objects.get(n);
    if (!d) {
      d = new DeviceObject({ storage: { sql: sqlStorage(new DatabaseSync(':memory:')) } } as never, ENV as never) as unknown as Device;
      objects.set(n, d);
    }
    return d;
  };

  const env = {
    ...ENV,
    DEVICE: { idFromName: (n: string) => n, get: objectFor },
    CONTROL: { idFromName: (n: string) => n, get: () => registry },
  };

  /** The operator's studio credential, signed the way Telegram signs it. */
  const initData = async (telegramId = OWNER) =>
    signInitData(
      { auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: telegramId, first_name: 'J' }) },
      BOT,
    );

  const studio = async (path: string, init: RequestInit = {}, telegramId = OWNER) =>
    app.request(path, {
      ...init,
      headers: { 'content-type': 'application/json', authorization: `tma ${await initData(telegramId)}`, ...init.headers },
    }, env as never);

  const lens = async (path: string, token: string, init: RequestInit = {}) =>
    app.request(path, {
      ...init,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...init.headers },
    }, env as never);

  return { device: () => objectFor('owner'), registry, studio, lens };
}

type Harness = ReturnType<typeof harness>;

const save = (h: Harness, name: string) =>
  h.studio('/studio/api/saved', { method: 'POST', body: JSON.stringify(widget(name)) });

const rows = (body: unknown) => (body as { rows: AuditRow[] }).rows;

describe('a studio save', () => {
  it('writes exactly one audit row naming the entry, the caller and the route', async () => {
    const h = harness();
    const res = await save(h, 'Pasta');
    const saved = (await res.json()) as { id: string; name: string };

    const audit = h.device().auditLog();
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      action: 'save', target: saved.id, name: 'Pasta', owner: 'owner', route: 'POST /studio/api/saved', who: 'tg:1',
    });
    // The credential is a fingerprint, never the initData it was read from.
    expect(audit[0]!.fingerprint).toMatch(/^[0-9a-f]{12}$/);
  });

  it('fingerprints the visit, so two calls under one initData share it', async () => {
    const h = harness();
    await save(h, 'Pasta');
    await save(h, 'Minute');
    const [second, first] = h.device().auditLog();
    expect(second!.fingerprint).toBe(first!.fingerprint);
    expect(second!.fingerprint).not.toBe('');
  });
});

describe('a studio delete', () => {
  it('writes one audit row with the id and name, and the library shrinks exactly as before', async () => {
    const h = harness();
    const pasta = (await (await save(h, 'Pasta')).json()) as { id: string };
    const keep = (await (await save(h, 'Minutes')).json()) as { id: string };
    const gone = (await (await save(h, 'Receipt')).json()) as { id: string };
    expect(h.device().home().total).toBe(3);

    const res = await h.studio(`/studio/api/saved/${gone.id}`, { method: 'DELETE' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });

    // The delete itself is unchanged: the row is gone, home's total drops by one.
    expect(h.device().listSaved().map((s) => s.id).sort()).toEqual([pasta.id, keep.id].sort());
    expect(h.device().home().total).toBe(2);

    const audit = h.device().auditLog().filter((r) => r.action === 'delete');
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      target: gone.id, name: 'Receipt', owner: 'owner', route: 'DELETE /studio/api/saved/:id', who: 'tg:1',
    });
  });

  it('records the attempt when the library no longer holds the id, with no name to give', async () => {
    const h = harness();
    await h.studio('/studio/api/saved/missing', { method: 'DELETE' });

    const [row] = h.device().auditLog();
    expect(row).toMatchObject({ action: 'delete', target: 'missing', name: '' });
  });
});

describe('a lens save', () => {
  it('records the device the token resolved to, never the token', async () => {
    const h = harness();
    const { code } = await h.registry.createPairing('owner');
    const paired = (await (await h.lens('/api/lens/pair', 'unused', {
      method: 'POST', body: JSON.stringify({ code }),
    })).json()) as { token: string; deviceId: string };

    const device = h.device();
    device.setCurrent({
      id: 'w-text', type: 'text', title: 'Pasta', body: '9:00', bindings: {},
    } as Widget);
    const res = await h.lens('/api/lens/widget/save', paired.token, { method: 'POST' });
    expect(res.status).toBe(200);

    const [row] = device.auditLog();
    expect(row).toMatchObject({
      action: 'save', name: 'Pasta', route: 'POST /api/lens/widget/save', who: `device:${paired.deviceId}`,
    });
    expect(row!.fingerprint).toMatch(/^[0-9a-f]{12}$/);
    expect(JSON.stringify(row)).not.toContain(paired.token);
  });
});

describe('a device revocation', () => {
  it('is audited in the control object and reaches the one audit route', async () => {
    const h = harness();
    const { code } = await h.registry.createPairing('owner');
    const paired = (await (await h.lens('/api/lens/pair', 'unused', {
      method: 'POST', body: JSON.stringify({ code }),
    })).json()) as { deviceId: string };

    await save(h, 'Pasta');
    const res = await h.studio(`/studio/api/devices/${paired.deviceId}`, { method: 'DELETE' });
    expect(res.status).toBe(200);

    expect(h.registry.auditLog('owner')).toEqual([
      expect.objectContaining({
        action: 'revoke', target: paired.deviceId, owner: 'owner', route: 'DELETE /studio/api/devices/:id', who: 'tg:1',
      }),
    ]);
    // One route answers for both objects: the library's rows and the revocations together.
    const all = rows(await (await h.studio('/studio/api/audit')).json());
    expect(all.map((r) => r.action).sort()).toEqual(['revoke', 'save']);
  });
});

describe('GET /studio/api/audit', () => {
  it('returns the newest rows first', async () => {
    const h = harness();
    const first = (await (await save(h, 'Pasta')).json()) as { id: string };
    await tick();
    const second = (await (await save(h, 'Minutes')).json()) as { id: string };
    await tick();
    await h.studio(`/studio/api/saved/${first.id}`, { method: 'DELETE' });

    const res = await h.studio('/studio/api/audit');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const audit = rows(await res.json());
    expect(audit.map((r) => [r.action, r.target])).toEqual([
      ['delete', first.id],
      ['save', second.id],
      ['save', first.id],
    ]);
    expect(audit[0]!.at).toBeGreaterThanOrEqual(audit[1]!.at);
  });

  it('answers the count the caller asks for, never more than the table holds', async () => {
    const h = harness();
    await save(h, 'Pasta');
    await save(h, 'Minutes');
    expect(rows(await (await h.studio('/studio/api/audit?limit=1')).json())).toHaveLength(1);
    expect(rows(await (await h.studio('/studio/api/audit?limit=0')).json())).toHaveLength(1);
    expect(rows(await (await h.studio('/studio/api/audit?limit=9999')).json())).toHaveLength(2);
  });

  it('refuses without initData, and refuses an account with no invite', async () => {
    const h = harness();
    const anon = await app.request('/studio/api/audit', {}, {
      ...ENV,
      DEVICE: { idFromName: () => 'owner', get: () => h.device() },
      CONTROL: { idFromName: () => 'registry', get: () => h.registry },
    } as never);
    expect(anon.status).toBe(401);
    expect((await anon.json()) as { reason: string }).toMatchObject({ reason: 'initdata_missing' });

    const stranger = await h.studio('/studio/api/audit', {}, STRANGER);
    expect(stranger.status).toBe(403);
    expect((await stranger.json()) as { reason: string }).toMatchObject({ reason: 'invite_required' });
  });
});

describe('the audit table', () => {
  it('keeps the newest rows only, however many mutations run', async () => {
    const h = harness();
    const caller: AuditCaller = { who: 'device:test', fingerprint: 'abcdefabcdef' };
    const total = AUDIT_ROWS_MAX + 7;
    for (let i = 0; i < total; i += 1) {
      h.device().deleteSaved(`gone-${i}`, { route: 'test', caller });
    }

    const kept = h.device().auditLog(AUDIT_ROWS_MAX * 2);
    expect(kept).toHaveLength(AUDIT_ROWS_MAX);
    // Newest first, so the last write is at the top and the oldest rows fell off the end.
    expect(kept[0]!.target).toBe(`gone-${total - 1}`);
    expect(kept.at(-1)!.target).toBe(`gone-${total - AUDIT_ROWS_MAX}`);
    expect(kept.some((r) => r.target === 'gone-0')).toBe(false);
  });
});
