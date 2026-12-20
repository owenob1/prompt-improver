#!/usr/bin/env bash
# Repo-level smoke tests for marketplace layout + skill package integrity.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
SKILL="$ROOT/skills/prompt-improver"

PASS=0
FAIL=0
ok() { echo "  OK  $1"; PASS=$((PASS + 1)); }
bad() { echo "  FAIL $1"; FAIL=$((FAIL + 1)); }

echo "== prompt-improver repo smoke =="
echo "Root: $ROOT"
echo ""

# 1. Required marketplace layout
echo "[1] marketplace layout"
for p in \
  skills/prompt-improver/SKILL.md \
  .claude-plugin/marketplace.json \
  plugins/prompt-improver/.claude-plugin/plugin.json \
  LICENSE README.md
do
  if [ -e "$p" ]; then ok "exists $p"; else bad "missing $p"; fi
done

# Symlink or nested skill for Claude plugin
if [ -e plugins/prompt-improver/skills/prompt-improver/SKILL.md ]; then
  ok "plugin skill path resolves to SKILL.md"
else
  bad "plugin skill path missing SKILL.md"
fi

# 2. Frontmatter has name + description
echo ""
echo "[2] SKILL.md frontmatter"
if head -30 "$SKILL/SKILL.md" | grep -q '^name: *prompt-improver' \
  && head -40 "$SKILL/SKILL.md" | grep -q '^description:'; then
  ok "name and description present"
else
  bad "SKILL.md missing required frontmatter"
fi

# 3. Skill-internal smoke (scripts)
echo ""
echo "[3] skill package scripts"
if [ -x "$SKILL/scripts/smoke-test.sh" ] || [ -f "$SKILL/scripts/smoke-test.sh" ]; then
  if bash "$SKILL/scripts/smoke-test.sh"; then
    ok "skill scripts/smoke-test.sh"
  else
    bad "skill scripts/smoke-test.sh failed"
  fi
else
  bad "skill scripts/smoke-test.sh missing"
fi

# 4. skills CLI discovery (if available)
echo ""
echo "[4] npx skills discovery"
if command -v npx >/dev/null 2>&1; then
  LIST_OUT=$(npx --yes skills add "$ROOT" --list 2>&1 || true)
  if echo "$LIST_OUT" | grep -qi 'prompt-improver'; then
    ok "npx skills add . --list finds prompt-improver"
  else
    # Private clone / network quirks: still record output for CI logs
    echo "$LIST_OUT" | tail -20
    bad "npx skills did not list prompt-improver"
  fi
else
  echo "  SKIP npx not available"
fi

# 5. Plugin hooks.json: valid JSON, Edit|Write|MultiEdit matcher, every command script exists
echo ""
echo "[5] hooks.json"
HOOKS_JSON=plugins/prompt-improver/hooks/hooks.json
if ! command -v jq >/dev/null 2>&1; then
  echo "  SKIP jq not available"
elif ! jq -e . "$HOOKS_JSON" >/dev/null 2>&1; then
  bad "hooks.json is not valid JSON"
