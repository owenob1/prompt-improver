// End-to-end over the Worker's fetch entry, speaking 2026-07-28 JSON-RPC.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
import { handleRequest, type Env } from '../src/app.js';
import { decodeHandle, encodeHandle } from '../src/handle.js';

const SKILL = resolve(__dirname, '../../skills/prompt-improver');
const VALID = readFileSync(join(SKILL, 'examples/fixtures/valid-prompt.xml'), 'utf8');
const INVALID = readFileSync(join(SKILL, 'examples/fixtures/invalid-prompt.xml'), 'utf8');

type Json = Record<string, any>;

function meta(elicitation: boolean): Json {
  return {
    'io.modelcontextprotocol/protocolVersion': '2026-07-28',
    'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1.0.0' },
    'io.modelcontextprotocol/clientCapabilities': elicitation ? { elicitation: { form: {} } } : {}
  };
}

async function rpc(method: string, params: Json = {}, opts: { elicitation?: boolean; env?: Env; auth?: string } = {}): Promise<Json> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    'mcp-method': method,
    'mcp-protocol-version': '2026-07-28'
  };
  const name = params.name ?? params.uri;
  if (typeof name === 'string') headers['mcp-name'] = name;
  if (opts.auth) headers.authorization = opts.auth;
  const res = await handleRequest(
    new Request('https://example.test/mcp', {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: meta(opts.elicitation ?? false) } })
    }),
    opts.env ?? {}
  );
  expect(res.status).toBe(200);
  return (await res.json()) as Json;
}

const call = (name: string, args: Json, opts: { elicitation?: boolean } = {}) => rpc('tools/call', { name, arguments: args }, opts);

/** improve_prompt answers in text only: a header block (handle, mode, next_step), then the instructions. */
function imp(result: Json): { handle: string; mode: string; next_step: string; instructions: string } {
  const header = Object.fromEntries(
    (result.content[0].text as string).split('\n').map((line) => [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 2)])
  );
  return { handle: header.handle ?? '', mode: header.mode ?? '', next_step: header.next_step ?? '', instructions: result.content[1].text };
}

describe('discovery', () => {
  test('server/discover advertises tools, prompts, resources and the skills extension', async () => {
    const { result } = await rpc('server/discover');
    expect(result.supportedVersions).toContain('2026-07-28');
    expect(result.capabilities.extensions).toEqual({ 'io.modelcontextprotocol/skills': {} });
    expect(result.capabilities.resources).toBeDefined();
    expect(result.instructions).toContain('validate_prompt');
    expect(result.resultType).toBe('complete');
  });

  test('tools/list is ordered, typed and cacheable', async () => {
    const { result } = await rpc('tools/list');
    expect(result.tools.map((t: Json) => t.name)).toEqual(['improve_prompt', 'validate_prompt', 'web_search']);
    for (const t of result.tools) {
      if (t.name === 'validate_prompt') expect(t.outputSchema).toBeDefined();
      expect(t.annotations.readOnlyHint).toBe(true);
      expect(t.icons.length).toBe(1);
    }
    expect(result.ttlMs).toBeGreaterThan(0);
    expect(result.cacheScope).toBe('public');
  });

  test('prompts/get improve names both tools', async () => {
    const { result } = await rpc('prompts/get', { name: 'improve', arguments: { request: 'add a flag', mode: 'execute' } });
    const text = result.messages[0].content.text as string;
    expect(text).toContain('execute mode');
    expect(text).toContain('improve_prompt');
    expect(text).toContain('validate_prompt');
  });
});

