import { OAuthProvider, type OAuthHelpers, type OAuthProviderOptions, getOAuthApi } from '@cloudflare/workers-oauth-provider';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { handleAuth, handleAuthorize } from './auth/routes.js';
import { AccountStore, type UserSettings } from './auth/store.js';
import { handleTry, type TryEnv } from './try.js';
import { PACK } from './generated/pack.js';
import { setStateKey } from './handle.js';
import { createServer, SERVER_NAME, SERVER_VERSION, type SearchItem, type WebSearch } from './server.js';

export interface Env extends TryEnv {
  /** "on" offers the web_search tool to signed-in callers (needs the AI binding). */
  WEB_SEARCH?: string;
  /** Searches per user per UTC day. Default 100. */
  SEARCH_DAILY_CAP?: string;
  /** Web Search provider: ceramic (default), exa or linkup. */
  SEARCH_PROVIDER?: string;
  /** When set, /mcp requires `Authorization: Bearer <AUTH_TOKEN>` (same as the previous worker). */
  AUTH_TOKEN?: string;
  /** HMAC key (at least 32 bytes) that signs improve → validate handles. Unset: handles are unsigned. */
  STATE_KEY?: string;
  /** The static info page (site/dist), served through Workers static assets. Absent in unit tests. */
  ASSETS?: { fetch(request: Request): Promise<Response> };
  /** Accounts (users, passkeys, API tokens, defaults, usage). Accounts are on when DB, OAUTH_KV and STATE_KEY are all set. */
  DB?: D1Database;
  /** OAuth grants and tokens, owned by @cloudflare/workers-oauth-provider. */
  OAUTH_KV?: KVNamespace;
  /** optional (default): /mcp also serves anonymous callers. required: every /mcp call needs a token. */
  AUTH_MODE?: string;
  /** Per-IP limit for anonymous /mcp calls. */
  ANON_RATE_LIMIT?: RateLimit;
  /** Per-user limit for signed-in /mcp calls. */
  USER_RATE_LIMIT?: RateLimit;
}

/** Who is calling /mcp. userId is null for anonymous and static-token callers. */
export interface Identity {
  userId: string | null;
  via: 'anonymous' | 'static' | 'api_key' | 'oauth';
  tokenId?: string;
}

export const PUBLIC_URL = 'https://prompt-improver.oweninnes.com/mcp';

// One handler per isolate; it builds a fresh McpServer for every request, with the caller's
// saved defaults passed through authInfo.extra (the SDK never fills authInfo from headers).
const mcp = createMcpHandler(
  (ctx) =>
    createServer({
      defaults: (ctx.authInfo?.extra?.defaults as UserSettings | undefined) ?? null,
      search: (ctx.authInfo?.extra?.search as WebSearch | undefined) ?? null
    }),
  {
    onerror: (error) => console.error('mcp:', error.message)
  }
);

/** Server-side web search for one signed-in caller (AI Gateway Web Search), with a daily cap per user. */
function searchFor(env: Env, userId: string): WebSearch | null {
  const ai = env.AI as (TryEnv['AI'] & { websearch?: (input: Record<string, unknown>) => Promise<Response | unknown> }) | undefined;
  if (!ai?.websearch || env.WEB_SEARCH !== 'on') return null;
  const cap = Number(env.SEARCH_DAILY_CAP ?? 100) || 100;
  return async (query, limit) => {
    if (env.OAUTH_KV) {
      const key = `search-count:${userId}:${new Date().toISOString().slice(0, 10)}`;
      const used = Number((await env.OAUTH_KV.get(key)) ?? '0') || 0;
      if (used >= cap) return `the daily limit of ${cap} searches is used up; search with your own tools`;
      await env.OAUTH_KV.put(key, String(used + 1), { expirationTtl: 2 * 86400 });
    }
    try {
      const res = await ai.websearch!({ gatewayId: env.TRY_GATEWAY || 'default', query, limit, provider: env.SEARCH_PROVIDER || undefined });
      const body = (res instanceof Response ? await res.json() : res) as { items?: SearchItem[] };
      return (body.items ?? []).filter((i) => typeof i?.url === 'string').slice(0, limit);
    } catch (error) {
      console.error('mcp: web search failed:', (error as Error).message);
      return 'the search failed; try again, or continue without search';
    }
  };
}

