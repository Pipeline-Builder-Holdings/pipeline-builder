// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `?create=<tab>` on the pipelines page opens Create pipeline on that tab:
 * `git` (or the tab's own id, `ai`) on Git URL, `prompt` / `upload` / `form` on
 * theirs; any other value (`?create=1`, the Quick Actions shortcut) on the
 * dialog's default. Ask's repository-read note links to `?create=git`.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen } from '@testing-library/react';
import { mockAuthGuard } from './helpers/pageMocks';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
jest.mock('@/hooks/useFeatureGate', () => ({
  __esModule: true,
  useFeatureGate: () => ({ entitled: false, isLoaded: true, label: 'x', description: '', unlocks: '', upsellHref: '/', reason: 'not on plan' }),
}));
jest.mock('@/components/pipeline/DeployedPipelinesPanel', () => ({ __esModule: true, DeployedPipelinesPanel: () => null }));

// Every dynamic() modal is a stub that says which tab the create dialog opens on.
jest.mock('next/dynamic', () => ({
  __esModule: true,
  default: () => function CreateStub({ onSubmit, initialTab }: { onSubmit?: unknown; initialTab?: string }) {
    if (!onSubmit) return null;
    return <p>create-tab: {initialTab ?? 'default'}</p>;
  },
}));

const mockRouter = { query: {} as Record<string, string>, pathname: '/dashboard/pipelines', isReady: true, replace: jest.fn<AnyFn>(), push: jest.fn<AnyFn>() };
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => mockRouter));

jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    listPipelines: () => Promise.resolve({ success: true, data: { pipelines: [], pagination: { total: 0, limit: 25, offset: 0, hasMore: false } } }),
  },
}));

import PipelinesPage from '../pages/dashboard/pipelines';
import { RepositoryReadNote } from '../src/components/ask/RepositoryReadNote';

beforeEach(() => {
  mockAuthGuard({ user: { id: 'u1', organizationId: 'org-1' }, can: () => true });
});

describe('pipelines — ?create=<tab>', () => {
  it.each([
    ['git', 'ai'],
    ['ai', 'ai'],
    ['prompt', 'prompt'],
    ['upload', 'upload'],
    ['form', 'form'],
    ['1', 'default'],
  ])('?create=%s opens on %s', async (value, tab) => {
    mockRouter.query = { create: value };
    render(<PipelinesPage />);
    expect(await screen.findByText(`create-tab: ${tab}`)).toBeInTheDocument();
  });

  it('Ask\'s repository-read note opens Create pipeline on Git URL', () => {
    render(<RepositoryReadNote p={{ kind: 'pipeline', error: 'x', code: 'REPOSITORY_NOT_ACCESSIBLE', refusedFields: [] }} />);
    expect(screen.getByRole('link', { name: /Create pipeline → Git URL/ })).toHaveAttribute('href', '/dashboard/pipelines?create=git');
  });
});
