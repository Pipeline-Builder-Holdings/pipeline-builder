#!/usr/bin/env bash
set -euo pipefail

# Load all sample pipeline templates from deploy/samples/templates into the platform.
#
# Each template is POSTed individually to /api/pipeline-templates — there is no
# bulk template endpoint. A name that already exists in the system org comes
# back as HTTP 409; the loader then looks that template up by name and PUTs the
# file over it, so re-running the loader refreshes every sample to what ships in
# deploy/samples/templates. A refreshed template counts as succeeded.
#
# Before each upload the loader asks the plugin catalog for every plugin the
# template's steps name (name + pinned version). A template whose plugins are not
# all there is SKIPPED and named in the output: init-platform loads templates by
# default but plugins only on request, and a catalog starter whose pipelines
# cannot resolve their plugins is worse than none. When the catalog cannot be
# asked at all, the template is uploaded anyway, with a warning.
#
# A sample removed from deploy/samples/templates is NOT deleted from an installed
# platform: the loader only creates and refreshes by name.
#
# Usage:
#   ./load-templates.sh                                        # defaults to https://localhost:8443
#   PLATFORM_BASE_URL=https://host ./load-templates.sh         # custom platform URL
#   ./load-templates.sh --dry-run                              # validate only, no upload

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
. "$SCRIPT_DIR/common.sh"

TEMPLATES_DIR="$DEPLOY_DIR/samples/templates"
UPLOAD_RETRIES=${UPLOAD_RETRIES:-3}
UPLOAD_RETRY_DELAY=${UPLOAD_RETRY_DELAY:-30}
UPLOAD_DELAY=${UPLOAD_DELAY:-3}
[[ "$UPLOAD_DELAY" =~ ^[0-9]+$ ]] || { echo "ERROR: UPLOAD_DELAY must be a non-negative integer (got: '$UPLOAD_DELAY')" >&2; exit 1; }
DRY_RUN=false
SUCCEEDED=0
FAILED=0
SKIPPED=0
SKIPPED_NAMES=""
TOTAL=0

# ---- Argument parsing ----

while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=true; shift ;;
    --help|-h)
      echo "Usage: $0 [options]"
      echo ""
      echo "Options:"
      echo "  --dry-run   Validate template files, but skip upload"
      echo ""
      echo "Environment:"
      echo "  PLATFORM_TOKEN         JWT token (skips credential prompts and login)"
      echo "  PLATFORM_BASE_URL      Platform API URL (default: https://localhost:8443)"
      exit 0
      ;;
    *) echo "Unknown option: $1" >&2; exit 1 ;;
  esac
done

# ---- Helper functions ----

# missing_plugins <template.json> — print, one per line, each plugin the template
#   references (`name@version`, or `name`) that the platform's plugin catalog does
#   not hold as an active row. Returns 2 when the catalog could not be asked for
#   any one of them, so the caller can upload rather than drop the template.
missing_plugins() {
  local _file="$1" _refs _name _ver _resp _rc=0
  _refs=$(jq -r '[.. | objects | select(has("plugin")) | .plugin
      | if type == "string" then [., ""] else [(.filter.name // .name), (.filter.version // "")] end
      | @tsv] | unique | .[]' "$_file" 2>/dev/null) || return 2
  while IFS="$(printf '\t')" read -r _name _ver; do
    [ -n "$_name" ] || continue
    if [ -n "$_ver" ]; then
      _resp=$(_curl_authed -s --insecure --max-time 60 --get "${PLATFORM_BASE_URL}/api/plugins" \
        --data-urlencode "name=${_name}" --data-urlencode "nameMatch=exact" --data-urlencode "version=${_ver}" \
        --data-urlencode "isActive=true" --data-urlencode "limit=1" 2>/dev/null) || { _rc=2; continue; }
    else
      _resp=$(_curl_authed -s --insecure --max-time 60 --get "${PLATFORM_BASE_URL}/api/plugins" \
        --data-urlencode "name=${_name}" --data-urlencode "nameMatch=exact" \
        --data-urlencode "isActive=true" --data-urlencode "limit=1" 2>/dev/null) || { _rc=2; continue; }
    fi
    if ! printf '%s' "$_resp" | jq -e '.data.plugins | type == "array"' >/dev/null 2>&1; then
      _rc=2; continue
    fi
    printf '%s' "$_resp" | jq -e '.data.plugins | length > 0' >/dev/null 2>&1 || echo "${_name}${_ver:+@${_ver}}"
  done <<EOF_REFS
${_refs}
EOF_REFS
  return "$_rc"
}

upload_template() {
  local template_dir="$1"
  local dir_name
  dir_name="$(basename "$template_dir")"

  # Force `public` so the seeded catalog is visible from every org (the samples
  # land in the reserved `system` org and are widened by the system-org read
  # path). Templates default to `private` on create, which would hide them.
  local body_file
  body_file=$(mktemp)
  # `trap ... RETURN` fires when this function returns, on every path below.
  trap 'rm -f "$body_file"' RETURN

  if ! jq '.visibility = "public"' "${template_dir}/template.json" > "$body_file" 2>/dev/null; then
    echo "    FAIL (invalid JSON)"; FAILED=$((FAILED + 1)); return
  fi

  # `|| _rc=$?`: curl_with_retry returns 1/2; a bare call under `set -e` would
  # abort before the dispatch below, losing the FAILED/SKIPPED accounting — and
  # the very first already-loaded template (409 → exists) would kill the run.
  # No `x-org-id` header: the tenant comes from the loader's own token. nginx
  # OVERWRITES x-org-id on every proxied request (`proxy_set_header x-org-id
  # $jwt_org_id`), and api-core's getIdentity ignores the header outright for a
  # user or service-account principal — so sending one only looked like it
  # chose the org. The `setup` service account already lives in the system org.
  local _rc=0
  curl_with_retry "$dir_name" \
    -X POST "${PLATFORM_BASE_URL}/api/pipeline-templates" \
    -H "Content-Type: application/json" \
    -d @"$body_file" || _rc=$?
  if [ "$_rc" = 2 ]; then
    _rc=0
    refresh_template "$dir_name" "$body_file" || _rc=$?
  fi
  case "$_rc" in
    0) SUCCEEDED=$((SUCCEEDED + 1)) ;;
    *) FAILED=$((FAILED + 1)) ;;
  esac
}

