import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { handleRequest, type Env } from '../src/app.js';
import { extractSpec, modelText, type TryAi } from '../src/try.js';
import { makeKV } from './stubs/bindings.js';

const ORIGIN = 'https://example.test';
const FIXTURES = join(__dirname, '../../skills/prompt-improver/examples/fixtures');
const VALID = readFileSync(join(FIXTURES, 'valid-prompt.xml'), 'utf8');
const INVALID = readFileSync(join(FIXTURES, 'invalid-prompt.xml'), 'utf8');

/** A fake AI binding that answers from a list and records every call. */
function fakeAi(answers: unknown[]): TryAi & { calls: Array<{ model: string; input: Record<string, unknown> }> } {
  const calls: Array<{ model: string; input: Record<string, unknown> }> = [];
  return {
    calls,
    async run(model, input) {
      calls.push({ model, input: structuredClone(input) });
      const next = answers.shift();
      if (next instanceof Error) throw next;
      return next;
    }
  };
}

function post(env: Env, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return handleRequest(
    new Request(`${ORIGIN}/api/try`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN, 'cf-connecting-ip': '203.0.113.9', ...headers },
      body: JSON.stringify(body)
    }),
    env
  );
}

type Json = Record<string, any>;

describe('try it in the browser', () => {
  test('off without the AI binding', async () => {
    const res = await handleRequest(new Request(`${ORIGIN}/api/try`), {});
    expect(await res.json()).toMatchObject({ enabled: false });
    expect((await post({}, { request: 'x' })).status).toBe(503);
  });

  test('writes a spec with the skill prompt and validates it', async () => {
    const ai = fakeAi([{ response: 'Here is the spec:\n```xml\n' + VALID + '\n```' }]);
    const env: Env = { AI: ai };
    const res = await post(env, { request: 'add a dark mode toggle' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Json;
    expect(body.passed).toBe(true);
    expect(body.spec.startsWith('<')).toBe(true);
    expect(body.spec).not.toContain('```');
    expect(ai.calls).toHaveLength(1);
    const prompt = (ai.calls[0]!.input.messages as Array<{ content: string }>)[0]!.content;
    expect(prompt).toContain('<raw-request-to-improve>');
    expect(prompt).toContain('add a dark mode toggle');
  });

  test('sends FAIL lines back once, then returns the repaired spec', async () => {
    const ai = fakeAi([{ choices: [{ message: { content: INVALID } }] }, { response: VALID }]);
    const body = (await (await post({ AI: ai }, { request: 'fix the login bug' })).json()) as Json;
    expect(ai.calls).toHaveLength(2);
    const repair = (ai.calls[1]!.input.messages as Array<{ role: string; content: string }>).at(-1)!;
    expect(repair.role).toBe('user');
    expect(repair.content).toContain('failed these structural checks');
    expect(body.passed).toBe(true);
  });

  test('a spec that still fails comes back with its errors', async () => {
    const ai = fakeAi([{ response: INVALID }, { response: INVALID }]);
    const body = (await (await post({ AI: ai }, { request: 'x' })).json()) as Json;
    expect(body.passed).toBe(false);
    expect(body.errors.length).toBeGreaterThan(0);
    expect(ai.calls).toHaveLength(2);
  });

  test('refuses cross-site, empty, oversized and non-JSON requests', async () => {
    const env: Env = { AI: fakeAi([]) };
    expect((await post(env, { request: 'x' }, { origin: 'https://evil.test' })).status).toBe(403);
    expect((await post(env, { request: '   ' })).status).toBe(400);
    expect((await post(env, { request: 'a'.repeat(2001) })).status).toBe(400);
    const text = await handleRequest(
      new Request(`${ORIGIN}/api/try`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'text/plain' }, body: 'x' }),
      env
    );
    expect(text.status).toBe(415);
  });

  test('per-IP limit and daily cap', async () => {
    const limited: Env = { AI: fakeAi([]), TRY_RATE_LIMIT: { limit: async () => ({ success: false }) } as unknown as RateLimit };
    expect((await post(limited, { request: 'x' })).status).toBe(429);

    const kv = makeKV();
    const env: Env = { AI: fakeAi([{ response: VALID }, { response: VALID }]), OAUTH_KV: kv, TRY_DAILY_CAP: '1' };
    expect((await post(env, { request: 'x' })).status).toBe(200);
    const second = await post(env, { request: 'x' });
    expect(second.status).toBe(429);
    expect(((await second.json()) as Json).error).toContain('used up');
  });

  test('a model error is a 502, not a crash', async () => {
    expect((await post({ AI: fakeAi([new Error('boom')]) }, { request: 'x' })).status).toBe(502);
  });

  test('modelText and extractSpec', () => {
    expect(modelText({ response: 'a' })).toBe('a');
    expect(modelText({ choices: [{ message: { content: 'b' } }] })).toBe('b');
    expect(modelText(null)).toBe('');
    expect(extractSpec('<think>plan</think>\nSure:\n<task id="1">x</task>')).toBe('<task id="1">x</task>');
  });
});
