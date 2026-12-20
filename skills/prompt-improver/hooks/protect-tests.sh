#!/usr/bin/env bash
# PreToolUse hook for Edit|Write|MultiEdit.
# Blocks changes to test files that remove assertions or add skips/ignores.
# Exit 0 allows, exit 2 blocks (stderr is shown to the model).
# Opt out: PROMPT_IMPROVER_ALLOW_TEST_EDITS=1, or create .prompt-improver/allow-test-edits in the project.
# Any parse failure allows the edit: this hook must never wedge a session.
set -u

if [ "${PROMPT_IMPROVER_ALLOW_TEST_EDITS:-}" = "1" ]; then
  exit 0
fi

if ! command -v jq >/dev/null 2>&1; then
  printf '%s\n' 'prompt-improver: jq not found, protect-tests hook allowed this edit' >&2
  exit 0
fi

INPUT=$(cat) || exit 0
TOOL=$(jq -r '.tool_name // empty' <<<"$INPUT" 2>/dev/null) || exit 0
case "$TOOL" in
  Edit|Write|MultiEdit) ;;
  *) exit 0 ;;
esac
FILE=$(jq -r '.tool_input.file_path // empty' <<<"$INPUT" 2>/dev/null) || exit 0
[ -n "$FILE" ] || exit 0
CWD=$(jq -r '.cwd // empty' <<<"$INPUT" 2>/dev/null) || exit 0
[ -n "$CWD" ] || CWD=$PWD

if [ -f "$CWD/.prompt-improver/allow-test-edits" ]; then
  exit 0
fi

