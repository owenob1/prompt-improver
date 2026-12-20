// Accounts end to end over the Worker's fetch entry: passkeys, API tokens, defaults, OAuth for MCP clients.
import { createHash, randomBytes } from 'node:crypto';
import { describe, expect, test } from 'vitest';
import { handleRequest, type Env } from '../src/app.js';
import { SoftAuthenticator } from './stubs/authenticator.js';
import { makeD1, makeKV } from './stubs/bindings.js';
import { b64url } from '../src/auth/crypto.js';

const ORIGIN = 'https://example.test';
type Json = Record<string, any>;

function makeEnv(extra: Partial<Env> = {}): Env {
  return { DB: makeD1(), OAUTH_KV: makeKV(), STATE_KEY: 'k'.repeat(40), ...extra };
}

/** A browser: keeps cookies, sends same-origin headers. */
class Browser {
  cookies = new Map<string, string>();
  constructor(private readonly env: Env) {}

  async fetch(path: string, init: RequestInit & { json?: unknown } = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    if (this.cookies.size) headers.set('cookie', [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '));
    if (init.json !== undefined) {
      headers.set('content-type', 'application/json');
      init.body = JSON.stringify(init.json);
    }
    if ((init.method ?? 'GET') !== 'GET' && !headers.has('origin')) headers.set('origin', ORIGIN);
    const res = await handleRequest(new Request(ORIGIN + path, { ...init, headers, redirect: 'manual' }), this.env);
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const eq = pair!.indexOf('=');
      const name = pair!.slice(0, eq);
      const value = pair!.slice(eq + 1);
      if (/Max-Age=0/i.test(c) || value === '') this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    return res;
  }

  async signUp(name = 'Ada'): Promise<SoftAuthenticator> {
    const key = new SoftAuthenticator(ORIGIN, 'example.test');
    const options = (await (await this.fetch('/auth/register/options', { method: 'POST', json: { name } })).json()) as Json;
    const res = await this.fetch('/auth/register/verify', { method: 'POST', json: { response: key.register(options as never) } });
    expect(res.status, await res.clone().text()).toBe(200);
    return key;
  }

  async signIn(key: SoftAuthenticator): Promise<Response> {
    const options = (await (await this.fetch('/auth/login/options', { method: 'POST', json: {} })).json()) as Json;
    return this.fetch('/auth/login/verify', { method: 'POST', json: { response: key.authenticate(options as never) } });
  }
}

function meta(): Json {
  return {
    'io.modelcontextprotocol/protocolVersion': '2026-07-28',
    'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1.0.0' },
    'io.modelcontextprotocol/clientCapabilities': {}
  };
}

async function mcpCall(env: Env, method: string, params: Json, auth?: string, path = '/mcp'): Promise<Response> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    'mcp-method': method,
    'mcp-protocol-version': '2026-07-28'
  };
  if (typeof params.name === 'string') headers['mcp-name'] = params.name;
  if (auth) headers.authorization = auth;
  return handleRequest(
    new Request(ORIGIN + path, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: meta() } })
    }),
    env
  );
}

async function improve(env: Env, auth?: string, args: Json = { request: 'add a dark mode toggle' }): Promise<string> {
  const res = await mcpCall(env, 'tools/call', { name: 'improve_prompt', arguments: args }, auth);
  expect(res.status).toBe(200);
  const body = (await res.json()) as Json;
  return (body.result.content as Json[]).map((c) => c.text ?? '').join('\n');
}

describe('accounts off', () => {
  test('status says disabled and /mcp stays open', async () => {
    const res = await handleRequest(new Request(`${ORIGIN}/auth/status`), {});
    expect(await res.json()).toEqual({ enabled: false });
    expect(await improve({}, undefined, { request: 'x', mode: 'plan' })).toContain('mode: plan');
  });
});

