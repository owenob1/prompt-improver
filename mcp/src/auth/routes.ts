// /auth/* JSON API behind the account page, and the OAuth consent page at /oauth/authorize.
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse
} from '@simplewebauthn/server';
import type { OAuthHelpers } from '@cloudflare/workers-oauth-provider';
import { b64url, cookie, randomId, readCookie, seal, unseal } from './crypto.js';
import { AccountStore, MAX_PASSKEYS_PER_USER, MAX_PLAYBOOK_CHARS, type UserSettings } from './store.js';

export const SESSION_COOKIE = 'pi_session';
const CHALLENGE_COOKIE = 'pi_webauthn';
const SESSION_TTL = 30 * 86_400;
const CHALLENGE_TTL = 300;
const RP_NAME = 'prompt-improver';
const MAX_BODY = 64_000;
const SAFE_MODEL = /^[A-Za-z0-9._:/@+[\]-]{1,100}$/;

export interface AuthDeps {
  secret: string;
  store: AccountStore;
  oauth: OAuthHelpers;
}

type Json = Record<string, unknown>;

function json(body: unknown, status = 200, headers?: HeadersInit): Response {
  const h = new Headers(headers);
  h.set('content-type', 'application/json; charset=utf-8');
  h.set('cache-control', 'no-store');
  return new Response(JSON.stringify(body), { status, headers: h });
}

function fail(status: number, error: string): Response {
  return json({ error }, status);
}

function isSecure(url: URL): boolean {
  return url.protocol === 'https:';
}

/** State-changing calls must come from this origin's own pages. */
function sameOrigin(request: Request, url: URL): boolean {
  const origin = request.headers.get('origin');
  if (origin) return origin === url.origin;
  return request.headers.get('sec-fetch-site') === 'same-origin';
}

async function readJson(request: Request): Promise<Json | null> {
  const type = request.headers.get('content-type') ?? '';
  if (!type.toLowerCase().startsWith('application/json')) return null;
  const text = await request.text();
  if (text.length > MAX_BODY) return null;
  try {
    const value = JSON.parse(text || '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : null;
  } catch {
    return null;
  }
}

function cleanName(value: unknown, fallback: string, max = 64): string {
  const text = typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max) : '';
  return text || fallback;
}

export async function sessionUser(request: Request, secret: string): Promise<string | null> {
  const data = await unseal<{ uid: string }>(secret, 'session', readCookie(request, SESSION_COOKIE));
  return data && typeof data.uid === 'string' ? data.uid : null;
}

async function sessionCookie(secret: string, uid: string, url: URL): Promise<string> {
  return cookie(SESSION_COOKIE, await seal(secret, 'session', { uid }, SESSION_TTL), SESSION_TTL, isSecure(url));
}

function clearCookie(name: string, url: URL): string {
  return cookie(name, '', 0, isSecure(url));
}