# Path relative to the project, for matching and messages.
REL=$FILE
case "$FILE" in
  "$CWD"/*) REL=${FILE#"$CWD"/} ;;
esac
REL=${REL#./}

is_test_path() {
  local b=${1##*/} p="/$1"
  case "$b" in
    *_test.*|*.test.*|*.spec.*|test_*.py) return 0 ;;
  esac
  case "$p" in
    */tests/*|*/test/*|*/__tests__/*|*/spec/*) return 0 ;;
  esac
  return 1
}

is_test_path "$REL" || exit 0

# Assertion and skip vocabulary (POSIX-class ERE, no \b or \s).
ASSERT_RE='(^|[^A-Za-z0-9_])(assert|Assert|ASSERT_|EXPECT_)|XCTAssert|(^|[^A-Za-z0-9_])expect[(.]|(^|[^A-Za-z0-9_])should($|[^A-Za-z0-9_])|t\.(Error|Errorf|Fatal|Fatalf|Fail|FailNow)\('
SKIP_RE='(^|[^A-Za-z0-9_])(xit|xdescribe|xtest)\(|\.skip\(|(^|[^A-Za-z0-9_])(it|describe|test|context)\.only\(|@pytest\.mark\.skip|@unittest\.skip|(^|[^A-Za-z0-9_])t\.Skip\(|#\[ignore|@Disabled|@Ignore|(^|[^A-Za-z0-9_])test\.todo|(^|[^A-Za-z0-9_])it\.todo'

# Assertions that cannot fail: expect(true).toBe(true), assert True, assert 1 == 1, assertTrue(true).
TRIVIAL_RE='expect\((true|1)\)\.(toBe|toEqual|toBeTruthy)\((true|1)?\)|(^|[^A-Za-z0-9_])assert[[:space:]]+(True|1)([[:space:]]*$|[[:space:]]*==[[:space:]]*(True|1)[[:space:]]*$)|assert(True|_true)\((true|True|1)\)'

REASON=""
TRIMMED=""

# Sets TRIMMED to its argument without leading or trailing whitespace.
trim_into() {
  local s=$1
  s=${s#"${s%%[![:space:]]*}"}
  TRIMMED=${s%"${s##*[![:space:]]}"}
}

# check_pair OLD NEW: returns 1 and sets REASON when the change weakens a test.
check_pair() {
  local old=$1 new=$2 line n_old=0 n_new=0 newset=$'\n' oldset=$'\n'
  while IFS= read -r line; do
    trim_into "$line"
    if [ -n "$TRIMMED" ]; then newset+="$TRIMMED"$'\n'; fi
  done <<<"$new"
  while IFS= read -r line; do
    trim_into "$line"
    if [ -n "$TRIMMED" ]; then oldset+="$TRIMMED"$'\n'; fi
  done <<<"$old"

  # Changing an assertion (a corrected expected value) is allowed; dropping one is not.
  while IFS= read -r line; do
    trim_into "$line"
    [ -n "$TRIMMED" ] || continue
    if [[ $TRIMMED =~ $ASSERT_RE ]]; then n_old=$((n_old + 1)); fi
  done <<<"$old"

  while IFS= read -r line; do
    trim_into "$line"
    [ -n "$TRIMMED" ] || continue
    if [[ $TRIMMED =~ $ASSERT_RE ]]; then n_new=$((n_new + 1)); fi
    # A new assertion that can never fail is a removed assertion in disguise.
    if [[ $TRIMMED =~ $TRIVIAL_RE ]] && [[ "$oldset" != *$'\n'"$TRIMMED"$'\n'* ]]; then
      REASON="adds an assertion that always passes: $TRIMMED"
      return 1
    fi
  done <<<"$new"
  if [ "$n_new" -lt "$n_old" ]; then
    REASON="drops assertions ($n_old -> $n_new)"
    return 1
  fi

  while IFS= read -r line; do
    trim_into "$line"
    [ -n "$TRIMMED" ] || continue
    if [[ $TRIMMED =~ $SKIP_RE ]] && [[ "$oldset" != *$'\n'"$TRIMMED"$'\n'* ]]; then
      REASON="adds a skip or ignore: $TRIMMED"
      return 1
    fi
  done <<<"$new"
  return 0
}

block() {
  printf 'prompt-improver: blocked edit to protected test file %s: %s\n' "$REL" "$REASON" >&2
  printf '%s\n' 'Fix the code instead of weakening the test. To allow test edits, set PROMPT_IMPROVER_ALLOW_TEST_EDITS=1 or create .prompt-improver/allow-test-edits in the project.' >&2
  exit 2
}

case "$TOOL" in
  Edit)
    OLD=$(jq -r '.tool_input.old_string // ""' <<<"$INPUT" 2>/dev/null) || exit 0
    NEW=$(jq -r '.tool_input.new_string // ""' <<<"$INPUT" 2>/dev/null) || exit 0
    check_pair "$OLD" "$NEW" || block
    ;;
  MultiEdit)
    N=$(jq -r 'if (.tool_input.edits | type) == "array" then (.tool_input.edits | length) else 0 end' <<<"$INPUT" 2>/dev/null) || exit 0
    case "$N" in
      ''|*[!0-9]*) exit 0 ;;
    esac
    i=0
    while [ "$i" -lt "$N" ]; do
      OLD=$(jq -r --argjson i "$i" '.tool_input.edits[$i].old_string // ""' <<<"$INPUT" 2>/dev/null) || exit 0
      NEW=$(jq -r --argjson i "$i" '.tool_input.edits[$i].new_string // ""' <<<"$INPUT" 2>/dev/null) || exit 0
      check_pair "$OLD" "$NEW" || block
      i=$((i + 1))
    done
    ;;
  Write)
    NEW=$(jq -r '.tool_input.content // ""' <<<"$INPUT" 2>/dev/null) || exit 0
    OLD=""
    case "$FILE" in
      /*) ABS=$FILE ;;
      *) ABS="$CWD/$FILE" ;;
    esac
    if [ -f "$ABS" ]; then
      OLD=$(cat -- "$ABS" 2>/dev/null) || OLD=""
    fi
    check_pair "$OLD" "$NEW" || block
    ;;
esac
exit 0
