// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The Stakeholder tab takes no shared filters (saved reports carry their own
 * window and scope), so the page's date / interval / rollup controls and the
 * clamp note would be inert there — they are hidden, as on the Scorecard tab.
 */

import { describe, it, expect, jest } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen } from '@testing-library/react';
import { mockAuthGuard } from './helpers/pageMocks';

let query: Record<string, string> = { tab: 'stakeholder' };
jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/hooks/useFeatures', () => ({
  __esModule: true,
  useFeatures: () => ({ isEnabled: () => true, features: [], isLoaded: true, supportAlias: 'support@pipeline-builder' }),
}));
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => ({ isReady: true, query, pathname: '/dashboard/reports', replace: jest.fn<AnyFn>() })));
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/hooks/useOrgHierarchy', () => ({ __esModule: true, useOrgHierarchy: () => ({ hasChildOrgs: true }) }));
jest.mock('@/components/reports/tabs/StakeholderTab', () => ({ __esModule: true, StakeholderTab: () => <div>stakeholder-body</div> }));
jest.mock('@/components/reports/tabs/PipelinesTab', () => ({ __esModule: true, PipelinesTab: () => <div>pipelines-body</div> }));
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: new Proxy({}, { get: () => () => Promise.resolve({ success: true, data: {} }) }),
}));

import ReportsPage from '../pages/dashboard/reports';

describe('Reports — controls that do not apply to the Stakeholder tab', () => {
  it('hides the date presets, interval and rollup toggle on the Stakeholder tab', async () => {
    query = { tab: 'stakeholder' };
    mockAuthGuard({ can: () => true });
    render(<ReportsPage />);
    expect(await screen.findByText('stakeholder-body')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Last 7d' })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Report time interval' })).not.toBeInTheDocument();
    expect(screen.queryByText('Include child teams')).not.toBeInTheDocument();
  });

  it('still shows them on a filtered tab', async () => {
    query = { tab: 'overview', section: 'pipelines' };
    mockAuthGuard({ can: () => true });
    render(<ReportsPage />);
    expect(await screen.findByText('pipelines-body')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Last 7d' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Report time interval' })).toBeInTheDocument();
    expect(screen.getByText('Include child teams')).toBeInTheDocument();
  });
});
