#!/usr/bin/env bash
# Copyright 2026 Pipeline Builder Contributors
# SPDX-License-Identifier: Apache-2.0
#
# Post-provision smoke checks — the paths that fail SILENTLY after a deploy that
# otherwise looks green. Every target's setup runs this as its final phase.
#
#   post-provision-smoke.sh <k8s|docker>
#
#   k8s     exec into the target's Deployments (NAMESPACE, default pipeline-builder)
#   docker  exec into the compose containers
#
# There is no CodePipeline check: the platform holds no CodePipeline access.
# Pipelines run in customers' accounts, only through their pipeline runners
# (deploy/bin/runner-smoke.sh exercises that path end to end).
#
# Checks (each prints PASS / WARN / SKIP with the reason; NONE is fatal — the
# deploy has already happened, and a half-failed smoke run must not abort the
# rest of a setup script. The summary line is what to read):
#   1. alert delivery — posts a synthetic warning alert INTO Alertmanager and
#      watches alertmanager_notifications_{total,failed_total}{integration="slack"}
#      move. This exercises the real route, the Slack Secret and the pod's egress
#      NetworkPolicy — not a curl from this host, which proves none of those.
#   2. email — sends one message through platform's own email service (its own
#      EMAIL_* config and egress) to SMOKE_EMAIL_TO (default ALERT_EMAIL).
#   3. denied connection (k8s) — a throwaway pod OUTSIDE the mesh, whose egress
#      no policy opens, tries 1.1.1.1:443. It must be BLOCKED; OPEN means the
#      CNI is not enforcing NetworkPolicy at all (see eks cluster/nodeclass.yaml).
#   4. toolchain — inside the plugin pod, resolves the managed toolchain release
#      for a synthetic smoke org (no org default, no canary, a root) with the
#      platform's own resolver. It must answer resolvedVia=default with BOTH
#      halves (pipeline-bootstrap + cdk-synth) of one release, each with a signed
#      image digest. TOOLCHAIN_NO_DEFAULT means no platform default was ever set
#      (init-platform.sh sets it), so every pipeline synth would fail.
#   5. Platform model — inside the ask-agent pod, with ITS env and credentials
#      (Pod Identity on eks, the instance role on ec2, .env keys locally), one
#      tiny call to the Platform model: Bedrock answers a 5-token prompt on the
#      first profile; self-hosted lists the served model. AccessDenied (no or a
#      wrong Bedrock grant) and a model not enabled in the Bedrock console WARN
#      with the fix. SKIP when PLATFORM_MODEL_ENABLED=false.
#
# Env: NAMESPACE, PB_SMOKE_KUBECTL (default `kubectl`; ec2 passes
# `sudo -u minikube kubectl`), SMOKE_EMAIL_TO | ALERT_EMAIL, SLACK_CRITICAL_WEBHOOK_URL /
# SLACK_WARNING_WEBHOOK_URL (only to decide whether Slack is configured),
# SMOKE_SKIP=alert,email,netpol,toolchain,platform-model (comma list) to skip checks,
# SMOKE_TOOLCHAIN_ORG (default pb-smoke-toolchain) — the synthetic org resolved for.

set -uo pipefail

MODE="${1:?usage: post-provision-smoke.sh <k8s|docker>}"
# Validate the mode UP FRONT. Without this a typo ("kubernetes", "compose") ran
# every check against a mode `_exec`/`_ready` don't know, so each one warned or
# skipped and the run still reported a clean-looking summary.
case "$MODE" in
  k8s|docker) ;;
  *) echo "ERROR: unknown mode '$MODE' (expected k8s|docker)" >&2; exit 2 ;;
esac
# Nothing may follow the mode. A silently-ignored argument reads as an option
# that took effect, and the run still reports a clean summary.
[ "$#" -le 1 ] || { echo "ERROR: unexpected argument '$2'" >&2; exit 2; }
NS="${NAMESPACE:-pipeline-builder}"
SKIP=",${SMOKE_SKIP:-},"
# Pinned like every other busybox in the manifests.
PROBE_IMAGE="busybox@sha256:dc2d74b28e4cf8984fa52af1f39bc7c3d9c73760b41a74d629f5d11b1ab28616"  # busybox:1.38