/** Handles /auth/*. Returns null for paths it does not own. */
export async function handleAuth(request: Request, url: URL, deps: AuthDeps): Promise<Response | null> {
  const path = url.pathname;
  if (!path.startsWith('/auth/')) return null;
  const method = request.method;
  const { secret, store } = deps;

  if (path === '/auth/status' && method === 'GET') return json({ enabled: true });

  if (method !== 'GET' && !sameOrigin(request, url)) return fail(403, 'cross-origin request refused');

  const rpID = url.hostname;
  const origin = url.origin;
  const uid = await sessionUser(request, secret);

  // ---- sign-up / add passkey
  if (path === '/auth/register/options' && method === 'POST') {
    const body = await readJson(request);
    if (!body) return fail(400, 'expected a JSON body');
    let userId = uid;
    let name: string;
    let exclude: { id: string; transports: string[] }[] = [];
    if (userId) {
      const user = await store.getUser(userId);
      if (!user) return fail(401, 'signed out');
      name = user.name;
      exclude = await store.passkeyIds(userId);
      if (exclude.length >= MAX_PASSKEYS_PER_USER) return fail(400, `at most ${MAX_PASSKEYS_PER_USER} passkeys per account`);
    } else {
      userId = randomId(16);
      name = cleanName(body.name, 'prompt-improver user');
    }
    const options = await generateRegistrationOptions({
      rpName: RP_NAME,
      rpID,
      userName: name,
      userDisplayName: name,
      userID: new TextEncoder().encode(userId),
      attestationType: 'none',
      excludeCredentials: exclude,
      authenticatorSelection: { residentKey: 'required', userVerification: 'preferred' }
    });
    const chal = await seal(secret, 'webauthn', { c: options.challenge, k: 'register', u: userId, n: name, existing: !!uid }, CHALLENGE_TTL);
    return json(options, 200, { 'set-cookie': cookie(CHALLENGE_COOKIE, chal, CHALLENGE_TTL, isSecure(url)) });
  }

  if (path === '/auth/register/verify' && method === 'POST') {
    const body = await readJson(request);
    const chal = await unseal<{ c: string; k: string; u: string; n: string; existing: boolean }>(secret, 'webauthn', readCookie(request, CHALLENGE_COOKIE));
    if (!body || !chal || chal.k !== 'register') return fail(400, 'registration expired; start again');
    if (chal.existing && chal.u !== uid) return fail(401, 'signed out');
    let verification;
    try {
      verification = await verifyRegistrationResponse({
        response: body.response as never,
        expectedChallenge: chal.c,
        expectedOrigin: origin,
        expectedRPID: rpID,
        requireUserVerification: false
      });
    } catch (error) {
      return fail(400, `passkey not accepted: ${(error as Error).message}`);
    }
    if (!verification.verified || !verification.registrationInfo) return fail(400, 'passkey not accepted');
    const cred = verification.registrationInfo.credential;
    if (await store.getPasskey(cred.id)) return fail(409, 'this passkey is already registered');
    if (!chal.existing) await store.createUser(chal.u, cleanName(chal.n, 'prompt-improver user'));
    await store.addPasskey({
      id: cred.id,
      userId: chal.u,
      publicKey: cred.publicKey,
      counter: cred.counter,
      transports: cred.transports,
      name: cleanName((body as Json).name, '', 64) || null || undefined
    });
    const headers = new Headers();
    headers.append('set-cookie', clearCookie(CHALLENGE_COOKIE, url));
    headers.append('set-cookie', await sessionCookie(secret, chal.u, url));
    return json({ ok: true }, 200, headers);
  }

  // ---- sign-in
  if (path === '/auth/login/options' && method === 'POST') {
    const options = await generateAuthenticationOptions({ rpID, userVerification: 'preferred' });
    const chal = await seal(secret, 'webauthn', { c: options.challenge, k: 'login' }, CHALLENGE_TTL);
    return json(options, 200, { 'set-cookie': cookie(CHALLENGE_COOKIE, chal, CHALLENGE_TTL, isSecure(url)) });
  }

  if (path === '/auth/login/verify' && method === 'POST') {
    const body = await readJson(request);
    const chal = await unseal<{ c: string; k: string }>(secret, 'webauthn', readCookie(request, CHALLENGE_COOKIE));
    if (!body || !chal || chal.k !== 'login') return fail(400, 'sign-in expired; start again');
    const response = body.response as { id?: unknown } | undefined;
    const credId = typeof response?.id === 'string' ? response.id : '';
    const passkey = credId ? await store.getPasskey(credId) : null;
    if (!passkey) return fail(401, 'unknown passkey; create an account first');
    let verification;
    try {
      verification = await verifyAuthenticationResponse({
        response: response as never,
        expectedChallenge: chal.c,
        expectedOrigin: origin,
        expectedRPID: rpID,
        credential: { id: passkey.id, publicKey: passkey.public_key, counter: passkey.counter, transports: passkey.transports },
        requireUserVerification: false
      });
    } catch (error) {
      return fail(401, `passkey not accepted: ${(error as Error).message}`);
    }
    if (!verification.verified) return fail(401, 'passkey not accepted');
    await store.touchPasskey(passkey.id, verification.authenticationInfo.newCounter);
    const headers = new Headers();
    headers.append('set-cookie', clearCookie(CHALLENGE_COOKIE, url));
    headers.append('set-cookie', await sessionCookie(secret, passkey.user_id, url));
    return json({ ok: true }, 200, headers);
  }

  if (path === '/auth/logout' && method === 'POST') {
    return json({ ok: true }, 200, { 'set-cookie': clearCookie(SESSION_COOKIE, url) });
  }

  // ---- everything below needs a session
  if (!uid) return fail(401, 'signed out');
  const user = await store.getUser(uid);
  if (!user) return json({ error: 'signed out' }, 401, { 'set-cookie': clearCookie(SESSION_COOKIE, url) });

  if (path === '/auth/me' && method === 'GET') {
    const [passkeys, tokens, settings, usage] = await Promise.all([
      store.listPasskeys(uid),
      store.listTokens(uid),
      store.getSettings(uid),
      store.usage(uid)
    ]);
    return json({ user, passkeys, tokens, settings, usage });
  }

  if (path === '/auth/tokens' && method === 'POST') {
    const body = await readJson(request);
    if (!body) return fail(400, 'expected a JSON body');
    const created = await store.createToken(uid, cleanName(body.name, 'token'));
    if (!created) return fail(400, 'token limit reached; revoke one first');
    return json(created, 201);
  }

  const tokenMatch = path.match(/^\/auth\/tokens\/([A-Za-z0-9_-]{1,64})$/);
  if (tokenMatch && method === 'DELETE') {
    return (await store.revokeToken(uid, tokenMatch[1]!)) ? json({ ok: true }) : fail(404, 'no such token');
  }

  const passkeyMatch = path.match(/^\/auth\/passkeys\/([A-Za-z0-9_-]{1,1024})$/);
  if (passkeyMatch && method === 'DELETE') {
    const result = await store.removePasskey(uid, passkeyMatch[1]!);
    if (result === 'last') return fail(400, 'cannot remove your only passkey; add another first');
    return result === 'removed' ? json({ ok: true }) : fail(404, 'no such passkey');
  }

  if (path === '/auth/settings' && method === 'PUT') {
    const body = await readJson(request);
    if (!body) return fail(400, 'expected a JSON body');
    const settings = parseSettings(body);
    if (typeof settings === 'string') return fail(400, settings);
    await store.putSettings(uid, settings);
    return json({ settings });
  }

  if (path === '/auth/connections' && method === 'GET') {
    const grants = await deps.oauth.listUserGrants(uid);
    const connections = await Promise.all(
      grants.items.map(async (g) => {
        const client = await deps.oauth.lookupClient(g.clientId).catch(() => null);
        return {
          id: g.id,
          client_name: client?.clientName || (g.metadata as { client_name?: string } | null)?.client_name || g.clientId,
          created_at: g.createdAt * (g.createdAt < 1e12 ? 1000 : 1),
          scope: g.scope
        };
      })
    );
    return json({ connections });
  }

  const connMatch = path.match(/^\/auth\/connections\/([A-Za-z0-9_:.-]{1,200})$/);
  if (connMatch && method === 'DELETE') {
    await deps.oauth.revokeGrant(connMatch[1]!, uid);
    return json({ ok: true });
  }

  if (path === '/auth/account' && method === 'DELETE') {
    const grants = await deps.oauth.listUserGrants(uid).catch(() => ({ items: [] }));
    await Promise.all(grants.items.map((g) => deps.oauth.revokeGrant(g.id, uid).catch(() => undefined)));
    await store.deleteUser(uid);
    return json({ ok: true }, 200, { 'set-cookie': clearCookie(SESSION_COOKIE, url) });
  }

  return fail(404, 'not found');
}

