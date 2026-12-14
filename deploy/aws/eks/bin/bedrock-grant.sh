#!/usr/bin/env bash
# =============================================================================
# Amazon Bedrock for AI drafts (opt-in) — setup.sh phase 5
# =============================================================================
# SOURCED, not run: setup.sh phase 5 sources this and calls pb_bedrock_phase5.
# It defines functions only, so test/deploy-contracts can source it and drive
# every path with a stub `aws` on PATH (no real AWS calls).
#
# The services that make AI calls through a Bedrock route (pipeline: Generate;
# plugin: AI plugin drafts; ask-agent: Ask) reach Bedrock on their OWN role,
# never an API key. Opt in by listing inference profiles in AI_BEDROCK_PROFILES
# in .env (e.g. us.anthropic.claude-haiku-5-5). The same .env value reaches every
# pod through app-env (phase 4), where it is the services' opt-in AND their model
# list (ai-core offers exactly these profiles): change it with phases 4-5
# together (--from-phase 4 --to-phase 5), then restart pipeline, plugin and
# ask-agent. message and reporting run ai-core too, but get no role, so they
# never register Bedrock.
#
# The policy is built from AWS's own description of each profile
# (`get-inference-profile`), not from a hand-kept region list: a cross-region
# (`us.`) profile routes to the foundation model in SEVERAL regions, and Bedrock
# authorizes the call against the profile ARN AND the model in whichever region
# serves it — list only the profile and calls fail with AccessDenied. The model
# ARNs are allowed only THROUGH these profiles (bedrock:InferenceProfileArn), so
# the role cannot call a model directly or through any other profile. A `global.`
# profile is REFUSED: it routes to any commercial region worldwide, which is not
# a data-residency choice this script makes for an operator. No aws-marketplace
# permissions: enabling an Anthropic model (accepting its agreement) is a one-time
# console step for an operator, and the callers never need them (Bedrock user
# guide, "Access Amazon Bedrock foundation models").
#
# The profiles are resolved in .env's AWS_REGION — the region the services call
# Bedrock in — not setup's --region: a profile ARN is regional, so a grant built
# in another region would not match a single call.
#
# The three manifests pin AI_DEFAULT_PROVIDER / AI_FAILOVER_PROVIDERS /
# AI_DEFAULT_MODEL (checked by pb_bedrock_check_pins): the default pin is what
# the dashboard's pickers follow and what makes the failover chain explicit — an
# empty AI_FAILOVER_PROVIDERS next to a pinned default means NO failover, and the
# failover pin names exactly where a request refused by a scaled-down
# self-hosted model may be re-run. An entry left out entirely would let a .env
# value (app-env) decide instead. Switch the default to Bedrock by changing
# them in the manifests, after a quality check — never in .env (phase 4 refuses
# that: container env beats app-env, and .env reaches message/reporting, which
# have no Bedrock route).
#
# Globals read: ENV_FILE, K8S_DIR, CLUSTER_NAME, ACCOUNT_ID, AWS_PARTITION.
# Needs: aws, jq, pb_env_value (deploy/bin/common.sh), associate_pod_identity
# (setup.sh).
# =============================================================================

# The service accounts the Bedrock grant goes to. Each must pin the defaults.
PB_BEDROCK_SAS="pipeline plugin ask-agent"

# pb_manifest_env_value <manifest> <KEY> — the value of the first `- name: KEY`
# env entry (one layer of quotes stripped). Returns 1 when the entry is absent.
pb_manifest_env_value() {
  awk -v k="$2" '
    found {
      if (match($0, /^[[:space:]]*value:[[:space:]]*/)) {
        v = substr($0, RLENGTH + 1); sub(/[[:space:]]+$/, "", v)
        if (v ~ /^".*"$/ || v ~ /^'"'"'.*'"'"'$/) v = substr(v, 2, length(v) - 2)
        print v; ok = 1
      }
      exit
    }
    $0 ~ ("^[[:space:]]+- name: " k "$") { found = 1 }
    END { exit ok ? 0 : 1 }' "$1"
}

