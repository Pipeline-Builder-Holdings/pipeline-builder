// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Billing admin → Override subscription: a subscription on a plan that is no
 * longer in the active catalog keeps that plan SELECTED in the picker. It was
 * only offered while the catalog was empty, so with a loaded catalog the
 * select showed the first active plan instead — an operator overriding the
 * status read it as the plan the org is on.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { fireEvent, render, screen } from '@testing-library/react';
import { mockAuthGuard } from './helpers/pageMocks';
import BillingAdminPage from '../pages/dashboard/admin/billing';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
jest.mock('@/components/billing/BillingAdminTabs', () => ({ __esModule: true, BillingAdminTabs: () => null }));

const mockRouter = { query: {}, pathname: '/dashboard/admin/billing', isReady: true, replace: jest.fn<AnyFn>(), push: jest.fn<AnyFn>() };
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => mockRouter));

jest.mock('@/lib/api', () => {
  const sub = {
    id: 's1', orgId: 'org-1', planId: 'legacy', planName: 'Legacy', status: 'active', interval: 'monthly',
    cancelAtPeriodEnd: false, currentPeriodEnd: null,
  };
  const overrides: Record<string, unknown> = {
    listAdminSubscriptions: () => Promise.resolve({ success: true, data: { subscriptions: [sub], total: 1, offset: 0, limit: 25 } }),
    getAdminBillingSummary: () => Promise.resolve({ success: true, data: null }),
    getPlans: () => Promise.resolve({ success: true, data: { plans: [{ id: 'pro', name: 'Pro' }, { id: 'team', name: 'Team' }] } }),
  };
  const api = new Proxy({}, { get: (_t, k: string) => overrides[k] ?? (() => Promise.resolve({ success: true, data: {} })) });
  const errors = jest.requireActual<typeof import('../src/lib/api/errors')>('../src/lib/api/errors');
  return { __esModule: true, default: api, ApiError: errors.ApiError };
});

beforeEach(() => {
  mockAuthGuard({ user: { id: 'op', organizationId: 'system' }, isSuperAdmin: true, can: () => true });
});

describe('Billing admin — override a subscription on a retired plan', () => {
  it('keeps the current plan selected alongside the active catalog', async () => {
    render(<BillingAdminPage />);
    fireEvent.click(await screen.findByRole('button', { name: /Edit/ }));
    const select = (await screen.findByLabelText('Plan')) as HTMLSelectElement;
    await screen.findByRole('option', { name: 'Pro (pro)' });
    expect(select.value).toBe('legacy');
    expect(screen.getByRole('option', { name: /Legacy/ })).toBeInTheDocument();
  });
});