# The system org's fixed id (api-core SYSTEM_ORG_ID; postgres-init.sql hardcodes
# the same literal). The loader's `setup` service account lives in that org, so
# the existing sample is the system-org row with the template's exact name — the
# list's `name` filter is a substring match and also returns other orgs' public
# templates, hence the exact jq match on both fields.
SYSTEM_ORG_ID="000000000000000000000001"

# refresh_template — PUT the shipped file over the stored sample of the same name.
#   $1 label  $2 request body file (already forced to visibility=public)
#   Returns 0 when the stored template now matches the file, 1 otherwise.
refresh_template() {
  local _label="$1" _body="$2" _name _list _id
  _name=$(jq -r '.name' "$_body")
  _list=$(_curl_authed -s --insecure --max-time 60 --get \
    "${PLATFORM_BASE_URL}/api/pipeline-templates" \
    --data-urlencode "name=${_name}" \
    --data-urlencode "orgId=${SYSTEM_ORG_ID}" \
    --data-urlencode "limit=100" 2>/dev/null) || _list=""
  _id=$(printf '%s' "$_list" | jq -r --arg n "$_name" --arg o "$SYSTEM_ORG_ID" \
    '[.data.templates[]? | select(.name == $n and .orgId == $o) | .id] | first // empty' 2>/dev/null) || _id=""
  if [ -z "$_id" ]; then
    echo "    FAIL $_label (409 on create, but no system-org template named \"$_name\" to refresh)"
    return 1
  fi
  curl_with_retry "$_label (refresh)" \
    -X PUT "${PLATFORM_BASE_URL}/api/pipeline-templates/${_id}" \
    -H "Content-Type: application/json" \
    -d @"$_body"
}

# ---- Main ----

echo "=== Pipeline Template Loader ==="
echo "  URL:     $PLATFORM_BASE_URL"
echo "  Source:  $TEMPLATES_DIR"
echo "  Dry-run: $DRY_RUN"
echo ""

command -v jq >/dev/null 2>&1 || { echo "ERROR: jq not found in PATH" >&2; exit 1; }

# Set by require_auth, read by common.sh's curl_with_retry (which sends the
# bearer via --config so the token never lands in argv) — hence no direct
# reference in this file.
# shellcheck disable=SC2034
JWT_TOKEN=""
[ "$DRY_RUN" = false ] && require_auth

if [ ! -d "$TEMPLATES_DIR" ]; then
  echo "No templates directory found at $TEMPLATES_DIR" >&2
  exit 1
fi

# Pre-count eligible templates
for template_dir in "$TEMPLATES_DIR"/*/; do
  [ -d "$template_dir" ] || continue
  [ -f "${template_dir}/template.json" ] || continue
  TOTAL=$((TOTAL + 1))
done

START_TIME=$(date +%s)
echo ""
echo "=== Processing $TOTAL template(s) ==="

PROCESSED=0
for template_dir in "$TEMPLATES_DIR"/*/; do
  [ -d "$template_dir" ] || continue
  [ -f "${template_dir}/template.json" ] || continue
  PROCESSED=$((PROCESSED + 1))
  echo "  [$PROCESSED/$TOTAL] $(basename "$template_dir")"

  if [ "$DRY_RUN" = true ]; then
    if jq -e '.name and .props' "${template_dir}/template.json" >/dev/null 2>&1; then
      echo "    OK (dry-run)"; SUCCEEDED=$((SUCCEEDED + 1))
    else
      echo "    FAIL (invalid template.json — needs .name and .props)"; FAILED=$((FAILED + 1))
    fi
    continue
  fi

  _missing=""; _check=0
  _missing=$(missing_plugins "${template_dir}/template.json") || _check=$?
  if [ -n "$_missing" ]; then
    echo "    SKIP (plugins not in the catalog: $(printf '%s' "$_missing" | tr '\n' ' ' | sed 's/ $//'))"
    SKIPPED=$((SKIPPED + 1))
    SKIPPED_NAMES="${SKIPPED_NAMES}  $(basename "$template_dir"): $(printf '%s' "$_missing" | tr '\n' ' ' | sed 's/ $//')
"
  else
    [ "$_check" = 2 ] && echo "    WARN could not check this template's plugins against the catalog; uploading anyway"
    upload_template "$template_dir"
  fi
  remaining=$((TOTAL - PROCESSED))
  [ "$UPLOAD_DELAY" -gt 0 ] && [ "$remaining" -gt 0 ] && sleep "$UPLOAD_DELAY"
done

DURATION=$(( $(date +%s) - START_TIME ))
print_summary "$TOTAL" "$SUCCEEDED" "$FAILED" "$SKIPPED" "$DURATION"
if [ -n "$SKIPPED_NAMES" ]; then
  echo ""
  echo "Skipped (load these plugins, e.g. LOAD_PLUGINS=y, then re-run this loader):"
  printf '%s' "$SKIPPED_NAMES"
fi

echo ""
echo "=== Done ==="

# Propagate failure to exit code so CI/init catches partial-failure runs.
[ "$FAILED" -gt 0 ] && exit 1
exit 0
