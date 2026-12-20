// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The registry list pages with the SERVER's cursor. The page is filtered
 * server-side (repos the org can't read, empty shells), so a page can hold no
 * names at all while the catalog continues — the cursor must be `next`, never
 * "the last name I was shown".
 */

import { describe, it, expect, jest } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { act, renderHook, waitFor } from '@testing-library/react';

const listImages = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: { listImages: (...a: unknown[]) => listImages(...a) },
}));

import { useRepositoryList } from '../src/hooks/useRepositoryList';

describe('useRepositoryList', () => {
  it('pages past a page the server filtered to nothing', async () => {
    listImages
      .mockResolvedValueOnce({ success: true, data: { repositories: [], next: 'c1.b3JnLWEvemV0YQ' } })
      .mockResolvedValueOnce({ success: true, data: { repositories: ['org-b/app'] } });

    const { result } = renderHook(() => useRepositoryList());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.hasMore).toBe(true);

    await act(async () => { await result.current.loadMore(); });

    // The opaque `next`, untouched, as `cursor`.
    expect(listImages).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: 'c1.b3JnLWEvemV0YQ' }));
    expect(result.current.repos.map((r) => r.name)).toEqual(['org-b/app']);
    expect(result.current.hasMore).toBe(false);
  });

  it('a refresh supersedes a page still loading: its rows and cursor never land on the new list', async () => {
    let answerOldPage!: (v: unknown) => void;
    listImages.mockReset();
    listImages
      .mockResolvedValueOnce({ success: true, data: { repositories: ['org-a/one'], next: 'c1' } })
      .mockReturnValueOnce(new Promise((r) => { answerOldPage = r; }))
      .mockResolvedValueOnce({ success: true, data: { repositories: ['org-a/one'], next: 'c1' } });
    const { result } = renderHook(() => useRepositoryList());
    await waitFor(() => expect(result.current.loading).toBe(false));

    act(() => { void result.current.loadMore(); });
    await act(async () => { await result.current.refresh(); });
    await act(async () => { answerOldPage({ success: true, data: { repositories: ['org-a/two'], next: 'c2' } }); });

    expect(result.current.repos.map((r) => r.name)).toEqual(['org-a/one']);
    await act(async () => { await result.current.loadMore(); });
    expect(listImages).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: 'c1' }));
  });

  it('lists nothing while disabled (a viewer behind AccessDenied), then loads once enabled', async () => {
    listImages.mockReset();
    listImages.mockResolvedValue({ success: true, data: { repositories: ['system/app'] } });
    const { result, rerender } = renderHook(
      ({ on }: { on: boolean }) => useRepositoryList({ enabled: on }),
      { initialProps: { on: false } },
    );
    await act(async () => { await Promise.resolve(); });
    expect(listImages).not.toHaveBeenCalled();
    await act(async () => { await result.current.refresh(); });
    expect(listImages).not.toHaveBeenCalled();

    rerender({ on: true });
    await waitFor(() => expect(result.current.repos.map((r) => r.name)).toEqual(['system/app']));
    expect(listImages).toHaveBeenCalledTimes(1);
  });
});
