#!/usr/bin/env bash
# PreToolUse hook for Edit|Write|MultiEdit.
# Blocks edits to paths listed in .prompt-improver/protected-paths (one glob per line, # comments).
# Globs are matched with shell case patterns against the path relative to the project (cwd).
# Exit 0 allows, exit 2 blocks (stderr is shown to the model).
# Any parse failure allows the edit.
set -u

if ! command -v jq >/dev/null 2>&1; then
  printf '%s\n' 'prompt-improver: jq not found, protect-paths hook allowed this edit' >&2
  exit 0
fi

INPUT=$(cat) || exit 0
FILE=$(jq -r '.tool_input.file_path // empty' <<<"$INPUT" 2>/dev/null) || exit 0
[ -n "$FILE" ] || exit 0
CWD=$(jq -r '.cwd // empty' <<<"$INPUT" 2>/dev/null) || exit 0
[ -n "$CWD" ] || CWD=$PWD

LIST="$CWD/.prompt-improver/protected-paths"
[ -f "$LIST" ] || exit 0

REL=$FILE
case "$FILE" in
  "$CWD"/*) REL=${FILE#"$CWD"/} ;;
esac
REL=${REL#./}

while IFS= read -r pat || [ -n "$pat" ]; do
  pat=${pat%$'\r'}
  # Trim surrounding whitespace.
  pat=${pat#"${pat%%[![:space:]]*}"}
  pat=${pat%"${pat##*[![:space:]]}"}
  case "$pat" in
    ''|'#'*) continue ;;
  esac
  pat=${pat#./}
  # A trailing slash protects everything under that directory.
  case "$pat" in
    */) pat="${pat}*" ;;
  esac
  # shellcheck disable=SC2254
  case "$REL" in
    $pat)
      printf 'prompt-improver: blocked edit to %s: matches "%s" in .prompt-improver/protected-paths\n' "$REL" "$pat" >&2
      printf '%s\n' 'Remove the entry from .prompt-improver/protected-paths if this edit is intended.' >&2
      exit 2
      ;;
  esac
done <"$LIST"
exit 0
