// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Discounts under a read-only session: the page's gate (`billing:operate`)
 * passes, so the list must still load, but every control that writes (mint,
 * issue a code, apply, edit, revoke) is withheld — the backend refuses them.
 */

import { it, expect, jest } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen } from '@testing-library/react';
import { mockAuthGuard } from './helpers/pageMocks';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
jest.mock('@/components/billing/BillingAdminTabs', () => ({ __esModule: true, BillingAdminTabs: () => null }));
jest.mock('@/components/billing/useDetailParam', () => ({ __esModule: true, useDetailParam: () => [null, jest.fn<AnyFn>()] }));
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => ({ isReady: true, query: {}, pathname: '/dashboard/discounts', replace: jest.fn<AnyFn>() })));

const listPage = {
  data: [{ id: 'd1', percentOff: 10, duration: 'once', timesRedeemed: 0, isActive: true }] as unknown[],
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
jest.mock('@/lib/api', () => ({ __esModule: true, default: {} }));

import DiscountsPage from '../pages/dashboard/discounts';

it('lists discounts read-only, with no write controls', () => {
  mockAuthGuard({ isReadOnly: true, can: () => false });
  render(<DiscountsPage />);
  expect(listOptions.enabled).toBe(true);
  expect(screen.getByRole('button', { name: /details/i })).toBeInTheDocument();
  for (const name of [/issue code/i, /apply to org/i, /^edit$/i, /revoke/i]) {
    expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
  }
  expect(screen.getByRole('button', { name: /new discount/i })).toHaveAttribute('aria-disabled', 'true');
});

it('offers every write control to an operator', () => {
  mockAuthGuard({ can: () => true });
  render(<DiscountsPage />);
  for (const name of [/issue code/i, /apply to org/i, /^edit$/i, /revoke/i, /new discount/i]) {
    expect(screen.getByRole('button', { name })).toBeInTheDocument();
  }
});
