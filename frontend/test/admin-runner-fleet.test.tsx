// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Platform → Runner fleet (system org): every non-revoked connector's
 * version against its own org's target, its health and its latest upgrade —
 * never a function URL or account id. Summary tiles over the whole fleet, a
 * filter sent to the server (outdated / upgrading / upgrade failed /
 * unreachable), org links to the drill-down, and paging.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { RunnerFleetRowDto } from '@pipeline-builder/api-core/pipeline-runners';
import { mockAuthGuard } from './helpers/pageMocks';
import { resolvePageGate } from '../src/lib/page-access';
import RunnerFleetPage from '../pages/dashboard/admin/runners';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());

const api = { listRunnerFleet: jest.fn<AnyFn>() };
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: new Proxy({}, { get: (_t, k: string) => (...a: unknown[]) => (api as Record<string, AnyFn>)[k]?.(...a) }),
}));

const fleetRow = (over: Partial<RunnerFleetRowDto> = {}): RunnerFleetRowDto => ({
  id: 'r1', orgId: 'o1', orgName: 'Acme', label: 'prod', version: '6.5.24', latestVersion: '6.5.25', outdated: true,
  capabilities: ['upgrade:1'], health: 'healthy', status: 'active', lastDeliveryAt: '2026-12-08T09:00:00Z', awsHomeRegion: 'us-east-1',
  upgrade: null, ...over,
});
const fleet = (runners: RunnerFleetRowDto[], over: Record<string, unknown> = {}) => ({
  success: true,
  data: {
    runners, total: runners.length, limit: 50, offset: 0,
    summary: { total: 12, outdated: 4, upgrading: 1, failedUpgrades: 2, unreachable: 3 },
    ...over,
  },
});

beforeEach(() => {
  jest.clearAllMocks();
  mockAuthGuard({ user: { id: 'op', organizationId: 'system' }, can: () => true, isSuperAdmin: true });
  api.listRunnerFleet.mockResolvedValue(fleet([
    fleetRow(),
    fleetRow({ id: 'r2', orgId: 'o2', orgName: 'Globex', label: 'edge', version: '6.5.20', health: 'unreachable',
      upgrade: { status: 'failed', targetVersion: '6.5.25', errorCode: 'UPGRADE_STACK_FAILED', finishedAt: '2026-12-08T08:00:00Z' } }),
    fleetRow({ id: 'r3', orgId: 'o3', orgName: null, label: 'ci', version: '6.5.25', outdated: false,
      upgrade: { status: 'running', targetVersion: '6.5.25', errorCode: null, finishedAt: null } }),
  ]));
});

const row = (label: string) => screen.getByText(label, { selector: 'td *, td' }).closest('tr')!;

describe('Runner fleet (operators)', () => {
  it('is gated on orgs:read, in the system org only', () => {
    expect(resolvePageGate('/dashboard/admin/runners')).toEqual({ permission: 'orgs:read', systemOrgOnly: true });
  });

  it('shows the fleet totals', async () => {
    render(<RunnerFleetPage />);
    await screen.findByText('prod');
    const tiles = screen.getByTestId('runner-fleet-summary');
    for (const [label, n] of [['Connectors', '12'], ['Outdated', '4'], ['Upgrading', '1'], ['Upgrade failed', '2'], ['Unreachable', '3']]) {
      expect(within(tiles).getByText(label!).previousSibling).toHaveTextContent(n!);
    }
  });

  it('lists each connector: org link, version against its target, health and latest upgrade', async () => {
    render(<RunnerFleetPage />);
    expect(await screen.findByText('prod')).toBeInTheDocument();
    expect(within(row('prod')).getByRole('link', { name: 'Acme' })).toHaveAttribute('href', '/dashboard/admin/orgs/o1');
    expect(within(row('prod')).getByTestId('runner-version')).toHaveTextContent('6.5.24 → 6.5.25 available');
    expect(within(row('edge')).getByText('Unreachable')).toBeInTheDocument();
    expect(within(row('edge')).getByText('Upgrade failed')).toBeInTheDocument();
    expect(within(row('edge')).getByText(/CloudFormation could not update/)).toBeInTheDocument();
    expect(within(row('ci')).getByText('Upgrading to 6.5.25')).toBeInTheDocument();
    // No org record: the id stands in.
    expect(within(row('ci')).getByRole('link', { name: 'o3' })).toBeInTheDocument();
  });

  it.each([
    ['outdated', { outdated: true }],
    ['upgrading', { upgrade: 'running' }],
    ['failed', { upgrade: 'failed' }],
    ['unreachable', { health: 'unreachable' }],
  ])('the %s filter is sent to the server', async (value, query) => {
    render(<RunnerFleetPage />);
    await screen.findByText('prod');
    fireEvent.change(screen.getByLabelText('Filter connectors'), { target: { value } });
    await waitFor(() => expect(api.listRunnerFleet).toHaveBeenLastCalledWith({ ...query, limit: 50, offset: 0 }, expect.anything()));
  });

  it('pages through a fleet larger than one page', async () => {
    api.listRunnerFleet.mockResolvedValue(fleet([fleetRow()], { total: 120 }));
    render(<RunnerFleetPage />);
    await screen.findByText('prod');
    expect(screen.getByText('1–1 of 120')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(api.listRunnerFleet).toHaveBeenLastCalledWith({ limit: 50, offset: 50 }, expect.anything()));
  });
});