# Word-split on purpose: PB_SMOKE_KUBECTL may be a command prefix.
# shellcheck disable=SC2206
KC=(${PB_SMOKE_KUBECTL:-kubectl})

PASS=0; WARN=0; SKIPPED=0
pass() { echo "  PASS  $1"; PASS=$((PASS + 1)); }
warn() { echo "  WARN  $1" >&2; WARN=$((WARN + 1)); }
# SKIPs are counted too: every check can legitimately skip itself (Slack off,
# EMAIL_ENABLED false, SMOKE_SKIP=…), and a run where NOTHING executed used to
# print the same "0 passed, 0 warning(s)" as a run where everything passed.
skip() { echo "  SKIP  $1"; SKIPPED=$((SKIPPED + 1)); }

# _exec <workload> <cmd...> — run a command in the service's container.
_exec() {
  local svc="$1"; shift
  # No `*)` arm: MODE is validated to k8s|docker before anything runs.
  case "$MODE" in
    k8s)    "${KC[@]}" -n "$NS" exec "deploy/$svc" -- "$@" ;;
    docker) docker exec "$svc" "$@" ;;
  esac
}

# _ready <workload> — wait (bounded) until the service can be exec'd into, so a
# check that runs seconds after `apply` / `up -d` does not warn on a pod that is
# merely still starting.
_ready() {
  local svc="$1" _
  case "$MODE" in
    k8s) "${KC[@]}" -n "$NS" rollout status "deploy/$svc" --timeout=180s >/dev/null 2>&1 && return 0 ;;
    docker)
      for _ in $(seq 1 36); do
        docker exec "$svc" true >/dev/null 2>&1 && return 0
        sleep 5
      done ;;
  esac
  warn "$svc is not ready — its checks are skipped"
  return 1
}

# ---- 1. alert delivery ------------------------------------------------------
_am_counter() {  # $1 = metric name; sums every slack-integration series
  _exec alertmanager wget -qO- http://localhost:9093/metrics 2>/dev/null \
    | awk -v m="$1" '$1 ~ "^"m"\\{" && $1 ~ /integration="slack"/ { s += $2 } END { print s + 0 }'
}

pb_smoke_alert() {
  if [ -z "${SLACK_CRITICAL_WEBHOOK_URL:-}${SLACK_WARNING_WEBHOOK_URL:-}" ]; then
    skip "alert delivery — no Slack webhook URL is set, so there is nothing to test (SLACK_ALERTS_ENABLED is a separate DECLARATION; this check keys on whether delivery is actually possible)"
    return 0
  fi
  local sent0 fail0 sent fail _
  _ready alertmanager || return 0
  sent0=$(_am_counter alertmanager_notifications_total) || { warn "alert delivery — cannot read Alertmanager metrics"; return 0; }
  fail0=$(_am_counter alertmanager_notifications_failed_total)
  if ! _exec alertmanager wget -qO- --header 'Content-Type: application/json' \
      --post-data '[{"labels":{"alertname":"PipelineBuilderDeploySmokeTest","severity":"warning","tenancy":"platform","component":"deploy"},"annotations":{"summary":"Deploy smoke test — delivery check, safe to ignore","description":"Posted by deploy/bin/post-provision-smoke.sh after a provision."}}]' \
      http://localhost:9093/api/v2/alerts >/dev/null 2>&1; then
    warn "alert delivery — could not post a test alert to Alertmanager"
    return 0
  fi
  # group_wait is 30s; give it up to ~2 minutes.
  for _ in $(seq 1 24); do
    sleep 5
    sent=$(_am_counter alertmanager_notifications_total)
    fail=$(_am_counter alertmanager_notifications_failed_total)
    if awk -v a="$fail" -v b="$fail0" 'BEGIN { exit !(a > b) }'; then
      warn "alert delivery — Alertmanager FAILED to deliver the test alert to Slack (check the webhook URL and the allow-alertmanager-external-egress NetworkPolicy; kubectl -n $NS logs deploy/alertmanager)"
      return 0
    fi
    if awk -v a="$sent" -v b="$sent0" 'BEGIN { exit !(a > b) }'; then
      pass "alert delivery — test alert delivered to Slack (#ops-warnings)"
      return 0
    fi
  done
  warn "alert delivery — no Slack notification attempt within 2 minutes"
}

