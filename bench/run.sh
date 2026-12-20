#!/usr/bin/env bash
# bench/run.sh — run the corpus through generate-prompt.sh and record each spec.
#
#   BENCH_LABEL=baseline     results go to $BENCH_OUT/<label>/ (required)
#   BENCH_SKILL=<dir>        skill tree to run (default: this repo's skills/prompt-improver);
#                            point it at a worktree of main to record a baseline
#   BENCH_CWD=<repo>         project the requests are about (default: this repo)
#   BENCH_OUT=<dir>          results root (default: bench/results, gitignored)
#   BENCH_IDS="r01 r05"      run a subset
#   BENCH_JOBS=4             requests run in parallel
#   BENCH_FORCE=1            re-run cases that already have a result
#
# Needs jq and a generator CLI on PATH. Writes <label>/<id>.xml|.err and one JSON line
# per case to <label>/runs.jsonl: {id, kind, rc, ms, valid, warnings}.

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/.." && pwd)"
LABEL="${BENCH_LABEL:?set BENCH_LABEL, e.g. baseline or candidate}"
SKILL="${BENCH_SKILL:-$REPO/skills/prompt-improver}"
CWD="${BENCH_CWD:-$REPO}"
OUT="${BENCH_OUT:-$HERE/results}/$LABEL"
JOBS="${BENCH_JOBS:-4}"
mkdir -p "$OUT"

run_one() {
  local line="$1" id kind req xml err cost rc t0 ms usd valid warnings vout
  id=$(jq -r .id <<<"$line")
  kind=$(jq -r .kind <<<"$line")
  if [ -n "${BENCH_IDS:-}" ]; then
    case " $BENCH_IDS " in *" $id "*) ;; *) return 0 ;; esac
  fi
  xml="$OUT/$id.xml"
  err="$OUT/$id.err"
  if [ -s "$xml" ] && [ -z "${BENCH_FORCE:-}" ]; then
    return 0
  fi
  req=$(mktemp)
  jq -r .request <<<"$line" >"$req"
  cost="$OUT/$id.cost.jsonl"
  rm -f "$cost"
  t0=$(date +%s)
  rc=0
  PROMPT_IMPROVER_COST_LOG="$cost" bash "$SKILL/scripts/generate-prompt.sh" --mode plan --cwd "$CWD" --raw-input-file "$req" \
    >"$xml" 2>"$err" </dev/null || rc=$?
  ms=$(( ($(date +%s) - t0) * 1000 ))
  rm -f "$req"
  # Cost of this case: sum of priced attempts from the cost log (null when none priced).
  usd=null
  if [ -f "$cost" ]; then
    usd=$(jq -s '[.[].usd | numbers] | if length == 0 then null else (add * 1000000 | round) / 1000000 end' "$cost" 2>/dev/null || echo null)
  fi
  valid=false
  warnings=0
  if [ "$rc" -eq 0 ] || [ "$rc" -eq 4 ]; then
    # Always score with this tree's validator, so baseline and candidate are held to the same rules.
    vout=$(bash "$REPO/skills/prompt-improver/scripts/validate-prompt.sh" "$xml" 2>&1 || true)
    [[ "$vout" == *"VALIDATION: PASS"* ]] && valid=true
    warnings=$(grep -c '^WARN' <<<"$vout" || true)
  fi
  jq -cn --arg id "$id" --arg kind "$kind" --argjson rc "$rc" --argjson ms "$ms" \
    --argjson valid "$valid" --argjson warnings "${warnings:-0}" --argjson usd "$usd" \
    '{id:$id, kind:$kind, rc:$rc, ms:$ms, valid:$valid, warnings:$warnings, usd:$usd}' >>"$OUT/runs.jsonl"
  echo "$LABEL $id rc=$rc ${ms}ms valid=$valid" >&2
}
export -f run_one
export OUT SKILL CWD LABEL REPO BENCH_IDS="${BENCH_IDS:-}" BENCH_FORCE="${BENCH_FORCE:-}"

# One request per line, NUL-separated so multi-line requests survive xargs.
# No -I: BSD xargs caps a -I replacement at 255 bytes ("cannot be assembled").
jq -c . "$HERE/corpus.jsonl" | tr '\n' '\0' | xargs -0 -n 1 -P "$JOBS" bash -c 'run_one "$1"' _
