/**
 * The invite half of the door: the code an unregistered account pastes to get in, and the
 * code an admin mints to hand out. Both live here with no DOM so the copy can be tested,
 * and neither borrows the pairing screen's wording: an invite is a person joining the
 * studio, a pairing code is a pair of glasses joining an account.
 *
 * Shapes from the Worker (apps/backend, LENS-48): a code is 16 Crockford characters in four
 * groups of four, single use, good for 24 hours; GET /me carries `admin` and `source`.
 */

/** GET /me for an account that got through the door. */
export type Me = { userId: number; owner?: string; source?: string; admin?: boolean };

/** What POST /invites answers. */
export type Invite = { code: string; expiresAt: number };

/** Only the owner's seeded row may mint. Everyone else's row differs by nothing else. */
export const canMint = (me: Me | null): boolean => Boolean(me?.admin);

/** The code as it is shown and handed over: uppercase, four groups of four, as minted. */
export function readableInvite(code: string): string {
  const plain = code.toUpperCase().replace(/[^0-9A-Z]/g, '');
  return plain.length === 16 ? plain.replace(/(.{4})(?=.)/g, '$1-') : code.trim();
}

/** The line under a minted code: when it stops working. */
export function inviteExpiry(expiresAt: number, now: number): string {
  if (expiresAt <= now) return 'Expired';
  const at = new Date(expiresAt).toLocaleString(undefined, {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  });
  return `Works until ${at}, once`;
}

/**
 * The four ways a code can be refused, each with its own sentence: a code that is not one
 * of ours, one already spent, one past its day, and the lockout after too many tries.
 */
const INVITE_FAILURES: Record<string, string> = {
  invite_unknown: 'That code isn’t one this studio gave out. Check it and try again.',
  invite_used: 'That code has already been used. Ask for a new one.',
  invite_expired: 'That code has expired. Ask for a new one.',
  invite_rate_limited: 'Too many wrong codes. Wait a few minutes, then try again.',
};

/** What the invite box says under the field for a refused code. */
export function inviteFailure(reason: string | undefined): string {
  return (reason && INVITE_FAILURES[reason]) ?? 'That code didn’t work. Check it and try again.';
}

/** The code goes to the Worker as it was typed: it is lenient on case and dashes. */
export const inviteCodeToSend = (typed: string): string => typed.trim();

/** Redeem one code for this account. `post` is the studio's own call to /invite/redeem. */
export async function joinWithInvite(code: string, post: (code: string) => Promise<unknown>): Promise<void> {
  const typed = inviteCodeToSend(code);
  if (!typed) throw new Error('empty invite code');
  await post(typed);
}
