#!/usr/bin/env bash
# playbook.sh
#
# The project playbook: rules learned from validated runs, fed back into generation.
#
#   playbook.sh list [--user]             number and show every bullet
#   playbook.sh add [--user] "<rule>"     append a rule under "## Rules" (exact duplicates are skipped)
#   playbook.sh remove <n> [--user]       delete bullet n
#   playbook.sh promote <n> [--user]      move candidate n under "## Rules"
#   playbook.sh learn <validator-output>  count WARN lines; a warning seen in 2 runs becomes a candidate
#
# Project file: $PROMPT_IMPROVER_PLAYBOOK_FILE, else $PROMPT_IMPROVER_PROJECT_CONFIG_DIR/playbook.md
#               (default .prompt-improver/playbook.md)
# User file:    ${XDG_CONFIG_HOME:-$HOME/.config}/prompt-improver/playbook.md
#
# Only "- " bullets under "## Rules", or before any "## " heading, reach generation (see
# assemble-generation-prompt.sh). "## Candidates" and other sections never do.
# Bullet numbers count every "- " bullet in the file, in order, across all sections.

set -euo pipefail

# Unicode Tag characters, as in assemble-generation-prompt.sh (F3 A0 80 80 through F3 A0 81 BF).
_PI_TAG_CHARS_RE=$(printf '\363\240[\200\201][\200-\277]')

usage() {
  cat >&2 <<'USAGE'
Usage: playbook.sh list [--user]
       playbook.sh add [--user] "<rule>"
       playbook.sh remove <n> [--user]
       playbook.sh promote <n> [--user]
       playbook.sh learn <validator-output-file>
USAGE
  exit 1
}

die() {
  printf '%s\n' "playbook: $*" >&2
  exit 1
}

project_file() {
  printf '%s\n' "${PROMPT_IMPROVER_PLAYBOOK_FILE:-${PROMPT_IMPROVER_PROJECT_CONFIG_DIR:-.prompt-improver}/playbook.md}"
}

user_file() {
  printf '%s\n' "${XDG_CONFIG_HOME:-$HOME/.config}/prompt-improver/playbook.md"
}

# One line of plain text: no Unicode Tag characters, no control characters, no surrounding space.
clean_rule() {
  local s
  s=$(printf '%s' "$1" | LC_ALL=C sed "s/$_PI_TAG_CHARS_RE//g" | LC_ALL=C tr '\t' ' ' | LC_ALL=C tr -d '\000-\037\177')
  s="${s#"${s%%[![:space:]]*}"}"
  s="${s%"${s##*[![:space:]]}"}"
  printf '%s' "$s"
}

# Every non-empty bullet: "<number>\t<line>\t<kind>\t<text>", kind = rule | candidate | other.
bullets() {
  [ -f "$1" ] || return 0
  LC_ALL=C awk '
    BEGIN { kind = "rule"; n = 0 }
    /^## / {
      h = substr($0, 4); sub(/[ \t\r]+$/, "", h)
      kind = (h == "Rules") ? "rule" : ((h == "Candidates") ? "candidate" : "other")
      next
    }
    /^- / {
      t = substr($0, 3); sub(/^[ \t]+/, "", t); sub(/[ \t\r]+$/, "", t)
      if (t == "") next
      n++
      printf "%d\t%d\t%s\t%s\n", n, NR, kind, t
    }
  ' "$1"
}

# Prints "<line>\t<kind>\t<text>" for bullet number $2 of file $1; nothing when there is none.
find_bullet() {
  local listing idx line kind text
  listing=$(bullets "$1")
  [ -n "$listing" ] || return 0
  while IFS=$'\t' read -r idx line kind text; do
    if [ "$idx" = "$2" ]; then
      printf '%s\t%s\t%s\n' "$line" "$kind" "$text"
      return 0
    fi
  done <<<"$listing"
}

# True when a bullet with exactly this text exists in any section of file $1.
has_bullet() {
  local listing idx line kind text
  listing=$(bullets "$1")
  [ -n "$listing" ] || return 1
  while IFS=$'\t' read -r idx line kind text; do
    [ "$text" = "$2" ] && return 0
  done <<<"$listing"
  return 1
}

ensure_file() {
  if [ ! -f "$1" ]; then
    mkdir -p "$(dirname "$1")"
    printf '%s\n' "# Prompt-improver playbook" "" "## Rules" "" >"$1"
  fi
}

# Inserts "- <text>" after the last non-blank line of "## <heading>" in file $1. A missing
# section is appended at the end of the file. The text reaches awk through ENVIRON, not -v,
# so backslashes in a rule survive.
insert_bullet() {
  local file="$1" heading="$2" text="$3" anchor tmp
  anchor=$(HEADING="$heading" LC_ALL=C awk '
    BEGIN { in_sec = 0; anchor = 0; found = 0 }
    /^## / {
      h = substr($0, 4); sub(/[ \t\r]+$/, "", h)
      in_sec = (h == ENVIRON["HEADING"])
      if (in_sec) { found = 1; anchor = NR }
      next
    }
    in_sec && NF > 0 { anchor = NR }
    END { print found ? anchor : 0 }
  ' "$file")
  tmp="$file.tmp.$$"
  TEXT="$text" HEADING="$heading" LC_ALL=C awk -v anchor="$anchor" '
    { print }
    anchor > 0 && NR == anchor { print "- " ENVIRON["TEXT"] }
    END {
      if (anchor == 0) {
        print ""; print "## " ENVIRON["HEADING"]; print ""; print "- " ENVIRON["TEXT"]
      }
    }
  ' "$file" >"$tmp"
  mv "$tmp" "$file"
}

delete_line() {
  local tmp="$1.tmp.$$"
  LC_ALL=C awk -v skip="$2" 'NR != skip' "$1" >"$tmp"
  mv "$tmp" "$1"
}

