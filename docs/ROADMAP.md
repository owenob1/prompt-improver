# Roadmap

Ideas under consideration. Not commitments.

## Planned

Nothing planned. Open ideas live in GitHub issues.

## Not doing (for now)

- **Clef / Clairic as cheaper generator tiers (#21).** Cloudflare's Clef and Clairic models classify and extract; they cannot write a spec. A separate benchmark tests Clef as a decision model in place of Jev.
- **Durable Objects, R2, Workflows or MCP Tasks for long runs (#23).** The improve → validate loop is a few short calls, and its whole state (mode, attempt, questions asked) fits in the signed handle, so a stateless worker serves it without storage. The try box answers in one request. Revisit when a single step outlives a request, or when MCP Tasks lands in the clients people use.

## Shipped

- [x] **Richer settings UX** — `scripts/config.sh` (`list` shows which layer set each value, `get`, `set`, `unset`, `preset apply fast|thorough|offline|ci`); the user config honours `XDG_CONFIG_HOME`.
- [x] **Accounts and API tokens (#24)** — passkey sign-in at `/account`, named `pi_` tokens (hashed at rest), saved defaults, daily usage, and OAuth 2.1 for MCP clients at `/mcp/oauth`.
- [x] **Server-side web search (#22)** — `web_search` for signed-in callers, through AI Gateway Web Search, with a per-user daily cap.
- [x] **Try it in the browser** — the homepage writes a spec with Workers AI and validates it (`/api/try`).
- [x] **Hook pack (#25)** — PreToolUse hooks that block deleted or always-pass assertions and writes to protected paths.
- [x] **GEPA prompt optimisation (#26)** — `bench/gepa/gepa.sh`.
- [x] **ACE playbook (#27)** — `scripts/playbook.sh`, rules learned from validator warnings, fed back into generation (bash and MCP).
- [x] **Cost per run (#28)** — estimated USD per attempt from a sourced price table.
- [x] **MCP tool** — hosted at `https://prompt-improver.oweninnes.com/mcp` (`mcp/`). Its MCP tools call no model: `improve_prompt` hands the connected agent the generation instructions and `validate_prompt` checks the spec it writes. See [mcp/README.md](../mcp/README.md).
