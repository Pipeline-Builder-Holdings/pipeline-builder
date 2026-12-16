#!/usr/bin/env bash
# =============================================================================
# Pipeline Builder - EC2 workload AWS credentials
# =============================================================================
# ask-agent and pipeline call AWS (Bedrock; pipeline also the secret-encryption
# kms:Decrypt) as their OWN roles, template.yaml AskAgentAwsRole and
# PipelineAwsRole. Neither pod can reach IMDS, which would hand it the WHOLE
# instance role, session-signing key included. This script runs on the HOST,
# which does hold the instance role, and for each workload:
#
#   1. `aws sts assume-role` for one hour (the most role chaining allows), at
#      the deploy region's STS endpoint (AWS_REGION in .env), with up to three
#      attempts so a transient STS error does not fail a boot or a refresh;
#   2. writes the `<svc>-aws-credentials` Secret with two keys:
#        config            `[default]` whose credential_process cats the JSON;
#        credentials.json  the credential_process document (Version 1,
#                          AccessKeyId, SecretAccessKey, SessionToken,
#                          Expiration).
#      The pod mounts it at /var/run/pb-aws with AWS_CONFIG_FILE pointing at the
#      config, so the SDK's default chain resolves these credentials and
#      re-reads the file as Expiration nears.
#
# Every role is assumed BEFORE anything is applied: a failed assume-role applies
# nothing, so the pods keep the previous credentials until they expire instead
# of losing one Secret. The manifests go to kubectl on stdin; no credential is
# written to disk on the host.
#
# Callers:
#   startup.sh        sources this file and calls pb_workload_aws_credentials
#                     before pb_apply_manifests (the pods mount the Secrets).
#   the timer         pipeline-workload-credentials.timer (bootstrap.sh Phase 13)
#                     EXECUTES it every 30 minutes: workload-credentials.sh [env_file]
#
# The role ARNs come from .env (ASK_AGENT_AWS_ROLE_ARN, PIPELINE_AWS_ROLE_ARN),
# where bootstrap.sh persists them from the stack. pb_split_app_env keeps them
# out of every pod.
# =============================================================================

# No `set` at the top level: this file is also SOURCED by startup.sh, and `set`
# would change the caller's shell. The executed path below sets its own.

PB_WORKLOAD_AWS_MOUNT="/var/run/pb-aws"

# _pb_wc_value <env_file> <KEY> — the last `KEY=` line's value, one layer of
# matching quotes stripped (as `source` would). Empty when absent (and status 0,
# so an absent key reaches the caller's ARN check under pipefail).
_pb_wc_value() {
  { grep -E "^$2=" "$1" 2>/dev/null || true; } | tail -1 | cut -d= -f2- \
    | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'\$/\1/"
}

_pb_wc_b64() { printf '%s' "$1" | base64 | tr -d '\n'; }

# _pb_wc_assume <arn> <app> <region> — `aws sts assume-role` for one hour,
# printing AccessKeyId, SecretAccessKey, SessionToken and Expiration
# tab-separated. Up to 3 attempts, 5 s then 10 s apart: a throttle or a blip at
# STS must not fail startup.sh (which then applies nothing) or leave the timer
# to try again only half an hour later.
_pb_wc_assume() {
  local attempt=1 out
  while :; do
    if out=$(aws sts assume-role --region "$3" --role-arn "$1" --role-session-name "pipeline-builder-$2" --duration-seconds 3600 \
      --query 'Credentials.[AccessKeyId,SecretAccessKey,SessionToken,Expiration]' --output text); then
      printf '%s' "$out"
      return 0
    fi
    [ "$attempt" -lt 3 ] || return 1
    sleep $((attempt * 5))
    attempt=$((attempt + 1))
  done
}