export function parseSettings(body: Json): UserSettings | string {
  const mode = body.default_mode;
  if (mode !== null && mode !== undefined && mode !== '' && mode !== 'plan' && mode !== 'execute') {
    return 'default_mode must be plan, execute or null';
  }
  const target = typeof body.target_model === 'string' ? body.target_model.trim() : '';
  if (target && !SAFE_MODEL.test(target)) return 'target_model may hold only letters, digits and . _ : / @ + [ ] -';
  const playbook = typeof body.playbook === 'string' ? body.playbook.replace(/\r\n/g, '\n').trim() : '';
  if (playbook.length > MAX_PLAYBOOK_CHARS) return `playbook is limited to ${MAX_PLAYBOOK_CHARS} characters`;
  return {
    default_mode: mode === 'plan' || mode === 'execute' ? mode : null,
    target_model: target || null,
    playbook: playbook || null
  };
}

// ---- OAuth consent page

function esc(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function page(title: string, body: string, headers?: Headers, status = 200): Response {
  const h = headers ?? new Headers();
  h.set('content-type', 'text/html; charset=utf-8');
  h.set('cache-control', 'no-store');
  h.set('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https: http://localhost:* http://127.0.0.1:*; frame-ancestors 'none'");
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>${esc(title)} · prompt-improver</title>
<style>
:root{color-scheme:light dark;--fg:#1f1e1d;--muted:#6b6a68;--bg:#faf9f5;--card:#fff;--line:#e8e6dc;--accent:#d97757}
@media (prefers-color-scheme:dark){:root{--fg:#f0eee6;--muted:#a3a19b;--bg:#1f1e1d;--card:#262624;--line:#3a3936}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--fg);font:16px/1.5 ui-sans-serif,system-ui,sans-serif}
main{width:min(28rem,calc(100% - 2rem));background:var(--card);border:1px solid var(--line);border-radius:12px;padding:2rem}
h1{font-size:1.25rem;margin:0 0 1rem}p{margin:0 0 1rem;color:var(--muted)}strong{color:var(--fg)}
ul{margin:0 0 1.5rem;padding-left:1.25rem}.row{display:flex;gap:.75rem}
button{flex:1;font:inherit;padding:.625rem 1rem;border-radius:8px;border:1px solid var(--line);background:transparent;color:var(--fg);cursor:pointer}
button.primary{background:var(--accent);border-color:var(--accent);color:#fff}button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
code{font:.875em ui-monospace,monospace}
</style></head><body><main>${body}</main></body></html>`;
  return new Response(html, { status, headers: h });
}

/** GET/POST /oauth/authorize: sign-in redirect, consent screen and its answer. */
export async function handleAuthorize(request: Request, url: URL, deps: AuthDeps): Promise<Response> {
  const uid = await sessionUser(request, deps.secret);
  const user = uid ? await deps.store.getUser(uid) : null;

  if (request.method === 'POST') {
    if (!sameOrigin(request, url)) return page('Refused', '<h1>Request refused</h1><p>The form did not come from this site.</p>', undefined, 403);
    if (!user) return page('Signed out', '<h1>Signed out</h1><p>Your session ended. Start the connection again from your app.</p>', undefined, 401);
    const form = await request.formData().catch(() => null);
    const handle = form?.get('handle');
    const action = form?.get('action');
    if (typeof handle !== 'string') return page('Expired', '<h1>Request expired</h1><p>Start the connection again from your app.</p>', undefined, 400);
    try {
      if (action !== 'approve') {
        const denied = await deps.oauth.denyConsent(request, handle);
        return new Response(null, { status: 302, headers: denied.headers });
      }
      const approved = await deps.oauth.approveConsent(request, handle);
      const client = await deps.oauth.lookupClient(approved.request.clientId).catch(() => null);
      const { redirectTo } = await deps.oauth.completeAuthorization({
        request: approved.request,
        userId: user.id,
        metadata: { client_name: client?.clientName ?? null },
        scope: approved.request.scope,
        props: { userId: user.id, via: 'oauth' }
      });
      const headers = new Headers(approved.headers);
      headers.set('location', redirectTo);
      return new Response(null, { status: 302, headers });
    } catch (error) {
      return page('Expired', `<h1>Request expired</h1><p>${esc((error as Error).message)}</p><p>Start the connection again from your app.</p>`, undefined, 400);
    }
  }

  let authRequest;
  try {
    authRequest = await deps.oauth.parseAuthRequest(request);
  } catch (error) {
    return page('Invalid request', `<h1>Invalid authorization request</h1><p>${esc((error as Error).message)}</p>`, undefined, 400);
  }
  if (!user) {
    const next = `${url.pathname}${url.search}`;
    return new Response(null, { status: 302, headers: { location: `/account?next=${encodeURIComponent(next)}` } });
  }
  const consent = await deps.oauth.describeConsent(authRequest);
  const tx = await deps.oauth.beginConsent(authRequest);
  const appName = consent.clientDomain ? `${consent.clientName} (${consent.clientDomain})` : consent.clientName;
  const body = `<h1>Connect ${esc(appName)}?</h1>
<p>Signed in as <strong>${esc(user.name)}</strong>.</p>
<p><strong>${esc(consent.clientName)}</strong> will be able to use prompt-improver's <code>improve_prompt</code> and <code>validate_prompt</code> tools as you, with your saved defaults. It cannot see your passkeys or API tokens.</p>
<p>After you approve, you return to <strong>${esc(consent.redirectHost)}</strong>${consent.redirectIsLoopback ? ' (an app on this computer)' : ''}.</p>
<form method="post" action="/oauth/authorize">
<input type="hidden" name="handle" value="${esc(tx.handle)}">
<div class="row"><button type="submit" name="action" value="deny">Cancel</button><button class="primary" type="submit" name="action" value="approve" autofocus>Approve</button></div>
</form>`;
  return page('Connect an app', body, new Headers(tx.headers));
}

export { b64url };