# pb_bedrock_check_pins <k8s_dir> — refuse (return 1) unless every Bedrock SA's
# manifest carries all three entries and pins AI_DEFAULT_PROVIDER to a NON-EMPTY
# value. An empty AI_DEFAULT_PROVIDER means "the first configured provider" and,
# with no default, an empty AI_FAILOVER_PROVIDERS means the IMPLICIT chain (every
# configured key-based / self-hosted provider) — the choices the pins exist to
# make explicit. With the default pinned, an empty AI_FAILOVER_PROVIDERS is NO
# failover (ai-core platformFailoverChain), which is accepted. AI_DEFAULT_MODEL
# may be "" (the provider's first model). Every entry must be present so a .env
# value cannot reach these services.
pb_bedrock_check_pins() {
  local _dir="$1" _sa _key _v _default _bad=0
  for _sa in $PB_BEDROCK_SAS; do
    _default=""
    for _key in AI_DEFAULT_PROVIDER AI_FAILOVER_PROVIDERS AI_DEFAULT_MODEL; do
      if ! _v=$(pb_manifest_env_value "$_dir/${_sa}.yaml" "$_key"); then
        echo "ERROR: AI_BEDROCK_PROFILES is set but k8s/${_sa}.yaml does not set ${_key}." >&2
        _bad=1
        continue
      fi
      case "$_key" in
        AI_DEFAULT_PROVIDER)
          _default="$_v"
          if [ -z "$_v" ]; then
            echo "ERROR: AI_BEDROCK_PROFILES is set but k8s/${_sa}.yaml pins AI_DEFAULT_PROVIDER to an EMPTY value (= the first configured provider)." >&2
            _bad=1
          fi ;;
        AI_FAILOVER_PROVIDERS)
          # Empty WITH a default pinned = no failover: accepted. Empty with no
          # default = the implicit chain; the default's own error covers it, and
          # this one names the second half.
          if [ -z "$_v" ] && [ -z "$_default" ]; then
            echo "ERROR: AI_BEDROCK_PROFILES is set but k8s/${_sa}.yaml leaves AI_FAILOVER_PROVIDERS EMPTY with no default pinned (= the implicit chain over every configured key-based / self-hosted provider)." >&2
            _bad=1
          fi ;;
      esac
    done
  done
  if [ "$_bad" = 1 ]; then
    echo "       The Bedrock role would silently make Bedrock the default and the failover target." >&2
    return 1
  fi
}

# pb_bedrock_policy_doc <profile_arns_json> <model_arns_json> — the policy.
pb_bedrock_policy_doc() {
  jq -nc --argjson p "$1" --argjson m "$2" '{
    Version: "2012-10-17",
    Statement: [
      { Sid: "InvokeThroughProfiles", Effect: "Allow",
        Action: ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"], Resource: $p },
      { Sid: "ModelsBehindProfilesOnly", Effect: "Allow",
        Action: ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"], Resource: $m,
        Condition: { StringLike: { "bedrock:InferenceProfileArn": $p } } }
    ] }'
}

