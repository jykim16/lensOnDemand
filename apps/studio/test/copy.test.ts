import { describe, expect, it } from 'vitest';
import { needsInvite, why } from '../src/copy.js';
import { HttpError } from '../src/live.js';

/**
 * The door has three refusals with three opposite remedies: reopen Telegram, paste an
 * invite code, or accept that this account may not do that one thing. The Worker sends a
 * stable `reason` for each, and the studio branches on that, never on the prose — the old
 * `/not the owner/` match outlived the message it was written for and turned every refusal
 * into one wrong sentence.
 */

const session = why(new HttpError(401, 'initData expired', 'initdata_expired'), 'load your widgets');
const invite = why(new HttpError(403, 'invite required', 'invite_required'), 'load your widgets');
const denied = why(new HttpError(403, 'only the owner can mint invite codes', 'not_admin'), 'make an invite code');

describe('why() on a refused request', () => {
  it('keeps the three refusals three, with no sentence shared', () => {
    expect(new Set([session, invite, denied]).size).toBe(3);
    expect(session).toContain('Close the studio and open it again from the bot');
    expect(invite).toContain('invite code');
    expect(denied).toContain('isn’t allowed to do that here');
  });

  it('recognises the initData failures by their stable reasons', () => {
    for (const reason of ['initdata_expired', 'initdata_bad_hash', 'initdata_missing']) {
      expect(why(new HttpError(401, 'anything at all', reason), 'load your glasses')).toBe(session);
    }
  });

  it('still reads a bare 401 or a 403 with no reason as what it is', () => {
    expect(why(new HttpError(401, 'initData bad hash'), 'x')).toBe(session);
    expect(why(new HttpError(403, 'HTTP 403'), 'x')).toBe(denied);
  });

  it('marks only the door’s own refusal as an invite prompt', () => {
    expect(needsInvite(new HttpError(403, 'invite required', 'invite_required'))).toBe(true);
    expect(needsInvite(new HttpError(403, 'nope', 'not_admin'))).toBe(false);
    expect(needsInvite(new HttpError(401, 'initData expired', 'initdata_expired'))).toBe(false);
    expect(needsInvite(new Error('not the owner'))).toBe(false);
  });

  it('no longer matches the retired wording: a body saying "not the owner" is not a reason', () => {
    expect(why(new Error('not the owner'), 'x')).toBe('Couldn’t x. Try again in a moment.');
    // The same prose with a 403 is still a 403, and says what a 403 says.
    expect(why(new HttpError(403, 'not the owner'), 'x')).toBe(denied);
  });

  it('gives everything else the one retry line naming the action', () => {
    expect(why(new HttpError(500, 'server error'), 'load your widgets')).toBe('Couldn’t load your widgets. Try again in a moment.');
    expect(why(new HttpError(503, 'device unavailable'), 'get a code')).toBe('Couldn’t get a code. Try again in a moment.');
  });
});
