import { describe, expect, it, vi } from 'vitest';
import {
  codeState, lensHtml, lensViews, newPairing, pairingHtml, readableCode, revokeConfirm, revokeLens,
  type DeviceRow, type LensView,
} from '../src/devices.js';

/**
 * Pairing and the device list, without a browser: the code the studio shows, the moment
 * it stops being a code, the rows the list draws, and the confirm that stands between a
 * Revoke tap and a killed lens.
 */

const T0 = Date.UTC(2026, 10, 25, 20, 0);
const MINUTE = 60_000;

const view = (row: DeviceRow): LensView => lensViews([row])[0]!;

const lens = (extra: Partial<DeviceRow> = {}): DeviceRow => ({
  id: '3f2a9c1e-7b4d-4a55-9e0c-1d2b3a4c5d6e',
  createdAt: T0,
  revokedAt: null,
  ...extra,
});

describe('the code the studio shows', () => {
  it('comes back from the studio and is shown grouped, lowercase, in eight characters', async () => {
    // POST /studio/api/devices/pairing answers Crockford base 32, uppercase and ungrouped.
    const pairing = await newPairing(async () => ({ code: 'ABCDEFGH', expiresAt: T0 + 5 * MINUTE }));
    expect(readableCode(pairing.code)).toBe('abcd-efgh');

    const html = pairingHtml(pairing, T0);
    expect(html).toContain('abcd-efgh');
    expect(html).toContain('Type this on the glasses');
    expect(html).toContain('Works for 5:00');
    // Read out, the dash is a pause, not a ninth character to type.
    expect(html).toContain('aria-label="Pairing code abcd efgh"');
    expect(html).not.toContain('data-newpair');
  });

  it('counts its life down in minutes and seconds', () => {
    const expires = T0 + 5 * MINUTE;
    expect(codeState(expires, T0).label).toBe('Works for 5:00');
    expect(codeState(expires, T0 + 3 * MINUTE + 12_000).label).toBe('Works for 1:48');
    expect(codeState(expires, expires - 400).label).toBe('Works for 0:01');
    expect(codeState(expires, expires - 400).live).toBe(true);
  });

  it('stops being shown at all once it has expired, and offers a new one instead', () => {
    const pairing = { code: 'ABCDEFGH', expiresAt: T0 + 5 * MINUTE };
    const shown = pairingHtml(pairing, pairing.expiresAt);
    expect(shown).toContain('data-state="expired"');
    expect(shown).toContain('That code has expired');
    expect(shown).toContain('data-newpair');
    // The dead string is gone: nothing is left for a person to read off and type.
    expect(shown).not.toContain('abcdef-gh');
    expect(shown).not.toContain('Works for');
    expect(codeState(pairing.expiresAt, pairing.expiresAt).live).toBe(false);
  });

  it('refuses an answer that carries no code rather than drawing an empty one', async () => {
    await expect(newPairing(async () => ({ code: '  ', expiresAt: T0 }))).rejects.toThrow(/no code/);
  });
});

describe('the device list', () => {
  it('shows a short id, when it was paired, and that it is active', () => {
    const row = view(lens());
    expect(row.label).toBe('Lens 3f2a9c1e');
    expect(row.status).toBe('active');
    expect(row.canRevoke).toBe(true);
    expect(row.when).toMatch(/^Paired \w{3} \d{1,2}$/);
  });

  it('marks a revoked lens as inactive and offers no Revoke for it', () => {
    const row = view(lens({ revokedAt: T0 + MINUTE }));
    expect(row.status).toBe('revoked');
    expect(row.canRevoke).toBe(false);
    expect(row.when).toMatch(/Revoked/);
    const html = lensHtml(row);
    expect(html).toContain('data-state="revoked"');
    expect(html).not.toContain('data-revoke');
  });

  it('draws one row per lens, newest first, each with its own Revoke', () => {
    const html = lensViews([lens(), lens({ id: 'a1b2c3d4-0000-4000-8000-000000000000', createdAt: T0 - 86_400_000 })])
      .map(lensHtml).join('');
    expect(html.match(/class="service"/g)).toHaveLength(2);
    expect(html.match(/data-revoke=/g)).toHaveLength(2);
    expect(html).toContain('Lens a1b2c3d4');
  });
});

describe('revoking a lens', () => {
  const one = (): LensView => view(lens());
  const confirmMessage = () => revokeConfirm(one().label);

  it('names the lens and says what revoking does', () => {
    expect(confirmMessage()).toBe(
      'Revoke Lens 3f2a9c1e? It stops working on the glasses right away and has to be paired again.',
    );
  });

  it('asks before it deletes, and deletes once the second tap comes', async () => {
    const confirm = vi.fn(async () => true);
    const revoke = vi.fn(async () => {});
    await expect(revokeLens(one(), { confirm, revoke })).resolves.toBe('revoked');
    expect(confirm).toHaveBeenCalledWith(confirmMessage());
    expect(revoke).toHaveBeenCalledWith('3f2a9c1e-7b4d-4a55-9e0c-1d2b3a4c5d6e');
  });

  it('touches nothing when the confirm is declined', async () => {
    const revoke = vi.fn(async () => {});
    await expect(revokeLens(one(), { confirm: async () => false, revoke })).resolves.toBe('cancelled');
    expect(revoke).not.toHaveBeenCalled();
  });

  it('leaves the row alone when the delete fails, so the person can try again', async () => {
    const revoke = vi.fn(async () => { throw new Error('server error'); });
    await expect(revokeLens(one(), { confirm: async () => true, revoke })).rejects.toThrow(/server error/);
  });
});