else
  ok "hooks.json is valid JSON"
  if jq -e '.hooks.PreToolUse[] | select(.matcher == "Edit|Write|MultiEdit")' "$HOOKS_JSON" >/dev/null 2>&1; then
    ok "PreToolUse matcher is Edit|Write|MultiEdit"
  else
    bad "PreToolUse matcher Edit|Write|MultiEdit missing"
  fi
  while IFS= read -r _cmd; do
    _path=${_cmd//\$\{CLAUDE_PLUGIN_ROOT\}/plugins/prompt-improver}
    if [ -x "$_path" ]; then ok "hook command exists and is executable: $_path"; else bad "hook command missing or not executable: $_path"; fi
  done < <(jq -r '.hooks | to_entries[] | .value[] | .hooks[] | .command' "$HOOKS_JSON")
fi

# 6. GEPA harness (bench/gepa) against stub CLIs in a temp dir
echo ""
echo "[6] gepa harness"
if bash -n bench/gepa/gepa.sh 2>/dev/null && command -v jq >/dev/null 2>&1; then
  GEPA_TMP=$(mktemp -d)
  mkdir -p "$GEPA_TMP/bin"
  cp "$SKILL/examples/fixtures/valid-prompt.xml" "$GEPA_TMP/bin/spec.xml"
  # Stub claude: judge (stdin has the judge preamble), reflection (stdin has the component block),
  # or generation. A spec carrying the marker is the "better" one; the judge prefers it.
  cat >"$GEPA_TMP/bin/claude" <<'STUB'
#!/usr/bin/env bash
dir="$(cd "$(dirname "$0")" && pwd)"
input=$(cat)
all="$input $*"
MARK="gepa-stub-revision"
case "$input" in
  *"You are judging two specifications"*)
    a=$(awk '/<spec-A>/{f=1;next} /<\/spec-A>/{f=0} f' <<<"$input")
    b=$(awk '/<spec-B>/{f=1;next} /<\/spec-B>/{f=0} f' <<<"$input")
    am=no; bm=no
    [[ "$a" == *"$MARK"* ]] && am=yes
    [[ "$b" == *"$MARK"* ]] && bm=yes
    if [ "$am" = yes ] && [ "$bm" = no ]; then echo "REASON: stub: A has the marker."; echo "WINNER: A"
    elif [ "$bm" = yes ] && [ "$am" = no ]; then echo "REASON: stub: B has the marker."; echo "WINNER: B"
    else echo "REASON: stub: alike."; echo "WINNER: TIE"; fi
    ;;
  *"<current-component>"*)
    comp=$(awk '/<current-component>/{f=1;next} /<\/current-component>/{f=0} f' <<<"$input")
    printf '%s\n' "$comp"
    if [[ "$comp" != *"$MARK"* ]]; then printf '<!-- %s -->\n' "$MARK"; fi
    ;;
  *)
    if [[ "$all" == *"$MARK"* ]]; then
      head -n 1 "$dir/spec.xml"; printf '  <!-- %s -->\n' "$MARK"; tail -n +2 "$dir/spec.xml"
    else
      cat "$dir/spec.xml"
    fi
    ;;
esac
STUB
  chmod +x "$GEPA_TMP/bin/claude"
  # Compare against the tree as it was before the run, so uncommitted edits elsewhere do not count.
  GEPA_BEFORE=$(git diff -- skills/ | cksum)
  if PATH="$GEPA_TMP/bin:$PATH" GEPA_ROUNDS=1 GEPA_BATCH=2 GEPA_OUT="$GEPA_TMP/out" \
      bash bench/gepa/gepa.sh >"$GEPA_TMP/gepa.log" 2>&1; then
    ok "gepa.sh GEPA_ROUNDS=1 GEPA_BATCH=2 ran against stub claude"
  else
    tail -20 "$GEPA_TMP/gepa.log"
    for f in "$GEPA_TMP"/out/logs/*.log; do
      [ -s "$f" ] && { printf '  --- %s\n' "${f##*/}"; tail -15 "$f"; }
    done
    bad "gepa.sh failed"
  fi
  [ -s "$GEPA_TMP/out/front.jsonl" ] && ok "front.jsonl written" || bad "front.jsonl missing"
  [ -s "$GEPA_TMP/out/best.md" ] && ok "best.md written" || bad "best.md missing"
  [ -s "$GEPA_TMP/out/report.md" ] && ok "report.md written" || bad "report.md missing"
  if [ "$(git diff -- skills/ | cksum)" = "$GEPA_BEFORE" ]; then ok "skill files unchanged by gepa"; else bad "gepa changed skills/"; fi
  rm -rf "$GEPA_TMP"
else
  bad "gepa harness: bash -n or jq unavailable"
fi

echo ""
echo "=============================="
echo "Results: $PASS passed, $FAIL failed"
if [ "$FAIL" -gt 0 ]; then
  exit 1
fi
echo "All repo smoke tests passed."
exit 0
