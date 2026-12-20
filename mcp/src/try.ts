// POST /api/try: the homepage's "try it" box. Unlike /mcp, this calls a model: Workers AI writes
// the spec from the same generation prompt the bash skill uses, and the server validates it.
// Off unless the AI binding is present. Limited per IP per minute and per UTC day in total.
import { assembleGenerationPrompt } from './assemble.js';
import { sameOrigin } from './auth/routes.js';
import { stripOuterFence } from './server.js';
import { validatePrompt } from './validate.js';

export const TRY_MAX_REQUEST_CHARS = 2000;
export const TRY_DEFAULT_MODEL = '@cf/deepseek-ai/deepseek-v4.1-flash-1214';
export const TRY_DEFAULT_DAILY_CAP = 500;

/** The subset of the Workers AI binding this file uses. */
export interface TryAi {
  run(model: string, input: Record<string, unknown>, options?: Record<string, unknown>): Promise<unknown>;
}

export interface TryEnv {
  AI?: TryAi;
  /** Workers AI model id. Default TRY_DEFAULT_MODEL. */
  TRY_MODEL?: string;
  /** AI Gateway id for logs and spend limits. Default "default". */
  TRY_GATEWAY?: string;
  /** Total tries per UTC day across everyone. Default 500. 0 turns try off. */
  TRY_DAILY_CAP?: string;
  /** Per-IP limit (Workers Rate Limiting binding). */
  TRY_RATE_LIMIT?: RateLimit;
  /** Where the daily count is kept. Without it there is no daily cap. */
  OAUTH_KV?: KVNamespace;
}

type Json = Record<string, unknown>;

function reply(body: Json, status = 200, extra: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { 'cache-control': 'no-store', ...extra } });
}

/** The text of a Workers AI response: { response } for native models, OpenAI-style choices otherwise. */
export function modelText(out: unknown): string {
  if (typeof out === 'string') return out;
  if (!out || typeof out !== 'object') return '';
  const o = out as Json;
  if (typeof o.response === 'string') return o.response;
  const choices = o.choices as Array<{ message?: { content?: unknown } }> | undefined;
  const content = choices?.[0]?.message?.content;
  return typeof content === 'string' ? content : '';
}

/** Keeps the spec: drops a reasoning preamble before the first tag and an outer code fence. */
export function extractSpec(text: string): string {
  let t = text.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  const fence = t.match(/```(?:xml)?[ \t]*\r?\n([\s\S]*?)\r?\n?```/);
  if (fence && fence[1]?.includes('<task')) t = fence[1];
  t = stripOuterFence(t).xml;
  const start = t.search(/<[A-Za-z]/);
  return (start > 0 ? t.slice(start) : t).trim();
}

async function overDailyCap(env: TryEnv, cap: number): Promise<boolean> {
  if (!env.OAUTH_KV) return false;
  const key = `try-count:${new Date().toISOString().slice(0, 10)}`;
  const used = Number((await env.OAUTH_KV.get(key)) ?? '0') || 0;
  if (used >= cap) return true;
  await env.OAUTH_KV.put(key, String(used + 1), { expirationTtl: 2 * 86400 });
  return false;
}

export async function handleTry(request: Request, env: TryEnv, url: URL): Promise<Response> {
  if (request.method === 'GET') {
    return reply({ enabled: Boolean(env.AI) && env.TRY_DAILY_CAP !== '0', max_chars: TRY_MAX_REQUEST_CHARS });
  }
  if (request.method !== 'POST') return reply({ error: 'Use POST.' }, 405, { allow: 'GET, POST' });
  if (!env.AI || env.TRY_DAILY_CAP === '0') return reply({ error: 'Trying it here is switched off. Connect the MCP server instead.' }, 503);
  if (!sameOrigin(request, url)) return reply({ error: 'Cross-site request refused.' }, 403);
  if (!(request.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) {
    return reply({ error: 'Send JSON.' }, 415);
  }
  let body: Json;
  try {
    body = JSON.parse((await request.text()).slice(0, 16_000)) as Json;
  } catch {
    return reply({ error: 'Send JSON.' }, 400);
  }
  const raw = typeof body.request === 'string' ? body.request.trim() : '';
  if (!raw) return reply({ error: 'Type a request to improve.' }, 400);
  if (raw.length > TRY_MAX_REQUEST_CHARS) {
    return reply({ error: `Keep the request under ${TRY_MAX_REQUEST_CHARS.toLocaleString('en')} characters.` }, 400);
  }

  const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
  if (env.TRY_RATE_LIMIT) {
    try {
      const { success } = await env.TRY_RATE_LIMIT.limit({ key: `try:${ip}` });
      if (!success) return reply({ error: 'Too many tries from here. Wait a minute and try again.' }, 429, { 'retry-after': '60' });
    } catch {
      // Fail open: the daily cap still holds.
    }
  }
  const cap = Number(env.TRY_DAILY_CAP ?? TRY_DEFAULT_DAILY_CAP) || TRY_DEFAULT_DAILY_CAP;
  if (await overDailyCap(env, cap)) {
    return reply({ error: 'Today\u2019s free tries are used up. Connect the MCP server to keep going.' }, 429);
  }

  const model = env.TRY_MODEL || TRY_DEFAULT_MODEL;
  const options = { gateway: { id: env.TRY_GATEWAY || 'default' } };
  const messages: Array<{ role: string; content: string }> = [{ role: 'user', content: assembleGenerationPrompt(raw) }];
  let spec = '';
  let result: ReturnType<typeof validatePrompt> | null = null;
  // One repair round: the model gets the validator's FAIL lines back once.
  for (let round = 0; round < 2; round++) {
    let out: unknown;
    try {
      out = await env.AI.run(model, { messages, max_tokens: 6000, temperature: 0.2 }, options);
    } catch {
      return reply({ error: 'The model did not answer. Try again in a moment.' }, 502);
    }
    const text = modelText(out);
    spec = extractSpec(text);
    if (!spec) return reply({ error: 'The model returned nothing. Try again.' }, 502);
    result = validatePrompt(spec);
    if (result.passed) break;
    messages.push(
      { role: 'assistant', content: text },
      {
        role: 'user',
        content:
          'The spec failed these structural checks. Return the whole corrected XML spec only, no commentary:\n' +
          result.errors.map((e) => `- ${e}`).join('\n')
      }
    );
  }
  return reply({
    spec,
    passed: result?.passed ?? false,
    errors: result?.errors ?? [],
    warnings: result?.warnings ?? [],
    model
  });
}