describe('improve → validate loop', () => {
  test('without mode, an elicitation-capable client is asked, and the retry completes', async () => {
    const first = await call('improve_prompt', { request: 'add a --json flag' }, { elicitation: true });
    expect(first.result.resultType).toBe('input_required');
    expect(first.result.inputRequests.mode.method).toBe('elicitation/create');

    const retry = await rpc(
      'tools/call',
      {
        name: 'improve_prompt',
        arguments: { request: 'add a --json flag' },
        inputResponses: { mode: { action: 'accept', content: { mode: 'execute' } } }
      },
      { elicitation: true }
    );
    expect(retry.result.resultType).toBe('complete');
    expect(imp(retry.result).mode).toBe('execute');
  });

  test('a declined elicitation falls back to plan', async () => {
    const retry = await rpc(
      'tools/call',
      { name: 'improve_prompt', arguments: { request: 'add a flag' }, inputResponses: { mode: { action: 'decline' } } },
      { elicitation: true }
    );
    expect(imp(retry.result).mode).toBe('plan');
  });

  test('without elicitation support, mode defaults to plan and the instructions are returned', async () => {
    const { result } = await call('improve_prompt', { request: 'add a --json flag to export' });
    expect(result.resultType).toBe('complete');
    const s = imp(result);
    expect(result.structuredContent).toBeUndefined();
    expect(s.mode).toBe('plan');
    expect(s.next_step).toContain('validate_prompt');
    expect(s.instructions).toContain('<raw-request-to-improve>\nadd a --json flag to export\n</raw-request-to-improve>');
    expect(result.content.filter((c: Json) => c.type === 'resource_link').length).toBe(5);
    const handle = await decodeHandle(s.handle);
    expect(handle).toMatchObject({ mode: 'plan', attempt: 0 });
  });

  test('fail → fix → pass, with next_step per mode', async () => {
    const improved = await call('improve_prompt', { request: 'fix settings', mode: 'execute' });
    let handle = imp(improved.result).handle;

    const bad = await call('validate_prompt', { handle, xml: INVALID });
    expect(bad.result.structuredContent.passed).toBe(false);
    expect(bad.result.structuredContent.errors.length).toBeGreaterThan(0);
    expect(bad.result.structuredContent.next_step).toContain('Fix exactly the errors');
    expect(bad.result.structuredContent.attempt).toBe(1);
    handle = bad.result.structuredContent.handle;

    const good = await call('validate_prompt', { handle, xml: VALID });
    expect(good.result.structuredContent.passed).toBe(true);
    expect(good.result.structuredContent.attempt).toBe(2);
    expect(good.result.structuredContent.next_step).toContain('Carry it out now');

    const plan = await call('improve_prompt', { request: 'fix settings', mode: 'plan' });
    const planned = await call('validate_prompt', { handle: imp(plan.result).handle, xml: VALID });
    expect(planned.result.structuredContent.next_step).toContain('stop');
  });

  test('stops after three failed validations', async () => {
    const handle = await encodeHandle({ v: 1, mode: "execute", req: "0123456789abcdef", attempt: 2 });
    const { result } = await call('validate_prompt', { handle, xml: INVALID });
    expect(result.structuredContent.attempt).toBe(3);
    expect(result.structuredContent.next_step).toMatch(/^Stop\./);
    expect(result.structuredContent.next_step).toContain('do not carry it out');
  });

  test('validate_prompt works without a handle', async () => {
    const { result } = await call('validate_prompt', { xml: VALID });
    expect(result.structuredContent).toMatchObject({ passed: true, mode: null, handle: null });
  });

  test('a garbage handle is a tool error, not a crash', async () => {
    const { result } = await call('validate_prompt', { handle: 'not!a!handle', xml: VALID });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('not a prompt-improver handle');
    const forged = await call('validate_prompt', { handle: Buffer.from('{"v":1,"mode":"yolo"}').toString('base64url'), xml: VALID });
    expect(forged.result.isError).toBe(true);
  });

  test('an empty request is rejected', async () => {
    const res = await call('improve_prompt', { request: '   ' });
    expect(res.error ?? res.result?.isError).toBeTruthy();
  });
});

describe('skills extension', () => {
  test('skills/list manifest digests match the bytes resources/read serves', async () => {
    const { result } = await rpc('skills/list');
    expect(result.resultType).toBe('complete');
    expect(result.cacheScope).toBe('public');
    const [skill] = result.skills;
    expect(skill.uri).toBe('skill://prompt-improver/SKILL.md');
    expect(skill.frontmatter.name).toBe('prompt-improver');
    for (const file of skill.resources) {
      const read = await rpc('resources/read', { uri: file.uri });
      const text = read.result.contents[0].text as string;
      const bytes = Buffer.from(text, 'utf8');
      expect(bytes.length).toBe(file.size);
      expect(`sha256:${createHash('sha256').update(bytes).digest('hex')}`).toBe(file.digest);
    }
  });

  test('SKILL.md frontmatter matches the listed frontmatter', async () => {
    const read = await rpc('resources/read', { uri: 'skill://prompt-improver/SKILL.md' });
    const text = read.result.contents[0].text as string;
    expect(text.startsWith('---\nname: prompt-improver\n')).toBe(true);
  });

  test('skills/get returns the entry, and an unknown URI is -32602', async () => {
    const ok = await rpc('skills/get', { uri: 'skill://prompt-improver/SKILL.md' });
    expect(ok.result.skill.uri).toBe('skill://prompt-improver/SKILL.md');
    const missing = await rpc('skills/get', { uri: 'skill://other/SKILL.md' });
    expect(missing.error.code).toBe(-32602);
    const file = await rpc('resources/read', { uri: 'skill://prompt-improver/missing.md' });
    expect(file.error.code).toBe(-32602);
  });
});

