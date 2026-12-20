#!/usr/bin/env bash
# bench/gepa/gepa.sh — GEPA-style reflective optimisation of one skill component, scored by bench/.
#
#   GEPA_TARGET=assets/generation-agent-prompt.md  component to evolve (relative to the skill)
#   GEPA_ROUNDS=4            reflection rounds
#   GEPA_BATCH=6             corpus cases per minibatch (sampled deterministically)
#   GEPA_SEED=1              seed for the minibatch and parent choice
#   GEPA_REFLECT_CMD="claude -p --tools \"\" --output-format text --no-session-persistence --permission-mode dontAsk --model opus"   reads the reflection prompt on stdin, prints the new component
#   GEPA_OUT=bench/results/gepa-<timestamp>      output root (must not be inside the skill)
#   GEPA_JOBS=4              parallel generations and judgements (passed to bench/run.sh and bench/judge.sh)
#   GEPA_DRY_RUN=1           print the plan and the first reflection prompt, call no model
#
# Each round: pick a parent from the Pareto front, ask the reflection model for a revised
# component, copy the skill tree to cand-N with the component replaced, run bench/run.sh on
# the minibatch, and judge cand-N against its parent with bench/judge.sh (REASON enabled).
# A candidate is kept on the front if it wins at least one case and no other front member
# wins every case it wins. Best = front member with the largest net (wins - losses).
#
# Never writes to the skill tree. Output: GEPA_OUT/{front.jsonl,records.jsonl,best.md,report.md}.
# Each reflection/generation/judge call is a model call: cost per round is roughly
# batch generations + 2 x batch judgements + 1 reflection.

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BENCH="$(cd "$HERE/.." && pwd)"
REPO="$(cd "$BENCH/.." && pwd)"
SKILL="$REPO/skills/prompt-improver"
CORPUS="$BENCH/corpus.jsonl"

TARGET="${GEPA_TARGET:-assets/generation-agent-prompt.md}"
ROUNDS="${GEPA_ROUNDS:-4}"
BATCH="${GEPA_BATCH:-6}"
SEED="${GEPA_SEED:-1}"
REFLECT="${GEPA_REFLECT_CMD:-claude -p --tools \"\" --output-format text --no-session-persistence --permission-mode dontAsk --model opus}"
OUT="${GEPA_OUT:-$BENCH/results/gepa-$(date +%Y%m%d-%H%M%S)}"
JOBS="${GEPA_JOBS:-4}"
DRY="${GEPA_DRY_RUN:-}"

die() { echo "gepa: $*" >&2; exit 1; }

