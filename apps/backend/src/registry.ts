import { DurableObject } from 'cloudflare:workers';
import type { AppEnv } from './env.js';
import { randomToken, sha256b64url } from './crypto.js';
import { isOwnerId } from './owner.js';
import { createAuditTable, NO_CALLER, readAudit, recordAudit, type AuditRow, type AuditSource } from './audit.js';

/**
 * The control object: which device token belongs to which owner, the pairing codes a
 * studio hands out for a lens, and the users table that decides who may open a studio.
 *
 * It exists because a lens request arrives with a token and nothing else — the Worker
 * has to resolve that token to an owner *before* it knows which per-owner object to
 * talk to, so this mapping cannot live inside a per-owner object. It is one Durable
 * Object with one instance (name `registry`), it holds no widget, connection, token or
 * message, and every row in it is a Telegram id or an owner id plus timestamps.
 *
 * Tokens, pairing codes and invite codes are stored as SHA-256, never in clear: this
 * object is the one place a leaked copy of the storage would otherwise be a set of
 * working credentials. Lookups hash the presented value and match the hash, so a
 * revocation (a `revoked` timestamp on the row) takes effect on the very next request.
 *
 * Registration is the `users` table and nothing else: a Telegram id with a row is in,
 * a Telegram id without one is not, whatever the environment says. TELEGRAM_OWNER_ID
 * only seeds the first row here on startup, so the owner's door and an invitee's door
 * are the same door; everyone else exists in the table because a code was redeemed.
 */

/** The single instance's name. One control object, so a lookup never has to guess. */
export const REGISTRY = 'registry';

/** Long enough to walk a code from the studio to the glasses, short enough to be worth little if leaked. */
export const PAIRING_TTL_MS = 5 * 60_000;

/** Used and expired codes are kept this long so a redeem can say which it was, then swept. */
const PAIRING_KEEP_MS = 24 * 60 * 60_000;

/**
 * A day, not five minutes like a pairing code: an invite is minted before a demo and
 * typed in after it, and one that dies during a queue of judges is worse than a code
 * that outlives the afternoon. It is still single use, so the window is the only thing
 * this costs.
 */
export const INVITE_TTL_MS = 24 * 60 * 60_000;

/** 16 Crockford characters, 80 bits, in four groups of four: pasted from a chat, not guessed. */
const INVITE_LENGTH = 16;

/**
 * Guessing a code is already hopeless at 80 bits; this is here so a stuck script cannot
 * turn the object's logs and CPU into a slot machine. Per Telegram id, because the id is
 * the one thing the caller cannot forge, and a fixed window because a sliding one would
 * need a timestamp per failure for no benefit at this scale.
 */
export const INVITE_ATTEMPTS = 5;
export const INVITE_ATTEMPT_WINDOW_MS = 15 * 60_000;

export type DeviceRow = { id: string; createdAt: number; revokedAt: number | null };

export type Pairing = { code: string; expiresAt: number };

export type RedeemResult = { token: string; device: DeviceRow } | { error: 'unknown' | 'used' | 'expired' };

/** How a Telegram id got into the users table: seeded from the deployment's env, or invited. */
export type UserSource = 'operator' | 'invite';

export type UserRow = { telegramId: string; createdAt: number; source: UserSource; admin: boolean };

export type Invite = { code: string; expiresAt: number };

export type MintResult = Invite | { error: 'not_admin' };

export type InviteRedeemResult =
  | { error: 'invite_unknown' | 'invite_expired' | 'invite_used' | 'invite_rate_limited'; retryAfterMs?: number }
  | { ok: true; alreadyRegistered: boolean };

/**
 * Crockford's base 32: no I, L, O or U, so a code read off the studio and typed into the
 * lens cannot be lost to two letters that look alike. 8 characters is 40 bits.
 */
const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** 256 % 32 is 0, so taking a symbol per byte is unbiased. */
function pairingCode(): string {
  return [...crypto.getRandomValues(new Uint8Array(8))].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}

