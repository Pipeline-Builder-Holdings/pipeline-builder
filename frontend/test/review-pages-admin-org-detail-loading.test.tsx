// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The sysadmin org-detail page's per-card reads (KMS, SSO, quotas) must not
 * claim an ABSENCE while they are still in flight: "Falling back to the shared
 * master", "No SSO configured" and "the quota service didn't respond" are
 * statements about the org, not placeholders.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent } from '@testing-library/react';
import { mockAuthGuard, mockRouter } from './helpers/pageMocks';
import OrgDetailPage from '../pages/dashboard/admin/orgs/[orgId]';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
jest.mock('@/hooks/useBillingEnabled', () => ({ __esModule: true, useBillingEnabled: () => false }));
jest.mock('@/components/admin/org-detail/OrgSeatsCard', () => ({ __esModule: true, OrgSeatsCard: () => null }));
jest.mock('@/components/admin/org-detail/OrgOperationsCard', () => ({ __esModule: true, OrgOperationsCard: () => null }));
jest.mock('@/components/admin/org-detail/OrgMemberRoster', () => ({ __esModule: true, OrgMemberRoster: () => null }));
jest.mock('@/components/admin/org-detail/OrgIdentityCard', () => ({ __esModule: true, OrgIdentityCard: () => null }));
jest.mock('@/components/admin/org-detail/OrgHierarchyCard', () => ({ __esModule: true, OrgHierarchyCard: () => null }));

const never = () => new Promise(() => {});
const api = {
  getOrganization: jest.fn<AnyFn>(),
  getOrgKmsConfig: jest.fn<AnyFn>(never),
  getOrgIdpConfig: jest.fn<AnyFn>(never),
  getOrgQuotas: jest.fn<AnyFn>(never),
  getOrganizationFeatureEntitlements: jest.fn<AnyFn>(never),
  getOrganizationSeatUsage: jest.fn<AnyFn>(never),
};
jest.mock('@/lib/api', () => {
  const errors = jest.requireActual<typeof import('../src/lib/api/errors')>('../src/lib/api/errors');
  return {
    __esModule: true,
    ApiError: errors.ApiError,
    default: new Proxy({}, { get: (_t, k: string) => (...a: unknown[]) => { const fn = (api as Record<string, AnyFn | undefined>)[k]; return fn ? fn(...a) : Promise.resolve({ success: true, data: {} }); } }),
  };
});

beforeEach(() => {
  mockAuthGuard({ user: { id: 'op', organizationId: 'system' }, isSuperAdmin: true, can: () => true });
  mockRouter({ query: { orgId: 'org-2' } });
  api.getOrganization.mockResolvedValue({ success: true, data: { id: 'org-2', name: 'Child Co', slug: 'childco', tier: 'team', parentOrgId: null, memberCount: 3 } });
});

describe('Org detail — in-flight card reads', () => {
  it('does not report "no KMS" or "no SSO" before those reads answer', async () => {
    render(<OrgDetailPage />);
    expect(await screen.findByText('Per-org KMS')).toBeInTheDocument();
    expect(screen.queryByText(/Falling back to the shared SECRET_ENCRYPTION_KEY/)).not.toBeInTheDocument();
    expect(screen.queryByText(/No SSO configured/)).not.toBeInTheDocument();
  });

  it('does not report the quota service down before the quota read answers', async () => {
    render(<OrgDetailPage />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Entitlements' }));
    expect(await screen.findByText('Quotas')).toBeInTheDocument();
    expect(screen.queryByText(/quota service didn.t respond/)).not.toBeInTheDocument();
    expect(screen.queryByText(/No add-on feature entitlements/)).not.toBeInTheDocument();
  });
});
