// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The publisher's per-listing versions table on a phone: four columns, the last
 * holding up to three action buttons ("Request unpause", "Request yank",
 * "Deprecate"), forced a `w-full` table wider than a 375px card with nothing to
 * scroll it, so the actions were pushed off-screen. It now scrolls inside its
 * own wrapper, and its column headers are real column headers.
 */
import { describe, it, expect, jest } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen } from '@testing-library/react';

jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
const listPublisherListings = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({ __esModule: true, default: { listPublisherListings: (...a: unknown[]) => listPublisherListings(...a) } }));

import { PublisherListingsPanel } from '../src/components/publisher/PublisherListingsPanel';

const version = { id: 'v1', version: '1.0.0', breaking: false, pausedAt: null, yankedAt: null, yankReason: null, vulnCritical: 0, vulnHigh: 0, publishedAt: '2026-01-01', deprecatedAt: null, deprecationMessage: null };
const listing = {
  id: 'l1', publisherHandle: 'acme', publisherTier: 'community', name: 'eslint', summary: null, state: 'listed', pausedAt: null,
  versions: [version],
};

describe('PublisherListingsPanel versions table', () => {
  it('scrolls horizontally inside its own wrapper and scopes its column headers', async () => {
    listPublisherListings.mockResolvedValue({ success: true, data: { listings: [listing] } });
    render(<PublisherListingsPanel canPublish canManage />);
    const row = await screen.findByTestId('version-eslint-1.0.0');
    const table = row.closest('table') as HTMLTableElement;
    expect(table.parentElement).toHaveClass('overflow-x-auto');
    for (const name of ['Version', 'Published', 'Status', 'Actions']) {
      expect(screen.getByRole('columnheader', { name })).toHaveAttribute('scope', 'col');
    }
  });
});