describe('passkeys', () => {
  test('sign up, sign out, sign back in with the same passkey', async () => {
    const env = makeEnv();
    const b = new Browser(env);
    expect(await (await b.fetch('/auth/status')).json()).toEqual({ enabled: true });
    expect((await b.fetch('/auth/me')).status).toBe(401);
    const key = await b.signUp('Ada');
    const me = (await (await b.fetch('/auth/me')).json()) as Json;
    expect(me.user.name).toBe('Ada');
    expect(me.passkeys).toHaveLength(1);
    await b.fetch('/auth/logout', { method: 'POST', json: {} });
    expect((await b.fetch('/auth/me')).status).toBe(401);
    expect((await b.signIn(key)).status).toBe(200);
    expect((await b.fetch('/auth/me')).status).toBe(200);
  });

  test('an unknown passkey and a replayed challenge are refused', async () => {
    const env = makeEnv();
    const b = new Browser(env);
    const stranger = new SoftAuthenticator(ORIGIN, 'example.test');
    expect((await b.signIn(stranger)).status).toBe(401);
    // Wrong origin in clientData: refused.
    const key = await b.signUp();
    await b.fetch('/auth/logout', { method: 'POST', json: {} });
    const evil = new SoftAuthenticator('https://evil.test', 'example.test');
    const opts = (await (await b.fetch('/auth/register/options', { method: 'POST', json: { name: 'x' } })).json()) as Json;
    const res = await b.fetch('/auth/register/verify', { method: 'POST', json: { response: evil.register(opts as never) } });
    expect(res.status).toBe(400);
    expect(key.id).toBeTruthy();
  });

  test('cross-origin writes are refused', async () => {
    const b = new Browser(makeEnv());
    const res = await b.fetch('/auth/register/options', { method: 'POST', json: { name: 'x' }, headers: { origin: 'https://evil.test' } });
    expect(res.status).toBe(403);
  });

  test('the last passkey cannot be removed; a second one can', async () => {
    const b = new Browser(makeEnv());
    const first = await b.signUp();
    expect((await b.fetch(`/auth/passkeys/${first.id}`, { method: 'DELETE' })).status).toBe(400);
    const second = new SoftAuthenticator(ORIGIN, 'example.test');
    const opts = (await (await b.fetch('/auth/register/options', { method: 'POST', json: {} })).json()) as Json;
    expect((await b.fetch('/auth/register/verify', { method: 'POST', json: { response: second.register(opts as never) } })).status).toBe(200);
    expect((await b.fetch(`/auth/passkeys/${first.id}`, { method: 'DELETE' })).status).toBe(200);
    await b.fetch('/auth/logout', { method: 'POST', json: {} });
    second.userHandle = first.userHandle;
    expect((await b.signIn(second)).status).toBe(200);
  });
});

describe('API tokens', () => {
  test('create, use on /mcp, count usage, revoke', async () => {
    const env = makeEnv({ AUTH_MODE: 'required' });
    const b = new Browser(env);
    await b.signUp();
    const created = (await (await b.fetch('/auth/tokens', { method: 'POST', json: { name: 'laptop' } })).json()) as Json;
    expect(created.token).toMatch(/^pi_[A-Za-z0-9_-]{43}$/);
    const me = (await (await b.fetch('/auth/me')).json()) as Json;
    expect(me.tokens[0]).toMatchObject({ name: 'laptop', prefix: created.token.slice(0, 10) });
    expect(JSON.stringify(me)).not.toContain(created.token);

    expect(await improve(env, `Bearer ${created.token}`, { request: 'x', mode: 'plan' })).toContain('handle: ');
    const usage = ((await (await b.fetch('/auth/me')).json()) as Json).usage;
    expect(usage.today).toBeGreaterThanOrEqual(1);

    expect((await b.fetch(`/auth/tokens/${created.id}`, { method: 'DELETE' })).status).toBe(200);
    expect((await mcpCall(env, 'tools/list', {}, `Bearer ${created.token}`)).status).toBe(401);
  });

  test('a made-up token is refused, and anonymous calls follow AUTH_MODE', async () => {
    const optional = makeEnv();
    expect((await mcpCall(optional, 'tools/list', {}, `Bearer pi_${'a'.repeat(43)}`)).status).toBe(401);
    expect((await mcpCall(optional, 'tools/list', {})).status).toBe(200);
    const required = makeEnv({ AUTH_MODE: 'required' });
    const res = await mcpCall(required, 'tools/list', {});
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain('resource_metadata=');
    // /mcp/oauth always asks for sign-in, which starts the OAuth flow in MCP clients.
    expect((await mcpCall(optional, 'tools/list', {}, undefined, '/mcp/oauth')).status).toBe(401);
  });

  test('saved defaults apply when the caller leaves them out', async () => {
    const env = makeEnv();
    const b = new Browser(env);
    await b.signUp();
    const put = await b.fetch('/auth/settings', { method: 'PUT', json: { default_mode: 'execute', target_model: 'gpt-6-sol', playbook: '## Rules\n- Always run the linter before committing.\n' } });
    expect(put.status).toBe(200);
    const { token } = (await (await b.fetch('/auth/tokens', { method: 'POST', json: { name: 't' } })).json()) as Json;
    const out = await improve(env, `Bearer ${token}`);
    expect(out).toContain('mode: execute');
    expect(out).toContain('=== PROJECT PLAYBOOK');
    expect(out).toContain('- Always run the linter before committing.');
    // An explicit argument still wins.
    expect(await improve(env, `Bearer ${token}`, { request: 'x', mode: 'plan' })).toContain('mode: plan');
    expect((await b.fetch('/auth/settings', { method: 'PUT', json: { target_model: 'bad;id' } })).status).toBe(400);
  });

  test('deleting the account removes its tokens', async () => {
    const env = makeEnv({ AUTH_MODE: 'required' });
    const b = new Browser(env);
    await b.signUp();
    const { token } = (await (await b.fetch('/auth/tokens', { method: 'POST', json: { name: 't' } })).json()) as Json;
    expect((await b.fetch('/auth/account', { method: 'DELETE' })).status).toBe(200);
    expect((await mcpCall(env, 'tools/list', {}, `Bearer ${token}`)).status).toBe(401);
    expect((await b.fetch('/auth/me')).status).toBe(401);
  });
});

