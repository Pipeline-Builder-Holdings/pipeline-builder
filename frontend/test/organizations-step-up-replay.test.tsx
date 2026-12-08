// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Organizations console: a step-up write whose token raced its expiry is
 * refused again, and the global step-up dialog takes the refusal over and
 * REPLAYS it. That is not a failure. Restore, Change tier and Namespace YAML
 * used to report "Failed to …" on the page for a write that then went through,
 * and never refreshed the list (or never downloaded the file) when it landed.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { mockAuthGuard, pageToast } from './helpers/pageMocks';
import { StepUpRequiredError } from '../src/lib/api/errors';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
jest.mock('@/components/admin/StepUpModal', () => ({
  __esModule: true,
  StepUpModal: ({ action, onConfirmed }: { action: string; onConfirmed: (t: string) => void }) => (
    <div role="dialog" aria-label="step-up">
      <p>{action}</p>
      <button type="button" onClick={() => onConfirmed('step-up-token')}>Verify</button>
    </div>
  ),
}));
jest.mock('@/components/RecentlyDeletedPanel', () => ({ __esModule: true, RecentlyDeletedPanel: () => null }));
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => ({ isReady: true, query: {}, pathname: '/dashboard/organizations', replace: jest.fn(), push: jest.fn() })));
const triggerBlobDownload = jest.fn<AnyFn>();
jest.mock('@/lib/download', () => ({ __esModule: true, triggerBlobDownload: (...a: unknown[]) => triggerBlobDownload(...a) }));

const orgs = [
  { id: 'o-live', name: 'Live Co', slug: 'live', tier: 'pro' },
  { id: 'o-gone', name: 'Gone Co', slug: 'gone', tier: 'developer', pendingDeletion: true, deletedAt: '2026-11-01T00:00:00Z' },
];
const refresh = jest.fn<AnyFn>();
const setError = jest.fn<AnyFn>();
jest.mock('@/hooks/useListPage', () => ({
  __esModule: true,
  useListPage: () => ({
    data: orgs, filters: { search: '', tier: 'all', deleted: 'show', kms: 'all', idp: 'all', scope: 'all' }, error: null, isLoading: false,
    pagination: { total: orgs.length, offset: 0, limit: 25 },
    refresh, setError, updateFilter: jest.fn(),
    handlePageChange: jest.fn(), handlePageSizeChange: jest.fn(),
  }),
}));
const mockApi: Record<string, jest.Mock<AnyFn>> = {};
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: new Proxy({}, { get: (_t, k: string) => mockApi[k] ?? (() => Promise.resolve({ success: true, data: {} })) }),
}));

import OrganizationsPage from '../pages/dashboard/organizations';

/** A refusal the global dialog took over, whose replay resolves with `replay`. */
function replayed(replay: unknown): StepUpRequiredError {
  const err = new StepUpRequiredError('Confirm it is you', 'STEP_UP_REQUIRED');
  err.attachResume(Promise.resolve(replay));
  return err;
}

beforeEach(() => {
  jest.clearAllMocks();
  for (const k of Object.keys(mockApi)) delete mockApi[k];
  mockAuthGuard({ isSuperAdmin: true, user: { id: 'me', organizationId: 'system' }, can: () => true });
});

describe('organizations console — step-up replay', () => {
  it('Restore: no error, and the list refreshes when the replay lands', async () => {
    mockApi.restoreOrganization = jest.fn<AnyFn>().mockRejectedValue(replayed({ success: true }));
    render(<OrganizationsPage />);
    fireEvent.click(screen.getByRole('button', { name: /restore/i }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'step-up' })).getByRole('button', { name: 'Verify' }));
    await waitFor(() => expect(pageToast.success).toHaveBeenCalledWith('Gone Co restored'));
    expect(refresh).toHaveBeenCalled();
    expect(setError).not.toHaveBeenCalledWith(expect.stringMatching(/./));
  });

  it('Change tier: no error, and the list refreshes when the replay lands', async () => {
    mockApi.updateOrganizationTier = jest.fn<AnyFn>().mockRejectedValue(replayed({ success: true }));
    render(<OrganizationsPage />);
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Live Co' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /change tier/i }));
    const picker = screen.getByRole('dialog', { name: /change tier/i });
    fireEvent.change(within(picker).getByLabelText('Tier'), { target: { value: 'team' } });
    fireEvent.click(within(picker).getByRole('button', { name: 'Continue' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'step-up' })).getByRole('button', { name: 'Verify' }));
    await waitFor(() => expect(pageToast.success).toHaveBeenCalledWith('Live Co moved to team'));
    expect(refresh).toHaveBeenCalled();
    expect(setError).not.toHaveBeenCalledWith(expect.stringMatching(/./));
  });

  it('Namespace YAML: no error, and the replayed YAML is downloaded', async () => {
    mockApi.getOrgNamespaceYaml = jest.fn<AnyFn>().mockRejectedValue(replayed('kind: Namespace'));
    render(<OrganizationsPage />);
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Live Co' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /namespace yaml/i }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'step-up' })).getByRole('button', { name: 'Verify' }));
    await waitFor(() => expect(triggerBlobDownload).toHaveBeenCalledWith(expect.any(Blob), 'pb-org-live.yaml'));
    expect(setError).not.toHaveBeenCalledWith(expect.stringMatching(/./));
  });
});
