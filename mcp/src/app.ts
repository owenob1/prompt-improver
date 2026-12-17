import { createMcpHandler } from '@modelcontextprotocol/server';
import { PACK } from './generated/pack.js';
import { setStateKey } from './handle.js';
import { createServer, SERVER_NAME, SERVER_VERSION } from './server.js';

export interface Env {
  /** When set, /mcp requires `Authorization: Bearer <AUTH_TOKEN>` (same as the previous worker). */
  AUTH_TOKEN?: string;
  /** HMAC key (at least 32 bytes) that signs improve → validate handles. Unset: handles are unsigned. */
  STATE_KEY?: string;
  /** The static info page (site/dist), served through Workers static assets. Absent in unit tests. */
  ASSETS?: { fetch(request: Request): Promise<Response> };
}

export const PUBLIC_URL = 'https://prompt-improver.oweninnes.com/mcp';

// One handler per isolate; it builds a fresh McpServer for every request.
const mcp = createMcpHandler(() => createServer(), {
  onerror: (error) => console.error('mcp:', error.message)
});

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

async function route(request: Request, env: Env, url: URL): Promise<Response> {
  if (url.pathname === '/health') {
    return Response.json({
      ok: true,
      name: `${SERVER_NAME}-mcp`,
      version: SERVER_VERSION,
      skill_version: PACK.skillVersion,
      endpoint: '/mcp',
      tools: ['improve_prompt', 'validate_prompt']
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
  if (url.pathname !== '/mcp') {
    // Everything else is the static page.
    if (url.pathname !== '/robots.txt' && isCrawler(request.headers.get('user-agent'))) {
      return new Response('Forbidden', { status: 403 });
    }
    return env.ASSETS ? env.ASSETS.fetch(request) : new Response('Not found', { status: 404 });
  }
  if (env.AUTH_TOKEN) {
    const auth = request.headers.get('authorization') ?? '';
    if (!timingSafeEqual(auth, `Bearer ${env.AUTH_TOKEN}`)) {
      return new Response('Unauthorized', { status: 401, headers: { 'WWW-Authenticate': 'Bearer' } });
    }
  }
  try {
    await setStateKey(env.STATE_KEY);
  } catch (error) {
    console.error('mcp: STATE_KEY ignored:', (error as Error).message);
    await setStateKey(undefined);
  }
  return mcp.fetch(request);
}

export async function handleRequest(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  // Preflight is answered before the auth check: browsers never send credentials on it.
  if (request.method === 'OPTIONS') {
    const known = ['/', '/health', '/mcp'].includes(url.pathname);
    return new Response(null, {
      status: known ? 204 : 404,
      headers: { ...(known ? PREFLIGHT_HEADERS : CORS_HEADERS), 'X-Robots-Tag': ROBOTS_HEADER }
    });
  }
  return withCors(await route(request, env, url));
}
