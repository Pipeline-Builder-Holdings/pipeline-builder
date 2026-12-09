// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Deployments page: the registry is drained page by page. A page that fails
 * after the first one is a failed read — the page says so instead of quietly
 * showing the rows it got as if they were the whole registry.
 */

import { it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen } from '@testing-library/react';
import { mockAuthGuard } from './helpers/pageMocks';
import DeploymentsPage from '../pages/dashboard/deployments';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule());

const listAllPipelines = jest.fn<AnyFn>();
const listPipelineDeployments = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    listAllPipelines: (...a: unknown[]) => listAllPipelines(...a),
    listPipelineDeployments: (...a: unknown[]) => listPipelineDeployments(...a),
  },
}));

beforeEach(() => {
  mockAuthGuard({ user: { id: 'u1', organizationId: 'org-1' }, can: () => false });
  listAllPipelines.mockResolvedValue([]);
  listPipelineDeployments
    .mockResolvedValueOnce({
      success: true,
      data: {
        registry: [{ id: 'r1', pipelineId: 'p-1', pipelineName: 'first-page-pipeline', lastDeployed: '2026-01-01T00:00:00Z' }],
        pagination: { total: 2, limit: 200, offset: 0, hasMore: true },
      },
    })
    .mockResolvedValueOnce({ success: false, message: 'registry unavailable' });
});

it('reports a failed later page instead of showing a truncated registry', async () => {
  render(<DeploymentsPage />);
  expect(await screen.findByText(/failed to load deployments/i)).toBeInTheDocument();
  expect(screen.queryByText('first-page-pipeline')).not.toBeInTheDocument();
  expect(listPipelineDeployments).toHaveBeenCalledTimes(2);
});
