import { describe, expect, it, vi } from 'vitest';
import {
  canMint, inviteCodeToSend, inviteExpiry, inviteFailure, joinWithInvite, readableInvite, type Me,
} from '../src/invites.js';

/**
 * The invite half of the door: who may mint, what a code looks like when it is shown, the
 * four ways a redemption is refused each said differently, and the reason field the studio
 * branches on instead of the Worker's prose.
 */

const T0 = Date.UTC(2026, 10, 25, 20, 0);
const CODE = 'K7QM-3XZP-9WTA-5RHB';

describe('who may mint', () => {
  it('lets only the admin row, and treats every other row the same', () => {
    expect(canMint({ userId: 1, admin: true, source: 'operator' })).toBe(true);
    expect(canMint({ userId: 2, admin: false, source: 'invite' })).toBe(false);
    expect(canMint({ userId: 3, admin: false, source: 'operator' })).toBe(false);
    // No answer from /me is not permission.
    expect(canMint(null)).toBe(false);
    expect(canMint({ userId: 4 } as Me)).toBe(false);
  });
});

describe('the code as shown', () => {
  it('is the code it was minted as: uppercase, four groups of four', () => {
    expect(readableInvite(CODE)).toBe(CODE);
    expect(readableInvite('k7qm-3xzp-9wta-5rhb')).toBe(CODE);
    // A code pasted without its dashes is grouped for reading, not deformed.
    expect(readableInvite('K7QM3XZP9WTA5RHB')).toBe(CODE);
  });

  it('says when it stops working', () => {
    expect(inviteExpiry(T0 + 24 * 60 * 60_000, T0)).toMatch(/^Works until .+, once$/);
    expect(inviteExpiry(T0, T0)).toBe('Expired');
  });
});

describe('redeeming a code', () => {
  it('sends what was typed, without reshaping it: the Worker is lenient on case and dashes', async () => {
    const post = vi.fn(async () => ({}));
    await joinWithInvite('  k7qm-3xzp-9wta-5rhb ', post);
    expect(post).toHaveBeenCalledWith('k7qm-3xzp-9wta-5rhb');
    expect(inviteCodeToSend(' ')).toBe('');
  });

  it('refuses an empty field before it spends a try against the lockout', async () => {
    const post = vi.fn(async () => ({}));
    await expect(joinWithInvite('   ', post)).rejects.toThrow(/empty/);
    expect(post).not.toHaveBeenCalled();
  });

  it('gives each refusal its own sentence, and none of them a pairing screen’s', () => {
    const sentences = ['invite_unknown', 'invite_used', 'invite_expired', 'invite_rate_limited'].map(inviteFailure);
    expect(new Set(sentences).size).toBe(4);
    expect(inviteFailure('invite_unknown')).toContain('isn’t one this studio gave out');
    expect(inviteFailure('invite_used')).toContain('already been used');
    expect(inviteFailure('invite_expired')).toContain('expired');
    expect(inviteFailure('invite_rate_limited')).toContain('few minutes');
    for (const s of sentences) expect(s).not.toMatch(/glasses|paired|pairing/);
    // An unknown reason still says something true rather than showing nothing.
    expect(inviteFailure(undefined)).toContain('didn’t work');
  });
});