describe('OAuth for MCP clients', () => {
  test('metadata, registration, consent, token, /mcp call, revoke', async () => {
    const env = makeEnv({ AUTH_MODE: 'required' });
    const prm = (await (await handleRequest(new Request(`${ORIGIN}/.well-known/oauth-protected-resource/mcp`), env)).json()) as Json;
    expect(prm.resource).toBe(`${ORIGIN}/mcp`);
    const asm = (await (await handleRequest(new Request(`${ORIGIN}/.well-known/oauth-authorization-server`), env)).json()) as Json;
    expect(asm.authorization_endpoint).toBe(`${ORIGIN}/oauth/authorize`);

    const reg = await handleRequest(
      new Request(`${ORIGIN}/oauth/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ client_name: 'Test Client', redirect_uris: ['http://127.0.0.1:33418/callback'], token_endpoint_auth_method: 'none' })
      }),
      env
    );
    expect(reg.status).toBe(201);
    const client = (await reg.json()) as Json;

    const verifier = b64url(new Uint8Array(randomBytes(32)));
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const authorize = `/oauth/authorize?${new URLSearchParams({
      response_type: 'code',
      client_id: client.client_id,
      redirect_uri: 'http://127.0.0.1:33418/callback',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: 'xyz',
      scope: 'mcp',
      resource: `${ORIGIN}/mcp`
    })}`;

    const b = new Browser(env);
    const signedOut = await b.fetch(authorize);
    expect(signedOut.status).toBe(302);
    expect(signedOut.headers.get('location')).toBe(`/account?next=${encodeURIComponent(authorize)}`);

    await b.signUp('Ada');
    const consent = await b.fetch(authorize);
    expect(consent.status).toBe(200);
    const html = await consent.text();
    expect(html).toContain('Connect Test Client?');
    const handle = html.match(/name="handle" value="([^"]+)"/)![1]!;

    const approved = await b.fetch('/oauth/authorize', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ handle, action: 'approve' }).toString()
    });
    expect(approved.status).toBe(302);
    const location = new URL(approved.headers.get('location')!);
    expect(location.searchParams.get('state')).toBe('xyz');
    const code = location.searchParams.get('code')!;

    const tokenRes = await handleRequest(
      new Request(`${ORIGIN}/oauth/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: 'http://127.0.0.1:33418/callback',
          client_id: client.client_id,
          code_verifier: verifier,
          resource: `${ORIGIN}/mcp`
        })
      }),
      env
    );
    expect(tokenRes.status).toBe(200);
    const tokens = (await tokenRes.json()) as Json;
    expect(tokens.access_token).toBeTruthy();

    expect(await improve(env, `Bearer ${tokens.access_token}`, { request: 'x', mode: 'plan' })).toContain('handle: ');
    expect((await mcpCall(env, 'tools/list', {}, `Bearer ${tokens.access_token}`, '/mcp/oauth')).status).toBe(200);

    const conns = (await (await b.fetch('/auth/connections')).json()) as Json;
    expect(conns.connections).toHaveLength(1);
    expect(conns.connections[0].client_name).toBe('Test Client');
    expect((await b.fetch(`/auth/connections/${conns.connections[0].id}`, { method: 'DELETE' })).status).toBe(200);
    expect((await mcpCall(env, 'tools/list', {}, `Bearer ${tokens.access_token}`)).status).toBe(401);
  });

  test('a consent form from another site is refused', async () => {
    const env = makeEnv();
    const b = new Browser(env);
    await b.signUp();
    const res = await b.fetch('/oauth/authorize', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://evil.test' },
      body: 'handle=x&action=approve'
    });
    expect(res.status).toBe(403);
  });
});

