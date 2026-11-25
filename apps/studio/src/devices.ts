/**
 * The studio's side of pairing: the code a person reads off the phone and types on the
 * glasses, and the lenses this account has paired. The lens redeems the code; the studio
 * only ever hands one out and lists the lenses that came back, so nothing here holds a
 * device token.
 *
 * No DOM: the markup is built as strings and `test/devices.test.ts` drives the clock, so
 * what the screen shows at the moment a code expires is a thing that can be tested
 * without a browser.
 */

/** What POST /devices/pairing answers: eight Crockford base-32 characters and their deadline. */
export type Pairing = { code: string; expiresAt: number };

/** A row from GET /devices. `revokedAt` is set once the lens has been killed. */
export type DeviceRow = { id: string; createdAt: number; revokedAt: number | null };

/** A paired lens as the list shows it. Nothing secret: the token is not recoverable. */
export type LensView = {
  id: string;
  label: string;
  status: 'active' | 'revoked';
  when: string;
  canRevoke: boolean;
};

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/**
 * The code as the screen shows it: lowercase in two groups of four, because it is read
 * off a phone and typed on a touchpad. The wire form is uppercase and ungrouped; the
 * lens ignores case, dashes and O/I/L confusion, so the friendlier form is free.
 */
export function readableCode(code: string): string {
  const plain = code.trim().toLowerCase();
  return plain.length === 8 ? `${plain.slice(0, 4)}-${plain.slice(4)}` : plain;
}

const mmss = (ms: number): string => {
  const secs = Math.ceil(ms / 1000);
  return `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
};

/** How much of the code's life is left, and the line that says so. */
export type CodeState = { live: boolean; leftMs: number; label: string };

export function codeState(expiresAt: number, now: number): CodeState {
  const leftMs = Math.max(0, expiresAt - now);
  return leftMs > 0
    ? { live: true, leftMs, label: `Works for ${mmss(leftMs)}` }
    : { live: false, leftMs: 0, label: 'That code has expired' };
}

/**
 * The pairing block: the code at the size it can be read across a table, its countdown,
 * and the one instruction that matters. An expired code is not shown at all — a dead
 * string under a live-looking heading is how a person ends up typing it — so the block
 * becomes the sentence that explains it and the button for a new one.
 */
export function pairingHtml(p: Pairing, now: number): string {
  const state = codeState(p.expiresAt, now);
  if (!state.live) {
    return `
      <div class="pair">
        <p class="pair-timer" data-state="expired">${esc(state.label)}, so the glasses won’t take it.</p>
        <div class="actions"><button class="btn primary" type="button" data-newpair>Show a new code</button></div>
      </div>`;
  }
  const shown = readableCode(p.code);
  return `
    <div class="pair">
      <p class="pair-lead">Type this on the glasses:</p>
      <p class="code" aria-label="Pairing code ${esc(shown.replace('-', ' '))}">${esc(shown)}</p>
      <p class="pair-timer" id="pair-time" data-state="live">${esc(state.label)}</p>
      <p class="hint">On the glasses, enter these eight characters where it asks for a code. It works once.</p>
    </div>`;
}

/**
 * Ask for a code. Called once per tap and never on a timer: a code that changes while
 * someone is typing it on the glasses is worse than one that ran out, so expiry turns
 * into a button and nothing else.
 */
export async function newPairing(post: () => Promise<Pairing>): Promise<Pairing> {
  const p = await post();
  if (!p || typeof p.code !== 'string' || !p.code.trim()) throw new Error('no code in the answer');
  return p;
}

/** The short form of a uuid that a person can compare with the one on the glasses. */
const shortId = (id: string) => id.replace(/[^0-9a-z]/gi, '').slice(0, 8).toLowerCase();

const day = (ts: number) => new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

/** The list's rows, in the order the Worker sends them (newest pairing first). */
export function lensViews(rows: DeviceRow[]): LensView[] {
  return rows.map((r) => {
    const active = r.revokedAt == null;
    return {
      id: r.id,
      label: `Lens ${shortId(r.id)}`,
      status: active ? 'active' : 'revoked',
      when: active ? `Paired ${day(r.createdAt)}` : `Paired ${day(r.createdAt)} · Revoked ${day(r.revokedAt!)}`,
      canRevoke: active,
    };
  });
}

/** One lens, in the same row grammar the connected services use. */
export function lensHtml(lens: LensView): string {
  return `
    <div class="service">
      <span class="dot" data-state="${lens.status}"></span>
      <span class="service-main">
        <span class="service-name">${esc(lens.label)}</span>
        <span class="service-status" data-state="${lens.status}">${esc(lens.when)}</span>
      </span>
      ${lens.canRevoke ? `<button class="btn danger" type="button" data-revoke="${esc(lens.id)}" data-label="${esc(lens.label)}">Revoke</button>` : ''}
    </div>`;
}

/** What revoking does, in the words of the confirm: this lens stops, and it is permanent. */
export const revokeConfirm = (label: string): string =>
  `Revoke ${label}? It stops working on the glasses right away and has to be paired again.`;

export type RevokeDeps = {
  /** The studio's own confirm sheet, which the person has to answer before anything is deleted. */
  confirm(message: string): Promise<boolean>;
  revoke(id: string): Promise<void>;
};

/** Two taps, never one: the confirm comes first, and a declined one touches nothing. */
export async function revokeLens(lens: LensView, deps: RevokeDeps): Promise<'revoked' | 'cancelled'> {
  if (!(await deps.confirm(revokeConfirm(lens.label)))) return 'cancelled';
  await deps.revoke(lens.id);
  return 'revoked';
}
