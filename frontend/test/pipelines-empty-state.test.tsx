// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Pipelines have no catalog of their own: shared starting points are templates.
 * An org with no pipelines is offered Create pipeline and a link to the
 * Templates catalog (when it may read templates), never a "fork from the
 * system catalog" that nothing implements.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen } from '@testing-library/react';
import { mockAuthGuard } from './helpers/pageMocks';
import PipelinesPage from '../pages/dashboard/pipelines';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
jest.mock('@/hooks/useFeatureGate', () => ({
  __esModule: true,
  useFeatureGate: () => ({ entitled: false, isLoaded: true, label: 'x', description: '', unlocks: '', upsellHref: '/', reason: 'not on plan' }),
}));
jest.mock('@/components/pipeline/DeployedPipelinesPanel', () => ({ __esModule: true, DeployedPipelinesPanel: () => null }));

const mockRouter = { query: {} as Record<string, string>, pathname: '/dashboard/pipelines', isReady: true, replace: jest.fn<AnyFn>(), push: jest.fn<AnyFn>() };
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => mockRouter));

jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    listPipelines: () => Promise.resolve({ success: true, data: { pipelines: [], pagination: { total: 0, limit: 25, offset: 0, hasMore: false } } }),
    getExecutionCount: () => Promise.resolve({ success: true, data: { pipelines: [] } }),
    getOrganizationMembers: () => Promise.resolve({ success: true, data: { members: [] } }),
  },
}));

const allow = (perms: string[]) => (p: string) => perms.includes(p);

beforeEach(() => {
  mockAuthGuard({ user: { id: 'u1', organizationId: 'org-1' }, can: allow(['pipelines:read', 'pipelines:write', 'templates:read']) });
});

describe('pipelines: empty state', () => {
  it('offers Create pipeline and the Templates catalog', async () => {
    render(<PipelinesPage />);
    expect(await screen.findByText('Create your first pipeline, or start from a template.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Browse templates' })).toHaveAttribute('href', '/dashboard/templates?tab=catalog');
    expect(screen.getAllByRole('button', { name: /Create pipeline/i }).length).toBeGreaterThan(0);
    expect(screen.queryByText(/system catalog/)).not.toBeInTheDocument();
  });

  it('without templates:read, no templates link and no mention of them', async () => {
    mockAuthGuard({ user: { id: 'u1', organizationId: 'org-1' }, can: allow(['pipelines:read', 'pipelines:write']) });
    render(<PipelinesPage />);
    expect(await screen.findByText('Get started by creating your first pipeline.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Browse templates' })).not.toBeInTheDocument();
  });
});