cmd_list() {
  local file="$1" listing idx line kind text candidates=0
  if [ ! -f "$file" ]; then
    printf '%s\n' "No playbook at $file"
    return 0
  fi
  printf '%s\n' "Playbook: $file"
  listing=$(bullets "$file")
  if [ -z "$listing" ]; then
    echo "  (no bullets yet: add a rule with: playbook.sh add \"<rule>\")"
    return 0
  fi
  while IFS=$'\t' read -r idx line kind text; do
    printf '%4s. [%s] %s\n' "$idx" "$kind" "$text"
    [ "$kind" = "candidate" ] && candidates=$((candidates + 1))
  done <<<"$listing"
  if [ "$candidates" -gt 0 ]; then
    echo "Candidates are not used in generation until promoted: playbook.sh promote <n>"
  fi
  return 0
}

cmd_add() {
  local file="$1" text
  text=$(clean_rule "$2")
  [ -n "$text" ] || die "the rule is empty once control characters are removed"
  if has_bullet "$file" "$text"; then
    printf '%s\n' "already in $file: $text"
    return 0
  fi
  ensure_file "$file"
  insert_bullet "$file" "Rules" "$text"
  printf '%s\n' "added to $file under ## Rules: $text"
}

cmd_remove() {
  local file="$1" n="$2" found ln kind text
  case "$n" in ''|*[!0-9]*) die "remove needs a bullet number (see: playbook.sh list)" ;; esac
  found=$(find_bullet "$file" "$n")
  [ -n "$found" ] || die "no bullet $n in $file"
  IFS=$'\t' read -r ln kind text <<<"$found"
  delete_line "$file" "$ln"
  printf '%s\n' "removed $n [$kind]: $text"
}

cmd_promote() {
  local file="$1" n="$2" found ln kind text
  case "$n" in ''|*[!0-9]*) die "promote needs a bullet number (see: playbook.sh list)" ;; esac
  found=$(find_bullet "$file" "$n")
  [ -n "$found" ] || die "no bullet $n in $file"
  IFS=$'\t' read -r ln kind text <<<"$found"
  [ "$kind" = "candidate" ] || die "bullet $n is not a candidate (kind: $kind)"
  delete_line "$file" "$ln"
  insert_bullet "$file" "Rules" "$text"
  printf '%s\n' "promoted $n to ## Rules: $text"
}

# Counts each WARN line of a validator run once per run. A warning seen in its second run
# is appended to ## Candidates as "Avoid: <warning>". Counts live in playbook.counts beside
# the playbook, as "count<TAB>warning" lines.
cmd_learn() {
  local file="$1" vout="$2" dir counts warns tmp cands text
  [ -r "$vout" ] || die "cannot read validator output: $vout"
  dir=$(dirname "$file")
  counts="$dir/playbook.counts"
  warns=$(LC_ALL=C awk '
    /^WARN: / {
      t = substr($0, 7); sub(/[ \t\r]+$/, "", t)
      if (t != "" && !(t in seen)) { seen[t] = 1; print t }
    }
  ' "$vout")
  [ -n "$warns" ] || return 0
  mkdir -p "$dir"
  tmp="$counts.tmp.$$"
  cands=$(printf '%s\n' "$warns" | CF="$counts" OUT="$tmp" LC_ALL=C awk '
    BEGIN {
      FS = "\t"
      cf = ENVIRON["CF"]
      while ((getline line < cf) > 0) {
        i = index(line, "\t")
        if (i > 0) { c = substr(line, 1, i - 1) + 0; t = substr(line, i + 1); cnt[t] = c; order[++m] = t }
      }
      close(cf)
    }
    {
      if ($0 == "") next
      if (!($0 in cnt)) { order[++m] = $0; cnt[$0] = 0 }
      cnt[$0]++
      if (cnt[$0] == 2) print $0
    }
    END {
      for (k = 1; k <= m; k++) printf "%d\t%s\n", cnt[order[k]], order[k] > ENVIRON["OUT"]
    }
  ')
  mv "$tmp" "$counts"
  if [ -n "$cands" ]; then
    ensure_file "$file"
    while IFS= read -r text; do
      [ -n "$text" ] || continue
      if ! has_bullet "$file" "Avoid: $text"; then
        insert_bullet "$file" "Candidates" "Avoid: $text"
        printf '%s\n' "candidate added to $file: Avoid: $text"
      fi
    done <<<"$cands"
  fi
  return 0
}

main() {
  [ $# -ge 1 ] || usage
  local cmd="$1" file user=false
  shift
  local -a rest=()
  while [ $# -gt 0 ]; do
    case "$1" in
      --user) user=true ;;
      *) rest+=("$1") ;;
    esac
    shift
  done
  if [ "$user" = true ]; then
    file=$(user_file)
  else
    file=$(project_file)
  fi
  case "$cmd" in
    list)
      [ "${#rest[@]}" -eq 0 ] || usage
      cmd_list "$file"
      ;;
    add)
      [ "${#rest[@]}" -eq 1 ] || usage
      cmd_add "$file" "${rest[0]}"
      ;;
    remove|promote)
      [ "${#rest[@]}" -eq 1 ] || usage
      if [ "$cmd" = remove ]; then cmd_remove "$file" "${rest[0]}"; else cmd_promote "$file" "${rest[0]}"; fi
      ;;
    learn)
      # learn always works on the project playbook.
      [ "${#rest[@]}" -eq 1 ] || usage
      if [ "$user" = true ]; then die "learn works on the project playbook only"; fi
      cmd_learn "$file" "${rest[0]}"
      ;;
    -h|--help|help) usage ;;
    *) usage ;;
  esac
}

main "$@"
