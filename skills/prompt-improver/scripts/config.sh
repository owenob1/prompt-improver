#!/usr/bin/env bash
# scripts/config.sh
# Inspect and change prompt-improver settings without hand-editing JSON.
#
#   config.sh path                           settings layers and whether each file exists
#   config.sh list                           effective value of each user-facing key, and its source
#   config.sh get <key>                      effective value of one key
#   config.sh set [--user|--project] <key> <value>
#   config.sh unset [--user|--project] <key>
#   config.sh preset list
#   config.sh preset apply [--user|--project] <name>
#   config.sh help
#
# Values parse as JSON when valid (true, 12000, null, ["a"]); otherwise they are strings.
# set, unset and preset apply need jq. path, list and get work without it.
# Exit 0 on success; exit 1 on bad usage, a rejected value or an unusable settings file.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
source "$SCRIPT_DIR/lib/settings.sh"
pi_set_project_dir "$PWD"

PRESETS_DIR="$_PI_ROOT_DIR/config/presets"

# User-facing top-level keys accepted by list, get, set and unset.
CFG_KEYS="backend model default_models max_tokens enable_research enable_thinking headless_only allow_web_search skip_validate target_model backend_invocation fallback_strategy preferred_backends custom_command"

die() {
  printf 'config.sh: %s\n' "$1" >&2
  exit 1
}

