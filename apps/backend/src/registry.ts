import { DurableObject } from 'cloudflare:workers';
import type { AppEnv } from './env.js';
import { randomToken, sha256b64url } from './crypto.js';
import { isOwnerId } from './owner.js';

/**
 * The control object: which device token belongs to which owner, and the pairing codes
 * a studio hands out for a lens to redeem.
 *
 * It exists because a lens request arrives with a token and nothing else — the Worker
 * has to resolve that token to an owner *before* it knows which per-owner object to
 * talk to, so this mapping cannot live inside a per-owner object. It is one Durable
 * Object with one instance (name `registry`), it holds no widget, connection, token or
 * message, and every row in it is an owner id plus timestamps.
 *
 * Tokens and pairing codes are stored as SHA-256, never in clear: this object is the
 * one place a leaked copy of the storage would otherwise be a set of working
 * credentials. Lookups hash the presented value and match the hash, so a revocation
 * (a `revoked` timestamp on the row) takes effect on the very next request.
 */

/** The single instance's name. One control object, so a lookup never has to guess. */
export const REGISTRY = 'registry';

/** Long enough to walk a code from the studio to the glasses, short enough to be worth little if leaked. */
export const PAIRING_TTL_MS = 5 * 60_000;

/** Used and expired codes are kept this long so a redeem can say which it was, then swept. */
const PAIRING_KEEP_MS = 24 * 60 * 60_000;

export type DeviceRow = { id: string; createdAt: number; revokedAt: number | null };

export type Pairing = { code: string; expiresAt: number };

export type RedeemResult = { token: string; device: DeviceRow } | { error: 'unknown' | 'used' | 'expired' };

/**
 * Crockford's base 32: no I, L, O or U, so a code read off the studio and typed into the
 * lens cannot be lost to two letters that look alike. 8 characters is 40 bits.
 */
const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** 256 % 32 is 0, so taking a symbol per byte is unbiased. */
function pairingCode(): string {
  return [...crypto.getRandomValues(new Uint8Array(8))].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}

/**
 * What a person types: case, spaces and dashes don't count, and the letters Crockford
 * reserves stand in for the digits they look like, so `abcd efgh` is one code however
 * it was transcribed.
 */
const normalizeCode = (code: string) =>
  code.toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1').replace(/[^0-9A-Z]/g, '');

export class DeviceRegistry extends DurableObject<AppEnv> {
  private sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: AppEnv) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS devices (
        id TEXT PRIMARY KEY, token_hash TEXT NOT NULL, owner TEXT NOT NULL,
        created INTEGER NOT NULL, revoked INTEGER);
      CREATE UNIQUE INDEX IF NOT EXISTS devices_token ON devices (token_hash);
      CREATE TABLE IF NOT EXISTS pairing_codes (
        code_hash TEXT PRIMARY KEY, owner TEXT NOT NULL, created INTEGER NOT NULL,
        expires INTEGER NOT NULL, used INTEGER);
    `);
  }

  /**
   * The owner a lens token belongs to, or null for a token that was never minted or has
   * been revoked. Called on every lens request, so it is one indexed read and one hash.
   */
  async resolveDevice(token: string): Promise<{ owner: string } | null> {
    if (!token) return null;
    const row = this.sql.exec<{ owner: string }>(
      'SELECT owner FROM devices WHERE token_hash = ? AND revoked IS NULL',
      await sha256b64url(token),
    ).toArray()[0];
    return row ? { owner: row.owner } : null;
  }

  /** An owner's lenses, newest first, without any secret: the clear token is never recoverable. */
  listDevices(owner: string): DeviceRow[] {
    return this.sql.exec<Record<string, number | string | null>>(
      'SELECT id, created, revoked FROM devices WHERE owner = ? ORDER BY created DESC, id ASC', owner,
    ).toArray().map((r) => ({
      id: String(r.id), createdAt: Number(r.created), revokedAt: r.revoked == null ? null : Number(r.revoked),
    }));
  }

  /** Kill one lens. The next request carrying its token is a 401, with no cache to wait out. */
  revokeDevice(owner: string, id: string): boolean {
    const row = this.sql.exec<{ id: string }>(
      'SELECT id FROM devices WHERE id = ? AND owner = ? AND revoked IS NULL', id, owner,
    ).toArray()[0];
    if (!row) return false;
    this.sql.exec('UPDATE devices SET revoked = ? WHERE id = ?', Date.now(), id);
    return true;
  }

  /**
   * A pairing code bound to one owner, for the studio to show. `ttlMs` is only for tests:
   * a code that outlived the person's patience is a code left lying around.
   */
  async createPairing(owner: string, ttlMs = PAIRING_TTL_MS): Promise<Pairing> {
    if (!isOwnerId(owner)) throw new Error(`not an owner id: ${owner}`);
    const now = Date.now();
    this.sql.exec('DELETE FROM pairing_codes WHERE created < ?', now - PAIRING_KEEP_MS);
    const code = pairingCode();
    const expiresAt = now + ttlMs;
    this.sql.exec(
      'INSERT INTO pairing_codes (code_hash, owner, created, expires) VALUES (?, ?, ?, ?)',
      await sha256b64url(normalizeCode(code)), owner, now, expiresAt,
    );
    return { code, expiresAt };
  }

  /**
   * Redeem a code once: mark it used and mint the lens's token for the owner it was
   * minted for — never for an owner the caller names. The read and the write have no
   * await between them, and the object runs one call at a time, so a code cannot be
   * redeemed twice even by two lenses racing with the same code.
   */
  async redeemPairing(code: string): Promise<RedeemResult> {
    const hash = await sha256b64url(normalizeCode(code));
    const row = this.sql.exec<{ owner: string; expires: number; used: number | null }>(
      'SELECT owner, expires, used FROM pairing_codes WHERE code_hash = ?', hash,
    ).toArray()[0];
    if (!row) return { error: 'unknown' };
    if (row.used != null) return { error: 'used' };
    if (row.expires < Date.now()) return { error: 'expired' };
    this.sql.exec('UPDATE pairing_codes SET used = ? WHERE code_hash = ?', Date.now(), hash);
    const { token, device } = await this.insertDevice(row.owner);
    return { token, device };
  }

  private async insertDevice(owner: string): Promise<{ token: string; device: DeviceRow }> {
    if (!isOwnerId(owner)) throw new Error(`not an owner id: ${owner}`);
    const token = randomToken(32);
    const device: DeviceRow = { id: crypto.randomUUID(), createdAt: Date.now(), revokedAt: null };
    this.sql.exec(
      'INSERT INTO devices (id, token_hash, owner, created) VALUES (?, ?, ?, ?)',
      device.id, await sha256b64url(token), owner, device.createdAt,
    );
    return { token, device };
  }
}
