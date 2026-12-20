# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added (v3: skill 1.3.0, MCP server 2.2.0)
- **Accounts with passkeys.** Sign in at `/account` with a passkey (no email or password). Create named API tokens (`pi_…`, shown once, stored as a SHA-256 hash) and send them as `Authorization: Bearer` on `/mcp`; see calls per day; save a default mode, target model and playbook that fill in `improve_prompt` when the caller leaves them out; manage passkeys, connected OAuth apps, or delete the account.
- **OAuth for MCP clients.** `/mcp/oauth` answers 401 with protected-resource metadata, and the worker is its own authorisation server (dynamic client registration, client ID metadata documents, PKCE, a consent page behind passkey sign-in). Plain `/mcp` stays open unless `AUTH_MODE=required`.
- **Try it in the browser.** The homepage has a try box: `/api/try` writes a spec with Workers AI from the same generation prompt, validates it, and asks for one repair when it fails. Limited to 5 tries a minute per IP and `TRY_DAILY_CAP` a day.
- **New homepage.** A plain pitch, the try box, a before-and-after spec, what you get, then setup and reference.
- **`web_search` MCP tool** for signed-in callers: AI Gateway Web Search, up to 10 trimmed results, `SEARCH_DAILY_CAP` searches per user per day.
- **Rate limits** on `/mcp`: 60 a minute per IP for anonymous calls, 300 per account.
- **`scripts/config.sh`** to list, get, set and unset settings and apply presets (`fast`, `thorough`, `offline`, `ci`).
- **Project playbook.** `scripts/playbook.sh` keeps rules in `.prompt-improver/playbook.md` that go into every generation prompt (bash assembler and MCP `playbook` argument, byte-identical); with `learn_playbook` on, a validator warning seen in two runs becomes a candidate rule to promote.
- **Cost per run.** Each generation attempt prints an estimated USD cost to stderr from a sourced `model_pricing` table (`report_cost`, default on); `bench/report.sh` totals cost per label.
- **Hook pack.** Two PreToolUse hooks in the plugin: `protect-tests.sh` blocks edits that drop assertions or add always-pass ones (fixing an assertion is allowed), `protect-paths.sh` blocks writes to globs in `.prompt-improver/protected-paths`.
- **GEPA harness.** `bench/gepa/gepa.sh` evolves the generation prompt against the bench corpus and writes candidates under `bench/results/`.

