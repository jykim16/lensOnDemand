/**
 * The audit: one row for every authenticated mutation that can shrink or reshape what a
 * person owns — a library save, a library delete, a lens revocation. Jonathan's library lost
 * six entries on the deployed Worker with nothing in the product able to say when or by whom,
 * and "storage is intact" is not an answer a crew can give twice. These rows live in the same
 * SQLite as the data they describe, are written before the mutation, and are read back through
 * one gated route, so the next question of that kind is answered from the database.
 *
 * A row names the credential, never the credential itself: a Telegram id or a paired device's
 * id for who, and a short hash of the facts that identity was verified on (the initData's
 * auth_date and user id, or the device row the token resolved to) so two visits can be told
 * apart without either a token or an initData string ever reaching storage.
 */

/** What an audited mutation was: a library entry kept, a library entry removed, a lens killed. */
export type AuditAction = 'save' | 'delete' | 'revoke';

/** The credential a mutation came from, as verified; `who` is an id, `fingerprint` a hash. */
export type AuditCaller = {
  /** `tg:<id>` for a studio call, `device:<id>` for a lens one. */
  who: string;
  /** Twelve hex characters over the credential's own facts, never the credential. */
  fingerprint: string;
};

/** Where a mutation came from: the route that asked, and who was verified to ask it. */
export type AuditSource = { route: string; caller: AuditCaller };

/** A call with no credential behind it: a test, or an internal call, never a live route. */
export const NO_CALLER: AuditCaller = { who: 'unknown', fingerprint: '' };

/** One audited mutation as the route returns it. */
export type AuditRow = {
  at: number;
  action: AuditAction;
  /** The saved widget's id, or the revoked device's id. */
  target: string;
  /** The saved widget's name at the time; empty for a device, which has none. */
  name: string;
  /** Whose data it is: the owner id, which is also the object's own name. */
  owner: string;
  route: string;
  who: string;
  fingerprint: string;
};

/**
 * Rows an object keeps: a few hundred, newest kept. The audit is an instrument for the
 * question "what happened to my library", not a log, so it is a ring rather than a table
 * that grows with every save a person ever makes.
 */
export const AUDIT_ROWS_MAX = 200;

/** What the read route returns when the caller does not ask for a count. */
export const AUDIT_ROWS_DEFAULT = 50;

const COLUMNS = 'at, action, target, name, owner, route, who, fingerprint';

/**
 * A short, one-way fingerprint of the facts a credential was verified on. Twelve hex
 * characters is enough to tell one visit from another and far too few to be anything else.
 */
export async function fingerprint(...facts: string[]): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(facts.join('&')));
  return [...new Uint8Array(bytes)].slice(0, 6).map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** How many rows a read may ask for, clamped to what the table can hold. */
export function auditLimit(asked: unknown): number {
  const n = Number(asked);
  return Number.isFinite(n) ? Math.min(Math.max(Math.floor(n), 1), AUDIT_ROWS_MAX) : AUDIT_ROWS_DEFAULT;
}

/** The audit table, created in each object's constructor beside the tables it describes. */
export function createAuditTable(sql: SqlStorage): void {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, action TEXT NOT NULL,
      target TEXT NOT NULL, name TEXT NOT NULL, owner TEXT NOT NULL, route TEXT NOT NULL,
      who TEXT NOT NULL, fingerprint TEXT NOT NULL);
  `);
}

/**
 * Record a mutation before it is applied. Insert, then drop whatever fell past the cap, so
 * the table is never larger than AUDIT_ROWS_MAX and the newest row is always among the kept.
 */
export function recordAudit(
  sql: SqlStorage,
  row: Omit<AuditRow, 'at'>,
  now = Date.now(),
): void {
  sql.exec(
    `INSERT INTO audit (at, action, target, name, owner, route, who, fingerprint)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    now, row.action, row.target.slice(0, 64), row.name.slice(0, 40), row.owner, row.route.slice(0, 80),
    row.who.slice(0, 64), row.fingerprint.slice(0, 16),
  );
  sql.exec(`DELETE FROM audit WHERE id NOT IN (SELECT id FROM audit ORDER BY id DESC LIMIT ${AUDIT_ROWS_MAX})`);
}

/**
 * The newest rows, newest first. `owner` narrows the read to one owner's rows, which the
 * control object needs: it holds revocations for everybody, and a studio may only ever see
 * its own.
 */
export function readAudit(sql: SqlStorage, limit?: number, owner?: string): AuditRow[] {
  const n = auditLimit(limit);
  const where = owner == null ? '' : 'WHERE owner = ?';
  const params = owner == null ? [n] : [owner, n];
  return sql.exec<Record<string, string | number>>(
    `SELECT ${COLUMNS} FROM audit ${where} ORDER BY id DESC LIMIT ?`, ...params,
  ).toArray().map((r) => ({
    at: Number(r.at),
    action: r.action as AuditAction,
    target: String(r.target),
    name: String(r.name),
    owner: String(r.owner),
    route: String(r.route),
    who: String(r.who),
    fingerprint: String(r.fingerprint),
  }));
}