# ---- 2. email ---------------------------------------------------------------
pb_smoke_email() {
  local to="${SMOKE_EMAIL_TO:-${ALERT_EMAIL:-}}"
  if [ "${EMAIL_ENABLED:-false}" != true ]; then skip "email — EMAIL_ENABLED is not true"; return 0; fi
  if [ -z "$to" ]; then skip "email — set SMOKE_EMAIL_TO (or ALERT_EMAIL) to send a test message"; return 0; fi
  case "$to" in *[!A-Za-z0-9@._+-]*) warn "email — refusing an unusual recipient address: $to"; return 0 ;; esac
  local js out
  _ready platform || return 0
  js="const { emailService } = await import('/app/utils/email.js');
const ok = await emailService.send({ to: '${to}', subject: 'Pipeline Builder deploy smoke test',
  text: 'Sent by deploy/bin/post-provision-smoke.sh: outbound email from this deployment works.' });
process.exit(ok ? 0 : 1);"
  if out=$(_exec platform node --input-type=module -e "$js" 2>&1); then
    pass "email — test message sent to $to"
  else
    warn "email — platform could not send ($(printf '%s' "$out" | tail -1)); check EMAIL_* in .env and the platform egress NetworkPolicy"
  fi
}

# ---- 3. denied connection ---------------------------------------------------
# A pod OUTSIDE the mesh (dataplane-mode none), labelled so that no egress
# policy but DNS + in-namespace applies. Its connection to the public internet
# must be dropped. DNS must still work, or "blocked" proves nothing.
#
# IT RETRIES, and that is the whole point. The EKS NodeClass runs
# `networkPolicy: DefaultAllow`, which AWS defines as: "until all of the policies
# are configured for the new pod, containers in the new pod will start with a
# default allow policy". A one-shot pod that connects the instant it starts is
# therefore measuring that documented startup window, not enforcement — and it
# reported "NOT ENFORCED" on a cluster where policies were working perfectly.
# MEASURED on EKS Auto Mode: connecting immediately gave OPEN twice; the same
# probe after a 25s settle gave BLOCKED, and a long-lived pod gave BLOCKED on
# every check. So poll until the agent has programmed the pod (up to ~60s) and
# only call it OPEN if it is still reachable at the end.
pb_probe_denied_connection() {
  local out
  out=$("${KC[@]}" -n "$NS" run "pb-netpol-probe-$$" --rm -i --restart=Never --quiet \
    --image="$PROBE_IMAGE" \
    --labels="app=pb-netpol-probe,istio.io/dataplane-mode=none" \
    --overrides='{"spec":{"automountServiceAccountToken":false,"securityContext":{"runAsNonRoot":true,"runAsUser":65534,"seccompProfile":{"type":"RuntimeDefault"}},"containers":[{"name":"probe","image":"'"$PROBE_IMAGE"'","command":["sh","-c","nslookup one.one.one.one >/dev/null 2>&1 || { echo NODNS; exit 0; }; i=0; while [ $i -lt 12 ]; do nc -z -w 5 1.1.1.1 443 || { echo BLOCKED; exit 0; }; i=$((i+1)); sleep 5; done; echo OPEN"],"securityContext":{"allowPrivilegeEscalation":false,"capabilities":{"drop":["ALL"]}},"resources":{"requests":{"cpu":"10m","memory":"16Mi"},"limits":{"cpu":"50m","memory":"32Mi"}}}]}}' \
    2>&1 | tail -1)
  case "$out" in
    BLOCKED) pass "network policy — a denied connection is denied (NetworkPolicy is enforced)" ;;
    OPEN)    warn "network policy — NOT ENFORCED: a pod no policy allows still reached 1.1.1.1:443 after ~60s of retries. Every NetworkPolicy in k8s/networkpolicy.yaml is inert on this CNI (EKS: check kube-system/amazon-vpc-cni and the pipeline-builder NodeClass)" ;;
    NODNS)   warn "network policy — probe pod could not resolve DNS, so the result is inconclusive" ;;
    *)       warn "network policy — probe did not run cleanly: $out" ;;
  esac
}

