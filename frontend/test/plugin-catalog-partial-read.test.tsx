// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The pipeline editor's catalog read fails soft per half, so an outage empties
 * the listings instead of failing the editor. That empty half is a placeholder,
 * not an answer: remembered for the long freshness window, one blip would leave
 * every editor opened in the next minutes without Official and installed plugins.
 */

const getAllPluginCatalog = jest.fn<AnyFn>();
const getPluginShadowing = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getAllPluginCatalog: (...a: unknown[]) => getAllPluginCatalog(...a),
    getPluginShadowing: (...a: unknown[]) => getPluginShadowing(...a),
  },
}));

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { renderHook, waitFor } from '@testing-library/react';
import type { AnyFn } from './helpers/mock-fn';
import { usePluginCatalog } from '../src/hooks/usePlugins';
import { queries } from '../src/lib/api-cache';
import { clearQueryCache, runQuery } from '../src/lib/query-cache';

const ENTRY = { id: 'listing-1' };

beforeEach(() => {
  jest.clearAllMocks();
  clearQueryCache();
  getAllPluginCatalog.mockResolvedValue([ENTRY]);
  getPluginShadowing.mockResolvedValue({ success: true, data: { shadowing: [] } });
});

describe('the editor catalog read', () => {
  it('asks again at the next editor after one half failed', async () => {
    getAllPluginCatalog.mockRejectedValueOnce(new Error('502'));
    const first = renderHook(() => usePluginCatalog());
    await waitFor(() => expect(first.result.current.isLoading).toBe(false));
    expect(first.result.current.entries).toEqual([]);
    first.unmount();

    const second = renderHook(() => usePluginCatalog());
    await waitFor(() => expect(second.result.current.entries).toEqual([ENTRY]));
  });

  it('asks again imperatively after the shadowing half failed', async () => {
    getPluginShadowing.mockRejectedValueOnce(new Error('502'));
    expect((await runQuery(queries.pluginCatalog())).entries).toEqual([ENTRY]);
    await runQuery(queries.pluginCatalog());
    expect(getPluginShadowing).toHaveBeenCalledTimes(2);
  });

  it('still serves a whole answer from the cache', async () => {
    await runQuery(queries.pluginCatalog());
    await runQuery(queries.pluginCatalog());
    expect(getAllPluginCatalog).toHaveBeenCalledTimes(1);
  });
});
