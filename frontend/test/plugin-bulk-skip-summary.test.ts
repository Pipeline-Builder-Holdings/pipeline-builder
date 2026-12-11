// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Bulk plugin update skips rows rather than failing the batch; each reason is
 * said, `category_locked` (a category edit into or out of security) included.
 */

import { describe, it, expect } from '@jest/globals';
import { bulkUpdateSkipSummary } from '@/components/plugin/tabs/usePluginBulkActions';

describe('bulkUpdateSkipSummary', () => {
  it('names every skip reason with its count', () => {
    const skipped = [
      { id: 'a', reason: 'frozen' as const }, { id: 'b', reason: 'listed' as const },
      { id: 'c', reason: 'managed_toolchain' as const }, { id: 'd', reason: 'category_locked' as const },
    ];
    expect(bulkUpdateSkipSummary(skipped, 'updated')).toBe(
      '4 not updated — 2 published or under a publish request; 1 managed toolchain (use the Toolchain console); '
      + '1 would move into or out of Security (PLUGIN_CATEGORY_LOCKED: publish a new plugin name instead).',
    );
  });

  it('is null when nothing was skipped', () => {
    expect(bulkUpdateSkipSummary([], 'activated')).toBeNull();
  });
});
