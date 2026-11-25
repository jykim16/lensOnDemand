import { randomToken, sha256b64url } from './crypto.js';

/**
 * Google OAuth for the studio's Connections screen: web client, state + PKCE,
 * 10-minute expiry, offline access for a refresh token. The studio opens the
 * link with Telegram.WebApp.openLink so it leaves Telegram for the phone's
 * browser (Google refuses embedded web views; check this Wednesday).
 */

export const GOOGLE_AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
export const GOOGLE_REVOKE = 'https://oauth2.googleapis.com/revoke';

/**
 * `state` is built by the caller, not here: it carries the owner that started the link
 * so the Worker's callback can find that owner's object without a credential of its
 * own. See `encodeOwnerState` in owner.ts.
 */
export async function startLink(opts: { clientId: string; redirectUri: string; scopes: string[]; state: string }) {
  const { state } = opts;
  const verifier = randomToken(48);
  const url = new URL(GOOGLE_AUTH);
  url.search = new URLSearchParams({
    client_id: opts.clientId,
    redirect_uri: opts.redirectUri,
    response_type: 'code',
    scope: opts.scopes.join(' '),
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    state,
    code_challenge: await sha256b64url(verifier),
    code_challenge_method: 'S256',
  }).toString();
  return { url: url.toString(), state, verifier, expiresAt: Date.now() + 10 * 60 * 1000 };
}

export type GoogleTokens = { access_token: string; expires_in: number; refresh_token?: string; scope: string };

export async function exchangeCode(opts: {
  code: string; verifier: string; clientId: string; clientSecret: string; redirectUri: string;
}): Promise<GoogleTokens> {
  const res = await fetch(GOOGLE_TOKEN, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code: opts.code, code_verifier: opts.verifier, client_id: opts.clientId,
      client_secret: opts.clientSecret, redirect_uri: opts.redirectUri, grant_type: 'authorization_code',
    }),
  });
  if (!res.ok) throw new Error(`token exchange failed: ${res.status} ${await res.text()}`);
  return res.json();
}

export async function refreshAccess(opts: { refreshToken: string; clientId: string; clientSecret: string }) {
  const res = await fetch(GOOGLE_TOKEN, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      refresh_token: opts.refreshToken, client_id: opts.clientId,
      client_secret: opts.clientSecret, grant_type: 'refresh_token',
    }),
  });
  if (!res.ok) throw Object.assign(new Error(`refresh failed: ${res.status}`), { status: res.status });
  return (await res.json()) as GoogleTokens;
}

export async function revoke(token: string) {
  await fetch(`${GOOGLE_REVOKE}?token=${encodeURIComponent(token)}`, { method: 'POST' }).catch(() => undefined);
}
