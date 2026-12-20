# prompt-improver MCP server

Endpoint: `https://prompt-improver.oweninnes.com/mcp` (health check at `/health`).

```bash
claude mcp add --transport http prompt-improver https://prompt-improver.oweninnes.com/mcp
```

This is a Cloudflare Worker (`prompt-improver-mcp`) serving prompt-improver over MCP, protocol 2026-07-28. The MCP tools are stateless and call no model: the signed handle carries the loop's state. Accounts (passkeys, API tokens, saved defaults, usage) live in D1, and two opt-in extras use Workers AI: the homepage's try box and the `web_search` tool. 2025-era clients are served statelessly by the SDK's fallback.

| Surface | What it does |
|---|---|
| `improve_prompt` | Returns the generation prompt and a handle. The prompt is byte-identical to `assemble-generation-prompt.sh` with no user settings. With no `mode` given, it asks the user (MRTR elicitation) or defaults to `plan`. Optional `target_model` adds that model family's prompting notes, and optional `capabilities` (the caller's tool inventory, text or JSON) adds a HOST CAPABILITIES block so the spec names only tools the caller has. |
| `validate_prompt` | Runs a TypeScript port of `validate-prompt.sh` (same PASS/FAIL/WARN lines) and returns `next_step`: fix and re-validate, stop after 3 failed attempts, show (`plan`), or carry out (`execute`). In `execute` mode, a spec with two or more `status="ask"` assumptions first asks the user those questions (a form through MRTR elicitation, or "ask in chat"), at most twice. It also warns when the spec names a tool missing from `capabilities`. |
| `web_search` | Signed-in callers only, when `WEB_SEARCH` is `on`: AI Gateway Web Search (Ceramic by default), up to 10 results as title, URL and a trimmed description, capped at `SEARCH_DAILY_CAP` searches per user per day. Anonymous callers get an explanation instead, so `tools/list` is the same for everyone. |
| `improve` prompt | A slash-command entry point to the loop. |
| `playbook` argument | `improve_prompt` takes the project's `.prompt-improver/playbook.md` text; its rules go in a PROJECT PLAYBOOK block, byte-identical to the bash assembler's. |
| `skill://prompt-improver/...` | `mcp/skill/SKILL.md`, the skill's references and the examples, served as resources. They are also served through the Skills extension (`skills/list`, `skills/get`, sha256 manifest). |

## Clients and inputs

Any MCP client that speaks Streamable HTTP can use the server: claude.ai and Claude Code, ChatGPT, Grok, and coding-agent CLIs. Register it as a remote MCP server with the URL above and no authentication, with an API token from `/account` as a bearer header, or at `/mcp/oauth` for clients that sign in with OAuth. Tests cover the following:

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

## Accounts and tokens

Sign in at [/account](https://prompt-improver.oweninnes.com/account) with a passkey: no email, no password, no third party. From there you can:

- **Create API tokens** (`pi_` + 43 characters, shown once, stored only as a SHA-256 hash, up to 25). Send one as `Authorization: Bearer pi_…` on `/mcp`, from CI or any client with a headers field.
- **Save defaults**: mode, target model and a playbook, applied to `improve_prompt` when the caller leaves them out. An explicit argument always wins.
- **See usage**: calls today and over the last 30 days, and when each token was last used.
- **Manage passkeys, connected apps and the account**: add or remove passkeys (the last one cannot be removed), revoke an OAuth client, delete the account and everything in it.

Clients that sign in with OAuth (claude.ai, ChatGPT, Claude Code's `/mcp` login) use `/mcp/oauth`, which answers 401 with protected-resource metadata. The worker is its own authorisation server (`@cloudflare/workers-oauth-provider`): dynamic client registration, client ID metadata documents, PKCE, and a consent page behind passkey sign-in. Plain `/mcp` stays open unless `AUTH_MODE` is `required`.

| Setting | Where | Default | Meaning |
|---|---|---|---|
| `STATE_KEY` | secret | none | Signs handles and session cookies. Accounts need it. |
| `DB` | D1 `prompt-improver-accounts` | | Users, passkeys, token hashes, settings, daily usage. |
| `OAUTH_KV` | KV `prompt-improver-oauth` | | OAuth clients, grants and tokens; try and search counters. |
| `AUTH_MODE` | var | `optional` | `required`: every `/mcp` call needs a token or OAuth. |
| `ANON_RATE_LIMIT`, `USER_RATE_LIMIT`, `TRY_RATE_LIMIT` | rate limits | 60, 300, 5 per minute | By IP, by account, and for the try box by IP. Fail open. |
| `AI` | Workers AI binding | | Try box and `web_search`, through AI Gateway `TRY_GATEWAY` (default `default`). |
| `TRY_MODEL`, `TRY_DAILY_CAP` | vars | DeepSeek V4.1 Flash, 500 | Model for `/api/try`, and tries per UTC day for everyone (`0` turns it off). |
| `WEB_SEARCH`, `SEARCH_DAILY_CAP`, `SEARCH_PROVIDER` | vars | `on`, 100, Ceramic | Server-side search for signed-in callers. |

Apply a new migration before the deploy that needs it: `npx wrangler d1 migrations apply prompt-improver-accounts --remote`.

## Try it in the browser

`POST /api/try` with `{"request": "…"}` (same origin only, up to 2,000 characters) assembles the same generation prompt as the bash skill, has `TRY_MODEL` write the spec, validates it with the same checks as `validate_prompt`, sends the FAIL lines back once for a repair, and returns `{spec, passed, errors, warnings, model}`. `GET /api/try` says whether it is on. The homepage's try box uses it. A spec written by your own agent over MCP is usually better: it can read your project.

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

`AUTH_TOKEN` still works as one shared static token: run `npx wrangler secret put AUTH_TOKEN` and clients send `Authorization: Bearer <token>`. Per-user API tokens from `/account` are the better choice.

To sign handles, run `npx wrangler secret put STATE_KEY` with at least 32 random bytes (for example `openssl rand -base64 48`). Handles then carry an HMAC-SHA256 tag and a forged or edited handle is refused. Without the secret, handles are plain base64url JSON, as before.

The worker replaces the earlier Workers AI `prompt-improver-mcp`. That worker's `PromptSession` Durable Object was deleted on the first deploy, and its AI and D1 bindings are gone. The only URL is the custom domain: `workers_dev` and `preview_urls` are off.
