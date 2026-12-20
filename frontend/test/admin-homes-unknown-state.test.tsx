// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The two admin homes say what they do not know: a read that failed, or has not
 * answered yet, never renders as "nothing recorded" or "no violations".
 */

import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, render, screen } from '@testing-library/react';
import { apiFn, resetApiMock } from './helpers/apiMock';

jest.mock('@/lib/api', () => require('./helpers/apiMock').apiMockModule());
jest.mock('@/hooks/useOrgHierarchy', () => require('./helpers/pageMocks').orgHierarchyModule());
jest.mock('@/hooks/useAuth', () => require('./helpers/pageMocks').authModule(() => ({ user: { organizationId: 'org-1', permissions: [] } })));
jest.mock('@/hooks/useFeatures', () => ({ __esModule: true, useFeatures: () => ({ isEnabled: () => true }) }));

import { mockOrgHierarchy } from './helpers/pageMocks';
import { OrgAdminHome } from '../src/components/dashboard/OrgAdminHome';
import { SysadminHome } from '../src/components/dashboard/SysadminHome';

beforeEach(() => {
  resetApiMock();
  mockOrgHierarchy();
});

describe('SysadminHome', () => {
  beforeEach(() => {
    apiFn('getAdminSummary').mockResolvedValue({ success: true, data: {
      orgs: { total: 2, perOrgKms: 1, ssoEnabled: 0 }, users: { total: 5, sysadmins: 1 },
      encryption: { perOrgKmsEnabled: true }, rls: { contextMode: 'strict' },
    } });
  });

  it('a failed audit read is not an empty audit log', async () => {
    apiFn('listAuditEvents').mockRejectedValue(new Error('audit down'));
    render(<SysadminHome />);
    expect(await screen.findByText('strict')).toBeInTheDocument();
    expect(screen.getByText(/load recent fleet activity/)).toBeInTheDocument();
    expect(screen.queryByText('No audit events recorded yet')).not.toBeInTheDocument();
  });

  it('an empty audit log says so', async () => {
    apiFn('listAuditEvents').mockResolvedValue({ success: true, data: { events: [] } });
    render(<SysadminHome />);
    expect(await screen.findByText('No audit events recorded yet')).toBeInTheDocument();
  });
});

describe('OrgAdminHome', () => {
  it('does not report a clean compliance pulse before the read answers', async () => {
    let answer: (v: unknown) => void = () => {};
    apiFn('getComplianceAuditLog').mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    render(<OrgAdminHome organizationId="org-1" />);
    expect(screen.getByText('Compliance pulse')).toBeInTheDocument();
    expect(screen.queryByText(/No recent compliance violations/)).not.toBeInTheDocument();
    await act(async () => { answer({ success: true, data: { entries: [] } }); });
    expect(await screen.findByText(/No recent compliance violations/)).toBeInTheDocument();
  });

  it('says the quotas could not be loaded instead of leaving the card blank', async () => {
    apiFn('getOwnQuotas').mockRejectedValue(new Error('quota down'));
    render(<OrgAdminHome organizationId="org-1" />);
    expect(await screen.findByText(/load your quotas/)).toBeInTheDocument();
  });

  it('shows the subscription status label, not its id', async () => {
    apiFn('getSubscription').mockResolvedValue({ success: true, data: { subscription: {
      id: 's', planId: 'pro', planName: 'Pro', status: 'past_due', cancelAtPeriodEnd: false, currentPeriodEnd: '2026-12-01T00:00:00Z',
    } } });
    render(<OrgAdminHome organizationId="org-1" />);
    expect(await screen.findByText(/^Past due$/i)).toBeInTheDocument();
    expect(screen.queryByText('past_due')).not.toBeInTheDocument();
  });
});