# ---- 4. toolchain release ---------------------------------------------------
# The platform's own resolver, in the plugin pod (its DB credentials, elevated
# reads), for a synthetic ROOT org: getParent answers "no parent", so the org
# can't inherit anything and the answer must come from the platform default.
pb_smoke_toolchain() {
  local org="${SMOKE_TOOLCHAIN_ORG:-pb-smoke-toolchain}" js out
  case "$org" in *[!A-Za-z0-9._-]*) warn "toolchain — refusing an unusual SMOKE_TOOLCHAIN_ORG: $org"; return 0 ;; esac
  _ready plugin || return 0
  js="const pd = await import('@pipeline-builder/pipeline-data');
if (typeof pd.resolveManagedToolchainWith !== 'function') { console.log('NO_RESOLVER'); process.exit(0); }
const deps = {
  read: (fn) => pd.runWithTenantContext({ isSuperAdmin: true }, () => pd.withTenantTx((tx) => fn(tx))),
  getParent: async () => undefined,
};
try {
  const r = await pd.resolveManagedToolchainWith(deps, { orgId: '${org}' });
  const ok = (p, n) => p && p.name === n && p.version === r.releaseVersion && /^sha256:[0-9a-f]{64}\$/.test(p.imageDigest || '');
  console.log(['OK', r.releaseVersion, r.resolvedVia, ok(r.bootstrap, 'pipeline-bootstrap') ? 'pair' : 'nopair', ok(r.synth, 'cdk-synth') ? 'pair' : 'nopair'].join(' '));
} catch (e) { console.log(['ERR', e.code || e.name || 'Error', String(e.message || e).replace(/\s+/g, ' ')].join(' ')); }
process.exit(0);"
  out=$(_exec plugin node --input-type=module -e "$js" 2>&1 | tail -1)
  case "$out" in
    'OK '*' default pair pair')
      pass "toolchain — release $(printf '%s' "$out" | awk '{print $2}') is the platform default; both halves resolve with signed digests" ;;
    'OK '*)
      warn "toolchain — resolved '$out' (expected resolvedVia=default with both halves signed: 'OK <release> default pair pair')" ;;
    'ERR TOOLCHAIN_NO_DEFAULT'*)
      warn "toolchain — NO platform default release is set: every pipeline synth fails with BOOTSTRAP_IMAGE_UNRESOLVED. Run deploy/bin/init-platform.sh (it uploads the release and sets the initial default)" ;;
    NO_RESOLVER)
      warn "toolchain — the plugin image has no managed-toolchain resolver (an image older than this deploy tree)" ;;
    *)
      warn "toolchain — could not resolve the managed toolchain release: $out" ;;
  esac
}