### Changed
- **The user settings file follows `XDG_CONFIG_HOME`** (`$XDG_CONFIG_HOME/prompt-improver/settings.json`; unchanged at `~/.config/…` when the variable is unset).
- Clef and Clairic as generator tiers (#21) and storage for long runs (#23) are recorded as not planned in `docs/ROADMAP.md`, with the reasons.

### Added (v2: skill 1.2.0, MCP server 2.1.0)
- **Design choices stay in `<approach>`.** `<assumptions>` holds what the result must be; how to build it (where the fix goes, which mechanism) is stated in `<approach>` with the rejected alternative.
- **Ambiguity audit and clarifying questions.** Every spec now carries an `<assumptions>` block that lists each gap the request leaves open as `confirmed`, `default` or `ask`. With two or more `ask` items, the host asks the user before any work starts: the MCP server sends an elicitation form (or tells the agent to ask in chat), folds the answers back, and asks at most twice. `validate_prompt` returns them as `open_questions`.
- **Acceptance criteria in EARS form** ("When …, the system shall …"), with a warning for weak modals (should, may, might, could) inside `<acceptance_criteria>`.
- **Test protection.** A spec that runs tests must say they may not be skipped, loosened or special-cased to get a pass; the validator warns otherwise.
- **Target model notes.** `--target-model <id>` / `target:<id>` / the `target_model` setting, and `target_model` on `improve_prompt`, add short Claude, GPT or Gemini prompting notes (`assets/target-notes/`) for the model that will carry out the spec.
- **Capability-aware specs (MCP).** `improve_prompt` takes `capabilities`, the caller's tool inventory, and the spec is told to name only those tools; `validate_prompt` warns when it names a known tool that is missing.
- **Tools on PATH.** `gather-context.sh` reports which common tools (rg, fd, gh, jq, node, uv, docker, wrangler, …) are installed, by fixed `command -v` probes.
- **Benchmark harness.** `bench/run.sh`, `bench/judge.sh` and `bench/report.sh` run a 30-request corpus through the generator and judge two runs blind, in both orders.

### Security
- **Hidden Unicode Tag characters** (U+E0000 to U+E007F) are stripped from requests and context in both the bash assembler and the MCP server, with a note; Markdown remote images in a request are flagged.
- **Signed MCP handles.** With the `STATE_KEY` secret set, handles carry an HMAC-SHA256 tag and a forged or edited handle is refused.

### Changed
- `references/prompting-principles.md` follows current Claude, GPT and Gemini guidance: new sections on ambiguity, EARS, test protection, durable specs and tiered codebase research; the Claude 4.6-specific section and the calm-language example are removed (the examples are renumbered; "No project context" is now Example 8).

### Changed
- **Deploys run on Cloudflare Workers Builds.** The GitHub `mcp-deploy.yml` workflow is removed; it never ran because the repository had no Cloudflare secrets.

### Security
- **MCP server dependencies updated.** `@modelcontextprotocol/server` 2.1.0 → 2.4.0 and `zod` → 4.6.7, which clear four high-severity advisories (GHSA-jm63-cq47-j5jp, GHSA-46jr-4wx8-v453, GHSA-rvq5-wwqv-78pq, GHSA-mrhx-c7xc-m3w5). `npm audit --omit=dev` in `mcp/` now reports none.

### Added
- **Listed on Owen Tools.** `tool.json` describes the tool for [tools.oweninnes.com](https://tools.oweninnes.com), and `.github/workflows/publish-tool.yml` republishes it (with `skills/prompt-improver/SKILL.md`) on each push to `main` that changes either, authenticated by GitHub's OIDC token. No secrets are stored.

### Changed
- **Info page rebuilt on a written spacing and type spec.**
  - All spacing, type and measure come from global tokens in `site/src/styles/global.css`, and `npm run check:tokens` (run in CI) rejects arbitrary values, raw colours, inline styles, and numeric spacing or type utilities.
  - Content lives in one module (`site/src/lib/site.ts`), composed through `Section` and `CodeBlock`.
  - Dark mode follows the system through CSS only, with no script.
  - Layout shift measures 0 at 320 to 1280px in both themes, including tab switches and copy clicks.
- **Light/dark toggle on the info page.** A round button, bottom right on phones and top right from tablet up, that starts on the system theme. A click flips the theme and remembers it; flipping back to match the system forgets the choice again. A saved choice is applied before first paint, so the page never flashes, and colour tokens are now written once each with `light-dark()`.
- **Endpoint field and code blocks on the info page.** The endpoint URL is a one-line field at every width: a URL longer than the field fades out at the edge and glides across on hover or focus (tap on touch screens), with a sideways scroll instead under reduced motion. Code blocks now sit in a labelled frame (what the snippet is, its language, a copy button), use One Light and One Dark Pro, colour brackets by depth, draw indent guides and number multi-line snippets. The Reference shows the full JSON-RPC request and response for each tool.
- **Info page redesigned around progressive disclosure and a clearer visual hierarchy.**
  - Always visible: what it is, the endpoint (the only emphasised container), how to connect, and the three steps.
  - Behind labelled `<details>` disclosures: each tool's arguments and response, the `next_step` values, and everything the server exposes.
  - Code is highlighted at build time by Shiki (Astro's `<Code>`) with GitHub light and dark themes, which follow the colour scheme.
- **`improve_prompt` returns the instructions once, as text, and declares `anthropic/maxResultSizeChars`.** The previous result carried them twice, which pushed it past Claude Code's inline limit.

### Added
- **No project context now leads to research, not guesses.** Requests with no project context, whether greenfield, from a chat app or a non-code deliverable, are handled like this:
  - Facts that change over time become `<research>` questions with named sources. That covers versions, setup commands, API shapes, pricing and platform policies.
  - The first task records and pins the answers, and a verification step checks a pin.
  - Non-code deliverables get artefact checks (requirement checklist, length limits, links, sourced claims) instead of typecheck and tests.
  - Supporting changes:
    - a worked example (Example 9);
    - a validator warning for an unpinned "latest" with no `<research>` step;
    - the MCP instructions tell a connected agent that can browse to look facts up before writing the spec.
- **Hosted MCP server (`mcp/`)**: a Cloudflare Worker on MCP 2026-07-28 that replaces the earlier Workers AI `prompt-improver-mcp`. It makes no model calls:
  - `improve_prompt` hands the connected agent the same generation prompt the headless generator gets, and asks for the mode through elicitation when the mode is missing.
  - `validate_prompt` runs a TypeScript port of `validate-prompt.sh` and tells the agent whether to fix and re-validate, show the spec, or carry it out.
  - It also serves an `improve` prompt, the references as resources, and the workflow as a skill through the MCP Skills extension.
  - Tests hold both ports byte-identical to the bash scripts. CI runs them, and Cloudflare Workers Builds deploys on merge.
  - Client coverage:
    - CORS, with preflight answered before auth;
    - a `410` pointing HTTP+SSE clients to `/mcp`;
    - `mode` accepted in any case;
    - fenced specs unwrapped, with a warning;
    - already-written specs routed straight to validation;
    - oversize-input errors that name the fix;
    - tests for protocol versions 2025-03-26 through 2026-07-28.
  - It is served at `https://prompt-improver.oweninnes.com/mcp`.
  - An info page at `/` (`site/`, Astro 7 + shadcn/ui), served from the same worker as static assets.
    - Crawler blocking: noindex meta tags and an `X-Robots-Tag` header on every response, a `robots.txt` that disallows everything, and a 403 for known crawlers on page paths. `/mcp` stays open to every client.
  - `improve_prompt` now puts the instructions in `structuredContent` too. Clients that show only structured output (Claude Code among them) were not receiving them. The old worker's Durable Object is deleted, and its AI and D1 bindings are dropped.

### Fixed
- `scripts/validate-prompt.sh` is executable again.

### Changed
- Generated XML follows the Opus 5.5 run rules without naming the product the agent is running in.
- `<done>` is the observable finish line. `<approach>` states a committed choice and is omitted when there is nothing to choose. It no longer says to reason through the decision.
- `<stops>` says to keep going, and to pause only when blocked or before a destructive action. `<escape>` names a contradiction once and continues.
- `<check>` reviews the diff for merge-blocking problems and reports Blocked on me, Changed, Found, Unconfirmed.
- Long runs tell the agent to keep the checklist in `TASKS.md` and to check a subagent's evidence before accepting it.
- `validate-prompt.sh` warns on a missing `<done>` or `<stops>`, and on "think step by step", "think hard", or "reason through".

## [1.1.0] — 2026-09-23

### Changed
- **Default generator models updated for September 2026.** `claude` → `opus`
  (the Claude Code alias for the newest Opus, Opus 5.5 today), `codex` →
  `gpt-6-sol`, `grok` → `grok-4.7`, `gemini` → `gemini-3.8-flash`.
- **New model ids and aliases:** `claude-opus-5-5` (`opus-5.5`),
  `claude-fable-5-1` (`fable-5.1`), `claude-mythos-5-1` (now what `mythos`
  means), `claude-haiku-4-5[-20251001]`, `claude-sonnet-4-6`, `claude-opus-4-7`,
  `gpt-6-sol`/`gpt-6-astra`/`gpt-6-luna` (`gpt-6`, `sol`, `astra`, `luna`),
  `grok-4.7`/`grok-4.6` (`grok`), `grok-build-0.1` (the target of the old
  composer / `grok-code-fast-1` ids), `gemini-3.8/3.7/3.6-flash`,
  flash-lite ids and `gemini-3.1-pro-preview` (`gemini-pro`, `gemini`).
  `codex`/`openai` now resolve to `gpt-6-sol`.
- **Fallback chains always try the requested model first.** Previously
  `claude-opus-4-8`, `grok-4.3`, `gemini-3.1-pro` and `gemini-3.5-flash` were
  silently swapped for another model before the requested one was tried.
- **Default `preferred_backends`** is now `claude, codex, grok, gemini, agy,
  copilot, cursor, opencode, cline, qwen, droid, amp, kiro`. `kimi` is left out
  because `kimi -p` auto-approves tool calls.
- The generator prompt no longer repeats the raw request outside the
  `<raw-request-to-improve>` DATA-ONLY wrapper, and the request can no longer
  close that wrapper early.
- `custom_command` output now goes through the same unwrap/strip/validate path
  as built-in backends (exit `4` on validation failure). It runs under
  `bash -c` with a timeout, stderr stays out of the prompt, and
  `PROMPT_IMPROVER_PROMPT_FILE` points at the prompt file.
- `fallback_strategy=error` now also turns "no headless generator" into exit
  `2` instead of `3`, as documented.

### Added
- **Backends:** `agy` (Antigravity CLI — Gemini for personal Google accounts,
  which Gemini CLI stopped serving on 2026-06-18), `copilot` (GitHub Copilot
  CLI), `cursor` (Cursor CLI, `cursor-agent` or `agent`), `qwen` (Qwen Code),
  `droid` (Factory) and `amp`. A `backend_binaries` table maps backends to
  executables whose names differ.
- **`--raw-input-file <path|->`** on `generate-prompt.sh` and
  `assemble-generation-prompt.sh`. The request is read from a file or stdin,
  so `$`, backticks and quotes are never shell-expanded and long requests
  avoid argv limits. `SKILL.md` now tells the host to use it with a quoted
  heredoc.
- **Per-attempt timeout for every backend:** `generation.backend_timeout_secs`
  (default 300, env `PROMPT_IMPROVER_BACKEND_TIMEOUT`, `0` = off). It uses
  `timeout`, then `gtimeout`, then a pure-bash watchdog, so stock macOS is
  covered too.
- `scripts/lib/backend-common.sh`: shared timeout, argv-size, stdin and
  exit-code handling for all backend scripts.
- **Limit detection** for current CLI wording: session and spend limits,
  "Credit balance is too low", `RESOURCE_EXHAUSTED` / daily quota, the Grok
  Build usage limit, "try again at", "not a recognized model id", and Codex's
  "not supported when using Codex with a ChatGPT account". Also `503`.
- **Smoke tests:** stub CLIs exercise every backend script, the model cascade,
  cross-backend fallback, limits on stdout and on stderr, timeouts, a 200 KB
  request, exits `2`/`3`/`4`, `custom_command`, malformed settings, and a run
  with no jq. There is also a jq-vs-bash parity check over every alias and
  chain.
- CI also runs on `macos-latest` under the stock `/bin/bash` 3.2.

### Fixed
- `validate-prompt.sh` no longer warns "UI-related task missing visual verification" on specs that merely contain "build", "require", "guide" or "linux": the UI words are now matched as whole words.
- **About 1 in 3 generated specs failed the skill's own validator (exit 4).**
  The generator prompt told the model to put `<verification_commands>` in
  each task, but `validate-prompt.sh` only counted `<verification>`.
  Measured on 40 live opus runs: 15 failed validation before the fix, 1
  after. The one remaining failure is a genuine omission.
  - The generator prompt now names `<verification>` and states the output
    contract.
  - The validator checks verification per task instead of comparing totals,
    so two blocks in one task can no longer hide a missing one elsewhere.
  - It also accepts the `verification_commands`/`verify` variants.
  - It accepts measurable `<acceptance_criteria>` for audit or design tasks,
    with a warning.
  - It ignores tags quoted in backticks, such as a request that is about
    `<task>` itself.
  - It recognises plan-only / read-only `<check>` phrasing, such as "before
    presenting the plan" or "`git status --porcelain` is empty".
- **opencode, cline, kimi and kiro backends were broken.** They used flags
  those CLIs don't have (`opencode -p`, `cline --prompt --headless`,
  `kimi --headless`, `kiro -p`). They now use `opencode run`,
  `cline --plan -y`, `kimi -p` and `kiro-cli chat --no-interactive`, and they
  honour `model:` overrides.
- **The claude generator had full tool access.** It now runs with
  `--tools ""`, `--permission-mode dontAsk` and `--no-session-persistence`, so
  it can only write text.
- **`backend_invocation=commands` undid the codex read-only fix.** The codex
  template (and its bash fallback) now passes `--sandbox read-only`. The grok
  fallback template no longer uses `--yolo`.
- **Cross-backend fallback sent the wrong model.** After a limit on claude,
  grok was called as `grok -m claude-opus-5`, then `-m opus` and `-m sonnet`.
  Each fallback CLI now gets its own default model. An explicit model whose
  CLI is missing is no longer passed to the host CLI either.
- **Limit messages on stderr were ignored.** Most CLIs print 429/quota errors
  there, so failures were classed as hard errors and skipped the model
  cascade. Detection now reads stdout and stderr.
- **Large prompts failed with "Argument list too long".** Linux caps a single
  argument at 128 KiB whatever `ARG_MAX` is, but backends only switched to
  stdin above `ARG_MAX/2` (1 MiB). They now switch at 120 KB, via stdin or a
  prompt file where the CLI supports it.
- **SIGPIPE false results on large text.** `echo "$big" | grep -q` under
  `pipefail` made the validator report "no check block found", and made limit
  detection miss limits, whenever the match was near the top of a large body.
  All such checks now use here-strings.
- **`jq` `//` dropped `false`.** A user's `"enable_research": false` (or any
  boolean `false`) in settings fell through to the shipped `true`.
- A request that was literally `-n`/`-e` vanished (`echo` option parsing).
- A flag with no value (`--raw-input` last) crashed with "unbound variable".
  `--mode` and `--cwd` are now validated too.
- **Command injection:** a `model:` token was interpolated unquoted into
  eval'd templates. Model ids are now restricted to plain id characters, and
  `{model}` is shell-quoted.
- **Host detection:** `CODEX_HOME` (ordinary user config) no longer marks a
  Codex session. Env markers are checked in `supported_backends` order rather
  than jq's alphabetical key order. npm-installed CLIs (process name `node`)
  are recognised from their argv. Invalid marker names no longer abort.
- A malformed settings file is skipped with a warning instead of killing the
  run with jq's exit code. Unexpected internal failures (126/127/141/jq) map
  to exit `2`, keeping the 0–4 contract.
- Project settings are read from `--cwd`, not from the caller's current
  directory.
- `validate-prompt.sh`:
  - counts `<task>` tags rather than lines (`<tasks>` no longer counts as a
    task);
  - errors on a missing file instead of silently reading stdin;
  - uses only POSIX/BSD-compatible regex (no `\s`, `\b` or BRE `\|`).
- `gather-context.sh`:
  - bounds `pnpm ls` with a timeout;
  - survives a missing or stub `python3`;
  - no longer SIGPIPEs on large directories or diffs;
  - reads parent `CLAUDE.md`/`AGENTS.md` only from the git repo root.
- Empty arrays under `set -u` no longer break bash 3.2.
- Temp files are cleaned up on Ctrl-C and on every exit path.
- A dangling closing code fence after the XML is stripped.
- **codex backend produced garbage instead of a prompt.** `codex exec` streams
  its whole session log to stdout, and `codex.sh` piped all of it through as
  the improved prompt. It now takes the agent's final message from
  `--output-last-message`, closes stdin (which previously appended a duplicate
  `<stdin>` block), runs `--ephemeral`, and emits the log only on failure, so
  limit detection can still read it.
- **grok backend never ran.** The retired `grok-composer-2.5-fast` default was
  replaced. Narration before the first XML tag is dropped for every backend.

### Security
- Generators run read-only wherever the CLI allows it:
  - claude: tools disabled;
  - codex: `--sandbox read-only`;
  - cursor: `--mode ask`;
  - copilot: shell/write denied, no `--allow-all-tools`;
  - cline: `--plan`;
  - gemini/qwen: no auto-approval;
  - kiro: tools not pre-trusted.
- Model-id sanitising closes an injection path through `model:` tokens.

## [1.0.0] — 2026-07-09

Initial public release.

### Added
- Agent skill package at `skills/prompt-improver/` ([Agent Skills](https://agentskills.io/) format)
- Claude Code marketplace packaging (`.claude-plugin/`, `plugins/prompt-improver/`)
- Portable generator scripts: assemble, generate, validate, multi-CLI backends
- Settings layers (defaults, user, project, env)
- Improvement-only generator contract
- Offline smoke tests (`tests/smoke-test.sh`) and GitHub Actions CI
- Prompting references, before/after examples, validation fixtures

### Install
```bash
npx skills add -g owenob1/prompt-improver
```
