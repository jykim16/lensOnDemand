import { timingSafeEqual } from './crypto.js';

/**
 * Check a Telegram Mini App's initData (sent as `Authorization: tma <initData>`).
 * Per Telegram's Mini Apps docs: data-check-string = every field but hash,
 * sorted by key, as key=value joined by \n; secret = HMAC-SHA256(key "WebAppData",
 * bot token); valid when HMAC-SHA256(secret, data-check-string) hex == hash.
 * Test against a real launch on Wednesday (the doc notes this was read partly
 * through a summary).
 */

const enc = new TextEncoder();

async function hmac(keyBytes: ArrayBuffer | Uint8Array, data: string): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', k, enc.encode(data));
}

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');

export type TelegramUser = { id: number; first_name?: string; username?: string };

export async function signInitData(fields: Record<string, string>, botToken: string): Promise<string> {
  const check = Object.keys(fields).sort().map((k) => `${k}=${fields[k]}`).join('\n');
  const secret = await hmac(enc.encode('WebAppData'), botToken);
  const params = new URLSearchParams(fields);
  params.set('hash', hex(await hmac(secret, check)));
  return params.toString();
}

export async function verifyInitData(
  initData: string,
  botToken: string,
  opts: { maxAgeSec?: number; now?: number } = {},
): Promise<{ ok: true; user: TelegramUser; authDate: number } | { ok: false; reason: string }> {
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return { ok: false, reason: 'no hash' };
  const pairs: string[] = [];
  for (const [k, v] of params) if (k !== 'hash') pairs.push(`${k}=${v}`);
  pairs.sort();
  const secret = await hmac(enc.encode('WebAppData'), botToken);
  const expected = hex(await hmac(secret, pairs.join('\n')));
  if (!timingSafeEqual(expected, hash)) return { ok: false, reason: 'bad hash' };

  const authDate = Number(params.get('auth_date'));
  const now = Math.floor((opts.now ?? Date.now()) / 1000);
  if (!authDate || now - authDate > (opts.maxAgeSec ?? 86400)) return { ok: false, reason: 'expired' };

  try {
    const user = JSON.parse(params.get('user') ?? 'null') as TelegramUser | null;
    if (!user?.id) return { ok: false, reason: 'no user' };
    return { ok: true, user, authDate };
  } catch {
    return { ok: false, reason: 'bad user' };
  }
}
