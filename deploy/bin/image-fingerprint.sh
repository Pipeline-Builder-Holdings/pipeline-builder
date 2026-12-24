#!/usr/bin/env bash
# Copyright 2026 Pipeline Builder Contributors
# SPDX-License-Identifier: Apache-2.0
#
# Content fingerprint of a container image, comparable between the local Docker
# cache and a registry copy. Sourced by push-base-images.sh; no side effects.
#
# Why: the base images (plugin-node-base:1.0, …) keep their tag across rebuilds,
# so "the tag already exists in the registry" says nothing about whether the
# registry holds THIS build. Skipping on the tag alone left an install's registry
# serving a base from before a security fix (Node 26.14.0, Critical CVE) while
# the operator's freshly rebuilt base sat unpushed, and every plugin built FROM
# it failed the vulnerability gate.
#
# The fingerprint is the uncompressed layer digests (`rootfs.diff_ids`, which
# Docker reports as RootFS.Layers) plus the runtime config a consumer inherits
# (Env, Entrypoint, Cmd, User, WorkingDir, Labels). Not the manifest or config
# digest: those differ between `docker image inspect` and a registry for the
# same content (compression, the containerd image store's index digests).
# Absent and empty values normalise to the same thing on both sides.
#
# Either function prints nothing when it cannot compute a fingerprint (no jq, no
# such image, unparsable config); callers must treat "" as "unknown → push".

_PB_FINGERPRINT_JQ='{
  layers: (.layers // []),
  env: (.cfg.Env // []),
  entrypoint: (.cfg.Entrypoint // []),
  cmd: (.cfg.Cmd // []),
  user: (.cfg.User // ""),
  workdir: (.cfg.WorkingDir // ""),
  labels: (.cfg.Labels // {})
}'

# pb_local_image_fingerprint <tag> — from the local Docker image cache.
pb_local_image_fingerprint() {
  command -v jq >/dev/null 2>&1 || return 0
  docker image inspect "$1" 2>/dev/null \
    | jq -cS ".[0] | {layers: .RootFS.Layers, cfg: .Config} | $_PB_FINGERPRINT_JQ" 2>/dev/null \
    || true
}

# pb_registry_config_fingerprint — from an image config blob on stdin
# (`crane config <ref>`).
pb_registry_config_fingerprint() {
  command -v jq >/dev/null 2>&1 || { cat >/dev/null; return 0; }
  jq -cS "{layers: .rootfs.diff_ids, cfg: .config} | $_PB_FINGERPRINT_JQ" 2>/dev/null || true
}
