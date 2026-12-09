// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The pipeline-manager version COMPILED INTO a Lambda bundle — what the runner
 * reports as `runnerVersion` and what an upgrade's target must be newer than.
 * Never an environment value: the stack's template can be updated without its
 * code (an upgrade whose code update failed), and the platform must then see
 * the OLD version (UPGRADE_VERSION_NOT_REPORTED), not the template's claim.
 *
 * Every handler bundle is built with esbuild
 * `--define:PB_COMPILED_VERSION='"<package version>"'`, which inlines the
 * value. From source (the tsc build, tests) the identifier is undefined and
 * the version is read from the package's own package.json. A bundle built
 * without the define has no package.json beside it and reports `0.0.0`: the
 * platform then sees it as outdated, never as some borrowed version.
 *
 * Node built-ins only, so a bundle stays one self-contained file.
 */

import { readFileSync } from 'node:fs';

declare const PB_COMPILED_VERSION: string | undefined;

function packageVersion(): string {
  try {
    const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf-8')) as { version?: unknown };
    return typeof version === 'string' && version ? version : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

export const COMPILED_VERSION: string = typeof PB_COMPILED_VERSION === 'string' ? PB_COMPILED_VERSION : packageVersion();