# pb_bedrock_grant <profiles> <region> — create or update the policy per SA and
# associate it. Returns 1 (with an error) on anything it refuses.
pb_bedrock_grant() {
  local _profiles="$1" _region="$2" _profile _desc _profile_arns='[]' _model_arns='[]' _cli_err _doc
  local _sa _name _arn _current _live _old _oldest
  pb_bedrock_check_pins "$K8S_DIR" || return 1
  _cli_err=$(mktemp)
  for _profile in $(printf '%s' "$_profiles" | tr ',' ' '); do
    case "$_profile" in
      global.*|*/global.*)
        echo "ERROR: AI_BEDROCK_PROFILES: '$_profile' is a global inference profile — it routes to any commercial region worldwide. Use a geographic one (us., eu., apac.)." >&2
        rm -f "$_cli_err"; return 1 ;;
    esac
    # stderr kept apart: a CLI warning on a SUCCESSFUL call would otherwise be
    # parsed as part of the JSON below.
    if ! _desc=$(aws bedrock get-inference-profile --region "$_region" --inference-profile-identifier "$_profile" \
        --query '{arn:inferenceProfileArn,models:models[].modelArn}' --output json 2>"$_cli_err"); then
      echo "ERROR: AI_BEDROCK_PROFILES: cannot read inference profile '$_profile' in $_region — $(tail -1 "$_cli_err")" >&2
      rm -f "$_cli_err"; return 1
    fi
    # Defence in depth for an id that does not say `global.`: a model ARN with an
    # EMPTY region field is global routing all the same.
    if jq -e '[.arn] + .models | any(split(":")[3] == "" or test("/global\\."))' <<<"$_desc" >/dev/null; then
      echo "ERROR: AI_BEDROCK_PROFILES: '$_profile' resolves to global routing (a model or profile ARN with no region) — refused." >&2
      rm -f "$_cli_err"; return 1
    fi
    _profile_arns=$(jq -c --argjson d "$_desc" '. + [$d.arn]' <<<"$_profile_arns")
    _model_arns=$(jq -c --argjson d "$_desc" '(. + $d.models) | unique' <<<"$_model_arns")
  done
  rm -f "$_cli_err"
  if [ "$(jq 'length' <<<"$_model_arns")" -eq 0 ]; then
    echo "ERROR: AI_BEDROCK_PROFILES resolved to no foundation models — refusing an empty grant" >&2
    return 1
  fi
  _doc=$(pb_bedrock_policy_doc "$_profile_arns" "$_model_arns")
  for _sa in $PB_BEDROCK_SAS; do
    _name="${CLUSTER_NAME}-eks-bedrock-${_sa}"
    _arn="arn:${AWS_PARTITION}:iam::${ACCOUNT_ID}:policy/${_name}"
    _cli_err=$(mktemp)
    if _current=$(aws iam get-policy --policy-arn "$_arn" --query Policy.DefaultVersionId --output text 2>"$_cli_err"); then
      # UPDATE, unlike grant_pod_identity's reuse: a changed profile list must
      # change the grant, and an attached policy cannot be deleted to rebuild it.
      _live=$(aws iam get-policy-version --policy-arn "$_arn" --version-id "$_current" --query PolicyVersion.Document --output json) || return 1
      if [ "$(jq -S . <<<"$_live")" = "$(jq -S . <<<"$_doc")" ]; then
        echo "  Bedrock policy $_name is current"
      else
        # A managed policy keeps at most 5 versions (the default included): with
        # 4 non-default ones, drop the oldest first. --output text separates the
        # ids with TABS: take the first word.
        _old=$(aws iam list-policy-versions --policy-arn "$_arn" \
          --query 'sort_by(Versions[?IsDefaultVersion==`false`], &CreateDate)[].VersionId' --output text) || return 1
        if [ "$(wc -w <<<"$_old")" -ge 4 ]; then
          read -r _oldest _ <<<"$_old"
          aws iam delete-policy-version --policy-arn "$_arn" --version-id "$_oldest" || return 1
        fi
        aws iam create-policy-version --policy-arn "$_arn" --policy-document "$_doc" --set-as-default >/dev/null || return 1
        echo "  updated Bedrock policy $_name to the profiles in AI_BEDROCK_PROFILES"
      fi
    elif grep -q 'NoSuchEntity' "$_cli_err"; then
      aws iam create-policy --policy-name "$_name" --policy-document "$_doc" >/dev/null || return 1
      echo "  created scoped IAM policy $_name (bedrock:InvokeModel* through ${_profiles} only)"
    else
      # Throttling, a missing iam:GetPolicy, an expired session: NOT "absent" —
      # creating would fail with EntityAlreadyExists and hide the real cause.
      echo "ERROR: cannot read IAM policy $_name — $(tail -1 "$_cli_err")" >&2
      rm -f "$_cli_err"; return 1
    fi
    rm -f "$_cli_err"
    associate_pod_identity "$_sa" "$_arn"
  done
}

