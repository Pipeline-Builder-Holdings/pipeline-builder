// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The Storage & cleanup overview (`/dashboard/usage?tab=storage`): each card
 * gated on its tool's own permission, loaded on its own (one failing read is
 * that card's Retry, never the page's), a 403 hidden rather than shown as an
 * error, every action a LINK to the existing tool — and never the slow tidy
 * preview on page load.
 */
import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, within, fireEvent, waitFor } from '@testing-library/react';
import { mockAuthGuard, mockRouter } from './helpers/pageMocks';
import { clearQueryCache } from '../src/lib/query-cache';
import { ApiError } from '../src/lib/api/errors';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule());
const switchOrganization = jest.fn<AnyFn>(async () => undefined);
jest.mock('@/hooks/useAuth', () => require('./helpers/pageMocks').authModule(() => ({ switchOrganization })));
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());

const api = {
  getStorageBreakdown: jest.fn<AnyFn>(),
  getStorageReclaim: jest.fn<AnyFn>(),
  getPluginTidySummary: jest.fn<AnyFn>(),
  getPluginTidyPreview: jest.fn<AnyFn>(),
  getDeletedSummary: jest.fn<AnyFn>(),
  getMessageAttachmentUsage: jest.fn<AnyFn>(),
  getStakeholderReportUsage: jest.fn<AnyFn>(),
  getToolchainCleanup: jest.fn<AnyFn>(),
  getRegistryGcStatus: jest.fn<AnyFn>(),
};
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: new Proxy({}, { get: (_t, k: string) => (...a: unknown[]) => (api as Record<string, AnyFn>)[k]!(...a) }),
}));

/* eslint-disable-next-line @typescript-eslint/no-require-imports */
const Tab = () => require('../src/components/storage-cleanup/StorageCleanupTab').default;

const GB = 1024 ** 3;
const ok = <T,>(data: T) => ({ success: true, data });
const NOW = Date.now();
const inDays = (d: number) => new Date(NOW + d * 86_400_000 - 60_000).toISOString();

const MEMBER = ['pipelines:read', 'templates:read', 'plugins:read', 'compliance:read', 'dashboards:read', 'observability:read', 'reports:read', 'messages:read', 'quotas:read'];

function asViewer(permissions: string[], opts: { isSystemOrg?: boolean; isAdmin?: boolean; isSuperAdmin?: boolean; isReadOnly?: boolean } = {}) {
  mockAuthGuard({
    user: {
      id: 'u1',
      organizationId: opts.isSystemOrg ? '000000000000000000000001' : 'org-1',
      organizationName: opts.isSystemOrg ? 'system' : 'Acme',
      permissions,
      isSuperAdmin: !!opts.isSuperAdmin,
      role: opts.isAdmin ? 'admin' : 'member',
    },
    isSuperAdmin: !!opts.isSuperAdmin,
    isAdmin: !!opts.isAdmin,
    isReadOnly: !!opts.isReadOnly,
    can: (p) => !!opts.isSuperAdmin || permissions.includes(p),
  });
}

