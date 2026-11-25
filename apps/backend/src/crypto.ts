/** AES-GCM via WebCrypto for plugin credentials at rest. Key: CONNECTIONS_KEY (32 bytes, base64). */

const b64 = {
  enc: (u: Uint8Array) => btoa(String.fromCharCode(...u)),
  dec: (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0)),
};

async function key(raw: string): Promise<CryptoKey> {
  const bytes = b64.dec(raw);
  if (bytes.length !== 32) throw new Error('CONNECTIONS_KEY must be 32 bytes, base64');
  return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function seal(plain: string, rawKey: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await key(rawKey), new TextEncoder().encode(plain)));
  return `${b64.enc(iv)}.${b64.enc(ct)}`;
}

export async function open(sealed: string, rawKey: string): Promise<string> {
  const [iv, ct] = sealed.split('.');
  if (!iv || !ct) throw new Error('bad sealed value');
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64.dec(iv) }, await key(rawKey), b64.dec(ct));
  return new TextDecoder().decode(pt);
}

export function timingSafeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  if (ea.length !== eb.length) return false;
  let diff = 0;
  for (let i = 0; i < ea.length; i++) diff |= ea[i]! ^ eb[i]!;
  return diff === 0;
}

export function randomToken(bytes = 32): string {
  return b64.enc(crypto.getRandomValues(new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function sha256b64url(s: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  return b64.enc(d).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