# pb_bedrock_revoke — opting OUT: detach and delete every Bedrock policy an
# earlier run created (`<cluster>-eks-bedrock-*`, a name only this script uses).
# Harmless for routing to leave — without AI_BEDROCK_PROFILES (or BEDROCK_ENABLED)
# in app-env no service offers Bedrock — but a permission nobody needs is removed,
# not reported. The attachments are LISTED, not assumed. Non-fatal: a failure is
# reported with the command to finish by hand, and the deploy goes on.
pb_bedrock_revoke() {
  local _prefix="${CLUSTER_NAME}-eks-bedrock-" _leftover _arn _roles _role _v _ok
  _leftover=$(aws iam list-policies --scope Local \
    --query "Policies[?starts_with(PolicyName, '${_prefix}')].Arn" --output text 2>/dev/null || true)
  [ -n "$_leftover" ] && [ "$_leftover" != None ] || return 0
  for _arn in $_leftover; do
    _ok=1
    if ! _roles=$(aws iam list-entities-for-policy --policy-arn "$_arn" --entity-filter Role \
        --query 'PolicyRoles[].RoleName' --output text 2>/dev/null); then
      echo "  WARNING: cannot list what $_arn is attached to — remove it by hand: aws iam list-entities-for-policy --policy-arn $_arn" >&2
      continue
    fi
    for _role in $_roles; do
      [ "$_role" = None ] && continue
      if aws iam detach-role-policy --role-name "$_role" --policy-arn "$_arn" 2>/dev/null; then
        echo "  detached ${_arn##*/} from role $_role (Bedrock opted out)"
      else
        echo "  WARNING: could not detach ${_arn##*/} from role $_role — detach it by hand" >&2
        _ok=0
      fi
    done
    [ "$_ok" = 1 ] || continue
    for _v in $(aws iam list-policy-versions --policy-arn "$_arn" \
        --query 'Versions[?IsDefaultVersion==`false`].VersionId' --output text 2>/dev/null); do
      [ "$_v" = None ] && continue
      aws iam delete-policy-version --policy-arn "$_arn" --version-id "$_v" 2>/dev/null || true
    done
    if aws iam delete-policy --policy-arn "$_arn" 2>/dev/null; then
      echo "  deleted IAM policy ${_arn##*/} (Bedrock opted out)"
    else
      echo "  WARNING: could not delete $_arn — delete it by hand: aws iam delete-policy --policy-arn $_arn" >&2
    fi
  done
}

# pb_bedrock_phase5 — the phase 5 entry point. Reads the opt-in from .env ITSELF
# (pb_env_value), never from the shell: a stale exported AI_BEDROCK_PROFILES must
# not grant what .env does not ask for.
pb_bedrock_phase5() {
  local _profiles _region
  _profiles=$(pb_env_value AI_BEDROCK_PROFILES "$ENV_FILE")
  if [ -z "$_profiles" ]; then
    echo "  AI_BEDROCK_PROFILES unset — no Bedrock grant (AI drafts use the self-hosted model or an org's own key)"
    pb_bedrock_revoke
    return 0
  fi
  _region=$(pb_env_value AWS_REGION "$ENV_FILE")
  [ -n "$_region" ] || _region=$(pb_env_value AWS_DEFAULT_REGION "$ENV_FILE")
  if [ -z "$_region" ]; then
    echo "ERROR: AI_BEDROCK_PROFILES is set but .env has no AWS_REGION — the services would not register Bedrock." >&2
    return 1
  fi
  pb_bedrock_grant "$_profiles" "$_region"
}
