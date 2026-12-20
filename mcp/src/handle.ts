// The improve → validate loop is stateless: the server mints a handle, the
// agent passes it back to validate_prompt, and each validation returns the next
// one. The handle now also carries how many clarification rounds were asked and
// which known tools the host said it lacks, so it is signed when the worker has a
// STATE_KEY secret: base64url(JSON) "." base64url(HMAC-SHA256)[:22]. Without the
// secret (tests, local dev) handles are unsigned and checked for shape only.

export type Mode = 'plan' | 'execute';

export interface Handle {
  v: 1;
  mode: Mode;
  /** First 16 hex chars of sha256(request), to tie a validation to its request in logs. */
  req: string;
  /** Validations already made with this loop. */
  attempt: number;
  /** Clarification rounds already put to the user. */
  asked?: number;
  /** Known tools the host's capability list did not include. */
  absent?: string[];
}

export const MAX_ATTEMPTS = 3;
/** Clarification rounds before the loop stops asking. */
export const MAX_CLARIFY_ROUNDS = 2;
const MAX_HANDLE_CHARS = 1024;
const MAC_CHARS = 22;

let stateKey: CryptoKey | null = null;
let stateKeySource: string | undefined;

/** Sets the HMAC key from the STATE_KEY secret (at least 32 bytes). Undefined turns signing off. */
export async function setStateKey(secret: string | undefined): Promise<void> {
  if (secret === stateKeySource) return;
  stateKeySource = secret;
  if (!secret) {
    stateKey = null;
    return;
  }
  const bytes = new TextEncoder().encode(secret);
  if (bytes.length < 32) throw new RangeError('STATE_KEY must be at least 32 bytes');
  stateKey = await crypto.subtle.importKey('raw', bytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}

function bytesToB64url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlEncode(text: string): string {
  return bytesToB64url(new TextEncoder().encode(text));
}

function b64urlDecode(text: string): string {
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

async function mac(key: CryptoKey, body: string): Promise<string> {
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`prompt-improver.handle:${body}`));
  return bytesToB64url(new Uint8Array(sig)).slice(0, MAC_CHARS);
}

function sameString(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

export async function requestDigest(request: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(request));
  return [...new Uint8Array(hash)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 16);
}

export async function encodeHandle(h: Handle): Promise<string> {
  const body = b64urlEncode(JSON.stringify(h));
  return stateKey ? `${body}.${await mac(stateKey, body)}` : body;
}

const INVALID = 'handle is not a prompt-improver handle';

/** Returns the handle, or an error message naming what is wrong with it. */
export async function decodeHandle(raw: string): Promise<Handle | string> {
  if (raw.length > MAX_HANDLE_CHARS || !/^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)?$/.test(raw)) return INVALID;
  const [body = '', sig] = raw.split('.');
  if (stateKey) {
    if (!sig || !sameString(sig, await mac(stateKey, body))) {
      return 'handle signature does not match; call improve_prompt again to get a new one';
    }
  }
  let data: unknown;
  try {
    data = JSON.parse(b64urlDecode(body));
  } catch {
    return INVALID;
  }
  const h = data as Partial<Handle> | null;
  if (
    !h ||
    h.v !== 1 ||
    (h.mode !== 'plan' && h.mode !== 'execute') ||
    typeof h.req !== 'string' ||
    !/^[0-9a-f]{16}$/.test(h.req) ||
    typeof h.attempt !== 'number' ||
    !Number.isInteger(h.attempt) ||
    h.attempt < 0 ||
    h.attempt > 100 ||
    (h.asked !== undefined && (!Number.isInteger(h.asked) || h.asked < 0 || h.asked > 10)) ||
    (h.absent !== undefined &&
      (!Array.isArray(h.absent) || h.absent.length > 40 || !h.absent.every((t) => typeof t === 'string' && /^[a-z0-9-]{1,32}$/.test(t))))
  ) {
    return 'handle is malformed; call improve_prompt again to get a new one';
  }
  const out: Handle = { v: 1, mode: h.mode, req: h.req, attempt: h.attempt };
  if (h.asked) out.asked = h.asked;
  if (h.absent && h.absent.length > 0) out.absent = h.absent;
  return out;
}
