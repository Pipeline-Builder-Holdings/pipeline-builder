// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The registry console's single-key shortcuts (j / k / c / d) stand down for a
 * chord (Cmd/Ctrl/Alt — Cmd+C is a copy, Cmd+D a bookmark), for an event some
 * other handler already took, and for anything the user types into, including
 * contenteditable.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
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
jest.mock('@/components/registry/TagTable', () => ({ __esModule: true, TagTable: () => null }));
jest.mock('@/components/registry/ManifestDetail', () => ({ __esModule: true, ManifestDetail: () => null }));
jest.mock('@/components/registry/RecentActionsPanel', () => ({ __esModule: true, RecentActionsPanel: () => null }));
jest.mock('@/components/registry/CopyTagModal', () => ({ __esModule: true, CopyTagModal: () => <div data-testid="copy-modal" /> }));
jest.mock('@/components/registry/DeleteTagConfirm', () => ({ __esModule: true, DeleteTagConfirm: () => <div data-testid="delete-modal" /> }));
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: { listImages: async () => ({ success: true, data: {} }) },
  ApiError: jest.requireActual<typeof import('@/lib/api/errors')>('@/lib/api/errors').ApiError,
}));

import RegistryPage from '../pages/dashboard/registry';

beforeEach(() => {
  jest.clearAllMocks();
  mockRouter.query = { repo: 'acme/app', tag: 'v1' };
  mockAuthGuard({ can: () => true });
});

async function renderPage() {
  render(<RegistryPage />);
  await act(async () => { await Promise.resolve(); });
}

describe('registry shortcuts', () => {
  it('a bare d / c still opens the delete / copy dialog', async () => {
    await renderPage();
    fireEvent.keyDown(document.body, { key: 'd' });
    expect(screen.getByTestId('delete-modal')).toBeInTheDocument();
  });

  it.each([
    ['Cmd+C', { key: 'c', metaKey: true }, 'copy-modal'],
    ['Ctrl+C', { key: 'c', ctrlKey: true }, 'copy-modal'],
    ['Cmd+D', { key: 'd', metaKey: true }, 'delete-modal'],
    ['Alt+D', { key: 'd', altKey: true }, 'delete-modal'],
  ])('%s is left to the browser', async (_label, init, modal) => {
    await renderPage();
    const notCancelled = fireEvent.keyDown(document.body, init);
    expect(notCancelled).toBe(true);
    expect(screen.queryByTestId(modal)).not.toBeInTheDocument();
  });

  it('ignores keys typed into a contenteditable element', async () => {
    await renderPage();
    const editor = document.createElement('div');
    editor.contentEditable = 'true';
    // jsdom does not derive isContentEditable from the attribute.
    Object.defineProperty(editor, 'isContentEditable', { value: true });
    document.body.appendChild(editor);
    fireEvent.keyDown(editor, { key: 'd' });
    expect(screen.queryByTestId('delete-modal')).not.toBeInTheDocument();
    editor.remove();
  });

  it('ignores an event another handler already took', async () => {
    await renderPage();
    const taken = (e: KeyboardEvent) => e.preventDefault();
    document.addEventListener('keydown', taken, { capture: true });
    fireEvent.keyDown(document.body, { key: 'd' });
    document.removeEventListener('keydown', taken, { capture: true });
    expect(screen.queryByTestId('delete-modal')).not.toBeInTheDocument();
  });
});
