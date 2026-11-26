import { describe, expect, it } from 'vitest';
import { signInitData, verifyInitData } from '../src/telegram.js';
import { open, seal } from '../src/crypto.js';

const BOT = '123456:TEST-token';

describe('Telegram initData', () => {
  const now = Date.parse('2026-11-25T12:00:00Z');
  const fields = { auth_date: String(now / 1000 - 60), query_id: 'AAE', user: JSON.stringify({ id: 42, first_name: 'J' }) };

  it('accepts a correctly signed payload, and hands back the auth_date it was signed for', async () => {
    const r = await verifyInitData(await signInitData(fields, BOT), BOT, { now });
    expect(r).toEqual({ ok: true, user: { id: 42, first_name: 'J' }, authDate: now / 1000 - 60 });
  });
  it('rejects a tampered payload', async () => {
    const signed = await signInitData(fields, BOT);
    const r = await verifyInitData(signed.replace('42', '43'), BOT, { now });
    expect(r.ok).toBe(false);
  });
  it('rejects one older than a day', async () => {
    const r = await verifyInitData(await signInitData(fields, BOT), BOT, { now: now + 2 * 86400_000 });
    expect(r).toEqual({ ok: false, reason: 'expired' });
  });
});

describe('connection secrets', () => {
  it('round-trips through AES-GCM', async () => {
    const key = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
    const sealed = await seal('refresh-token-value', key);
    expect(sealed).not.toContain('refresh-token-value');
    expect(await open(sealed, key)).toBe('refresh-token-value');
  });
});