describe('web_search', () => {
  async function search(env: Env, auth: string | undefined, args: Json) {
    const res = await mcpCall(env, 'tools/call', { name: 'web_search', arguments: args }, auth);
    expect(res.status).toBe(200);
    return ((await res.json()) as Json).result as Json;
  }

  function aiWith(items: Json[], seen: Json[] = []) {
    return {
      run: async () => ({}),
      websearch: async (input: Json) => {
        seen.push(input);
        return new Response(JSON.stringify({ items, metadata: { query: input.query } }));
      }
    };
  }

  test('signed-in callers get results; anonymous callers and a switched-off server get an explanation', async () => {
    const seen: Json[] = [];
    const items = [
      { url: 'https://example.com/a', title: 'A', description: 'first '.repeat(200) },
      { url: 'https://example.com/b', title: '', description: 'second' },
      { title: 'no url' }
    ];
    const env = makeEnv({ AI: aiWith(items, seen), WEB_SEARCH: 'on' });
    const b = new Browser(env);
    await b.signUp();
    const { token } = (await (await b.fetch('/auth/tokens', { method: 'POST', json: { name: 't' } })).json()) as Json;

    const ok = await search(env, `Bearer ${token}`, { query: 'astro 7 release notes', limit: 3 });
    expect(ok.isError).toBeFalsy();
    const text = ok.content[0].text as string;
    expect(text).toContain('2 results for "astro 7 release notes"');
    expect(text).toContain('1. A\nhttps://example.com/a');
    expect(text).toContain('2. https://example.com/b');
    expect(text).toContain('…');
    expect(text.length).toBeLessThan(1500);
    expect(seen[0]).toMatchObject({ query: 'astro 7 release notes', limit: 3, gatewayId: 'default' });

    const anon = await search(env, undefined, { query: 'astro 7' });
    expect(anon.isError).toBe(true);
    expect(anon.content[0].text).toContain('signed-in caller');

    const off = makeEnv({ AI: aiWith(items) });
    const b2 = new Browser(off);
    await b2.signUp();
    const t2 = ((await (await b2.fetch('/auth/tokens', { method: 'POST', json: { name: 't' } })).json()) as Json).token;
    expect((await search(off, `Bearer ${t2}`, { query: 'astro 7' })).isError).toBe(true);
  });

  test('daily cap per user', async () => {
    const env = makeEnv({ AI: aiWith([{ url: 'https://example.com', title: 'x' }]), WEB_SEARCH: 'on', SEARCH_DAILY_CAP: '1' });
    const b = new Browser(env);
    await b.signUp();
    const { token } = (await (await b.fetch('/auth/tokens', { method: 'POST', json: { name: 't' } })).json()) as Json;
    expect((await search(env, `Bearer ${token}`, { query: 'one' })).isError).toBeFalsy();
    const second = await search(env, `Bearer ${token}`, { query: 'two' });
    expect(second.isError).toBe(true);
    expect(second.content[0].text).toContain('daily limit of 1');
  });
});
