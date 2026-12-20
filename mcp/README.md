# prompt-improver MCP server

Endpoint: `https://prompt-improver.oweninnes.com/mcp` (health check at `/health`).

```bash
claude mcp add --transport http prompt-improver https://prompt-improver.oweninnes.com/mcp
```

This is a Cloudflare Worker (`prompt-improver-mcp`) serving prompt-improver over MCP, protocol 2026-07-28. It is stateless, with no model calls and no storage. 2025-era clients are served statelessly by the SDK's fallback.

| Surface | What it does |
|---|---|
| `improve_prompt` | Returns the generation prompt and a handle. The prompt is byte-identical to `assemble-generation-prompt.sh` with no user settings. With no `mode` given, it asks the user (MRTR elicitation) or defaults to `plan`. Optional `target_model` adds that model family's prompting notes, and optional `capabilities` (the caller's tool inventory, text or JSON) adds a HOST CAPABILITIES block so the spec names only tools the caller has. |
| `validate_prompt` | Runs a TypeScript port of `validate-prompt.sh` (same PASS/FAIL/WARN lines) and returns `next_step`: fix and re-validate, stop after 3 failed attempts, show (`plan`), or carry out (`execute`). In `execute` mode, a spec with two or more `status="ask"` assumptions first asks the user those questions (a form through MRTR elicitation, or "ask in chat"), at most twice. It also warns when the spec names a tool missing from `capabilities`. |
| `improve` prompt | A slash-command entry point to the loop. |
| `skill://prompt-improver/...` | `mcp/skill/SKILL.md`, the skill's references and the examples, served as resources. They are also served through the Skills extension (`skills/list`, `skills/get`, sha256 manifest). |

## Clients and inputs

Any MCP client that speaks Streamable HTTP can use the server: claude.ai and Claude Code, ChatGPT, Grok, and coding-agent CLIs. Register it as a remote MCP server with the URL above and no authentication, or with a bearer token if `AUTH_TOKEN` is set. Tests cover the following:

- **Protocol versions:** 2025-03-26, 2025-06-18, 2025-11-25 and 2026-07-28 (the tests cover initialise, `tools/list` and both tools). Each request is served statelessly, so there is no session to lose.
- **Browsers:** CORS is open (`Access-Control-Allow-Origin: *`), and preflight is answered before the auth check.
- **Old transport:** clients still on the deprecated HTTP+SSE transport get `410` from `/sse` and `/messages`, with the `/mcp` URL.
- **Chats without file access:** the instructions say to write the spec from the request alone and to name what could not be confirmed.
- **Input shapes:**
  - `mode` is accepted in any letter case.
  - A spec wrapped in ```` ```xml ```` fences is unwrapped, with a warning.
  - A request that is already a spec is pointed straight at `validate_prompt`.
  - Invisible Unicode Tag characters (U+E0000 to U+E007F) are removed from requests, context and capabilities, with a note. Markdown remote images are flagged.
  - Emoji, right-to-left text, control characters and 50,000-character requests pass through unchanged.
  - Oversize inputs return an error that says what to cut.

## Info page

`/` serves the static page from `site/`, built with Astro and shadcn/ui through Workers static assets. The worker sees every request first (`run_worker_first`), and handles them like this:
- It adds `X-Robots-Tag: noindex, nofollow, noarchive, nosnippet` to every response, including `/mcp`.
- It answers self-identified crawlers (Googlebot, GPTBot, CCBot, ClaudeBot and others) with 403 on page paths only.
- `/mcp`, `/health`, `/robots.txt` and preflight are never blocked.
- The page carries noindex meta tags. Its `robots.txt` disallows everything, and there is no sitemap or Open Graph data.

These measures only stop crawlers that follow the rules or identify themselves. For a hard lock on the page, use Cloudflare Access on the page paths. Don't turn on zone-level bot blocking: it would also challenge MCP clients on `/mcp`.

Build: `wrangler deploy` runs `pack.mjs` and then `npm --prefix ../site run build`, so run `npm ci` in `site/` once first.

## Source of truth

Nothing from the skill is copied by hand. `scripts/pack.mjs` builds the gitignored file `src/generated/pack.ts` from `skills/prompt-improver/` at build and test time:

- it runs the real bash assembler and splits its output around the request;
- it reads the fixed-path probe list from `gather-context.sh`;
- it hashes the served files.

A change to the skill's references or rules reaches the server on the next deploy.

The tests hold both ports to the bash originals:

- `test/validate.test.ts` compares the validator's output line for line on about 60 inputs, including every XML example in the references;
- `test/assemble.test.ts` compares the assembled prompt byte for byte;
- `test/server.test.ts` drives the full protocol over the Worker's fetch entry.

## Develop

```bash
cd mcp
npm ci
npm run typecheck
npm test
npm run dev        # wrangler dev on http://localhost:8787 (/health, /mcp)
```

## Deploy

Cloudflare Workers Builds deploys the worker on every push to `main` that touches `mcp/`, `site/` or `skills/`. The build runs in `mcp/` with `npm ci && npm --prefix ../site ci`, then `npx wrangler deploy`. Change these settings in the Cloudflare dashboard under the worker's Settings → Build.

To deploy by hand, run `cd mcp && npx wrangler deploy`.

To require a bearer token on `/mcp`, run `npx wrangler secret put AUTH_TOKEN`. Clients then send `Authorization: Bearer <token>`. Without the secret, the endpoint is open. It holds no data and calls no paid APIs.

To sign handles, run `npx wrangler secret put STATE_KEY` with at least 32 random bytes (for example `openssl rand -base64 48`). Handles then carry an HMAC-SHA256 tag and a forged or edited handle is refused. Without the secret, handles are plain base64url JSON, as before.

The worker replaces the earlier Workers AI `prompt-improver-mcp`. That worker's `PromptSession` Durable Object was deleted on the first deploy, and its AI and D1 bindings are gone. The only URL is the custom domain: `workers_dev` and `preview_urls` are off.