describe('http surface', () => {
  test('health', async () => {
    const res = await handleRequest(new Request('https://example.test/health'), {});
    const body = (await res.json()) as Json;
    expect(body).toMatchObject({ ok: true, endpoint: '/mcp' });
    expect((await handleRequest(new Request('https://example.test/nope'), {})).status).toBe(404);
  });

  test('AUTH_TOKEN gates /mcp when set', async () => {
    const env = { AUTH_TOKEN: 's3cret' };
    const denied = await handleRequest(new Request('https://example.test/mcp', { method: 'POST', body: '{}' }), env);
    expect(denied.status).toBe(401);
    const wrong = await handleRequest(
      new Request('https://example.test/mcp', { method: 'POST', body: '{}', headers: { authorization: 'Bearer nope' } }),
      env
    );
    expect(wrong.status).toBe(401);
    const ok = await rpc('tools/list', {}, { env, auth: 'Bearer s3cret' });
    expect(ok.result.tools.length).toBe(3);
  });

  test('a 2025-era client is served statelessly', async () => {
    const res = await handleRequest(
      new Request('https://example.test/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'old', version: '1' } }
        })
      }),
      {}
    );
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain('"protocolVersion":"2025-11-25"');
    expect(text).toContain('prompt-improver');
  });
});

// --- Client and input coverage: every client shape and input the hosted server is expected to meet.

async function legacy(method: string, params: Json, version: string, id = 1): Promise<Json> {
  const res = await handleRequest(
    new Request('https://example.test/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': version },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params })
    }),
    {}
  );
  expect(res.status).toBe(200);
  const text = await res.text();
  if ((res.headers.get('content-type') ?? '').includes('text/event-stream')) {
    const data = text.split('\n').filter((l) => l.startsWith('data: ')).pop() ?? '';
    return JSON.parse(data.slice(6)) as Json;
  }
  return JSON.parse(text) as Json;
}

describe('CORS', () => {
  test('preflight on /mcp is 204 with the allowed methods and headers', async () => {
    const res = await handleRequest(
      new Request('https://example.test/mcp', {
        method: 'OPTIONS',
        headers: { origin: 'https://chatgpt.com', 'access-control-request-method': 'POST' }
      }),
      {}
    );
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(res.headers.get('access-control-allow-methods')).toContain('POST');
    const allowed = res.headers.get('access-control-allow-headers') ?? '';
    for (const h of ['content-type', 'authorization', 'mcp-protocol-version', 'mcp-session-id', 'mcp-method', 'mcp-name', 'last-event-id']) {
      expect(allowed).toContain(h);
    }
    expect(res.headers.get('access-control-max-age')).toBe('86400');
  });

  test('preflight is not blocked by AUTH_TOKEN', async () => {
    const res = await handleRequest(new Request('https://example.test/mcp', { method: 'OPTIONS' }), { AUTH_TOKEN: 's3cret' });
    expect(res.status).toBe(204);
  });

  test('MCP, health and 401 responses carry Access-Control-Allow-Origin', async () => {
    const health = await handleRequest(new Request('https://example.test/health'), {});
    expect(health.headers.get('access-control-allow-origin')).toBe('*');
    const denied = await handleRequest(new Request('https://example.test/mcp', { method: 'POST', body: '{}' }), { AUTH_TOKEN: 'x' });
    expect(denied.headers.get('access-control-allow-origin')).toBe('*');
    const res = await handleRequest(
      new Request('https://example.test/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
      }),
      {}
    );
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(res.headers.get('access-control-expose-headers')).toContain('mcp-session-id');
  });
});