usage() {
  cat <<EOF
Usage: config.sh <command> [args]

  path                                     Show the settings layers and which files exist
  list                                     Effective value of each key, and where it comes from
  get <key>                                Effective value of one key
  set [--user|--project] <key> <value>     Write a key to a layer (default: --project)
  unset [--user|--project] <key>           Remove a key from a layer (default: --project)
  preset list                              List the shipped presets
  preset apply [--user|--project] <name>   Merge a preset into a layer (default: --project)
  help                                     Show this message

--user    \$XDG_CONFIG_HOME/prompt-improver/settings.json (default ~/.config/prompt-improver)
--project ./.prompt-improver/settings.json in the current directory

Values are JSON when they parse (true, 12000, null, ["claude"]), otherwise plain strings.
set replaces the whole value, so "set default_models {...}" replaces every entry.
set, unset and preset apply need jq; path, list and get do not.

Keys: $CFG_KEYS
Presets: fast, thorough, offline, ci (config/presets/*.json)
EOF
}

# Consume leading --user/--project flags. Sets CFG_LAYER and CFG_SKIP (number of args used).
_cfg_leading_flags() {
  local a
  CFG_LAYER="project"
  CFG_SKIP=0
  for a in ${1+"$@"}; do
    case "$a" in
      --user) CFG_LAYER="user" ;;
      --project) CFG_LAYER="project" ;;
      -*) die "unknown option: $a" ;;
      *) break ;;
    esac
    CFG_SKIP=$((CFG_SKIP + 1))
  done
}

_cfg_layer_file() {
  if [ "$1" = "user" ]; then
    printf '%s\n' "$USER_SETTINGS"
  else
    printf '%s\n' "$PROJECT_SETTINGS"
  fi
}

_cfg_check_key() {
  local key="$1" k
  case "$key" in
    //*) die "'$key' is a comment key, not a setting" ;;
  esac
  for k in $CFG_KEYS; do
    [ "$k" = "$key" ] && return 0
  done
  die "unknown key '$key'. Run: config.sh help"
}

# PROMPT_IMPROVER_* variable that load_settings reads for a key (none for these two).
_cfg_env_var() {
  case "$1" in
    default_models|preferred_backends) return 1 ;;
  esac
  printf 'PROMPT_IMPROVER_%s\n' "$(printf '%s' "$1" | tr '[:lower:]' '[:upper:]')"
}

# Effective value: env override, then the layers in get_setting's order.
_cfg_effective() {
  local key="$1" ev
  if ev=$(_cfg_env_var "$key") && [ -n "${!ev:-}" ]; then
    printf '%s\n' "${!ev}"
    return 0
  fi
  get_setting "$key" ""
}

# True when the file sets key to a non-null value.
_cfg_layer_has() {
  [ -f "$1" ] && _pi_json_ok "$1" && jq -e --arg k "$2" 'has($k) and .[$k] != null' "$1" >/dev/null 2>&1
}

_cfg_source() {
  local key="$1" ev
  if ev=$(_cfg_env_var "$key") && [ -n "${!ev:-}" ]; then
    printf 'env %s\n' "$ev"
    return 0
  fi
  if ! _pi_have_jq; then
    printf 'unknown (install jq to see the layer)\n'
    return 0
  fi
  if _cfg_layer_has "$PROJECT_SETTINGS" "$key"; then
    printf 'project\n'
  elif _cfg_layer_has "$USER_SETTINGS" "$key"; then
    printf 'user\n'
  elif _cfg_layer_has "$DEFAULT_SETTINGS" "$key"; then
    printf 'default\n'
  elif _cfg_layer_has "$RUNTIME_DEFAULTS" "$key"; then
    printf 'runtime\n'
  else
    printf 'none\n'
  fi
}

_cfg_file_state() {
  if [ ! -f "$1" ]; then
    printf 'missing\n'
  elif _pi_json_ok "$1"; then
    printf 'present\n'
  else
    printf 'malformed (ignored)\n'
  fi
}

cmd_path() {
  printf '%-18s %-20s %s\n' LAYER STATE PATH
  printf '%-18s %-20s %s\n' runtime-defaults "$(_cfg_file_state "$RUNTIME_DEFAULTS")" "$RUNTIME_DEFAULTS"
  printf '%-18s %-20s %s\n' settings-default "$(_cfg_file_state "$DEFAULT_SETTINGS")" "$DEFAULT_SETTINGS"
  printf '%-18s %-20s %s\n' user "$(_cfg_file_state "$USER_SETTINGS")" "$USER_SETTINGS"
  printf '%-18s %-20s %s\n' project "$(_cfg_file_state "$PROJECT_SETTINGS")" "$PROJECT_SETTINGS"
  printf '\nPrecedence, highest first: PROMPT_IMPROVER_* env, project, user, settings-default, runtime-defaults.\n'
  printf 'set and unset write to the project layer unless --user is given.\n'
}

cmd_list() {
  local k v
  printf '%-22s %-34s %s\n' KEY VALUE SOURCE
  for k in $CFG_KEYS; do
    v=$(_cfg_effective "$k")
    [ -n "$v" ] || v="(empty)"
    printf '%-22s %-34s %s\n' "$k" "$v" "$(_cfg_source "$k")"
  done
}

_cfg_need_jq() {
  _pi_have_jq && return 0
  die "this command needs jq. Without jq, edit $1 by hand (create it if missing)."
}

# Raw CLI text -> compact JSON. Valid JSON keeps its type; anything else is a string.
_cfg_to_json() {
  local raw="$1" out
  if out=$(jq -cn --arg r "$raw" '$r | fromjson' 2>/dev/null) && [ -n "$out" ]; then
    # jq reads "nan" as null; only the literal word null means null.
    if [ "$out" = "null" ] && [ "$raw" != "null" ]; then
      jq -cn --arg r "$raw" '$r'
    else
      printf '%s\n' "$out"
    fi
  else
    jq -cn --arg r "$raw" '$r'
  fi
}

# Type and content checks for a value. Calls die on the first problem.
_cfg_validate() {
  local key="$1" json="$2" t v b
  t=$(jq -r 'type' <<<"$json")
  case "$key" in
    backend)
      [ "$t" = "string" ] || die "backend expects a string: auto or a backend name"
      v=$(jq -r . <<<"$json")
      if [ "$v" != "auto" ] && ! is_supported_backend "$v"; then
        die "unknown backend '$v'. Supported: auto $(_pi_supported_backends_list | tr '\n' ' ')"
      fi
      ;;
    model|target_model)
      [ "$t" = "null" ] && return 0
      [ "$t" = "string" ] || die "$key expects a model id string (or null)"
      v=$(jq -r . <<<"$json")
      pi_is_safe_model_id "$v" || die "unsafe model id '$v' for $key. Allowed characters: letters, digits and . _ : / @ + [ ] -"
      ;;
    enable_research|enable_thinking|headless_only|allow_web_search|skip_validate)
      [ "$t" = "boolean" ] || die "$key expects true or false"
      ;;
    max_tokens)
      jq -e 'type == "number" and . == floor and . > 0' >/dev/null <<<"$json" || die "max_tokens expects a positive whole number"
      ;;
    fallback_strategy)
      v=$(jq -r 'if type == "string" then . else "" end' <<<"$json")
      case "$v" in
        manual|error) ;;
        *) die "fallback_strategy expects manual or error" ;;
      esac
      ;;
    backend_invocation)
      v=$(jq -r 'if type == "string" then . else "" end' <<<"$json")
      case "$v" in
        scripts|commands|auto) ;;
        *) die "backend_invocation expects scripts, commands or auto" ;;
      esac
      ;;
    preferred_backends)
      jq -e 'type == "array" and all(.[]; type == "string")' >/dev/null <<<"$json" \
        || die 'preferred_backends expects a JSON array of backend names, e.g. ["claude","codex"]'
      while IFS= read -r b; do
        [ -n "$b" ] || continue
        is_supported_backend "$b" || die "unknown backend '$b' in preferred_backends"
      done <<<"$(jq -r '.[]' <<<"$json")"
      ;;
    default_models)
      jq -e 'type == "object" and all(.[]; type == "null" or type == "string")' >/dev/null <<<"$json" \
        || die 'default_models expects a JSON object such as {"claude":"opus"}; values are model ids or null'
      while IFS= read -r b; do
        [ -n "$b" ] || continue
        is_supported_backend "$b" || die "unknown backend '$b' in default_models"
      done <<<"$(jq -r 'keys[]' <<<"$json")"
      # Prefix each value so an empty string still produces a line to check;
      # the empty line from an empty object is skipped.
      while IFS= read -r v; do
        [ -n "$v" ] || continue
        v="${v#x}"
        pi_is_safe_model_id "$v" || die "unsafe model id '$v' in default_models"
      done <<<"$(jq -r '.[] | select(. != null) | "x" + .' <<<"$json")"
      ;;
    custom_command)
      { [ "$t" = "string" ] || [ "$t" = "null" ]; } || die "custom_command expects a command string (or null)"
      ;;
  esac
  return 0
}

# Apply a jq filter to a layer file, creating the file (and directory) when missing.
# Usage: _cfg_update_file FILE FILTER [jq options...]
_cfg_update_file() {
  local file="$1" filter="$2" tmp
  shift 2
  mkdir -p "$(dirname "$file")"
  if [ ! -f "$file" ]; then
    printf '{}\n' >"$file"
  fi
  _pi_json_ok "$file" || die "$file is not valid JSON. Fix or remove it, then retry."
  jq -e 'type == "object"' "$file" >/dev/null 2>&1 || die "$file must hold a JSON object"
  tmp=$(mktemp "$(dirname "$file")/.settings.XXXXXX")
  if jq ${1+"$@"} "$filter" "$file" >"$tmp"; then
    mv "$tmp" "$file"
  else
    rm -f "$tmp"
    die "could not update $file"
  fi
}

cmd_get() {
  [ "$#" -eq 1 ] || die "usage: config.sh get <key>"
  _cfg_check_key "$1"
  _cfg_effective "$1"
}

cmd_set() {
  _cfg_leading_flags ${1+"$@"}
  shift "$CFG_SKIP"
  [ "$#" -eq 2 ] || die "usage: config.sh set [--user|--project] <key> <value>"
  local key="$1" raw="$2" file json
  _cfg_check_key "$key"
  file=$(_cfg_layer_file "$CFG_LAYER")
  _cfg_need_jq "$file"
  json=$(_cfg_to_json "$raw")
  _cfg_validate "$key" "$json"
  _cfg_update_file "$file" '.[$k] = $v' --argjson v "$json" --arg k "$key"
  printf '%s = %s  (%s layer: %s)\n' "$key" "$json" "$CFG_LAYER" "$file"
}

cmd_unset() {
  _cfg_leading_flags ${1+"$@"}
  shift "$CFG_SKIP"
  [ "$#" -eq 1 ] || die "usage: config.sh unset [--user|--project] <key>"
  local key="$1" file
  _cfg_check_key "$key"
  file=$(_cfg_layer_file "$CFG_LAYER")
  _cfg_need_jq "$file"
  if [ ! -f "$file" ]; then
    printf 'nothing to unset: %s does not exist\n' "$file"
    return 0
  fi
  _cfg_update_file "$file" 'del(.[$k])' --arg k "$key"
  printf 'unset %s in %s layer: %s\n' "$key" "$CFG_LAYER" "$file"
}

_cfg_preset_list() {
  local f name desc=""
  for f in "$PRESETS_DIR"/*.json; do
    [ -f "$f" ] || continue
    name=$(basename "$f" .json)
    desc=""
    if _pi_have_jq; then
      desc=$(jq -r '."//" // ""' "$f" 2>/dev/null || true)
    fi
    printf '%-12s %s\n' "$name" "$desc"
  done
}

cmd_preset_apply() {
  _cfg_leading_flags ${1+"$@"}
  shift "$CFG_SKIP"
  [ "$#" -eq 1 ] || die "usage: config.sh preset apply [--user|--project] <name>"
  local name="$1" file preset
  case "$name" in
    ''|*[!a-z0-9_-]*) die "bad preset name '$name'. Run: config.sh preset list" ;;
  esac
  preset="$PRESETS_DIR/$name.json"
  [ -f "$preset" ] || die "unknown preset '$name'. Run: config.sh preset list"
  file=$(_cfg_layer_file "$CFG_LAYER")
  _cfg_need_jq "$file"
  _cfg_update_file "$file" '. + ($p | with_entries(select(.key | startswith("//") | not)))' \
    --argjson p "$(jq -c . "$preset")"
  printf 'applied preset %s to %s layer: %s\n' "$name" "$CFG_LAYER" "$file"
}

cmd_preset() {
  local sub="${1:-}"
  [ "$#" -gt 0 ] && shift
  case "$sub" in
    list)
      [ "$#" -eq 0 ] || die "usage: config.sh preset list"
      _cfg_preset_list
      ;;
    apply) cmd_preset_apply ${1+"$@"} ;;
    *) die "usage: config.sh preset list | config.sh preset apply [--user|--project] <name>" ;;
  esac
}

main() {
  local cmd="${1:-}"
  [ "$#" -gt 0 ] && shift
  case "$cmd" in
    path)
      [ "$#" -eq 0 ] || die "usage: config.sh path"
      cmd_path
      ;;
    list)
      [ "$#" -eq 0 ] || die "usage: config.sh list"
      cmd_list
      ;;
    get) cmd_get ${1+"$@"} ;;
    set) cmd_set ${1+"$@"} ;;
    unset) cmd_unset ${1+"$@"} ;;
    preset) cmd_preset ${1+"$@"} ;;
    help|-h|--help)
      usage
      ;;
    "")
      usage >&2
      exit 1
      ;;
    *)
      printf 'config.sh: unknown command: %s\n' "$cmd" >&2
      usage >&2
      exit 1
      ;;
  esac
}

main ${1+"$@"}
