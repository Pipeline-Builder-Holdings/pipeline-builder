// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `getOrgTier` falls open to DEFAULT_TIER when the quota service is down, but
 * that FALLBACK must not be cached for the full tier-cache TTL: a paid org's
 * builds would otherwise route to the default tier's queue and buildkit pool
 * for minutes after a one-request blip.
 */

import { jest, describe, it, expect, afterEach } from '@jest/globals';
import { DEFAULT_TIER, type QuotaService } from '@pipeline-builder/api-core';

const { getOrgTier, TIER_FALLBACK_CACHE_TTL_MS } = await import('../src/queue/connections.js');

afterEach(() => { jest.useRealTimers(); });

describe('getOrgTier fallback caching', () => {
  it('re-asks the quota service once the short fallback window passes', async () => {
    jest.useFakeTimers({ now: Date.parse('2026-01-01T00:00:00Z') });
    const getTier = jest.fn<(orgId: string, auth: string) => Promise<string>>()
      .mockRejectedValueOnce(new Error('quota down'))
      .mockResolvedValue('enterprise');
    const quota = { getTier } as unknown as QuotaService;

    await expect(getOrgTier(quota, 'org-fallback', 'auth')).resolves.toBe(DEFAULT_TIER);
    // Within the fallback window the cached default answers (no stampede on an outage).
    await expect(getOrgTier(quota, 'org-fallback', 'auth')).resolves.toBe(DEFAULT_TIER);
    expect(getTier).toHaveBeenCalledTimes(1);

    jest.setSystemTime(Date.now() + TIER_FALLBACK_CACHE_TTL_MS + 1);
    await expect(getOrgTier(quota, 'org-fallback', 'auth')).resolves.toBe('enterprise');
    expect(getTier).toHaveBeenCalledTimes(2);
  });
});
