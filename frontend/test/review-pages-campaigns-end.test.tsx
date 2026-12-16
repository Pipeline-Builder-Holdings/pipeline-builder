// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Ending a campaign: the confirmation names the action (it is not a delete),
 * and a refused end closes the dialog so the error banner behind it is seen.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { mockAuthGuard, pageToast } from './helpers/pageMocks';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
jest.mock('@/components/billing/BillingAdminTabs', () => ({ __esModule: true, BillingAdminTabs: () => null }));
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => ({ isReady: true, query: {}, pathname: '/dashboard/campaigns', replace: jest.fn<AnyFn>() })));

const listPage = {
  data: [{ id: 'c1', name: 'Spring', budgetCents: null, spentCents: 0, currency: 'usd', grantsCount: 1, isActive: true }] as unknown[],
  filters: { active: 'all' } as Record<string, string>,
  error: null,
  isLoading: false,
  pagination: { total: 1, offset: 0, limit: 25 },
  refresh: jest.fn<AnyFn>(),
  setError: jest.fn<AnyFn>(),
  updateFilter: jest.fn<AnyFn>(),
  handlePageChange: jest.fn<AnyFn>(),
  handlePageSizeChange: jest.fn<AnyFn>(),
};
let listOptions: { enabled?: boolean } = {};
jest.mock('@/hooks/useListPage', () => ({ __esModule: true, useListPage: (o: { enabled?: boolean }) => { listOptions = o; return listPage; } }));

const endCampaign = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: { endCampaign: (...a: unknown[]) => endCampaign(...a) },
  ApiError: jest.requireActual<typeof import('@/lib/api/errors')>('@/lib/api/errors').ApiError,
}));

import CampaignsPage from '../pages/dashboard/campaigns';

beforeEach(() => {
  jest.clearAllMocks();
  mockAuthGuard({ can: () => true });
});

describe('CampaignsPage — ending a campaign', () => {
  it('confirms with an "End campaign" action, not "Delete", and says what it deactivates', async () => {
    endCampaign.mockResolvedValue({ success: true, data: { discountsDeactivated: 3 } });
    render(<CampaignsPage />);
    fireEvent.click(screen.getByRole('button', { name: 'End campaign Spring' }));
    expect(screen.queryByRole('button', { name: /^delete$/i })).not.toBeInTheDocument();
    expect(screen.getByText(/deactivates every discount code in it/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'End campaign' }));
    await waitFor(() => expect(endCampaign).toHaveBeenCalledWith('c1'));
    expect(pageToast.success).toHaveBeenCalledWith('Campaign ended, 3 codes deactivated');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('closes the dialog when the end is refused, so the error banner is visible', async () => {
    endCampaign.mockRejectedValue(new Error('campaign is locked'));
    render(<CampaignsPage />);
    fireEvent.click(screen.getByRole('button', { name: 'End campaign Spring' }));
    fireEvent.click(screen.getByRole('button', { name: /^(end campaign|delete)$/i }));
    await waitFor(() => expect(listPage.setError).toHaveBeenCalledWith('campaign is locked'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
});

describe('CampaignsPage — a read-only session', () => {
  it('still lists campaigns but offers no create or end (the backend refuses every write)', () => {
    mockAuthGuard({ isReadOnly: true, can: () => false });
    render(<CampaignsPage />);
    expect(listOptions.enabled).toBe(true);
    expect(screen.getByText('Spring')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /create campaign/i })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.queryByRole('button', { name: 'End campaign Spring' })).not.toBeInTheDocument();
  });
});
