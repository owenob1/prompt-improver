# Contributor notes (not a skill)

This repository packages **prompt-improver** as an [Agent Skill](https://agentskills.io/).

- Canonical skill lives in `skills/prompt-improver/`.
- Do not put installable skill content at the repo root.
- Claude marketplace entry: `.claude-plugin/marketplace.json` → `plugins/prompt-improver/`.
- The plugin skill path is a symlink to the canonical skill folder.
- Offline checks: `bash tests/smoke-test.sh`.
- Prefer short root README; deep prompting material stays in `skills/prompt-improver/references/`.

<!-- overlane-rules:begin rev=7d5dee086bb7 digest=860141042b824878 -->
<!-- Generated from .overlane/rules.md. Edit that file, then run `overlane rules sync`. A hand edit in this region is reported as drift. -->

# Project rules

- Run the project's own checks before every push and fix what they report.
- Never write credentials to files, commits, logs or messages; keep them in the platform's secret store.
- Keep each commit to one change, with a message that says what and why.
- Do not add agent signature lines to commits or pull request descriptions.
<!-- overlane-rules:end -->
