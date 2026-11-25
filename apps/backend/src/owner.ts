/**
 * Who a request belongs to, and which Durable Object holds that person's state.
 *
 * An owner id comes only from a credential the Worker verified: a device token row
 * in the control object, or Telegram initData signed with the bot token. Never from
 * a path, a body or a query parameter. Every Durable Object lookup follows from it.
 *
 * Two shapes exist, and only two:
 *   owner        the single-owner build's object, which TELEGRAM_OWNER_ID keeps so
 *                the data already in it is not lost
 *   tg:<id>      every other Telegram account on the studio allowlist
 *
 * The id is also the object's name (`env.DEVICE.idFromName(ownerId)`), so an owner
 * is a tenant by construction: two owners cannot reach one object, because there is
 * no name either of them can ask for that resolves to the other's.
 */

/** The object the single-owner build wrote everything to. Jonathan's data lives here. */
export const LEGACY_OWNER = 'owner';

const OWNER = /^(owner|tg:\d{1,20})$/;

/** The only shapes an owner id may take; a state, a token row or a name outside them is refused. */
export const isOwnerId = (s: string): boolean => OWNER.test(s);

/**
 * The owner a Telegram account is. The legacy account maps to the legacy object, so
 * the studio of whoever TELEGRAM_OWNER_ID names opens the library they already have.
 */
export function ownerForTelegram(id: number | string, legacyTelegramId: string | undefined): string {
  const s = String(id);
  return legacyTelegramId && s === String(legacyTelegramId) ? LEGACY_OWNER : `tg:${s}`;
}

/**
 * The accounts the deployment seeds into the control object's users table when it
 * starts, so TELEGRAM_OWNER_ID never has to be invited to its own studio.
 *
 * TELEGRAM_OWNER_ID is the admin (it may mint invite codes); an id in
 * TELEGRAM_ALLOWED_IDS is an ordinary user row with `admin` false. Neither is a
 * bypass at request time: the gate reads the users table, and an id in these vars is
 * admitted because a row was seeded for it, not because the var names it. Invitees get
 * rows the same way and are then indistinguishable from an allowlisted id except in
 * `source`.
 */
export function operatorAccounts(
  env: { TELEGRAM_ALLOWED_IDS?: string; TELEGRAM_OWNER_ID?: string },
): { telegramId: string; admin: boolean }[] {
  const owner = (env.TELEGRAM_OWNER_ID ?? '').trim();
  const ids = [owner, ...(env.TELEGRAM_ALLOWED_IDS ?? '').split(',')].map((s) => s.trim()).filter(Boolean);
  return [...new Set(ids)].map((telegramId) => ({ telegramId, admin: telegramId === owner }));
}

const b64url = (s: string) => btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/**
 * The owner segment of an OAuth state. The callback runs in the Worker, which has no
 * token and no initData — only the state Google hands back — so the owner that started
 * a link has to travel in it for the callback to find the right object. The random half
 * is minted by `startLink` and the object only redeems a state it stored itself, so
 * naming an owner here buys nothing without the nonce that goes in the same string.
 */
export const encodeOwnerState = (owner: string): string => b64url(owner);

export function ownerFromState(state: string): string | null {
  const [encoded, nonce, ...rest] = state.split('.');
  if (!encoded || !nonce || rest.length) return null;
  try {
    const owner = atob(encoded.replace(/-/g, '+').replace(/_/g, '/'));
    return isOwnerId(owner) ? owner : null;
  } catch {
    return null;
  }
}
