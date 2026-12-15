#!/usr/bin/env bash
# =============================================================================
# The Platform model on Amazon Bedrock — setup.sh phase 5
# =============================================================================
# SOURCED, not run: setup.sh phase 5 sources this and calls pb_bedrock_phase5.
# It defines functions only, so test/deploy-contracts can source it and drive
# every path with a stub `aws` on PATH (no real AWS calls).
#
# The services that use the Platform model (pipeline: Generate; plugin: AI
# plugin drafts; ask-agent: Ask) reach Bedrock on their OWN role, never an API
# key. The grant exists exactly while PLATFORM_MODEL_ENABLED=true and
# PLATFORM_MODEL_BACKEND=bedrock; otherwise an earlier grant is detached and
# deleted. The profiles are AI_BEDROCK_PROFILES, or (empty) Haiku 5.5 and
# Sonnet 5.5 in AWS_REGION's geography, resolved by pb_platform_model_env
# (deploy/bin/platform-model.sh), the same resolver that builds the services'
# platform-model-env ConfigMap in phase 4, so the grant and the services'
# model list cannot disagree. Change them with phases 4-5 together
# (--from-phase 4 --to-phase 5), then restart pipeline, plugin and ask-agent.
# message and reporting get no role and no platform settings.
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
# PLATFORM_MODEL_MONTHLY_BUDGET_USD creates (or updates) an AWS Budget on
# Bedrock spend, alerting ALERT_EMAIL; unset, a leftover budget is removed.
# shutdown.sh removes it with the cluster.
#
# Globals read: ENV_FILE, CLUSTER_NAME, ACCOUNT_ID, AWS_PARTITION, ALERT_EMAIL.
# Needs: aws, jq, pb_platform_model_env (deploy/bin/platform-model.sh),
# associate_pod_identity (setup.sh).
# =============================================================================

# The service accounts the Bedrock grant goes to.
PB_BEDROCK_SAS="pipeline plugin ask-agent"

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

# pb_bedrock_revoke — the Platform model is not Bedrock: detach and delete every
# Bedrock policy an earlier run created (`<cluster>-eks-bedrock-*`, a name only
# this script uses). Harmless for routing to leave — the services only call
# Bedrock for PLATFORM_MODEL_BACKEND=bedrock — but a permission nobody needs is
# removed, not reported. The attachments are LISTED, not assumed. Non-fatal: a failure is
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
        echo "  detached ${_arn##*/} from role $_role (the Platform model is not Bedrock)"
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
      echo "  deleted IAM policy ${_arn##*/} (the Platform model is not Bedrock)"
    else
      echo "  WARNING: could not delete $_arn — delete it by hand: aws iam delete-policy --policy-arn $_arn" >&2
    fi
  done
}

# pb_platform_model_budget — the monthly AWS Budget on Bedrock spend. Created
# or updated while PLATFORM_MODEL_MONTHLY_BUDGET_USD is set (pb_platform_model_env
# accepts it only for backend=bedrock); removed otherwise. Anthropic models on
# Bedrock may bill under their own Marketplace service names as well as
# "Amazon Bedrock" — extend PB_BEDROCK_BUDGET_SERVICES if your bill shows them.
PB_BEDROCK_BUDGET_SERVICES='["Amazon Bedrock"]'
pb_platform_model_budget() {
  local _name="${CLUSTER_NAME}-platform-model-bedrock" _budget _notes _exists=0
  if aws budgets describe-budget --account-id "$ACCOUNT_ID" --budget-name "$_name" >/dev/null 2>&1; then _exists=1; fi
  if [ -z "${PB_PLATFORM_MODEL_MONTHLY_BUDGET_USD:-}" ]; then
    if [ "$_exists" = 1 ]; then
      if aws budgets delete-budget --account-id "$ACCOUNT_ID" --budget-name "$_name" >/dev/null; then
        echo "  removed AWS Budget $_name (PLATFORM_MODEL_MONTHLY_BUDGET_USD unset)"
      else
        echo "  WARNING: could not remove AWS Budget $_name — remove it by hand" >&2
      fi
    fi
    return 0
  fi
  _budget=$(jq -nc --arg n "$_name" --arg a "$PB_PLATFORM_MODEL_MONTHLY_BUDGET_USD" --argjson s "$PB_BEDROCK_BUDGET_SERVICES" \
    '{BudgetName: $n, BudgetType: "COST", TimeUnit: "MONTHLY", BudgetLimit: {Amount: $a, Unit: "USD"}, CostFilters: {Service: $s}}')
  if [ "$_exists" = 1 ]; then
    aws budgets update-budget --account-id "$ACCOUNT_ID" --new-budget "$_budget" >/dev/null || return 1
    echo "  updated AWS Budget $_name to USD ${PB_PLATFORM_MODEL_MONTHLY_BUDGET_USD}/month"
    return 0
  fi
  if [ -n "${ALERT_EMAIL:-}" ]; then
    _notes=$(jq -nc --arg e "$ALERT_EMAIL" '[
      {Notification: {NotificationType: "ACTUAL", ComparisonOperator: "GREATER_THAN", Threshold: 80, ThresholdType: "PERCENTAGE"},
       Subscribers: [{SubscriptionType: "EMAIL", Address: $e}]},
      {Notification: {NotificationType: "FORECASTED", ComparisonOperator: "GREATER_THAN", Threshold: 100, ThresholdType: "PERCENTAGE"},
       Subscribers: [{SubscriptionType: "EMAIL", Address: $e}]}]')
    aws budgets create-budget --account-id "$ACCOUNT_ID" --budget "$_budget" --notifications-with-subscribers "$_notes" >/dev/null || return 1
  else
    echo "  WARNING: no --alert-email — the AWS Budget $_name is created without a notification" >&2
    aws budgets create-budget --account-id "$ACCOUNT_ID" --budget "$_budget" >/dev/null || return 1
  fi
  echo "  created AWS Budget $_name (USD ${PB_PLATFORM_MODEL_MONTHLY_BUDGET_USD}/month on Bedrock)"
}

# pb_bedrock_phase5 — the phase 5 entry point. Reads the settings from .env
# ITSELF (pb_platform_model_env), never from the shell: a stale exported value
# must not grant what .env does not ask for.
pb_bedrock_phase5() {
  local _region
  pb_platform_model_env "$ENV_FILE" eks >/dev/null || return 1
  if [ "$PB_PLATFORM_MODEL_ENABLED" = true ] && [ "$PB_PLATFORM_MODEL_BACKEND" = bedrock ]; then
    _region=$(_pb_pm_value "$ENV_FILE" AWS_REGION)
    [ -n "$_region" ] || _region=$(_pb_pm_value "$ENV_FILE" AWS_DEFAULT_REGION)
    pb_bedrock_grant "$PB_AI_BEDROCK_PROFILES" "$_region" || return 1
  else
    echo "  the Platform model is not Bedrock — no Bedrock grant"
    pb_bedrock_revoke
  fi
  pb_platform_model_budget
}
