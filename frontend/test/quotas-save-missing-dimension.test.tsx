// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The quota editor seeds its inputs with `quotas[type]?.limit ?? 0`, so a
 * response missing a displayed dimension renders. Saving must tolerate the same
 * response rather than throwing on the absent entry.
 */

import { it, expect, jest } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { mockAuthGuard } from './helpers/pageMocks';
import QuotasPage from '../src/components/quotas/QuotasTab';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/hooks/useOrgHierarchy', () => require('./helpers/pageMocks').orgHierarchyModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
jest.mock('@/hooks/useFeatures', () => ({
  __esModule: true,
  useFeatures: () => ({ tierPresets: undefined, isEnabled: () => true, isLoaded: true }),
}));
jest.mock('@/lib/api-cache', () => ({
  __esModule: true,
  queries: { listOrganizations: () => ({}) },
  invalidate: {},
}));
const ORGS = { data: { organizations: [{ id: 'org-1', name: 'Acme', slug: 'acme' }] } };
jest.mock('@/hooks/useQuery', () => ({ __esModule: true, useQuery: () => ({ data: ORGS, error: undefined }) }));

const summary = (limit: number) => ({ limit, used: 1, remaining: limit - 1, unlimited: false, resetAt: '' });
// No `cpuCredits` entry.
const QUOTA = {
  orgId: 'org-1', name: 'Acme', slug: 'acme', tier: 'developer',
  quotas: {
    plugins: summary(10), pipelines: summary(10), apiCalls: summary(100), automationCalls: summary(100),
    aiCalls: summary(20), storageBytes: summary(1024),
  },
};

const updateOrgQuotas = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getAtRiskQuotas: async () => ({ success: true, data: { atRisk: [] } }),
    getOrgQuotas: async () => ({ success: true, data: { quota: QUOTA } }),
    getAllOrgQuotas: async () => ({ success: true, data: { organizations: [] } }),
    updateOrgQuotas: (...a: unknown[]) => updateOrgQuotas(...a),
  },
}));

it('saves an edit to an org whose response omits a displayed dimension', async () => {
  mockAuthGuard({ isSuperAdmin: true, isAdmin: true, user: { id: 'u1', organizationId: 'org-1' }, can: () => true });
  updateOrgQuotas.mockResolvedValue({ success: true, data: { quota: QUOTA } });
  render(<QuotasPage />);

  fireEvent.click(await screen.findByRole('button', { name: /^Pro\b/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));

  await waitFor(() => expect(updateOrgQuotas).toHaveBeenCalledTimes(1));
  const [orgId, body] = updateOrgQuotas.mock.calls[0] as [string, { tier?: string; quotas?: Record<string, number> }];
  expect(orgId).toBe('org-1');
  expect(body.tier).toBe('pro');
  // The missing dimension was edited from the 0 the input showed to Pro's preset.
  expect(body.quotas).toHaveProperty('cpuCredits');
});
