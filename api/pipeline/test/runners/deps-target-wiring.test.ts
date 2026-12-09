// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The production wiring of `runnerTargetVersion`: pipeline-data's
 * resolution behind the per-org cache (RUNNER_TARGET_CACHE_MS), so a page of
 * runners or a sweep does not resolve each org's toolchain on every read.
 */

import { jest, describe, expect, it } from '@jest/globals';
import { stubModule } from '@pipeline-builder/api-core/testing';

const mockTarget = jest.fn(async (_orgId: string) => ({ version: '1.2.3', releasedAt: null }));
jest.unstable_mockModule('@pipeline-builder/pipeline-data', () => stubModule('@pipeline-builder/pipeline-data', { runnerTargetVersion: mockTarget }));

const { runnerDeps, setRunnerDepsForTesting, RUNNER_TARGET_CACHE_MS } = await import('../../src/runners/deps.js');

describe('runnerDeps().runnerTargetVersion', () => {
  it('resolves through pipeline-data once per org within the cache TTL (5 minutes)', async () => {
    setRunnerDepsForTesting(null);
    const deps = runnerDeps();
    expect(await deps.runnerTargetVersion('ORG-1')).toEqual({ version: '1.2.3', releasedAt: null });
    expect(await deps.runnerTargetVersion('org-1')).toEqual({ version: '1.2.3', releasedAt: null });
    expect(mockTarget).toHaveBeenCalledTimes(1);
    expect(mockTarget).toHaveBeenCalledWith('ORG-1');
    expect(RUNNER_TARGET_CACHE_MS).toBe(5 * 60_000);
    setRunnerDepsForTesting(null);
  });
});
