#!/usr/bin/env bash
set -euo pipefail

# =============================================================================
# Pipeline Builder - Minikube Startup (fast RESUME of a stopped cluster)
# =============================================================================
# Brings a previously-provisioned minikube cluster back up after `shutdown.sh`:
# resumes the VM (all /data preserved), waits for pods, and re-establishes the
# host port-forwards. It deliberately does NOT re-install the Istio mesh / KEDA
# or re-apply the k8s manifests — those persist across stop/start — so it's much
# faster than a full setup.
#
# The three lifecycle scripts (mirroring the aws/ec2 target):
#   setup.sh     — first-time provision: CREATE the cluster + install mesh/KEDA +
#                  apply manifests (also the RECREATE path; prompts before wiping)
#   startup.sh   — this: RESUME an existing (stopped) cluster + reconnect forwards
#   shutdown.sh  — graceful `minikube stop` (preserves data + cluster state)
# =============================================================================

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
DEPLOY_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
BIN_DIR="$(cd "$SCRIPT_DIR/../../../bin" && pwd)"   # deploy/bin (shared helpers)
NAMESPACE="pipeline-builder"
PROFILE="pipeline-builder"
ENV_FILE="$DEPLOY_DIR/.env"
MK_PROFILE_DIR="${MINIKUBE_HOME:-$HOME/.minikube}/profiles/$PROFILE"
# Resumes what setup.sh provisioned; it changes nothing. A change to
# PLATFORM_MODEL_* (or AI_BEDROCK_PROFILES / OPENAI_COMPATIBLE_*) in .env takes
# effect by re-running setup.sh, which rebuilds the platform-model-env ConfigMap
# and applies (or deletes) the self-hosted platform-model.
#
# (LEAN is a PROVISION-time choice — what setup.sh applied — so it has no effect
# here; a warning below says so rather than letting it look honoured.)

# Shared helpers (preflight; pb_port_forward). Sourcing common.sh cd's to /tmp —
# every path above is absolute, so that's safe.
# shellcheck source=../../../bin/common.sh
. "$BIN_DIR/common.sh"
# shellcheck disable=SC2034
PB_KUBECTL="kubectl"
# shellcheck disable=SC2034
PB_NAMESPACE="$NAMESPACE"
# shellcheck source=../../../bin/k8s-resources.sh
. "$BIN_DIR/k8s-resources.sh"

log() { echo ""; echo "=== $1 ==="; }

preflight minikube kubectl

# No cluster yet → this is a first-time bring-up, not a resume. Point at setup.sh
# rather than silently creating one here (create belongs to setup, with its sizing
# flags + RECREATE prompt).
if [ ! -f "$MK_PROFILE_DIR/config.json" ]; then
  echo "ERROR: no '$PROFILE' minikube cluster found — nothing to resume." >&2
  echo "       Provision it first: deploy/local/minikube/bin/setup.sh" >&2
  exit 1
fi

# -- Resume the cluster -------------------------------------------------------
# No sizing flags on a resume (create-only; passing them can force a rebuild that
# wipes /data — see setup.sh). This just restarts the stopped VM with its data.
log "Resuming Minikube (data preserved)"
minikube start --profile="$PROFILE"

# Re-apply the inotify limits (sysctl -w doesn't survive `minikube stop`). Without
# this, alloy fails on resume with "too many open files" once the pod count
# rebuilds. Mirrors the setup.sh block.
minikube ssh --profile="$PROFILE" -- "sudo sysctl -w fs.inotify.max_user_instances=512 fs.inotify.max_user_watches=524288" >/dev/null 2>&1 || true

log "Waiting for cluster"
for i in $(seq 1 30); do
  kubectl cluster-info >/dev/null 2>&1 && break
  [ "$i" = "30" ] && { echo "ERROR: API server not reachable" >&2; exit 1; }
  sleep 1
done

# -- Wait for pods ------------------------------------------------------------
log "Waiting for pods"
kubectl wait --for=condition=Ready pod -l app=postgres -n "$NAMESPACE" --timeout=180s 2>/dev/null || echo "  postgres not ready"
kubectl wait --for=condition=Ready pod -l app=mongodb  -n "$NAMESPACE" --timeout=180s 2>/dev/null || echo "  mongodb not ready"
# Mirrors the wait in setup.sh: `-l app` is an EXISTENCE selector, so it also
# matches one-shot Job pods (rustfs-init), whose Ready condition stays
# False/PodCompleted forever — without the phase filter this can never be
# satisfied and burns the full 300s. platform-model is excluded too: its startupProbe
# holds the pod NotReady until the model is pulled (~1GB on first run), which
# nothing else here depends on.
kubectl wait --for=condition=Ready pod -l 'app,app!=platform-model' -n "$NAMESPACE" \
  --field-selector=status.phase!=Succeeded --timeout=300s 2>/dev/null || true
kubectl wait --for=condition=Ready pod -l app=nginx -n "$NAMESPACE" --timeout=180s 2>/dev/null || echo "  nginx not ready"

echo ""
kubectl get pods -n "$NAMESPACE" -o wide

# -- Port-forwards ------------------------------------------------------------
log "Starting port-forwards"
# One definition, shared with startup.sh (deploy/bin/k8s-resources.sh): a
# provision and a resume must leave the operator the same consoles.
pb_console_port_forwards

# Verify gateway
for i in $(seq 1 5); do
  curl -sk -o /dev/null https://localhost:8443/health 2>/dev/null && { echo "  Gateway reachable"; break; }
  [ "$i" = "5" ] && echo "  WARNING: Gateway not reachable"
  sleep 2
done

if [ "${LEAN:-}" = "1" ]; then
  echo "  NOTE: LEAN only applies at provision time (setup.sh) — ignoring it here."
fi

# -- Summary ------------------------------------------------------------------
MK_IP=$(minikube ip --profile="$PROFILE" 2>/dev/null || echo "unknown")

log "Startup Complete — Minikube"
echo ""
echo "  Platform UI / API : https://localhost:8443       (NodePort: https://$MK_IP:30443)"
echo "  Credentials live in $ENV_FILE."
echo ""
MK_IP="$MK_IP" pb_dev_tools minikube
echo ""
echo "  Shutdown (preserve data): deploy/local/minikube/bin/shutdown.sh"
echo "  Stop port-forwards      : pkill -f 'kubectl port-forward.*-n $NAMESPACE'"
