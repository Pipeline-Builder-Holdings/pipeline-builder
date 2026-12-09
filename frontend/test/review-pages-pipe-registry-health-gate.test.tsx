// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The registry page's health ping is a registry read. A viewer the page gate
 * refused (the AccessDenied render) must not keep pinging the registry in the
 * background on every poll tick; an admitted viewer still gets the ping.
 */

import { it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { act, render, screen } from '@testing-library/react';
import { mockAuthGuard } from './helpers/pageMocks';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
jest.mock('@/components/ui/AccessDenied', () => ({ __esModule: true, AccessDenied: () => <div>access denied</div> }));

const mockRouter = {
  query: {} as Record<string, string>, pathname: '/dashboard/registry', isReady: true,
  replace: jest.fn<AnyFn>(), push: jest.fn<AnyFn>(),
};
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => mockRouter));

jest.mock('@/hooks/useRepositoryList', () => ({
  __esModule: true,
  useRepositoryList: () => ({ groups: [], repos: [], hasMore: false, loading: false, error: null, loadMore: jest.fn<AnyFn>(), refresh: jest.fn<AnyFn>() }),
}));
jest.mock('@/hooks/useImageTags', () => ({
  __esModule: true,
  useImageTags: () => ({ tags: null, loading: false, error: null, refresh: jest.fn<AnyFn>() }),
  invalidateImageTags: jest.fn<AnyFn>(),
}));
jest.mock('@/hooks/useImageDetail', () => ({ __esModule: true, useImageDetail: () => ({ kind: null, loading: false, error: null }) }));
jest.mock('@/hooks/useTagsWithMetadata', () => ({ __esModule: true, useTagsWithMetadata: () => ({ metadata: {}, loading: false }) }));
jest.mock('@/components/registry/RepositoryList', () => ({ __esModule: true, RepositoryList: () => null }));
jest.mock('@/components/registry/TagTable', () => ({ __esModule: true, TagTable: () => null }));
jest.mock('@/components/registry/ManifestDetail', () => ({ __esModule: true, ManifestDetail: () => null }));
jest.mock('@/components/registry/RecentActionsPanel', () => ({ __esModule: true, RecentActionsPanel: () => null }));

const listImages = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: { listImages: (...a: unknown[]) => listImages(...a) },
  ApiError: jest.requireActual<typeof import('@/lib/api/errors')>('@/lib/api/errors').ApiError,
}));

import RegistryPage from '../pages/dashboard/registry';

beforeEach(() => {
  jest.clearAllMocks();
  listImages.mockResolvedValue({ success: true, data: {} });
});

it('does not ping the registry for a viewer the page gate refused', async () => {
  mockAuthGuard({ accessDenied: { kind: 'permission', permission: 'registry:read', pathname: '/dashboard/registry' } });
  render(<RegistryPage />);
  await act(async () => { await Promise.resolve(); });
  expect(screen.getByText('access denied')).toBeInTheDocument();
  expect(listImages).not.toHaveBeenCalled();
});

it('pings the registry for an admitted viewer', async () => {
  mockAuthGuard({ can: () => true });
  render(<RegistryPage />);
  await act(async () => { await Promise.resolve(); });
  expect(listImages).toHaveBeenCalledWith({ limit: 1 });
});