/** Same alphabet as a pairing code, four times as long, shown in groups so it can be read out loud. */
function inviteCode(): string {
  const raw = [...crypto.getRandomValues(new Uint8Array(INVITE_LENGTH))]
    .map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
  return raw.replace(/(.{4})(?=.)/g, '$1-');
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
      CREATE TABLE IF NOT EXISTS users (
        telegram_id TEXT PRIMARY KEY, created INTEGER NOT NULL,
        source TEXT NOT NULL, admin INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS invites (
        code_hash TEXT PRIMARY KEY, created INTEGER NOT NULL, expires INTEGER NOT NULL,
        created_by TEXT, redeemed_by TEXT, redeemed_at INTEGER);
      CREATE TABLE IF NOT EXISTS invite_attempts (
        telegram_id TEXT PRIMARY KEY, failures INTEGER NOT NULL, window_start INTEGER NOT NULL);
    `);
    // Revocation is the other authenticated destructive path in the product, and the day a
    // lens stops working is the day someone asks who killed it. Its audit lives here, beside
    // the devices table, and is read back through the same gated route as the library's.
    createAuditTable(this.sql);
    this.seedOwner();
  }

  /**
   * The owner's row, so there is always one admin who can mint the first code. It is an
   * ordinary row in the same table an invite writes, differing only in `source: operator`
   * and `admin: true`; TELEGRAM_OWNER_ID is the only thing that writes it.
   *
   * Idempotent by primary key and run on every activation, so the owner is restored if
   * the row is ever lost — that is the "cannot lock himself out" guard — and it never
   * touches a row that exists.
   */
  private seedOwner(): void {
    const telegramId = (this.env.TELEGRAM_OWNER_ID ?? '').trim();
    if (!telegramId) return;
    this.sql.exec(
      'INSERT OR IGNORE INTO users (telegram_id, created, source, admin) VALUES (?, ?, ?, 1)',
      telegramId, Date.now(), 'operator',
    );
  }

  /** The users table's answer to "may this account open a studio", and the only one. */
  user(telegramId: string): UserRow | null {
    const row = this.sql.exec<Record<string, string | number>>(
      'SELECT telegram_id, created, source, admin FROM users WHERE telegram_id = ?', String(telegramId),
    ).toArray()[0];
    if (!row) return null;
    return {
      telegramId: String(row.telegram_id),
      createdAt: Number(row.created),
      source: row.source === 'operator' ? 'operator' : 'invite',
      admin: Number(row.admin) === 1,
    };
  }

  /**
   * A one-time invite code, for an admin row only. `ttlMs` is a test hook, as with
   * pairing: the route always takes the default day.
   */
  async mintInvite(telegramId: string, ttlMs = INVITE_TTL_MS): Promise<MintResult> {
    if (!this.user(telegramId)?.admin) return { error: 'not_admin' };
    const now = Date.now();
    const code = inviteCode();
    const expiresAt = now + ttlMs;
    this.sql.exec(
      'INSERT INTO invites (code_hash, created, expires, created_by) VALUES (?, ?, ?, ?)',
      await sha256b64url(normalizeCode(code)), now, expiresAt, String(telegramId),
    );
    return { code, expiresAt };
  }

  /**
   * Spend an invite code on the account redeeming it. The code alone decides which
   * Telegram id is registered, and the id comes from verified initData, never from the
   * body — so redeeming cannot register someone else.
   *
   * Three things happen in one call, with no await between the reads and the writes, so
   * the object's one-call-at-a-time rule makes "check, then spend" atomic:
   *   1. an account that already has a row is answered `alreadyRegistered` and its code
   *      is left alone: a double tap registers once and burns nothing, and a registered
   *      account probing another person's code changes no state either.
   *   2. an account over its failed-attempt window is turned away before a code is even
   *      looked at.
   *   3. an unknown code counts against that window; expired and used ones do not, since
   *      they prove the code existed and a stale code is a mistake, not a guess.
   */
  async redeemInvite(telegramId: string, code: string): Promise<InviteRedeemResult> {
    const id = String(telegramId);
    const now = Date.now();
    const hash = await sha256b64url(normalizeCode(code));

    if (this.user(id)) return { ok: true, alreadyRegistered: true };

    const retryAfterMs = this.inviteLockout(id, now);
    if (retryAfterMs !== null) return { error: 'invite_rate_limited', retryAfterMs };

    const row = this.sql.exec<{ expires: number; redeemed_by: string | null }>(
      'SELECT expires, redeemed_by FROM invites WHERE code_hash = ?', hash,
    ).toArray()[0];
    if (!row) {
      this.recordInviteFailure(id, now);
      return { error: 'invite_unknown' };
    }
    if (row.redeemed_by != null) return { error: 'invite_used' };
    if (row.expires < now) return { error: 'invite_expired' };

    this.sql.exec('UPDATE invites SET redeemed_by = ?, redeemed_at = ? WHERE code_hash = ?', id, now, hash);
    this.sql.exec('DELETE FROM invite_attempts WHERE telegram_id = ?', id);
    this.sql.exec(
      'INSERT INTO users (telegram_id, created, source, admin) VALUES (?, ?, ?, 0)', id, now, 'invite',
    );
    return { ok: true, alreadyRegistered: false };
  }

  /** Milliseconds until this account may guess again, or null when it may now. */
  private inviteLockout(telegramId: string, now: number): number | null {
    const row = this.sql.exec<{ failures: number; window_start: number }>(
      'SELECT failures, window_start FROM invite_attempts WHERE telegram_id = ?', telegramId,
    ).toArray()[0];
    if (!row) return null;
    const endsAt = Number(row.window_start) + INVITE_ATTEMPT_WINDOW_MS;
    if (endsAt <= now) return null;
    return Number(row.failures) >= INVITE_ATTEMPTS ? endsAt - now : null;
  }

  private recordInviteFailure(telegramId: string, now: number): void {
    const row = this.sql.exec<{ window_start: number }>(
      'SELECT window_start FROM invite_attempts WHERE telegram_id = ?', telegramId,
    ).toArray()[0];
    if (!row || Number(row.window_start) + INVITE_ATTEMPT_WINDOW_MS <= now) {
      this.sql.exec(
        `INSERT INTO invite_attempts (telegram_id, failures, window_start) VALUES (?, 1, ?)
         ON CONFLICT(telegram_id) DO UPDATE SET failures = 1, window_start = excluded.window_start`,
        telegramId, now,
      );
      return;
    }
    this.sql.exec('UPDATE invite_attempts SET failures = failures + 1 WHERE telegram_id = ?', telegramId);
  }

  /**
   * The owner a lens token belongs to, or null for a token that was never minted or has
   * been revoked. Called on every lens request, so it is one indexed read and one hash.
   */
  async resolveDevice(token: string): Promise<{ owner: string; id: string } | null> {
    if (!token) return null;
    const row = this.sql.exec<{ owner: string; id: string }>(
      'SELECT owner, id FROM devices WHERE token_hash = ? AND revoked IS NULL',
      await sha256b64url(token),
    ).toArray()[0];
    return row ? { owner: row.owner, id: String(row.id) } : null;
  }

  /**
   * This owner's audit rows, newest first: the control object holds every device revocation,
   * so the read is narrowed to one owner's rows and a studio can never see another person's.
   */
  auditLog(owner: string, limit?: number): AuditRow[] {
    return readAudit(this.sql, limit, owner);
  }

  /**
   * An owner's live lenses, newest first, without any secret: the clear token is never
   * recoverable, and a revoked one is not in the list — revocation is permanent from the
   * caller's side, so the studio's screen can only shrink. The row and its `revoked`
   * timestamp stay in storage as the audit trail. `revokedAt` is kept in the reply shape
   * (always null here) so a caller that types the row does not have to change.
   */
  listDevices(owner: string): DeviceRow[] {
    return this.sql.exec<{ id: string; created: number }>(
      'SELECT id, created FROM devices WHERE owner = ? AND revoked IS NULL ORDER BY created DESC, id ASC', owner,
    ).toArray().map((r) => ({ id: String(r.id), createdAt: Number(r.created), revokedAt: null }));
  }

  /** Kill one lens. The next request carrying its token is a 401, with no cache to wait out. */
  revokeDevice(owner: string, id: string, source: AuditSource = { route: 'revokeDevice', caller: NO_CALLER }): boolean {
    const row = this.sql.exec<{ id: string }>(
      'SELECT id FROM devices WHERE id = ? AND owner = ? AND revoked IS NULL', id, owner,
    ).toArray()[0];
    if (!row) return false;
    recordAudit(this.sql, {
      action: 'revoke', target: id, name: '', owner, route: source.route,
      who: source.caller.who, fingerprint: source.caller.fingerprint,
    });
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