function withData() {
  api.getStorageBreakdown.mockResolvedValue(ok({ orgId: 'org-1', used: 4 * GB, limit: 10 * GB, own: 3 * GB, teams: [], truncated: false }));
  api.getStorageReclaim.mockResolvedValue(ok({ orgId: 'org-1', bytes: 4 * GB, reclaimableBytes: 1 * GB, candidates: [{ eligible: true }, { eligible: true }, { eligible: false }], incomplete: false, computedAt: NOW, usedLabel: '4.0 GB', reclaimableLabel: '1.0 GB' }));
  api.getPluginTidySummary.mockResolvedValue(ok({
    settings: { autoTidy: 'notify', staleAfterDays: 90, neverTidy: [], lastDigestAt: null },
    operatorEnabled: true,
    last: { source: 'run', generatedAt: new Date(NOW - 3_600_000).toISOString(), mode: 'notify', staleVersions: 7, retiring: 2, bytesFreed: 512 * 1024 * 1024, measured: true },
    canEdit: true,
  }));
  api.getDeletedSummary.mockResolvedValue(ok({
    retentionDays: 30,
    resources: [
      { resource: 'pipeline', status: 'ok', count: 3, capped: false, soonestPurgeAt: inDays(5) },
      { resource: 'plugin', status: 'ok', count: 0, capped: false, soonestPurgeAt: null },
      { resource: 'message', status: 'unavailable', count: 0, capped: false, soonestPurgeAt: null },
      { resource: 'template', status: 'ok', count: 500, capped: true, soonestPurgeAt: inDays(1) },
    ],
  }));
  api.getMessageAttachmentUsage.mockResolvedValue(ok({ count: 4, bytes: 20 * 1024 * 1024, deleted: { count: 1, bytes: 5 * 1024 * 1024 } }));
  api.getStakeholderReportUsage.mockResolvedValue(ok({ definitions: 2, runs: 40, snapshotBytes: 3 * 1024 * 1024, activeShareLinks: 1, oldestRunAt: new Date(NOW - 90 * 86_400_000).toISOString() }));
  api.getToolchainCleanup.mockResolvedValue(ok({ candidates: [{ releaseVersion: '1.0.0', createdAt: '2026-01-01T00:00:00Z' }, { releaseVersion: '1.1.0', createdAt: '2026-02-01T00:00:00Z' }] }));
  api.getRegistryGcStatus.mockResolvedValue(ok({
    scheduler: { enabled: true, intervalHours: 24, maxAgeDays: 30 },
    protectedTags: ['latest', 'stable'],
    lastRun: { id: 'r1', trigger: 'scheduled', prefix: 'org-*', dryRun: false, maxAgeDays: 30, startedAt: new Date(NOW - 7_200_000).toISOString(), finishedAt: new Date(NOW - 7_000_000).toISOString(), by: { id: 'system' }, reposScanned: 9, candidates: 4, manifestsDeleted: 4, companionsDeleted: 0, bytesFreed: null, outcome: 'success' },
    lastPreview: { id: 'r2', trigger: 'manual', prefix: 'org-acme/', dryRun: true, maxAgeDays: 30, startedAt: new Date(NOW - 600_000).toISOString(), finishedAt: new Date(NOW - 500_000).toISOString(), by: { id: 'u9', email: 'op@example.com' }, reposScanned: 3, candidates: 6, manifestsDeleted: 0, companionsDeleted: 0, bytesFreed: null, outcome: 'success' },
    runs: [],
  }));
}

const card = (name: RegExp | string) => screen.findByRole('region', { name });

beforeEach(() => {
  jest.clearAllMocks();
  clearQueryCache();
  mockRouter({ pathname: '/dashboard/usage', asPath: '/dashboard/usage?tab=storage', query: { tab: 'storage' } });
  for (const fn of Object.values(api)) fn.mockReset();
  withData();
});