describe('input normalisation', () => {
  test.each([
    ['Execute', 'execute'],
    [' PLAN ', 'plan'],
    ['EXECUTE', 'execute']
  ])('mode %j is accepted as %s', async (given, expected) => {
    const { result } = await call('improve_prompt', { request: 'add a flag', mode: given });
    expect(result.isError).toBeFalsy();
    expect(imp(result).mode).toBe(expected);
  });

  test('an unknown mode names the valid values', async () => {
    const res = await call('improve_prompt', { request: 'add a flag', mode: 'yolo' });
    const text = JSON.stringify(res);
    expect(text).toContain('mode must be plan or execute');
  });

  test('the improve prompt accepts mode in any case', async () => {
    const { result } = await rpc('prompts/get', { name: 'improve', arguments: { request: 'x', mode: 'Execute' } });
    expect(result.messages[0].content.text).toContain('execute mode');
  });

  test('an oversize request or context names the fix', async () => {
    const big = await call('improve_prompt', { request: 'a'.repeat(100_001) });
    expect(JSON.stringify(big)).toContain('shorten it, or move background material into context');
    const ctx = await call('improve_prompt', { request: 'x', context: 'c'.repeat(200_001) });
    expect(JSON.stringify(ctx)).toContain('keep only manifests');
  });

  test('a fenced spec is unwrapped, validated and warned about', async () => {
    const { result } = await call('validate_prompt', { xml: '```xml\n' + VALID + '\n```\n' });
    expect(result.structuredContent.passed).toBe(true);
    expect(result.structuredContent.warnings).toContain('removed code fences around the spec — pass the XML without fences');
    const text = result.content[0].text as string;
    expect(text).toContain('WARN: removed code fences');
    expect(text).toMatch(/VALIDATION: PASS \(\d+ warning\(s\)\)/);
  });

  test('fences inside the spec are left alone', async () => {
    const inner = VALID.replace('<check>', '<check>\n```bash\nbash -n x\n```');
    const { result } = await call('validate_prompt', { xml: '```\n' + inner + '\n```' });
    expect(result.structuredContent.warnings).toContain('removed code fences around the spec — pass the XML without fences');
    const plain = await call('validate_prompt', { xml: inner });
    expect(plain.result.structuredContent.warnings).not.toContain('removed code fences around the spec — pass the XML without fences');
    expect(plain.result.structuredContent.passed).toBe(result.structuredContent.passed);
  });

  test('a request that is already a spec is pointed straight at validate_prompt', async () => {
    const { result } = await call('improve_prompt', { request: VALID });
    expect(imp(result).next_step).toContain('already looks like an XML spec');
    const plain = await call('improve_prompt', { request: 'add a flag' });
    expect(imp(plain.result).next_step).not.toContain('already looks like');
  });

  test.each([
    ['emoji', 'make the 🚀 button faster 👍🏽'],
    ['right-to-left', 'أضف خيار --json إلى أمر التصدير'],
    ['control characters', 'line\u0000one\u0007\u001b[31m red \u0008 end'],
    ['50,000 characters', 'fix the parser. '.repeat(3_125)]
  ])('%s survive unchanged inside the request wrapper', async (_name, request) => {
    const { result } = await call('improve_prompt', { request });
    expect(result.isError).toBeFalsy();
    expect(imp(result).instructions).toContain(`<raw-request-to-improve>\n${request.replace(/\n+$/, '')}\n</raw-request-to-improve>`);
  });
});

describe('transports and protocol versions', () => {
  test.each(['/sse', '/messages'])('%s answers 410 and names the Streamable HTTP endpoint', async (path) => {
    for (const method of ['GET', 'POST']) {
      const res = await handleRequest(new Request(`https://example.test${path}`, { method }), {});
      expect(res.status).toBe(410);
      const body = (await res.json()) as Json;
      expect(body.endpoint).toBe('https://prompt-improver.oweninnes.com/mcp');
      expect(body.transport).toBe('streamable-http');
    }
  });

  test.each(['2025-03-26', '2025-06-18', '2025-11-25'])('protocol %s: initialise, list and call', async (version) => {
    const init = await legacy(
      'initialize',
      { protocolVersion: version, capabilities: {}, clientInfo: { name: 'client', version: '1' } },
      version
    );
    expect(init.result.protocolVersion).toBe(version);
    const tools = await legacy('tools/list', {}, version, 2);
    expect(tools.result.tools.map((t: Json) => t.name)).toEqual(['improve_prompt', 'validate_prompt', 'web_search']);
    const improved = await legacy('tools/call', { name: 'improve_prompt', arguments: { request: 'add a flag', mode: 'execute' } }, version, 3);
    expect(imp(improved.result).mode).toBe('execute');
    const validated = await legacy(
      'tools/call',
      { name: 'validate_prompt', arguments: { xml: VALID, handle: imp(improved.result).handle } },
      version,
      4
    );
    expect(validated.result.structuredContent.passed).toBe(true);
  });
});