# pb_workload_aws_credentials <env_file> — assume both workload roles and apply
# their credential Secrets. Uses $PB_KUBECTL (default `kubectl`) and
# $PB_NAMESPACE (default pipeline-builder). Returns non-zero, applying nothing,
# on any failure.
pb_workload_aws_credentials() {
  local env_file="$1" ns="${PB_NAMESPACE:-pipeline-builder}" manifests="" pair app key arn out
  local akid secret token expiry config json region
  [ -f "$env_file" ] || { echo "ERROR: workload credentials: no env file at $env_file" >&2; return 1; }
  # The deploy region (bootstrap.sh pins AWS_REGION in .env): STS is called at
  # its regional endpoint, and the host's root profile names no region at all.
  region=$(_pb_wc_value "$env_file" AWS_REGION)
  if ! printf '%s' "$region" | grep -Eq '^[a-z]{2}(-[a-z]+)+-[0-9]+$'; then
    echo "ERROR: AWS_REGION in $env_file is '${region}', not an AWS region (bootstrap.sh pins it to the deploy region)" >&2
    return 1
  fi
  for pair in ask-agent:ASK_AGENT_AWS_ROLE_ARN pipeline:PIPELINE_AWS_ROLE_ARN; do
    app="${pair%%:*}" key="${pair#*:}"
    arn=$(_pb_wc_value "$env_file" "$key")
    if ! printf '%s' "$arn" | grep -Eq '^arn:aws[a-z-]*:iam::[0-9]{12}:role/[A-Za-z0-9+=,.@_/-]+$'; then
      echo "ERROR: $key in $env_file is '${arn}', not an IAM role ARN (bootstrap.sh persists it from the stack's ${app} workload role)" >&2
      return 1
    fi
  done
  for pair in ask-agent:ASK_AGENT_AWS_ROLE_ARN pipeline:PIPELINE_AWS_ROLE_ARN; do
    app="${pair%%:*}" key="${pair#*:}"
    arn=$(_pb_wc_value "$env_file" "$key")
    out=$(_pb_wc_assume "$arn" "$app" "$region") \
      || { echo "ERROR: workload credentials: AssumeRole on $key failed 3 times; nothing applied, ${app} keeps its current credentials until they expire" >&2; return 1; }
    IFS=$'\t' read -r akid secret token expiry <<< "$out"
    # Every field goes into JSON unescaped, so each must be the shape STS returns.
    if ! printf '%s' "$akid" | grep -Eq '^[A-Z0-9]{16,}$' \
      || ! printf '%s' "$secret" | grep -Eq '^[A-Za-z0-9/+=]{16,}$' \
      || ! printf '%s' "$token" | grep -Eq '^[A-Za-z0-9/+=]{16,}$' \
      || ! printf '%s' "$expiry" | grep -Eq '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+(Z|[+-][0-9]{2}:[0-9]{2})$'; then
      echo "ERROR: workload credentials: AssumeRole on $key returned an unexpected shape; nothing applied" >&2
      return 1
    fi
    config="[default]
credential_process = cat ${PB_WORKLOAD_AWS_MOUNT}/credentials.json
"
    json=$(printf '{"Version":1,"AccessKeyId":"%s","SecretAccessKey":"%s","SessionToken":"%s","Expiration":"%s"}' "$akid" "$secret" "$token" "$expiry")
    manifests+="---
apiVersion: v1
kind: Secret
metadata:
  name: ${app}-aws-credentials
  namespace: ${ns}
  labels:
    app: ${app}
type: Opaque
data:
  config: $(_pb_wc_b64 "$config")
  credentials.json: $(_pb_wc_b64 "$json")
"
  done
  # shellcheck disable=SC2086  # PB_KUBECTL is a command plus its arguments
  printf '%s' "$manifests" | ${PB_KUBECTL:-kubectl} apply -f - >/dev/null \
    || { echo "ERROR: workload credentials: kubectl apply of the credential Secrets failed" >&2; return 1; }
  echo "  Workload AWS credentials written: ask-agent-aws-credentials, pipeline-aws-credentials (valid 1h)"
}

# Executed (the timer, or by hand): kubectl as the minikube user when root,
# exactly as startup.sh does.
if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  set -euo pipefail
  _wc_dir="$(cd "$(dirname "$0")/.." && pwd)"
  if [ "$(id -u)" = "0" ]; then
    mk() { sudo -u minikube -- "$@"; }
    PB_KUBECTL="mk kubectl"
  fi
  pb_workload_aws_credentials "${1:-$_wc_dir/.env}"
fi