/** The OAuth-required alias: clients that only sign in after a 401 connect here. */
export const OAUTH_MCP_PATH = '/mcp/oauth';
const MCP_PATHS = new Set(['/mcp', OAUTH_MCP_PATH]);

// Browser-based MCP clients need CORS. The server holds no user data, so any origin may call it;
// AUTH_TOKEN, when set, still gates every non-preflight request.
const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Expose-Headers': 'mcp-session-id, mcp-protocol-version'
};

const PREFLIGHT_HEADERS: Record<string, string> = {
  ...CORS_HEADERS,
  'Access-Control-Allow-Methods': 'POST, GET, DELETE, OPTIONS',
  'Access-Control-Allow-Headers':
    'content-type, accept, authorization, mcp-protocol-version, mcp-session-id, mcp-method, mcp-name, last-event-id',
  'Access-Control-Max-Age': '86400'
};

// The page is public but not for search engines or archives; the header goes on every response,
// including /mcp, so nothing on this host is indexed.
export const ROBOTS_HEADER = 'noindex, nofollow, noarchive, nosnippet';

// Self-identified crawlers get 403 on page paths. Never applied to /mcp, /health, /robots.txt or
// preflight: some MCP clients fetch through agents whose user agents look like bots.
const CRAWLER =
  /googlebot|bingbot|duckduckbot|yandex(bot)?|baiduspider|applebot|gptbot|oai-searchbot|ccbot|claudebot|anthropic-ai|perplexitybot|bytespider|amazonbot|facebookexternalhit|meta-externalagent|ahrefsbot|semrushbot/i;

