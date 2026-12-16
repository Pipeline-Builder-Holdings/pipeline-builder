// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Which billing-event feed the Billing page's history section reads.
 *
 * The fleet-wide feed (`GET /billing/admin/events`) is behind
 * `requireSystemOrgPermission('subscriptions:read')`: it refuses any token whose
 * ACTIVE org is not the system org — a Super Admin's included. So a Super Admin
 * looking at a customer org's billing must get that org's own feed
 * (`GET /billing/events`), not a 403 from the admin route.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, waitFor, within } from '@testing-library/react';
import { mockAuthGuard } from './helpers/pageMocks';
import BillingPage from '../src/components/billing/BillingTab';

const SYSTEM_ORG = '000000000000000000000001';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
const mockRouter = {
  query: { tab: 'billing', section: 'history' } as Record<string, string>,
  pathname: '/dashboard/usage',
  isReady: true,
  replace: jest.fn<AnyFn>(() => Promise.resolve(true)),
  push: jest.fn<AnyFn>(),
};
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => mockRouter));
let mockUser: Record<string, unknown> = {};
jest.mock('@/hooks/useAuth', () => require('./helpers/pageMocks').authModule(() => ({ user: mockUser, organizations: [{ id: mockUser.organizationId, name: 'Org' }] })));
jest.mock('@/hooks/useBillingEnabled', () => ({
  __esModule: true,
  useBillingEnabledState: () => true,
  useBillingProvider: () => 'stub',
}));
jest.mock('@/components/billing/BillingDashboard', () => ({ __esModule: true, BillingDashboard: () => null }));

const listBillingEvents = jest.fn<AnyFn>();
const listOwnBillingEvents = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => {
  const overrides: Record<string, unknown> = {
    getPlans: () => Promise.resolve({ success: true, data: { plans: [] } }),
    getSubscription: () => Promise.resolve({ success: true, data: { subscription: null } }),
    listBillingEvents: (...a: unknown[]) => listBillingEvents(...a),
    listOwnBillingEvents: (...a: unknown[]) => listOwnBillingEvents(...a),
  };
  const api = new Proxy({}, { get: (_t, k: string) => overrides[k] ?? (() => Promise.resolve({ success: true, data: null })) });
  return { __esModule: true, default: api, ApiError: class extends Error {} };
});

const events = { success: true, data: { events: [], total: 0 } };

async function openEvents(user: { id: string; organizationId: string; isSuperAdmin: boolean; permissions: string[] }) {
  mockUser = user;
  mockAuthGuard({ isSuperAdmin: user.isSuperAdmin, isAdmin: true, user });
  // The History tab IS the demand: the events load without a second click.
  render(<BillingPage />);
}

describe('Billing history feed scope', () => {
  beforeEach(() => {
    listBillingEvents.mockReset().mockResolvedValue(events);
    listOwnBillingEvents.mockReset().mockResolvedValue(events);
  });

  it("reads a customer org's own feed for a Super Admin acting in that org", async () => {
    await openEvents({ id: 'u1', organizationId: 'org-1', isSuperAdmin: true, permissions: [] });
    await waitFor(() => expect(listOwnBillingEvents).toHaveBeenCalled());
    expect(listBillingEvents).not.toHaveBeenCalled();
  });

  it('reads the fleet-wide feed in the system org for a holder of subscriptions:read', async () => {
    await openEvents({ id: 'u2', organizationId: SYSTEM_ORG, isSuperAdmin: false, permissions: ['subscriptions:read'] });
    await waitFor(() => expect(listBillingEvents).toHaveBeenCalled());
    expect(listOwnBillingEvents).not.toHaveBeenCalled();
  });

  it('shows each event\'s details: amounts, codes and periods, not only its type', async () => {
    listOwnBillingEvents.mockResolvedValue({ success: true, data: { total: 3, events: [
      { id: 'e1', orgId: 'org-1', type: 'credit_applied', details: { discountId: 'WELCOME10', cents: 1250 }, createdAt: '2026-12-01T00:00:00.000Z' },
      { id: 'e2', orgId: 'org-1', type: 'discount_floor_clamped', details: { discountId: 'd2', periodKey: '2026-12', wantedCents: 5000, grantedCents: 2000 }, createdAt: '2026-12-01T00:00:00.000Z' },
      { id: 'e3', orgId: 'org-1', type: 'something_new', details: { widget: 'blue' }, createdAt: '2026-12-01T00:00:00.000Z' },
    ] } });
    await openEvents({ id: 'u1', organizationId: 'org-1', isSuperAdmin: false, permissions: [] });
    const row = (await screen.findByText('Credit applied')).closest('tr')!;
    expect(within(row).getByText(/Amount \$12\.50/)).toBeInTheDocument();
    expect(within(row).getByText(/Discount WELCOME10/)).toBeInTheDocument();
    const clamped = screen.getByText(/Discount reduced/).closest('tr')!;
    expect(within(clamped).getByText(/Granted \$20\.00 of \$50\.00/)).toBeInTheDocument();
    expect(within(clamped).getByText(/Period 2026-12/)).toBeInTheDocument();
    expect(screen.getByText(/widget: blue/)).toBeInTheDocument();
  });

  it('says there is no billing activity yet for an account with none', async () => {
    await openEvents({ id: 'u1', organizationId: 'org-1', isSuperAdmin: false, permissions: [] });
    expect(await screen.findByText('No billing activity yet')).toBeInTheDocument();
  });
});
