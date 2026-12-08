// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Quotas (fleet view) → "Reset usage counters": a reset refused again for
 * step-up (the modal's token raced its expiry) is taken over and REPLAYED by the
 * global step-up dialog. The counters were zeroed, but the page never applied
 * the replay's result — it kept showing the old usage, with no confirmation and
 * a stale at-risk list.
 */

import { describe, it, expect, jest } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { StepUpRequiredError } from '../src/lib/api/errors';
import QuotasPage from '../src/components/quotas/QuotasTab';

const toast = { success: jest.fn<AnyFn>(), error: jest.fn<AnyFn>(), warning: jest.fn<AnyFn>(), info: jest.fn<AnyFn>() };
jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule(() => ({
  isReady: true, isSuperAdmin: true, isAdmin: true, can: () => true,
  user: { id: 'u1', organizationId: 'org-a', organizationName: 'Alpha', role: 'owner' },
})));
jest.mock('@/hooks/useAuth', () => require('./helpers/pageMocks').authModule(() => ({ organizations: [{ id: 'org-a', name: 'Alpha' }] })));
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule(() => toast));
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/components/admin/StepUpModal', () => ({
  __esModule: true,
  StepUpModal: ({ onConfirmed, onClose }: { onConfirmed: (t: string) => Promise<void>; onClose: () => void }) => (
    <button type="button" onClick={async () => { await onConfirmed('tok'); onClose(); }}>Confirm step-up</button>
  ),
}));

const quota = (used: number) => ({
  orgId: 'org-a', name: 'Alpha', slug: 'alpha-slug', tier: 'developer',
  quotas: Object.fromEntries(['plugins', 'pipelines', 'cpuCredits', 'apiCalls', 'automationCalls', 'aiCalls', 'storageBytes']
    .map((k) => [k, { limit: 100, used, remaining: 100 - used, unlimited: false, resetAt: '' }])),
});

const getAtRiskQuotas = jest.fn<AnyFn>().mockResolvedValue({ success: true, data: { atRisk: [] } });
const resetOrgQuota = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    listOrganizations: jest.fn<AnyFn>().mockResolvedValue({ data: { organizations: [{ id: 'org-a', name: 'Alpha' }] } }),
    getAtRiskQuotas: (...a: unknown[]) => getAtRiskQuotas(...a),
    getOrgAtRisk: jest.fn<AnyFn>().mockResolvedValue({ success: true, data: { atRisk: [] } }),
    getOrgQuotas: () => Promise.resolve({ data: { quota: quota(73) } }),
    resetOrgQuota: (...a: unknown[]) => resetOrgQuota(...a),
  },
}));

describe('QuotasPage — reset usage step-up replay', () => {
  it('applies the replayed reset: confirmation toast and a fresh at-risk read', async () => {
    const err = new StepUpRequiredError('Confirm it is you', 'STEP_UP_REQUIRED');
    err.attachResume(Promise.resolve({ success: true, data: { quota: quota(0) } }));
    resetOrgQuota.mockRejectedValue(err);
    render(<QuotasPage />);
    await screen.findByText('alpha-slug');
    const atRiskReads = getAtRiskQuotas.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: /Reset usage/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm step-up' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Usage counters reset'));
    expect(getAtRiskQuotas.mock.calls.length).toBeGreaterThan(atRiskReads);
    expect(toast.error).not.toHaveBeenCalled();
  });
});
