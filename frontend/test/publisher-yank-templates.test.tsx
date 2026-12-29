// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A yank or a deprecation also reaches the templates that name the plugin:
 * every new pipeline made from one meets the change. The dialog says how many
 * templates the publisher can see reference it, linking to them; with none
 * (or when the count can't be read) it says nothing about templates.
 */
import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent } from '@testing-library/react';

jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
const api = { listPublisherListings: jest.fn<AnyFn>(), getPluginUsage: jest.fn<AnyFn>() };
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: new Proxy({}, { get: (_t, k: string) => (...a: unknown[]) => (api as Record<string, AnyFn>)[k]?.(...a) }),
}));

import { PublisherListingsPanel } from '../src/components/publisher/PublisherListingsPanel';
import { clearQueryCache } from '@/lib/query-cache';

const version = { id: 'v1', version: '1.0.0', breaking: false, pausedAt: null, yankedAt: null, yankReason: null, vulnCritical: 0, vulnHigh: 0, publishedAt: '2026-01-01', deprecatedAt: null, deprecationMessage: null };
const listing = { id: 'l1', publisherHandle: 'acme', publisherTier: 'community', name: 'eslint', summary: null, state: 'listed', pausedAt: null, versions: [version] };

beforeEach(() => {
  jest.clearAllMocks();
  clearQueryCache();
  api.listPublisherListings.mockResolvedValue({ success: true, data: { listings: [listing] } });
});

describe('publisher: yank / deprecate name the templates that use the plugin', () => {
  it('the yank dialog says how many templates reference it, linking to them', async () => {
    api.getPluginUsage.mockResolvedValue({ success: true, data: { counts: {}, templateCounts: { 'acme/eslint': 2 }, versions: [] } });
    render(<PublisherListingsPanel canPublish canManage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Request yank of eslint v1.0.0' }));
    expect(await screen.findByTestId('templates-using')).toHaveTextContent('2 templates you can see reference eslint');
    expect(screen.getByRole('link', { name: '2 templates' })).toHaveAttribute('href', '/dashboard/templates?plugin=eslint');
  });

  it('the deprecate dialog too; with no template using it, nothing about templates', async () => {
    api.getPluginUsage.mockResolvedValue({ success: true, data: { counts: {}, templateCounts: {}, versions: [] } });
    render(<PublisherListingsPanel canPublish canManage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Deprecate eslint v1.0.0' }));
    await screen.findByText(/every lookup of it warns/);
    expect(api.getPluginUsage).toHaveBeenCalled();
    expect(screen.queryByTestId('templates-using')).not.toBeInTheDocument();
  });
});