describe('gating per card', () => {
  it('a tenant member sees the org cards — no team breakdown, no operator cards, no operator reads', async () => {
    asViewer(MEMBER);
    const Page = Tab();
    render(<Page />);
    expect(await card('Old plugin versions')).toBeInTheDocument();
    expect(await card('Recently deleted')).toBeInTheDocument();
    expect(await card('Message attachments')).toBeInTheDocument();
    expect(await card('Stakeholder reports')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Team storage' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Toolchain releases' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Registry garbage collection' })).not.toBeInTheDocument();
    expect(api.getToolchainCleanup).not.toHaveBeenCalled();
    expect(api.getRegistryGcStatus).not.toHaveBeenCalled();
  });

  it('never runs the slow tidy preview on page load — only the stored summary', async () => {
    asViewer(MEMBER);
    const Page = Tab();
    render(<Page />);
    const c = await card('Old plugin versions');
    expect(await within(c).findByText(/7 stale versions/)).toBeInTheDocument();
    expect(api.getPluginTidySummary).toHaveBeenCalledTimes(1);
    expect(api.getPluginTidyPreview).not.toHaveBeenCalled();
  });

  it("a parent org's admin also gets the per-team breakdown, each team openable", async () => {
    api.getStorageBreakdown.mockResolvedValue(ok({
      orgId: 'org-1', used: 6 * GB, limit: 10 * GB, own: 2 * GB, truncated: false,
      teams: [{ orgId: 'team-a', name: 'Team A', bytes: 3 * GB }, { orgId: 'team-b', name: 'Team B', bytes: null }],
    }));
    asViewer([...MEMBER, 'org_settings:write'], { isAdmin: true });
    const Page = Tab();
    render(<Page />);
    const c = await card('Team storage');
    expect(within(c).getByText('Team A')).toBeInTheDocument();
    expect(within(c).getByText('3.0 GB')).toBeInTheDocument();
    expect(within(c).getByText('Not measured')).toBeInTheDocument();
    fireEvent.click(within(c).getByRole('button', { name: 'Open Team A' }));
    await waitFor(() => expect(switchOrganization).toHaveBeenCalledWith('team-a'));
  });

  it('a flat org admin gets no team card', async () => {
    asViewer([...MEMBER, 'org_settings:write'], { isAdmin: true });
    const Page = Tab();
    render(<Page />);
    await card('Old plugin versions');
    await waitFor(() => expect(api.getStorageBreakdown).toHaveBeenCalled());
    expect(screen.queryByRole('region', { name: 'Team storage' })).not.toBeInTheDocument();
  });

  it('a system-org toolchain operator also gets the toolchain card (linking to Cleanup), not the registry card', async () => {
    asViewer([...MEMBER, 'toolchain:operate'], { isSystemOrg: true });
    const Page = Tab();
    render(<Page />);
    const c = await card('Toolchain releases');
    expect(await within(c).findByText(/2 releases eligible for cleanup/)).toBeInTheDocument();
    expect(within(c).getByRole('link', { name: 'Open Toolchain cleanup' })).toHaveAttribute('href', '/dashboard/toolchain?tab=cleanup');
    expect(screen.queryByRole('region', { name: 'Registry garbage collection' })).not.toBeInTheDocument();
  });

  it('a tenant holding toolchain:operate (not the system org) gets no toolchain card', async () => {
    asViewer([...MEMBER, 'toolchain:operate']);
    const Page = Tab();
    render(<Page />);
    await card('Old plugin versions');
    expect(screen.queryByRole('region', { name: 'Toolchain releases' })).not.toBeInTheDocument();
    expect(api.getToolchainCleanup).not.toHaveBeenCalled();
  });

  it('a superadmin gets the registry GC status (last run, past-retention preview), linking to the GC tool', async () => {
    asViewer([], { isSystemOrg: true, isSuperAdmin: true });
    const Page = Tab();
    render(<Page />);
    const c = await card('Registry garbage collection');
    expect(await within(c).findByText(/4 images deleted/)).toBeInTheDocument();
    expect(within(c).getByText(/6 images past retention/)).toBeInTheDocument();
    expect(within(c).getByText(/Every 24 h, images older than 30 days/)).toBeInTheDocument();
    expect(within(c).getByRole('link', { name: 'Open registry GC' })).toHaveAttribute('href', '/dashboard/registry?tool=gc');
    expect(await card('Toolchain releases')).toBeInTheDocument();
  });
});

describe('per-card error isolation', () => {
  it('one failing read is that card’s Retry; the other cards still render', async () => {
    api.getDeletedSummary.mockRejectedValueOnce(new ApiError('boom', 500));
    asViewer(MEMBER);
    const Page = Tab();
    render(<Page />);
    const deleted = await card('Recently deleted');
    const retry = await within(deleted).findByRole('button', { name: 'Retry' });
    // The neighbours are untouched.
    expect(await within(await card('Message attachments')).findByText(/4 files/)).toBeInTheDocument();
    expect(within(await card('Old plugin versions')).queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    fireEvent.click(retry);
    expect(await within(deleted).findByText('Pipelines')).toBeInTheDocument();
    expect(api.getDeletedSummary).toHaveBeenCalledTimes(2);
    expect(api.getMessageAttachmentUsage).toHaveBeenCalledTimes(1);
  });

  it('a 403 hides the card instead of showing an error (e.g. reports not on the plan)', async () => {
    api.getStakeholderReportUsage.mockRejectedValue(new ApiError('This feature requires a higher plan', 403));
    asViewer(MEMBER);
    const Page = Tab();
    render(<Page />);
    await card('Message attachments');
    await waitFor(() => expect(api.getStakeholderReportUsage).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Stakeholder reports' })).not.toBeInTheDocument());
    expect(screen.queryByText(/higher plan/)).not.toBeInTheDocument();
  });

  it('a deleted summary listing no resource the viewer may read hides that card', async () => {
    api.getDeletedSummary.mockResolvedValue(ok({ retentionDays: 30, resources: [] }));
    asViewer(['quotas:read']);
    const Page = Tab();
    render(<Page />);
    await waitFor(() => expect(api.getDeletedSummary).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Recently deleted' })).not.toBeInTheDocument());
  });
});

describe('links go to the right tool and section', () => {
  it('old versions: Preview opens the Tidy tool, Review opens Storage reclaim, Change opens the auto-tidy setting', async () => {
    asViewer([...MEMBER, 'org_settings:write'], { isAdmin: true });
    const Page = Tab();
    render(<Page />);
    const c = await card('Old plugin versions');
    await within(c).findByText(/7 stale versions/);
    expect(within(c).getByRole('link', { name: 'Preview tidy' })).toHaveAttribute('href', '/dashboard/settings?tab=organization&section=pipelines#plugin-tidy');
    expect(within(c).getByRole('link', { name: 'Review versions' })).toHaveAttribute('href', '/dashboard/usage?tab=quotas#storage-reclaim');
    expect(within(c).getByRole('link', { name: 'Change auto-tidy' })).toHaveAttribute('href', '/dashboard/settings?tab=organization&section=pipelines#plugin-tidy');
    expect(within(c).getByText(/Notify only/)).toBeInTheDocument();
    expect(within(c).getByText(/1.0 GB across 2 versions/)).toBeInTheDocument();
  });

  it('recently deleted: each group links to its own view and counts down to its purge', async () => {
    asViewer(MEMBER);
    const Page = Tab();
    render(<Page />);
    const c = await card('Recently deleted');
    expect(await within(c).findByRole('link', { name: 'Pipelines' })).toHaveAttribute('href', '/dashboard/pipelines?view=deleted');
    expect(within(c).getByText(/permanently deleted in 5 days/)).toBeInTheDocument();
    expect(within(c).getByRole('link', { name: 'Templates' })).toHaveAttribute('href', '/dashboard/templates?view=deleted');
    expect(within(c).getByText('500+')).toBeInTheDocument();
    expect(within(c).getByText(/permanently deleted in 1 day/)).toBeInTheDocument();
    // An empty group is not listed; an unreachable one says so.
    expect(within(c).queryByRole('link', { name: 'Plugins' })).not.toBeInTheDocument();
    expect(within(c).getByText(/Messages: couldn't load/)).toBeInTheDocument();
    expect(within(c).getByText(/kept 30 days after deletion/)).toBeInTheDocument();
  });

  it('attachments and reports link to their tools; "Recent cleanup activity" opens the audit quick filter', async () => {
    asViewer([...MEMBER, 'audit:read']);
    const Page = Tab();
    render(<Page />);
    expect(within(await card('Message attachments')).getByRole('link', { name: 'Open messages' })).toHaveAttribute('href', '/dashboard/inbox?tab=messages');
    expect(within(await card('Stakeholder reports')).getByRole('link', { name: 'Open stakeholder reports' })).toHaveAttribute('href', '/dashboard/reports?tab=stakeholder');
    expect(screen.getByRole('link', { name: 'Recent cleanup activity' })).toHaveAttribute('href', '/dashboard/audit?group=cleanup');
  });

  it('no audit link without audit:read', async () => {
    asViewer(MEMBER);
    const Page = Tab();
    render(<Page />);
    await card('Old plugin versions');
    expect(screen.queryByRole('link', { name: 'Recent cleanup activity' })).not.toBeInTheDocument();
  });
});

describe('usage against the quota', () => {
  it('shows used / quota and the estimate after cleanup', async () => {
    asViewer(MEMBER);
    const Page = Tab();
    render(<Page />);
    const c = await card('Storage used');
    expect(await within(c).findByText('4.0 GB of 10 GB')).toBeInTheDocument();
    expect(within(c).getByRole('meter', { name: 'Storage used' })).toHaveAttribute('aria-valuenow', '40');
    expect(within(c).getByText(/About 3.0 GB after cleanup/)).toBeInTheDocument();
  });
});

describe('empty and read-only states', () => {
  it('says "Nothing to clean up" when no card has anything to reclaim', async () => {
    api.getStorageReclaim.mockResolvedValue(ok({ orgId: 'org-1', bytes: 0, reclaimableBytes: 0, candidates: [], incomplete: false, computedAt: NOW, usedLabel: '0 B', reclaimableLabel: '0 B' }));
    api.getPluginTidySummary.mockResolvedValue(ok({ settings: { autoTidy: 'off', staleAfterDays: 90, neverTidy: [], lastDigestAt: null }, operatorEnabled: true, last: null, canEdit: false }));
    api.getDeletedSummary.mockResolvedValue(ok({ retentionDays: 30, resources: [{ resource: 'pipeline', status: 'ok', count: 0, capped: false, soonestPurgeAt: null }] }));
    api.getMessageAttachmentUsage.mockResolvedValue(ok({ count: 0, bytes: 0, deleted: { count: 0, bytes: 0 } }));
    api.getStakeholderReportUsage.mockResolvedValue(ok({ definitions: 0, runs: 0, snapshotBytes: 0, activeShareLinks: 0, oldestRunAt: null }));
    asViewer(MEMBER);
    const Page = Tab();
    render(<Page />);
    expect(await screen.findByText('Nothing to clean up')).toBeInTheDocument();
  });

  it('a read-only session can look, but each action link says it needs a writable session', async () => {
    asViewer([...MEMBER, 'org_settings:write'], { isAdmin: true, isReadOnly: true });
    const Page = Tab();
    render(<Page />);
    const c = await card('Old plugin versions');
    await within(c).findByText(/7 stale versions/);
    expect(within(c).queryByRole('link', { name: 'Review versions' })).not.toBeInTheDocument();
    expect(within(c).queryByRole('link', { name: 'Change auto-tidy' })).not.toBeInTheDocument();
    expect(within(c).getAllByText(/Needs a writable session/).length).toBeGreaterThan(0);
    // Looking is still allowed: the preview is a read.
    expect(within(c).getByRole('link', { name: 'Preview tidy' })).toBeInTheDocument();
    expect(screen.getByText('Read-only session')).toBeInTheDocument();
  });
});
