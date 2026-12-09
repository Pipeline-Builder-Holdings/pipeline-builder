// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { PLUGIN_NAME_PATTERN, PLUGIN_VERSION_PATTERN } from '@pipeline-builder/api-core';

/** Longest accepted plugin name (the CLI's `new-plugin` bound). */
const PLUGIN_NAME_MAX = 64;

/**
 * The name/version shape every plugin must have. Enforced server-side for
 * EVERY path that creates a version (tenant upload, anonymous submission, the
 * quarantine worker, the AI deploy): both flow into registry repository names
 * and tags, listing URLs and notification subjects, so a CR/LF or a path
 * separator in either is an injection, not a typo.
 *
 * Its own module (not plugin-spec.ts) so a route can apply it without pulling
 * in the zip parser and its build tooling. `label` names the source in the
 * message.
 */
export function pluginIdentityProblem(
  spec: { name?: unknown; version?: unknown },
  label = 'plugin-spec.yaml',
): string | null {
  if (typeof spec.name === 'string' && (spec.name.length > PLUGIN_NAME_MAX || !PLUGIN_NAME_PATTERN.test(spec.name))) {
    return `${label}: name must match ${PLUGIN_NAME_PATTERN} and be at most ${PLUGIN_NAME_MAX} characters`;
  }
  if (typeof spec.version === 'string' && (spec.version.length > 50 || !PLUGIN_VERSION_PATTERN.test(spec.version))) {
    return `${label}: version must be semver (${PLUGIN_VERSION_PATTERN})`;
  }
  return null;
}

/**
 * An image plugin's version IS its Docker tag, and a tag has no `+`: semver
 * build metadata passes {@link pluginIdentityProblem} and then fails the build
 * permanently (docker-build's tag check), after quota and a build slot were
 * spent. Every path that builds an image refuses it up front.
 */
export function imageTagVersionProblem(version: unknown, label = 'plugin-spec.yaml'): string | null {
  return typeof version === 'string' && version.includes('+')
    ? `${label}: version "${version}" carries +build metadata, which an image plugin's Docker tag cannot hold; drop the +… suffix`
    : null;
}
