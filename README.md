<div align="center">

# /prompt-improver

**Turn vague agent prompts into precise, verifiable specs — then run them.**

<br />

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)
[![CI](https://github.com/owenob1/prompt-improver/actions/workflows/ci.yml/badge.svg)](https://github.com/owenob1/prompt-improver/actions/workflows/ci.yml)
[![Agent Skills](https://img.shields.io/badge/Agent%20Skills-compatible-blue)](https://agentskills.io/)
[![GitHub stars](https://img.shields.io/github/stars/owenob1/prompt-improver?style=social)](https://github.com/owenob1/prompt-improver/stargazers)

<br />

[Features](#-features) ·
[Install](#-install) ·
[Usage](#-usage) ·
[Models](#-default-generator-models) ·
[How it works](#-how-it-works) ·
[Advanced](#-advanced) ·
[Contributing](#-contributing) ·
[Full model list](./skills/prompt-improver/references/models-supported.md) ·
[Custom backends](./docs/CUSTOM-BACKENDS.md)

</div>

---

## ✨ Features

| | |
|:--|:--|
| **Headless generation** | Improves prompts in a separate model call — not by grinding the host agent session |
| **Improvement-only** | Generator never implements your feature; it only rewrites the request |
| **Execute or plan** | Run immediately, or review the XML first |
| **Asks before guessing** | Each spec audits the request's gaps into `<assumptions>`; two or more open questions are put to you before any work starts |
| **Target-aware** | `target:<id>` tunes the spec for the model that will carry it out (Claude, GPT or Gemini notes) |
| **Any model override** | `model:fable`, `model:sonnet`, `model:gpt-6-sol`, … — routes to the right CLI when installed |
| **Cross-host / cross-CLI** | Claude host + GPT generator, Grok host + Claude generator — OK if that CLI is on PATH |
| **Portable skill** | [Agent Skills](https://agentskills.io/) format · [skills.sh](https://skills.sh) · Claude marketplace |

---

## 📦 Install

**Recommended**

```bash
npx skills add -g owenob1/prompt-improver
```

<details>
<summary><strong>Other install options</strong></summary>

<br>

**Project only**

```bash
npx skills add owenob1/prompt-improver
```

**Claude Code — add marketplace**

```text
/plugin marketplace add owenob1/prompt-improver
```

**Claude Code — install plugin**

```text
/plugin install prompt-improver@prompt-improver
```

**Manual (clone + copy)**

```bash
git clone https://github.com/owenob1/prompt-improver.git && cp -R prompt-improver/skills/prompt-improver ~/.claude/skills/prompt-improver
```

</details>

---

## 🚀 Usage

```bash
# Improve + execute (default)
/prompt-improver "Fix the flaky auth tests"

# Improve only — review the XML before running
/prompt-improver plan "Fix the flaky auth tests"

# Use a specific generator model for this run
/prompt-improver model:fable-5 "Fix the flaky auth tests"
```

| Flag | Effect |
|------|--------|
| *(none)* | Improve headlessly, then **execute** |
| `plan` | Improve headlessly, **show** XML, wait |
| `model:<id>` | Override generator model for this run (any family / future ID) |
| `target:<id>` | Model that will carry out the spec; adds that family's prompting notes |

---

## 🔌 Hosted MCP server

For clients that can't run the skill's scripts (claude.ai, IDE chat panes, other agents), `mcp/` is a Cloudflare Worker that serves the same rules over MCP (spec 2026-07-28, with 2025-era clients served statelessly).

```bash
claude mcp add --transport http prompt-improver https://prompt-improver.oweninnes.com/mcp
```

The server does not call a model. The agent that connects to it writes the spec, and the server checks it:

1. `improve_prompt`: returns the generation instructions the headless generator would get, plus a handle. If `mode` is missing, the server asks the user through elicitation, or defaults to `plan`.
2. The agent writes the XML spec.
3. `validate_prompt`: runs the same checks as `validate-prompt.sh`. It then tells the agent what to do next: fix and re-validate (up to three attempts), show the spec (`plan`), or carry it out (`execute`).

The server also serves an info page at [prompt-improver.oweninnes.com](https://prompt-improver.oweninnes.com/) (`site/`, Astro + shadcn/ui). The page asks search engines not to index it and blocks known crawlers. It also serves an `improve` prompt and publishes the workflow as a skill at `skill://prompt-improver/SKILL.md` (MCP Skills extension). No account is needed. To create API tokens (Context7-style `Authorization: Bearer pi_…`), save defaults, use `web_search` or sign in over OAuth, sign in with a passkey at [/account](https://prompt-improver.oweninnes.com/account). The homepage also lets you try it in the browser. For deployment and settings, see [mcp/README.md](./mcp/README.md).

---

## 🧠 Default generator models

| Backend CLI | Default model | Notes |
|-------------|---------------|--------|
| `claude` | `opus` → Opus 5.5 | Alias tracks the newest Opus; `model:sonnet` for cheaper runs |
| `codex` | `gpt-6-sol` | GPT-6 Sol |
| `grok` | `grok-4.7` | Grok 4.7 |
| `gemini` | `gemini-3.8-flash` | Paid API keys / Code Assist; personal accounts use `agy` |
| `agy`, `copilot`, `cursor`, `opencode`, `cline`, `qwen`, `droid`, `amp`, `kimi`, `kiro` | CLI default | Pin with `default_models.<cli>` |

**Default pick:** host CLI + that CLI’s default (Claude→`opus`, Codex→`gpt-6-sol`, Grok→`grok-4.7`, …) — not first-on-PATH.  
**Override:** `model:` → env/settings.model → routes by model family when that CLI is installed.

<details>
<summary><strong>Recognized models & aliases</strong></summary>

<br>

Pass full IDs or short aliases. **Unknown future IDs pass through** (e.g. `gpt-6-sol-pro`, `grok-4.8`) and still route by family prefix.

| Family | Examples (`model:…`) | Generator CLI |
|--------|----------------------|---------------|
| Claude | `fable`, `fable-5.1`, `opus`, `opus-5.5`, `sonnet`, `haiku`, `mythos`, `claude-*` | `claude` |
| Grok | `grok`, `grok-4.7`, `grok-4.6`, `grok-4.5`, `grok-build`, `grok-*` | `grok` |
| Gemini | `gemini`, `gemini-3.8-flash`, `gemini-pro` (3.1 Pro preview), `gemini-2.5-pro`, `gemini-*` | `gemini` |
| OpenAI / Codex | `codex`, `openai`, `gpt-6`, `gpt-6-sol`, `astra`, `luna`, `gpt-5.6-terra`, `gpt-5.5`, `o4-mini`, `gpt-*` | `codex` |

**Cross-host is fine:** Claude Code + `model:gpt-6-sol` uses **codex** if installed; Grok + `model:sonnet` / `model:fable` uses **claude** if installed.

</details>

<details>
<summary><strong>Access / rate-limit fallbacks</strong></summary>

<br>

If a model is unavailable, restricted, or out of usage, headless generation:

1. Walks the **model** cascade on the current CLI (first success wins)
2. On **account/org** limits, skips the rest of that CLI and tries the **next installed** generator
3. If every generator is limited → **host bounce**: the calling agent CLI finishes the user request in-session

| CLI | Fallback |
|-----|----------|
| Claude | requested → fable → opus → sonnet |
| Codex | requested → gpt-6-sol → gpt-6-luna → gpt-5.6-terra → gpt-5.5 |
| Grok | requested → grok-4.7 → grok-4.6 → grok-4.5 |
| Gemini | requested → gemini-3.1-pro-preview → gemini-3.8-flash → gemini-2.5-pro |

Limit messages are read from stdout **and** stderr; each CLI attempt is bounded by `generation.backend_timeout_secs` (default 300s).

</details>

**Full alias + cascade reference:** [models-supported.md](./skills/prompt-improver/references/models-supported.md) (also under `docs/MODELS.md`).

---

## ⚙️ How it works

<p align="center">
  <img src="docs/how-it-works.svg" alt="You → host agent → headless generator → XML spec → execute task" width="780" />
</p>

1. **Triage** — skip generation if the input is already a solid spec  
2. **Generate** — headless rewrite via `scripts/generate-prompt.sh` (model/backend resolved as above)  
3. **Validate** — structural checks  
4. **Execute or review** — host runs the plan (or shows it with `plan`)

---

## 🔧 Advanced

<details>
<summary><strong>Settings, presets, playbook, cost and hooks</strong></summary>

<br>

```bash
cd skills/prompt-improver
bash scripts/config.sh list                       # every setting, its value and which layer set it
bash scripts/config.sh preset apply --project fast  # fast | thorough | offline | ci
bash scripts/playbook.sh add "Use pnpm, never npm" # project rule added to every generation prompt
bash scripts/playbook.sh list                      # rules, plus candidates learned from warnings
```

- **Cost per run:** each generation attempt prints an estimated USD cost to stderr (`report_cost`), from the `model_pricing` table; `bench/report.sh` totals it per label.
- **Hooks:** `plugins/prompt-improver/hooks/hooks.json` installs two PreToolUse hooks: one blocks edits that delete assertions or add always-pass ones, one blocks writes to the globs listed in `.prompt-improver/protected-paths`. See `skills/prompt-improver/hooks/README.md`.
- **Prompt optimisation:** `bench/gepa/gepa.sh` evolves the generation prompt against the bench corpus (GEPA-style reflect and select). It writes candidates under `bench/results/` and never edits `skills/`.

</details>

<details>
<summary><strong>Standalone CLI (no agent skill)</strong></summary>

<br>

```bash
# Standalone: improve only (plan mode), default generator model
bash skills/prompt-improver/scripts/standalone-improve.sh "Fix the flaky auth tests" plan

# Same, but force Fable as the generator
bash skills/prompt-improver/scripts/standalone-improve.sh "Fix the flaky auth tests" plan fable-5

# Lower-level generate script (same flags the skill uses headlessly)
bash skills/prompt-improver/scripts/generate-prompt.sh \
  --mode plan \
  --raw-input "Fix the flaky auth tests" \
  --model fable-5
```

</details>

<details>
<summary><strong>Settings</strong></summary>

<br>

```bash
mkdir -p ~/.config/prompt-improver
cp skills/prompt-improver/config/settings.example.json \
  ~/.config/prompt-improver/settings.json
# Keys starting with // are comments (safe to leave or delete)
```

| Key / env | Purpose |
|-----------|---------|
| `model` / `PROMPT_IMPROVER_MODEL` | Force one generator model |
| `default_models` | Per-backend defaults |
| `backend` / `PROMPT_IMPROVER_BACKEND` | `auto` (host-matched), `claude`, `codex`, `grok`, `gemini`, `agy`, `copilot`, `cursor`, `opencode`, `cline`, `qwen`, `droid`, `amp`, `kimi`, `kiro` |
| `custom_command` / `PROMPT_IMPROVER_CUSTOM_COMMAND` | Any CLI: prompt on stdin → improved text on stdout |
| `model_aliases` | Extend/override short names → model IDs |
| `model_fallback_chains` | Custom rate-limit cascades |
| `backend_commands` | Custom CLI invoke templates |
| `generation` | Materials paths, output contract, **deterministic context** (no AI grep/glob) |

Runtime tables (aliases, cascades, host detection, generation materials, …) ship in `config/runtime-defaults.json` and are fully overridable. Full guide: [docs/CUSTOM-BACKENDS.md](./docs/CUSTOM-BACKENDS.md).

</details>

<details>
<summary><strong>Repository layout</strong></summary>

<br>

```text
skills/prompt-improver/   # installable skill
plugins/prompt-improver/  # Claude Code plugin
.claude-plugin/           # marketplace catalog
tests/                    # smoke tests
```

</details>

<details>
<summary><strong>Security</strong></summary>

<br>

Scripts under `skills/prompt-improver/scripts/` run shell and may invoke coding CLIs. Review before install.

Generator CLIs run with tools disabled or read-only wherever the CLI allows it (claude `--tools ""`, codex `--sandbox read-only`, cursor `--mode ask`, copilot with shell/write denied, cline `--plan`, gemini/qwen without auto-approval). `kimi -p` auto-approves tools, so kimi is never used as an automatic fallback. Model ids are restricted to plain id characters before they reach a command line.

</details>

---

## 🤝 Contributing

```bash
bash tests/smoke-test.sh
```

[CONTRIBUTING.md](./CONTRIBUTING.md) · [Roadmap](./docs/ROADMAP.md)

---

## 📄 License

[MIT](./LICENSE) © [owenob1](https://github.com/owenob1)
