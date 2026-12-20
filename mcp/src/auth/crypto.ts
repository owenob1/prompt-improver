// Small crypto helpers for accounts: base64url, SHA-256, token minting and HMAC-signed cookies.
// Every key is derived from STATE_KEY with a purpose label, so no extra secret is needed.

const enc = new TextEncoder();

export function b64url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64url(text: string): Uint8Array {
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

export function randomId(bytes = 16): string {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text)));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** API tokens look like pi_<43 base64url chars>: 256 bits of randomness, recognisable in leaks. */
export const TOKEN_PREFIX = 'pi_';
export const TOKEN_PATTERN = /^pi_[A-Za-z0-9_-]{43}$/;

export function mintToken(): string {
  return TOKEN_PREFIX + randomId(32);
}

// One derived key per purpose. The secret itself is never used as a map key; a changed
// secret (new deploy) replaces the entry, and a failed import is not cached.
const keyCache = new Map<string, { secret: string; key: Promise<CryptoKey> }>();

/** HMAC key for one purpose, derived from STATE_KEY: HMAC(STATE_KEY, "prompt-improver:<purpose>"). */
export function purposeKey(secret: string, purpose: string): Promise<CryptoKey> {
  const hit = keyCache.get(purpose);
  if (hit && hit.secret === secret) return hit.key;
  const key = (async () => {
    const root = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const derived = await crypto.subtle.sign('HMAC', root, enc.encode(`prompt-improver:${purpose}`));
    return crypto.subtle.importKey('raw', derived, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
  })();
  keyCache.set(purpose, { secret, key });
  key.catch(() => {
    if (keyCache.get(purpose)?.key === key) keyCache.delete(purpose);
  });
  return key;
}

/** Signs a JSON payload with an expiry: <b64url(json)>.<b64url(mac)>. */
export async function seal(secret: string, purpose: string, payload: Record<string, unknown>, ttlSeconds: number): Promise<string> {
  const body = b64url(enc.encode(JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + ttlSeconds })));
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', await purposeKey(secret, purpose), enc.encode(body)));
  return `${body}.${b64url(mac)}`;
}

/** Verifies and decodes a sealed value; null when tampered, malformed or expired. */
export async function unseal<T extends Record<string, unknown>>(secret: string, purpose: string, value: string | undefined): Promise<T | null> {
  if (!value) return null;
  const dot = value.indexOf('.');
  if (dot < 1 || dot !== value.lastIndexOf('.')) return null;
  const body = value.slice(0, dot);
  let ok = false;
  try {
    ok = await crypto.subtle.verify('HMAC', await purposeKey(secret, purpose), fromB64url(value.slice(dot + 1)), enc.encode(body));
  } catch {
    return null;
  }
  if (!ok) return null;
  try {
    const data = JSON.parse(new TextDecoder().decode(fromB64url(body))) as T & { exp?: number };
    if (typeof data.exp !== 'number' || data.exp < Math.floor(Date.now() / 1000)) return null;
    return data;
  } catch {
    return null;
  }
}

export function readCookie(request: Request, name: string): string | undefined {
  const header = request.headers.get('cookie');
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return undefined;
}

export function cookie(name: string, value: string, maxAge: number, secure: boolean): string {
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}
