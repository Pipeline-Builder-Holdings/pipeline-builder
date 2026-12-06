// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The per-prefix storage rollup cache is bounded (`REGISTRY_STORAGE_CACHE_MAX_ENTRIES`).
 * Any `registry:read` holder may roll up an arbitrary `public/<x>` prefix, so an
 * unbounded map grew with every distinct prefix asked for.
 */

import { jest, describe, it, expect } from '@jest/globals';
import { apiCoreMock } from './helpers/mock-api-core.js';
import { registryClientMock } from './helpers/registry-client-mock.js';

process.env.REGISTRY_STORAGE_CACHE_MAX_ENTRIES = '2';

const listRepositoriesUnderPrefix = jest.fn<(p: string) => Promise<string[]>>(async () => []);
jest.unstable_mockModule('../src/services/registry-client.js', () => registryClientMock({ listRepositoriesUnderPrefix }));
jest.unstable_mockModule('../src/services/public-publications.js', () => ({ publicRepositoriesOwnedBy: async () => ({ repositories: [], complete: true }) }));
jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock());

const { computeStorageUsage } = await import('../src/services/storage-usage.js');

describe('storage rollup cache bound', () => {
  it('evicts the least-recently-used prefix past the bound', async () => {
    await computeStorageUsage('public/a/');
    await computeStorageUsage('public/b/');
    await computeStorageUsage('public/a/'); // cached
    expect(listRepositoriesUnderPrefix).toHaveBeenCalledTimes(2);
    await computeStorageUsage('public/c/'); // evicts public/b/
    await computeStorageUsage('public/b/');
    expect(listRepositoriesUnderPrefix).toHaveBeenCalledTimes(4);
  });
});