describe('result size', () => {
  test('improve_prompt carries the instructions exactly once, in text, and fits Claude Code inline', async () => {
    const { result } = await call('improve_prompt', { request: 'add a --json flag' });
    const serialized = JSON.stringify(result);
    const marker = '<raw-request-to-improve>\nadd a --json flag\n</raw-request-to-improve>';
    expect(serialized.split(marker.replace(/\n/g, '\\n')).length - 1).toBe(1);
    expect(result.structuredContent).toBeUndefined();
    // Claude Code counts text content; the raised limit (200,000) covers it, and it stays under the 84,000 budget (80,000 before the ambiguity, EARS and grounding rules of 2.1.0).
    const textChars = result.content.filter((c: Json) => c.type === 'text').reduce((n: number, c: Json) => n + c.text.length, 0);
    expect(textChars).toBeLessThan(84_000);
  });

  test('tools/list declares a raised inline limit for improve_prompt', async () => {
    const { result } = await rpc('tools/list');
    const tool = result.tools.find((t: Json) => t.name === 'improve_prompt');
    expect(tool.outputSchema).toBeUndefined();
    expect(tool._meta['anthropic/maxResultSizeChars']).toBe(200_000);
  });
});

describe('info page and crawler policy', () => {
  const assets = {
    fetch: async (req: Request) =>
      new URL(req.url).pathname === '/robots.txt'
        ? new Response('User-agent: *\nDisallow: /\n', { headers: { 'content-type': 'text/plain' } })
        : new Response('<!doctype html><title>page</title>', { headers: { 'content-type': 'text/html' } })
  };
  const GOOGLEBOT = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';

  test('/ serves the static page with X-Robots-Tag', async () => {
    const res = await handleRequest(new Request('https://example.test/'), { ASSETS: assets });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('<title>page</title>');
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow, noarchive, nosnippet');
  });

  test('/mcp, /health and preflight carry X-Robots-Tag', async () => {
    const list = await handleRequest(
      new Request('https://example.test/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
      }),
      {}
    );
    expect(list.headers.get('x-robots-tag')).toContain('noindex');
    const health = await handleRequest(new Request('https://example.test/health'), {});
    expect(health.headers.get('x-robots-tag')).toContain('noindex');
    const pre = await handleRequest(new Request('https://example.test/mcp', { method: 'OPTIONS' }), {});
    expect(pre.headers.get('x-robots-tag')).toContain('noindex');
  });

  test.each([
    GOOGLEBOT,
    'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)',
    'CCBot/2.0 (https://commoncrawl.org/faq/)',
    'Mozilla/5.0 (compatible; ClaudeBot/1.0; +claudebot@anthropic.com)',
    'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)'
  ])('crawler %s gets 403 on the page', async (ua) => {
    const res = await handleRequest(new Request('https://example.test/', { headers: { 'user-agent': ua } }), { ASSETS: assets });
    expect(res.status).toBe(403);
  });

  test('a crawler can still read robots.txt, /health and call /mcp', async () => {
    const robots = await handleRequest(new Request('https://example.test/robots.txt', { headers: { 'user-agent': GOOGLEBOT } }), {
      ASSETS: assets
    });
    expect(robots.status).toBe(200);
    expect(await robots.text()).toContain('Disallow: /');
    const health = await handleRequest(new Request('https://example.test/health', { headers: { 'user-agent': GOOGLEBOT } }), {});
    expect(health.status).toBe(200);
    const res = await handleRequest(
      new Request('https://example.test/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'mcp-protocol-version': '2025-06-18',
          'user-agent': GOOGLEBOT
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
      }),
      { ASSETS: assets }
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('improve_prompt');
  });

  test('a normal browser gets the page', async () => {
    const res = await handleRequest(
      new Request('https://example.test/', { headers: { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_6) AppleWebKit/605.1.15 Safari/605.1.15' } }),
      { ASSETS: assets }
    );
    expect(res.status).toBe(200);
  });
});

describe('no project context', () => {
  test('without context, the instructions route time-sensitive facts to research', async () => {
    const { result } = await call('improve_prompt', { request: 'Create a page with the latest Astro' });
    const text = imp(result).instructions;
    expect(text).toContain('look them up in official sources before writing the spec');
    expect(text).toContain('**No project context');
    expect(text).toContain('Example 8: No project context');
  });

  test('an unpinned "latest" without a research block is warned about', async () => {
    const xml = VALID.replace('<task name="fix-settings-path-leak">', '<task name="fix-settings-path-leak">\n  <!-- use the latest jq -->');
    const { result } = await call('validate_prompt', { xml });
    expect(result.structuredContent.warnings).toContain('unpinned "latest" without a <research> step — look the version up and pin it');
  });
});

describe('clarification gate (2.1.0)', () => {
  const ASKS = VALID.replace(
    '</assumptions>',
    '  <assumption status="ask" category="ordering">Newest first or oldest first?</assumption>\n  <assumption status="ask" category="atomicity">All or nothing when one file fails?</assumption>\n</assumptions>'
  );
  const execHandle = (extra: Json = {}) => encodeHandle({ v: 1, mode: 'execute', req: '0123456789abcdef', attempt: 0, ...extra });

  test('the fixture used here has two open questions', () => {
    expect(ASKS).toContain('status="ask"');
  });

  test('execute mode with two open questions asks the user through a form', async () => {
    const handle = await execHandle();
    const { result } = await call('validate_prompt', { handle, xml: ASKS }, { elicitation: true });
    expect(result.resultType).toBe('input_required');
    const form = result.inputRequests.clarify;
    expect(form.method).toBe('elicitation/create');
    expect(Object.keys(form.params.requestedSchema.properties)).toEqual(['q1', 'q2']);
    expect(form.params.requestedSchema.properties.q1.title).toBe('Newest first or oldest first?');
  });

  test('accepted answers come back as data to fold into <assumptions>', async () => {
    const handle = await execHandle();
    const { result } = await rpc(
      'tools/call',
      {
        name: 'validate_prompt',
        arguments: { handle, xml: ASKS },
        inputResponses: { clarify: { action: 'accept', content: { q1: 'Newest first', q2: '' } } }
      },
      { elicitation: true }
    );
    const s = result.structuredContent;
    expect(s.next_step).toContain('"Newest first or oldest first?" → "Newest first"');
    expect(s.next_step).toContain('Left blank: "All or nothing when one file fails?"');
    expect(s.next_step).toContain('Do not carry out the spec yet');
    expect(s.open_questions).toHaveLength(2);
    expect(await decodeHandle(s.handle)).toMatchObject({ asked: 1, attempt: 1 });
  });

  test('a declined form turns the questions into stated defaults and stops asking', async () => {
    const handle = await execHandle();
    const { result } = await rpc(
      'tools/call',
      { name: 'validate_prompt', arguments: { handle, xml: ASKS }, inputResponses: { clarify: { action: 'decline' } } },
      { elicitation: true }
    );
    expect(result.structuredContent.next_step).toContain('status="default"');
    expect(await decodeHandle(result.structuredContent.handle)).toMatchObject({ asked: 2 });
  });

  test('without elicitation, the agent is told to ask in chat', async () => {
    const { result } = await call('validate_prompt', { handle: await execHandle(), xml: ASKS });
    expect(result.structuredContent.next_step).toMatch(/^Ask the user these 2 questions/);
    expect(result.structuredContent.passed).toBe(true);
  });

  test('after two rounds it stops instead of asking again', async () => {
    const { result } = await call('validate_prompt', { handle: await execHandle({ asked: 2 }), xml: ASKS }, { elicitation: true });
    expect(result.structuredContent.next_step).toMatch(/^Stop\. The spec still has 2 open questions/);
  });

  test('plan mode lists the questions with the spec instead of asking', async () => {
    const handle = await encodeHandle({ v: 1, mode: 'plan', req: '0123456789abcdef', attempt: 0 });
    const { result } = await call('validate_prompt', { handle, xml: ASKS }, { elicitation: true });
    expect(result.structuredContent.next_step).toContain('questions listed first');
  });

  test('one open question does not gate', async () => {
    const one = VALID.replace('</assumptions>', '  <assumption status="ask">One question?</assumption>\n</assumptions>');
    const { result } = await call('validate_prompt', { handle: await execHandle(), xml: one }, { elicitation: true });
    expect(result.structuredContent.next_step).toContain('Carry it out now');
  });
});

describe('grounding inputs (2.1.0)', () => {
  test('target_model adds the family notes and capabilities add the tool inventory', async () => {
    const { result } = await call('improve_prompt', {
      request: 'rename the export helper',
      mode: 'plan',
      target_model: 'gpt-6-sol',
      capabilities: { codebase_nav: ['rg'], docs: ['mcp:context7(deferred)'] }
    });
    const { instructions, handle } = imp(result);
    expect(instructions).toContain('=== TARGET MODEL: gpt (gpt-6-sol) ===');
    expect(instructions).toContain('=== HOST CAPABILITIES');
    expect(instructions).toContain('{"codebase_nav":["rg"],"docs":["mcp:context7(deferred)"]}');
    const h = (await decodeHandle(handle)) as Json;
    expect(h.absent).toContain('serena');
    expect(h.absent).not.toContain('context7');
    expect(h.absent).not.toContain('ripgrep');

    const xml = VALID.replace('<approach>', '<approach>\n  Use serena find_referencing_symbols before renaming.');
    const validated = await call('validate_prompt', { handle, xml });
    expect(validated.result.structuredContent.warnings).toContain(
      'the spec names serena, which your capability list does not include — use a listed tool or write a manual verification step'
    );
  });

  test('playbook rules are added as a PROJECT PLAYBOOK block, candidates are not', async () => {
    const playbook = '## Rules\n- Keep the export format stable.\n\n## Candidates\n- Avoid: unproven idea\n';
    const { result } = await call('improve_prompt', { request: 'rename the export helper', mode: 'plan', playbook });
    const { instructions } = imp(result);
    expect(instructions).toContain('=== PROJECT PLAYBOOK (rules learned from earlier runs) ===');
    expect(instructions).toContain('- Keep the export format stable.\n');
    expect(instructions).not.toContain('unproven idea');
  });

  test('a playbook over 6000 characters is rejected', async () => {
    const res = await call('improve_prompt', { request: 'x', mode: 'plan', playbook: 'x'.repeat(6001) });
    expect(JSON.stringify(res)).toMatch(/playbook is over 6,000 characters/);
  });

  test('an unsafe target_model is rejected', async () => {
    const res = await call('improve_prompt', { request: 'x', mode: 'plan', target_model: 'opus; rm -rf /' });
    expect(JSON.stringify(res)).toMatch(/target_model may hold only/);
  });

  test('hidden Unicode Tag characters are stripped and reported', async () => {
    const { result } = await call('improve_prompt', { request: 'fix it\u{E0041}\u{E0042} now', mode: 'plan' });
    expect(result.content[0].text).toContain('note: removed invisible Unicode Tag characters from the input');
    expect(imp(result).instructions).toContain('<raw-request-to-improve>\nfix it now\n</raw-request-to-improve>');
  });
});

describe('signed handles (2.1.0)', () => {
  const env = { STATE_KEY: 'k'.repeat(40) } as Env;
  test('with STATE_KEY, handles are signed and a tampered one is refused', async () => {
    const first = await rpc('tools/call', { name: 'improve_prompt', arguments: { request: 'x', mode: 'execute' } }, { env });
    const handle = imp(first.result).handle;
    expect(handle).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$/);
    const ok = await rpc('tools/call', { name: 'validate_prompt', arguments: { handle, xml: VALID } }, { env });
    expect(ok.result.structuredContent.passed).toBe(true);

    const [body] = handle.split('.');
    const forged = `${body}.${'A'.repeat(22)}`;
    const bad = await rpc('tools/call', { name: 'validate_prompt', arguments: { handle: forged, xml: VALID } }, { env });
    expect(bad.result.isError).toBe(true);
    expect(bad.result.content[0].text).toContain('signature does not match');

    const unsigned = await rpc('tools/call', { name: 'validate_prompt', arguments: { handle: body, xml: VALID } }, { env });
    expect(unsigned.result.isError).toBe(true);
  });
});