export function isCrawler(userAgent: string | null): boolean {
  return !!userAgent && CRAWLER.test(userAgent);
}

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(CORS_HEADERS)) headers.set(k, v);
  headers.set('X-Robots-Tag', ROBOTS_HEADER);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function timingSafeEqual(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

function dummyCtx(): ExecutionContext {
  return { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
}

export function accountsEnabled(env: Env): env is Env & { DB: D1Database; OAUTH_KV: KVNamespace; STATE_KEY: string } {
  return !!(env.DB && env.OAUTH_KV && env.STATE_KEY);
}

function authRequired(env: Env): boolean {
  return (env.AUTH_MODE ?? '').trim().toLowerCase() === 'required';
}

function tooMany(): Response {
  return Response.json(
    { error: 'Rate limit reached. Wait a minute, or sign in at /account and use an API token for a higher limit.' },
    { status: 429, headers: { 'Retry-After': '60' } }
  );
}

/** Serves one MCP request for a known caller: rate limit, usage, saved defaults. */
async function serveMcp(request: Request, env: Env, ctx: ExecutionContext, who: Identity): Promise<Response> {
  const limiter = who.userId ? env.USER_RATE_LIMIT : env.ANON_RATE_LIMIT;
  if (limiter && request.method === 'POST') {
    const key = who.userId ? `user:${who.userId}` : `ip:${request.headers.get('cf-connecting-ip') ?? 'unknown'}`;
    try {
      if (!(await limiter.limit({ key })).success) return tooMany();
    } catch (error) {
      console.error('mcp: rate limiter failed open:', (error as Error).message);
    }
  }
  try {
    await setStateKey(env.STATE_KEY);
  } catch (error) {
    console.error('mcp: STATE_KEY ignored:', (error as Error).message);
    await setStateKey(undefined);
  }
  let defaults: UserSettings | null = null;
  if (who.userId && env.DB) {
    const store = new AccountStore(env.DB);
    defaults = await store.getSettings(who.userId).catch(() => null);
    if (request.method === 'POST') {
      ctx.waitUntil(store.recordUse(who.userId, who.tokenId).catch((e: Error) => console.error('mcp: usage not recorded:', e.message)));
    }
  }
  if (who.via === 'anonymous' || who.via === 'static') return mcp.fetch(request);
  return mcp.fetch(request, {
    authInfo: {
      token: 'redacted',
      clientId: who.via,
      scopes: ['mcp'],
      extra: { userId: who.userId, via: who.via, defaults, search: who.userId ? searchFor(env, who.userId) : null }
    }
  });
}

async function route(request: Request, env: Env, url: URL, oauth?: OAuthHelpers): Promise<Response> {
  if (url.pathname === '/health') {
    return Response.json({
      ok: true,
      name: `${SERVER_NAME}-mcp`,
      version: SERVER_VERSION,
      skill_version: PACK.skillVersion,
      endpoint: '/mcp',
      tools: ['improve_prompt', 'validate_prompt', 'web_search'],
      accounts: accountsEnabled(env)
    });
  }
  // The deprecated HTTP+SSE transport lived at /sse and /messages; say where to go instead of a bare 404.
  if (url.pathname === '/sse' || url.pathname === '/messages') {
    return Response.json(
      {
        error: 'The HTTP+SSE transport is not supported. Connect with the Streamable HTTP transport instead.',
        endpoint: PUBLIC_URL,
        transport: 'streamable-http'
      },
      { status: 410 }
    );
  }
  if (url.pathname.startsWith('/auth/')) {
    if (!accountsEnabled(env) || !oauth) {
      return url.pathname === '/auth/status'
        ? Response.json({ enabled: false }, { headers: { 'cache-control': 'no-store' } })
        : Response.json({ error: 'Accounts are not enabled on this server.' }, { status: 404 });
    }
    const response = await handleAuth(request, url, { secret: env.STATE_KEY, store: new AccountStore(env.DB), oauth });
    if (response) return response;
  }
  if (url.pathname === '/oauth/authorize' && accountsEnabled(env) && oauth) {
    return handleAuthorize(request, url, { secret: env.STATE_KEY, store: new AccountStore(env.DB), oauth });
  }
  if (url.pathname === '/api/try') return handleTry(request, env, url);
  // Everything else is the static page.
  if (url.pathname !== '/robots.txt' && isCrawler(request.headers.get('user-agent'))) {
    return new Response('Forbidden', { status: 403 });
  }
  return env.ASSETS ? env.ASSETS.fetch(request) : new Response('Not found', { status: 404 });
}

function unauthorized(): Response {
  return new Response('Unauthorized', { status: 401, headers: { 'WWW-Authenticate': 'Bearer' } });
}

/** Without accounts: the server as before, optionally gated by the one static AUTH_TOKEN. */
async function handleWithoutAccounts(request: Request, env: Env, url: URL, ctx: ExecutionContext): Promise<Response> {
  if (!MCP_PATHS.has(url.pathname)) return route(request, env, url);
  if (env.AUTH_TOKEN) {
    if (!timingSafeEqual(request.headers.get('authorization') ?? '', `Bearer ${env.AUTH_TOKEN}`)) return unauthorized();
    return serveMcp(request, env, ctx, { userId: null, via: 'static' });
  }
  return serveMcp(request, env, ctx, { userId: null, via: 'anonymous' });
}

function providerOptions(env: Env & { DB: D1Database }, origin: string): OAuthProviderOptions<Env> {
  const resource = `${origin}/mcp`;
  return {
    apiRoute: ['/mcp'],
    apiHandler: {
      fetch(request: Request, env: Env, ctx: ExecutionContext) {
        const props = (ctx as ExecutionContext & { props?: { userId?: string; via?: string; tokenId?: string } }).props ?? {};
        if (typeof props.userId !== 'string') return Promise.resolve(unauthorized());
        return serveMcp(request, env, ctx, {
          userId: props.userId,
          via: props.via === 'api_key' ? 'api_key' : 'oauth',
          tokenId: props.tokenId
        });
      }
    },
    defaultHandler: {
      fetch(request: Request, env: Env) {
        return route(request, env, new URL(request.url), oauthHelpers(env, new URL(request.url).origin));
      }
    },
    authorizeEndpoint: '/oauth/authorize',
    tokenEndpoint: '/oauth/token',
    clientRegistrationEndpoint: '/oauth/register',
    scopesSupported: ['mcp'],
    accessTokenTTL: 3600,
    clientIdMetadataDocumentEnabled: true,
    resourceMetadata: {
      resource,
      authorization_servers: [origin],
      bearer_methods_supported: ['header'],
      resource_name: 'prompt-improver'
    },
    // API tokens from /account: pi_<43 chars>, looked up by hash. OAuth tokens never reach this.
    async resolveExternalToken({ token }) {
      const owner = await new AccountStore(env.DB).resolveToken(token);
      if (!owner) return null;
      return { props: { userId: owner.userId, via: 'api_key', tokenId: owner.tokenId }, audience: resource };
    }
  };
}

function oauthHelpers(env: Env, origin: string): OAuthHelpers | undefined {
  if (!accountsEnabled(env)) return undefined;
  return getOAuthApi(providerOptions(env, origin), env);
}

async function handleWithAccounts(request: Request, env: Env & { DB: D1Database; OAUTH_KV: KVNamespace; STATE_KEY: string }, url: URL, ctx: ExecutionContext): Promise<Response> {
  if (MCP_PATHS.has(url.pathname)) {
    const auth = request.headers.get('authorization');
    // The legacy static token still works, as an anonymous caller with no account.
    if (env.AUTH_TOKEN && auth && timingSafeEqual(auth, `Bearer ${env.AUTH_TOKEN}`)) {
      return serveMcp(request, env, ctx, { userId: null, via: 'static' });
    }
    if (!auth && url.pathname === '/mcp' && !authRequired(env) && !env.AUTH_TOKEN) {
      return serveMcp(request, env, ctx, { userId: null, via: 'anonymous' });
    }
    if (url.pathname === OAUTH_MCP_PATH) {
      // The provider guards apiRoute /mcp; serve the alias through it with the canonical path.
      const canonical = new URL(request.url);
      canonical.pathname = '/mcp';
      request = new Request(canonical, request);
    }
  }
  return new OAuthProvider<Env>(providerOptions(env, url.origin)).fetch(request, env, ctx);
}

export async function handleRequest(request: Request, env: Env, ctx: ExecutionContext = dummyCtx()): Promise<Response> {
  const url = new URL(request.url);
  const accounts = accountsEnabled(env);
  // Preflight is answered before the auth check: browsers never send credentials on it.
  // With accounts on, the provider answers preflight for its own OAuth endpoints.
  const providerPath = url.pathname.startsWith('/oauth/') || url.pathname.startsWith('/.well-known/');
  if (request.method === 'OPTIONS' && !(accounts && providerPath)) {
    const known = ['/', '/health', '/mcp', OAUTH_MCP_PATH].includes(url.pathname);
    return new Response(null, {
      status: known ? 204 : 404,
      headers: { ...(known ? PREFLIGHT_HEADERS : CORS_HEADERS), 'X-Robots-Tag': ROBOTS_HEADER }
    });
  }
  const response = accounts ? await handleWithAccounts(request, env, url, ctx) : await handleWithoutAccounts(request, env, url, ctx);
  // Provider endpoints set their own CORS policy; everything gets the robots header.
  if (accounts && providerPath) {
    const headers = new Headers(response.headers);
    headers.set('X-Robots-Tag', ROBOTS_HEADER);
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  }
  return withCors(response);
}
