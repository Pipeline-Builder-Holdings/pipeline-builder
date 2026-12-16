// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A failed corpus load must not be memoized. One of the ~45 generated chunk
 * imports failing (a deploy-skew ChunkLoadError, a flaky network, a 502) makes
 * the whole load reject; if that rejection were cached, Help and the Ask
 * drawer's topics view would stay broken until a full reload.
 */
import { describe, it, expect, jest } from '@jest/globals';

/** The first import of this chunk fails, every later one succeeds. */
let mockSupportLoads = 0;
jest.mock('../src/lib/help/generated/support', () => {
  mockSupportLoads += 1;
  if (mockSupportLoads === 1) throw new Error('Loading chunk support failed.');
  return jest.requireActual('../src/lib/help/generated/support');
});

import { loadHelpGroups } from '../src/lib/help';

describe('loadHelpGroups after a failed chunk', () => {
  it('rejects, then loads on the next call instead of reusing the rejection', async () => {
    await expect(loadHelpGroups()).rejects.toThrow('Loading chunk support failed.');
    const groups = await loadHelpGroups();
    expect(groups.length).toBeGreaterThan(0);
    expect(mockSupportLoads).toBe(2);
  });
});