command -v jq >/dev/null 2>&1 || die "jq is required"
[[ "$ROUNDS" =~ ^[1-9][0-9]*$ ]] || die "GEPA_ROUNDS must be a positive integer"
[[ "$BATCH" =~ ^[1-9][0-9]*$ ]] || die "GEPA_BATCH must be a positive integer"
case "$TARGET" in
  /*|*..*) die "GEPA_TARGET must be a relative path inside the skill: $TARGET" ;;
esac
[ -f "$SKILL/$TARGET" ] || die "no such component: $SKILL/$TARGET"
[ -f "$CORPUS" ] || die "missing $CORPUS"

mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
case "$OUT/" in
  "$SKILL/"*) die "GEPA_OUT must not be inside the skill tree" ;;
esac
[ -e "$OUT/cand-0" ] && die "$OUT already holds a run; pick a new GEPA_OUT"
RES="$OUT/results"
LOG="$OUT/logs"
FB="$OUT/feedback"
RF="$OUT/reflect"
mkdir -p "$RES" "$LOG" "$FB" "$RF"

# Minibatch: rank corpus ids by cksum(SEED:id), take the first BATCH. Same seed, same batch.
BATCH_IDS=$(jq -r .id "$CORPUS" | while IFS= read -r id; do
  printf '%s %s\n' "$(printf '%s:%s' "$SEED" "$id" | cksum | awk '{print $1}')" "$id"
done | sort -k1,1n -k2,2 | awk -v n="$BATCH" 'NR <= n { print $2 }' | tr '\n' ' ' | sed 's/ *$//')
[ -n "$BATCH_IDS" ] || die "corpus is empty"
IDS_JSON=$(for id in $BATCH_IDS; do printf '%s\n' "$id"; done | jq -Rsc 'split("\n") | map(select(. != ""))')

# Fill a reflection template. Values are inserted line-wise by awk so that multi-line
# components and feedback survive, and no sed/bash replacement escaping is involved.
render_reflect() { # <parent-dir> <feedback-file> <out-file>
  local comp="$1/$TARGET" fb="$2" dst="$3"
  awk -v comp="$comp" -v fb="$fb" -v target="$TARGET" '
    function dump(f,   l) { while ((getline l < f) > 0) print l; close(f) }
    $0 == "@@COMPONENT@@" { dump(comp); next }
    $0 == "@@FEEDBACK@@"  { dump(fb); next }
    $0 == "@@TARGET@@"    { print target; next }
    { print }
  ' "$HERE/reflect-prompt.md" >"$dst"
}

# Feedback for a candidate: judge reasons where it lost to its parent, plus validator warnings
# on its spec for every batch case. The seed has no judge history, so its feedback is warnings only.
make_feedback() { # <cand> <parent-or-empty> <out-file>
  local cand="$1" parent="$2" dst="$3" id reason warns jud
  : >"$dst"
  jud="$RES/$cand/judgements-vs-$parent.jsonl"
  for id in $BATCH_IDS; do
    if [ -n "$parent" ] && [ -s "$jud" ]; then
      reason=$(jq -r --arg id "$id" 'select(.id == $id and .result == "loss") | (.reason // "no reason given")' "$jud" | awk 'NR == 1' || true)
      if [ -n "$reason" ]; then
        printf 'JUDGE %s: this component produced a spec that lost to its parent. Reason: %s\n' "$id" "$reason" >>"$dst"
      fi
    fi
    if [ -s "$RES/$cand/$id.xml" ]; then
      warns=$(bash "$SKILL/scripts/validate-prompt.sh" "$RES/$cand/$id.xml" 2>/dev/null | grep '^WARN' || true)
      if [ -n "$warns" ]; then
        while IFS= read -r w; do printf 'VALIDATOR %s: %s\n' "$id" "${w#WARN: }" >>"$dst"; done <<<"$warns"
      fi
    fi
  done
  [ -s "$dst" ] || printf '(no judge losses or validator warnings recorded for this component on the sample)\n' >"$dst"
}

# Score a candidate's judgement file into one record: per-case score in [0,1] (win=1, tie=0.5, loss=0,
# averaged over both orders; errors excluded), plus win/loss/tie counts and net.
score_record() { # <cand> <parent> <round> <status>
  local jud="$RES/$1/judgements-vs-$2.jsonl"
  if [ -s "$jud" ]; then
    jq -cs --arg c "$1" --arg p "$2" --argjson r "$3" --arg s "$4" '
      map(select(.result != "error")) | group_by(.id)
      | map({key: .[0].id, value: ((map(if .result == "win" then 1 elif .result == "tie" then 0.5 else 0 end) | add) / length)})
      | from_entries as $pc
      | {candidate: $c, parent: (if $p == "" then null else $p end), round: $r, status: $s, per_case: $pc,
         wins: ($pc | [.[] | select(. > 0.5)] | length),
         losses: ($pc | [.[] | select(. < 0.5)] | length),
         ties: ($pc | [.[] | select(. == 0.5)] | length)}
      | .net = (.wins - .losses)' "$jud"
  else
    jq -cn --arg c "$1" --arg p "$2" --argjson r "$3" --arg s "$4" \
      '{candidate: $c, parent: (if $p == "" then null else $p end), round: $r, status: $s, per_case: {}, wins: 0, losses: 0, ties: 0, net: 0}'
  fi
}

# Pareto front: the seed (cand-0) plus every candidate with at least one win that no other
# winning candidate dominates (>= on every batch case, > on one).
FRONT_JQ='
  def dom($x; $y): ([range(0; $x | length) as $k | $x[$k] >= $y[$k]] | all)
                   and ([range(0; $x | length) as $k | $x[$k] > $y[$k]] | any);
  map(. + {vec: [$ids[] as $i | (.per_case[$i] // 0)]}) as $v
  | ($v | map(select(.candidate == "cand-0"))) as $seed
  | ($v | map(select(.wins > 0))) as $w
  | ($w | map(. as $b | select([$w[] | select(.candidate != $b.candidate) | select(dom(.vec; $b.vec))] | length == 0))) as $nd
  | ($seed + $nd) | map(del(.vec)) | .[]'

rebuild_front() {
  jq -c --argjson ids "$IDS_JSON" -s "$FRONT_JQ" "$OUT/records.jsonl" >"$OUT/front.jsonl.tmp"
  mv "$OUT/front.jsonl.tmp" "$OUT/front.jsonl"
}

run_and_judge() { # <cand> <parent-or-empty>
  local cand="$1" parent="$2"
  BENCH_LABEL="$cand" BENCH_SKILL="$OUT/$cand" BENCH_OUT="$RES" BENCH_IDS="$BATCH_IDS" BENCH_JOBS="$JOBS" \
    bash "$BENCH/run.sh" 2>"$LOG/run-$cand.log"
  if [ -n "$parent" ]; then
    BENCH_BASE="$parent" BENCH_CAND="$cand" BENCH_OUT="$RES" BENCH_IDS="$BATCH_IDS" BENCH_JOBS="$JOBS" \
      BENCH_JUDGE_REASON=1 bash "$BENCH/judge.sh" 2>"$LOG/judge-$cand.log"
  fi
}

# Seed: copy of the skill tree, unchanged. Generated and recorded as the root of the front.
cp -R "$SKILL" "$OUT/cand-0"
N=0

if [ -n "$DRY" ]; then
  make_feedback cand-0 "" "$FB/cand-0.txt"
  render_reflect "$SKILL" "$FB/cand-0.txt" "$RF/dry-run-round-1.prompt"
  {
    echo "GEPA dry run (no model calls)"
    echo "target:    $TARGET"
    echo "rounds:    $ROUNDS"
    echo "batch:     $BATCH_IDS"
    echo "seed:      $SEED"
    echo "reflect:   $REFLECT"
    echo "out:       $OUT"
    echo "model calls, upper bound: $(( BATCH + ROUNDS * (BATCH + 2 * BATCH + 1) )) (seed run, then per round run + 2 judgements per case + reflection)"
    echo "first reflection prompt: $RF/dry-run-round-1.prompt"
  } | tee "$OUT/plan.txt"
  exit 0
fi

# Seed run (no judge: it is the baseline every candidate is judged against).
run_and_judge cand-0 ""
score_record cand-0 "" 0 seed >"$OUT/records.jsonl"
make_feedback cand-0 "" "$FB/cand-0.txt"
rebuild_front

for ((round = 1; round <= ROUNDS; round++)); do
  # Parent: deterministic pick from the current front.
  names=$(jq -r .candidate "$OUT/front.jsonl")
  count=$(printf '%s\n' "$names" | awk 'END { print NR }')
  pick=$(( $(printf '%s:%s' "$SEED" "$round" | cksum | awk '{print $1}') % count + 1 ))
  parent=$(printf '%s\n' "$names" | awk -v k="$pick" 'NR == k')
  echo "round $round: parent $parent" >&2

  N=$((N + 1))
  cand="cand-$N"
  rprompt="$RF/$cand.prompt"
  rout="$RF/$cand.out"
  render_reflect "$OUT/$parent" "$FB/$parent.txt" "$rprompt"
  rc=0
  bash -c "$REFLECT" <"$rprompt" >"$rout" 2>"$LOG/reflect-$cand.log" || rc=$?
  # Strip one wrapping code fence if the model added one.
  sed -i.bak -e '1{/^```/d;}' -e '${/^```[[:space:]]*$/d;}' "$rout"
  rm -f "$rout.bak"

  if [ "$rc" -ne 0 ] || [ ! -s "$rout" ] || cmp -s "$rout" "$OUT/$parent/$TARGET"; then
    reason="reflection failed (rc=$rc)"
    [ "$rc" -eq 0 ] && reason="reflection returned no change"
    jq -cn --arg c "$cand" --arg p "$parent" --argjson r "$round" --arg s "discarded: $reason" \
      '{candidate: $c, parent: $p, round: $r, status: $s, per_case: {}, wins: 0, losses: 0, ties: 0, net: 0}' >>"$OUT/records.jsonl"
    echo "round $round: $cand discarded ($reason)" >&2
    continue
  fi

  mkdir -p "$OUT/$cand"
  cp -R "$SKILL/." "$OUT/$cand/"
  cp "$rout" "$OUT/$cand/$TARGET"

  run_and_judge "$cand" "$parent"
  score_record "$cand" "$parent" "$round" evaluated >>"$OUT/records.jsonl"
  make_feedback "$cand" "$parent" "$FB/$cand.txt"
  rebuild_front
  echo "round $round: $cand vs $parent: $(tail -n 1 "$OUT/records.jsonl" | jq -r '"wins \(.wins) losses \(.losses) ties \(.ties) net \(.net)"')" >&2
done

# Best: front member with the largest net against its own parent. Ties go to the later round.
best=$(jq -rs 'map(select(.net > 0)) | sort_by([.net, .round]) | last | .candidate // "cand-0"' "$OUT/front.jsonl")
cp "$OUT/$best/$TARGET" "$OUT/best.md"

{
  echo "# GEPA report"
  echo
  echo "- target: \`$TARGET\`"
  echo "- rounds: $ROUNDS, minibatch ($BATCH_IDS), seed $SEED"
  echo "- reflection command: \`$REFLECT\`"
  echo "- judge model: \`${BENCH_JUDGE_MODEL:-opus}\` (both orders, reasons on)"
  echo "- best: \`$best\`"
  echo
  echo "## Rounds"
  echo
  echo "| round | candidate | parent | status | wins | losses | ties | net |"
  echo "|---|---|---|---|---|---|---|---|"
  jq -r '"| \(.round) | \(.candidate) | \(.parent // "-") | \(.status) | \(.wins) | \(.losses) | \(.ties) | \(.net) |"' "$OUT/records.jsonl"
  echo
  echo "## Pareto front"
  echo
  jq -r '"- \(.candidate) (parent \(.parent // "-"), wins \(.wins), losses \(.losses), net \(.net))"' "$OUT/front.jsonl"
  echo
  echo "## Diff: original vs best"
  echo
  echo '```diff'
  { diff -u -L "original/$TARGET" -L "best/$TARGET" "$SKILL/$TARGET" "$OUT/best.md" || true; }
  echo '```'
} >"$OUT/report.md"

echo "" >&2
echo "best: $best -> $OUT/best.md" >&2
echo "report: $OUT/report.md" >&2
echo "front: $OUT/front.jsonl" >&2
echo "To adopt (not done automatically; review the diff first):" >&2
echo "  cp '$OUT/best.md' '$SKILL/$TARGET'" >&2
