// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Billing admin: a subscriptions list that FAILED to load is not an empty
 * list. The table must offer a retry rather than "No subscriptions match
 * this filter", which an operator would take as a fact about the fleet.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen } from '@testing-library/react';
import { mockAuthGuard } from './helpers/pageMocks';
import BillingAdminPage from '../pages/dashboard/admin/billing';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
jest.mock('@/components/billing/BillingAdminTabs', () => ({ __esModule: true, BillingAdminTabs: () => null }));

const mockRouter = { query: {}, pathname: '/dashboard/admin/billing', isReady: true, replace: jest.fn<AnyFn>(), push: jest.fn<AnyFn>() };
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => mockRouter));

jest.mock('@/lib/api', () => {
  const overrides: Record<string, unknown> = {
    listAdminSubscriptions: () => Promise.reject(new Error('billing down')),
    getAdminBillingSummary: () => Promise.resolve({ success: true, data: null }),
  };
  const api = new Proxy({}, { get: (_t, k: string) => overrides[k] ?? (() => Promise.resolve({ success: true, data: {} })) });
  const errors = jest.requireActual<typeof import('../src/lib/api/errors')>('../src/lib/api/errors');
  return { __esModule: true, default: api, ApiError: errors.ApiError };
});

beforeEach(() => {
  mockAuthGuard({ user: { id: 'op', organizationId: 'system' }, isSuperAdmin: true, can: () => true });
});

describe('Billing admin — a failed subscriptions load', () => {
  it('offers a retry instead of claiming there are no subscriptions', async () => {
    render(<BillingAdminPage />);
    expect(await screen.findByText("Couldn't load this list.")).toBeInTheDocument();
    expect(screen.queryByText('No subscriptions')).not.toBeInTheDocument();
  });
});
