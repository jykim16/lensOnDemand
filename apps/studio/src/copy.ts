import { HttpError } from './live.js';

/**
 * What to tell the person when a request fails: what happened and what to do about it.
 *
 * Three states have three different remedies, so they read differently. A 401 is the
 * studio failing to recognise the Telegram session — only reopening the studio from the
 * bot fixes that. A 403 with `invite_required` is this account not being on the studio's
 * list at all, and the fix is a code the person pastes in, which is a prompt rather than a
 * sentence. Any other 403 is this account not being allowed that one action. Everything
 * else is worth one more tap, so it gets the plain retry line.
 *
 * Branching is on the Worker's stable `reason`, never on its prose: the messages are
 * written for developers to read in a log and change without notice.
 */
export function why(e: unknown, action: string): string {
  const text = e instanceof Error ? e.message : String(e);
  const status = e instanceof HttpError ? e.status : null;
  const reason = e instanceof HttpError ? e.reason : undefined;
  if (status === 401 || reason?.startsWith('initdata_') || /initData|open the studio/i.test(text)) {
    return 'Telegram’s sign-in has expired. Close the studio and open it again from the bot.';
  }
  if (reason === 'invite_required') {
    return 'This studio needs an invite code before it opens.';
  }
  if (status === 403) {
    return 'This account isn’t allowed to do that here. Open the studio from the account that set it up.';
  }
  return `Couldn’t ${action}. Try again in a moment.`;
}

/** True when the Worker turned this account away at the door, which is an invite box, not an error. */
export const needsInvite = (e: unknown): boolean =>
  e instanceof HttpError && e.status === 403 && e.reason === 'invite_required';
