#!/usr/bin/env bash
# scripts/lib/cost.sh
# Token and USD estimates for generator attempts. Sourced, never executed.
#
# IMPORTANT: like settings.sh, this file must not assign SCRIPT_DIR.
# Needs pi_model_price from lib/settings.sh; sourced here when not loaded yet.

if ! declare -F pi_model_price >/dev/null 2>&1; then
  _PI_COST_LIB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  # shellcheck source=settings.sh
  source "$_PI_COST_LIB_DIR/settings.sh"
fi

# Estimated tokens for a file: ceil(bytes / 4). A missing file counts as 0.
pi_estimate_tokens() {
  local f="${1:-}" bytes=0
  if [ -n "$f" ] && [ -f "$f" ]; then
    bytes=$(wc -c <"$f" | tr -d '[:space:]')
  fi
  printf '%s\n' "$(( (bytes + 3) / 4 ))"
}

# USD for <in_tokens> input and <out_tokens> output at <model>'s price.
# Prints the amount with <decimals> places (default 4). Prints nothing and
# returns 1 when the model has no price.
pi_estimate_cost() {
  local model="${1:-}" in_tok="${2:-0}" out_tok="${3:-0}" decimals="${4:-4}" price fmt
  price=$(pi_model_price "$model")
  [ -n "$price" ] || return 1
  fmt="%.${decimals}f"
  awk -v p="$price" -v i="$in_tok" -v o="$out_tok" -v f="$fmt" 'BEGIN {
    split(p, pr, " ")
    printf f "\n", (i * pr[1] + o * pr[2]) / 1000000
  }'
}
