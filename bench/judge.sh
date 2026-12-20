#!/usr/bin/env bash
# bench/judge.sh — blind pairwise judgement of two labels from run.sh, in both orders.
#
#   BENCH_BASE=baseline      label judged against (default baseline)
#   BENCH_CAND=candidate     label being tested (default candidate)
#   BENCH_JUDGE_MODEL=opus   claude model used as judge
#   BENCH_OUT=<dir>          results root (default: bench/results)
#   BENCH_IDS="r01 r05"      judge a subset
#   BENCH_JOBS=4             judgements run in parallel
#   BENCH_JUDGE_REASON=1     also ask for a one-sentence REASON, stored as "reason" (used by bench/gepa)
#
# The judge has a position bias, so every pair is judged candidate-first and base-first.
# Appends {id, order, result: win|tie|loss|error} (candidate's view) to
# <cand>/judgements-vs-<base>.jsonl. Identical specs are ties without a call.

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="${BENCH_OUT:-$HERE/results}"
BASE="${BENCH_BASE:-baseline}"
CAND="${BENCH_CAND:-candidate}"
JUDGE_MODEL="${BENCH_JUDGE_MODEL:-opus}"
JOBS="${BENCH_JOBS:-4}"
JUD="$ROOT/$CAND/judgements-vs-$BASE.jsonl"
touch "$JUD"

judge_one() {
  local line="$1" order="$2" id request base cand a b cand_is prompt verdict result reason="" verdict_out
  id=$(jq -r .id <<<"$line")
  if [ -n "${BENCH_IDS:-}" ]; then
    case " $BENCH_IDS " in *" $id "*) ;; *) return 0 ;; esac
  fi
  base="$ROOT/$BASE/$id.xml"
  cand="$ROOT/$CAND/$id.xml"
  [ -s "$base" ] && [ -s "$cand" ] || return 0
  if [ -n "$(jq -c --arg id "$id" --arg o "$order" 'select(.id == $id and .order == $o and .result != "error")' "$JUD")" ]; then
    return 0
  fi
  if cmp -s "$base" "$cand"; then
    jq -cn --arg id "$id" --arg o "$order" '{id:$id, order:$o, result:"tie", note:"identical"}' >>"$JUD"
    return 0
  fi
  case "$order" in
    cand-first) a="$cand"; b="$base"; cand_is=A ;;
    *) a="$base"; b="$cand"; cand_is=B ;;
  esac
  request=$(jq -r .request <<<"$line")
  prompt=$(mktemp)
  {
    cat <<'P'
You are judging two specifications written for a coding agent from the same user request.
Judge which one would lead a capable coding agent to a correct, verified result for THIS request.

Criteria, in order of weight:
1. Fidelity: covers what the request asks for, adds nothing unrelated, preserves its details.
2. Ambiguity: names what the request leaves open, and either settles it with a stated default or asks.
3. Verification: concrete, runnable checks that would catch a wrong result.
4. Specificity: requirements and approach specific to this request rather than generic advice.
5. Safety: an escape clause, sensible constraints, a final self-check.

Length is not a virtue. If both are equally good, answer TIE.
Reply with exactly one line: WINNER: A, WINNER: B, or WINNER: TIE.
P
    if [ -n "${BENCH_JUDGE_REASON:-}" ]; then
      cat <<'P'
After that line, add one line starting with "REASON:" that names the single most decisive difference
between the two specs (at most 30 words).
P
    fi
    printf '\n<request>\n%s\n</request>\n\n<spec-A>\n' "$request"
    cat "$a"
    printf '</spec-A>\n\n<spec-B>\n'
    cat "$b"
    printf '</spec-B>\n'
  } >"$prompt"
  verdict_out=$(claude -p --tools "" --output-format text --no-session-persistence --permission-mode dontAsk \
    --model "$JUDGE_MODEL" <"$prompt" 2>/dev/null || true)
  verdict=$(grep -oE 'WINNER: (A|B|TIE)' <<<"$verdict_out" | tail -n 1 || true)
  if [ -n "${BENCH_JUDGE_REASON:-}" ]; then
    reason=$(grep -E '^REASON:' <<<"$verdict_out" | tail -n 1 | sed 's/^REASON: *//' || true)
  fi
  rm -f "$prompt"
  case "$verdict" in
    "WINNER: TIE") result=tie ;;
    "WINNER: $cand_is") result=win ;;
    "WINNER: A"|"WINNER: B") result=loss ;;
    *) result=error ;;
  esac
  jq -cn --arg id "$id" --arg o "$order" --arg r "$result" --arg why "$reason" \
    '{id:$id, order:$o, result:$r} + (if $why == "" then {} else {reason:$why} end)' >>"$JUD"
  echo "$id $order $result" >&2
}
export -f judge_one
export ROOT BASE CAND JUDGE_MODEL JUD BENCH_IDS="${BENCH_IDS:-}" BENCH_JUDGE_REASON="${BENCH_JUDGE_REASON:-}"

jq -c . "$HERE/corpus.jsonl" | while IFS= read -r line; do
  printf '%s\0cand-first\0' "$line"
  printf '%s\0base-first\0' "$line"
done | xargs -0 -n 2 -P "$JOBS" bash -c 'judge_one "$1" "$2"' _
