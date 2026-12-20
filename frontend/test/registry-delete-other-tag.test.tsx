// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/** Deleting a tag: the manifest of ANOTHER open tag stays open, and `d` offers nothing the registry refuses. */

import { it, expect, jest } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { mockAuthGuard } from './helpers/pageMocks';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());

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
jest.mock('@/components/registry/TagTable', () => ({ __esModule: true, TagTable: ({ onDelete }: { onDelete: (t: string) => void }) => <button type="button" onClick={() => onDelete('v2')}>delete v2</button> }));
jest.mock('@/components/registry/ManifestDetail', () => ({ __esModule: true, ManifestDetail: () => null }));
jest.mock('@/components/registry/RecentActionsPanel', () => ({ __esModule: true, RecentActionsPanel: () => null }));
jest.mock('@/components/registry/CopyTagModal', () => ({ __esModule: true, CopyTagModal: () => <div data-testid="copy-modal" /> }));
jest.mock('@/components/registry/DeleteTagConfirm', () => ({ __esModule: true, DeleteTagConfirm: ({ onDeleted }: { onDeleted: () => void }) => <button type="button" onClick={() => onDeleted()}>confirm</button> }));
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: { listImages: async () => ({ success: true, data: {} }) },
  ApiError: jest.requireActual<typeof import('@/lib/api/errors')>('@/lib/api/errors').ApiError,
}));

import RegistryPage from '../pages/dashboard/registry';

it.each([['v1', 0], ['v2', 1]])('viewing %s while v2 is deleted', async (open, closes) => {
  mockRouter.replace.mockClear();
  mockRouter.query = { repo: 'acme/app', tag: open };
  mockAuthGuard({ can: () => true });
  render(<RegistryPage />);
  await act(async () => { await Promise.resolve(); });
  fireEvent.click(screen.getByText('delete v2'));
  fireEvent.click(await screen.findByText('confirm'));
  expect(mockRouter.replace).toHaveBeenCalledTimes(closes);
});

it.each([['acme/app', 1], ['public/acme/app', 0]])('the d shortcut on %s opens %d delete dialogs', async (repo, dialogs) => {
  mockRouter.query = { repo, tag: 'v1' };
  mockAuthGuard({ can: () => true });
  render(<RegistryPage />);
  await act(async () => { await Promise.resolve(); });
  fireEvent.keyDown(window, { key: 'd' });
  expect(screen.queryAllByText('confirm')).toHaveLength(dialogs);
});
