// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A read-only session on the Promotions console: `billing:operate` is a
 * mutation permission, so `can()` reports false for it — but the list is a GET
 * the session may make. The list still loads, and only the controls that write
 * (create, preview — a POST — grant, revoke/activate) are withheld.
 */

import { it, expect, jest } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen } from '@testing-library/react';
import { mockAuthGuard } from './helpers/pageMocks';
import PromotionsPage from '../pages/dashboard/promotions';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
jest.mock('@/components/billing/BillingAdminTabs', () => ({ __esModule: true, BillingAdminTabs: () => null }));
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => ({
  query: {}, pathname: '/dashboard/promotions', isReady: true, replace: jest.fn<AnyFn>(), push: jest.fn<AnyFn>(),
})));

const base = {
  id: 'p1', name: 'Summer credit', value: 5000, unit: 'dollar', kind: 'onetime',
  trigger: { event: 'subscription_created' }, budgetCents: 100000, spentCents: 2000, grantsCount: 4, isActive: true,
};
let listOptions: { enabled?: boolean } = {};
jest.mock('@/hooks/useListPage', () => ({
  __esModule: true,
  useListPage: (opts: { enabled?: boolean }) => {
    listOptions = opts;
    return {
      data: [base], filters: { active: 'all' }, error: null, isLoading: false,
      pagination: { total: 1, offset: 0, limit: 25 },
      refresh: () => undefined, setError: () => undefined, updateFilter: () => undefined,
      handlePageChange: () => undefined, handlePageSizeChange: () => undefined,
    };
  },
}));
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: { getPlans: () => Promise.resolve({ success: true, data: { plans: [] } }) },
}));

it('loads the list, and withholds every write control, in a read-only session', () => {
  mockAuthGuard({
    isAuthenticated: true, isReadOnly: true, can: () => false,
    user: { id: 'u1', organizationId: 'system', permissions: ['billing:operate'] },
  });
  render(<PromotionsPage />);
  expect(listOptions.enabled).toBe(true);
  expect(screen.getByText('Summer credit')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Details' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Spend rollup' })).toBeInTheDocument();
  for (const name of ['New promotion', 'Preview reach', 'Grant to existing eligible base', 'Manual grant', 'Revoke']) {
    expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
  }
});