# ---- 5. Platform model ------------------------------------------------------
# One call from ask-agent, the service Ask runs in. The SDKs are ai-core's own
# dependencies, resolved from ai-core's location (pnpm does not hoist them).
pb_smoke_platform_model() {
  local js out
  _ready ask-agent || return 0
  js="const env = process.env;
if (env.PLATFORM_MODEL_ENABLED !== 'true') { console.log('DISABLED'); process.exit(0); }
const { createRequire } = await import('node:module');
const req = createRequire(import.meta.resolve('@pipeline-builder/ai-core'));
const line = (s) => String(s).replace(/\\s+/g, ' ').slice(0, 300);
try {
  if (env.PLATFORM_MODEL_BACKEND === 'bedrock') {
    const profile = (env.AI_BEDROCK_PROFILES || '').split(',')[0].trim();
    if (!profile) { console.log('ERR no AI_BEDROCK_PROFILES in the ask-agent env'); process.exit(0); }
    const { generateText } = await import(req.resolve('ai'));
    const { createAmazonBedrock } = await import(req.resolve('@ai-sdk/amazon-bedrock'));
    const bedrock = createAmazonBedrock({ region: env.AWS_REGION });
    const r = await generateText({ model: bedrock(profile), prompt: 'Reply with OK.', maxOutputTokens: 5, maxRetries: 0 });
    console.log(['OK', 'bedrock', profile, r.text ? 'text' : 'empty'].join(' '));
  } else {
    const base = (env.OPENAI_COMPATIBLE_BASE_URL || '').replace(/\\/+\$/, '');
    const want = (env.OPENAI_COMPATIBLE_MODELS || '').split(',')[0].split('|')[0].trim();
    const res = await fetch(base + '/models', { signal: AbortSignal.timeout(15000) });
    const ids = res.ok ? ((await res.json()).data || []).map((m) => m.id) : [];
    console.log(ids.includes(want) ? ['OK', 'self-hosted', want].join(' ') : ['NOMODEL', want, res.status, ids.join(',')].join(' '));
  }
} catch (e) {
  const m = line((e.name || 'Error') + ': ' + (e.message || e));
  if (/AccessDenied|not authorized/i.test(m)) console.log('DENIED ' + m);
  else if (/access to the model|not enabled|model identifier is invalid|ResourceNotFound|use case details/i.test(m)) console.log('NOTENABLED ' + m);
  else console.log('ERR ' + m);
}
process.exit(0);"
  out=$(_exec ask-agent node --input-type=module -e "$js" 2>&1 | tail -1)
  case "$out" in
    DISABLED)
      skip "Platform model — PLATFORM_MODEL_ENABLED=false (organizations use their own keys)" ;;
    'OK bedrock '*)
      pass "Platform model — Bedrock answered on $(printf '%s' "$out" | awk '{print $3}')" ;;
    'OK self-hosted '*)
      pass "Platform model — the self-hosted model serves $(printf '%s' "$out" | awk '{print $3}')" ;;
    'DENIED '*)
      warn "Platform model — Bedrock AccessDenied: the services' Bedrock grant is missing or does not cover the profile (eks: setup.sh --from-phase 4 --to-phase 5; ec2: the stack's BedrockProfiles). ${out#DENIED }" ;;
    'NOTENABLED '*)
      warn "Platform model — the model is not enabled for this account: enable the Anthropic models in the Bedrock console (Model access) in AWS_REGION. ${out#NOTENABLED }" ;;
    'NOMODEL '*)
      warn "Platform model — the self-hosted endpoint does not list the configured model yet (first start pulls it; the pod stays NotReady until then): $out" ;;
    *)
      warn "Platform model — the probe failed: $out" ;;
  esac
}

echo ""
echo "=== Post-provision smoke checks ($MODE) ==="
case "$SKIP" in *,alert,*) skip "alert delivery (SMOKE_SKIP)" ;; *) pb_smoke_alert ;; esac
case "$SKIP" in *,email,*) skip "email (SMOKE_SKIP)" ;; *) pb_smoke_email ;; esac
case "$SKIP" in *,toolchain,*) skip "toolchain (SMOKE_SKIP)" ;; *) pb_smoke_toolchain ;; esac
case "$SKIP" in *,platform-model,*) skip "Platform model (SMOKE_SKIP)" ;; *) pb_smoke_platform_model ;; esac
if [ "$MODE" = k8s ]; then
  case "$SKIP" in *,netpol,*) skip "network policy (SMOKE_SKIP)" ;; *) pb_probe_denied_connection ;; esac
fi
echo "  smoke: ${PASS} passed, ${WARN} warning(s), ${SKIPPED} skipped"
if [ "$PASS" -eq 0 ] && [ "$WARN" -eq 0 ]; then
  # Every check opted out. That is NOT a green run — it proves nothing about
  # alert delivery, email, the Platform model or NetworkPolicy enforcement, so say so rather than
  # let "0 passed, 0 warning(s)" read like a clean bill of health.
  echo "  NOTE: no smoke check actually ran (all ${SKIPPED} skipped) — nothing was verified." >&2
fi
[ "$WARN" -eq 0 ] || echo "  (warnings are non-fatal — the deploy completed; fix them before relying on alerts/email)" >&2
exit 0
