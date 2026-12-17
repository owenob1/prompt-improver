#!/usr/bin/env bash
# bench/report.sh — markdown summary of run.sh and judge.sh results.
#
#   BENCH_BASE=baseline  BENCH_CAND=candidate  BENCH_OUT=<dir>
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="${BENCH_OUT:-$HERE/results}"
BASE="${BENCH_BASE:-baseline}"
CAND="${BENCH_CAND:-candidate}"

echo "| label | n | p50 | valid | mean warnings |"
echo "|---|---|---|---|---|"
for label in "$BASE" "$CAND"; do
  runs="$ROOT/$label/runs.jsonl"
  [ -s "$runs" ] || continue
  jq -rs --arg l "$label" '
    (map(.ms) | sort | .[((length - 1) / 2 | floor)] / 1000) as $p50
    | "| \($l) | \(length) | \($p50)s | \(map(select(.valid)) | length)/\(length) | \((map(.warnings) | add) / length * 10 | round / 10) |"
  ' "$runs"
done

jud="$ROOT/$CAND/judgements-vs-$BASE.jsonl"
if [ -s "$jud" ]; then
  echo
  jq -rs --arg c "$CAND" --arg b "$BASE" '
    map(select(.result != "error")) as $j
    | "\($c) vs \($b), both orders: \($j | map(select(.result == "win")) | length) win / \($j | map(select(.result == "tie")) | length) tie / \($j | map(select(.result == "loss")) | length) loss (\(length - ($j | length)) errors)"
  ' "$jud"
  echo
  echo "Per request (cand-first, base-first):"
  jq -rs 'group_by(.id)[] | "\(.[0].id): \(map(.order + "=" + .result) | join(" "))"' "$jud"
fi
