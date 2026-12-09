// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Account connectors (pages/dashboard/runners.tsx): the org's connectors as a
 * table with their versions and the upgrade control each one gets —
 *  - the version cell reads "6.5.24 → 6.5.25 available" / "Up to date";
 *  - Upgrade steps up, POSTs `{}` through the API client, and follows the
 *    upgrade in a detail row under the connector until it ends;
 *  - "available from <time>" while the release is too new;
 *  - the manual setup-account command without `upgrade:1`;
 *  - a failed upgrade's copy, its command when someone must act in AWS, and
 *    "Try again" only when clicking again can work;
 *  - a parent's shared connector is read-only, "Managed by" its owner;
 *  - a refused upgrade reads the code's copy.
 */

import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { UPGRADE_CAPABILITY, type PipelineRunnerDto, type RunnerUpgradeDto } from '@pipeline-builder/api-core/pipeline-runners';
import { mockAuthGuard, pageToast } from './helpers/pageMocks';
import { resolvePageGate } from '../src/lib/page-access';
import { ApiError } from '../src/lib/api/errors';
import { RunnerVersionCell } from '../src/components/runners/RunnerVersionCell';
import RunnersPage from '../pages/dashboard/runners';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/hooks/useAuth', () => require('./helpers/pageMocks').authModule(() => ({ user: { organizationId: 'org-1' } })));
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
jest.mock('@/components/admin/StepUpModal', () => ({
  __esModule: true,
  StepUpModal: ({ onConfirmed, onClose, details, title }: { onConfirmed: (t: string) => Promise<void> | void; onClose: () => void; details?: React.ReactNode; title?: string }) => (
    <div data-testid="stepup-modal">
      <h2>{title}</h2>
      {details}
      <button type="button" onClick={async () => { await onConfirmed('tok'); onClose(); }}>Confirm step-up</button>
    </div>
  ),
}));

const api = {
  getPipelineRunners: jest.fn<AnyFn>(),
  upgradePipelineRunner: jest.fn<AnyFn>(),
  getPipelineRunnerUpgrade: jest.fn<AnyFn>(),
};
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: new Proxy({}, { get: (_t, k: string) => (...a: unknown[]) => (api as Record<string, AnyFn>)[k]?.(...a) }),
}));

const COMMAND = 'npx @pipeline-builder/pipeline-manager@6.5.25 infra setup-account --region us-east-1 --account r1';
const upgrade = (over: Partial<RunnerUpgradeDto> = {}): RunnerUpgradeDto => ({
  requestId: 'up-1', status: 'requested', fromVersion: '6.5.24', targetVersion: '6.5.25', stage: null,
  errorCode: null, requestedAt: '2026-12-08T10:00:00Z', finishedAt: null, ...over,
});
const runner = (over: Partial<PipelineRunnerDto> = {}): PipelineRunnerDto => ({
  id: 'r1', orgId: 'org-1', label: 'prod', functionUrl: null, shareWithTeams: false, version: '6.5.24', regions: ['us-east-1'],
  health: 'healthy', status: 'active', lastDeliveryAt: '2026-12-08T09:00:00Z', createdAt: '2026-11-01T00:00:00Z', jwksUrl: 'https://pb.test/jwks.json',
  pipelineCount: 3, capabilities: [UPGRADE_CAPABILITY], shareDeploysWithTeams: false, pipelinePrefixes: [], enableDeploy: null,
  awsAccountId: '111111111111', awsHomeRegion: 'us-east-1', accountMismatchId: null, homeRegionMismatch: null, reporting: null, isDefault: false,
  latestVersion: '6.5.25', updateAvailable: true, upgradeAvailableAt: '2026-12-01T00:00:00Z', upgrade: null,
  upgradeInstructions: { command: `${COMMAND} --self-upgrade`, selfUpgradeAvailable: true },
  ...over,
});
const list = (own: PipelineRunnerDto[], inherited: unknown[] = []) => ({
  success: true,
  data: {
    available: true, unavailableReason: null, platformEgressIps: null, own, inherited, signingKey: null,
    defaultRunnerId: null, defaultExplicit: false, latestRunnerVersion: '6.5.25',
  },
});
const ok = (data: unknown) => ({ success: true, data });

beforeEach(() => {
  jest.clearAllMocks();
  for (const fn of Object.values(api)) fn.mockReset();
  mockAuthGuard({ user: { id: 'u1', organizationId: 'org-1' }, can: () => true });
  api.getPipelineRunners.mockResolvedValue(list([runner()]));
});
afterEach(() => { jest.useRealTimers(); });

const step = (scope: HTMLElement, text: string) => within(scope).getAllByRole('listitem').find((li) => li.textContent?.includes(text))!;
const row = (name: string) => screen.getByRole('cell', { name: new RegExp(`^${name}`) }).closest('tr')!;

describe('RunnerVersionCell', () => {
  it('reads "current → latest available" when an update is available', () => {
    render(<RunnerVersionCell version="6.5.24" latestVersion="6.5.25" updateAvailable />);
    expect(screen.getByTestId('runner-version')).toHaveTextContent('6.5.24 → 6.5.25 available');
  });

  it('says Up to date when the latest is known and not newer, and Unknown without a version', () => {
    const { rerender } = render(<RunnerVersionCell version="6.5.25" latestVersion="6.5.25" updateAvailable={false} />);
    expect(screen.getByTestId('runner-version')).toHaveTextContent('6.5.25Up to date');
    rerender(<RunnerVersionCell version={null} latestVersion={null} updateAvailable={false} />);
    expect(screen.getByTestId('runner-version')).toHaveTextContent('Unknown');
  });
});

describe('Account connectors page', () => {
  it('is gated on org_settings:write in the nav', () => {
    expect(resolvePageGate('/dashboard/runners')).toEqual({ permission: 'org_settings:write' });
  });

  it('lists the connectors with version, health, pipelines and summary tiles', async () => {
    api.getPipelineRunners.mockResolvedValue(list([
      runner(),
      runner({ id: 'r2', label: 'staging', version: '6.5.25', updateAvailable: false, upgradeInstructions: null }),
    ]));
    render(<RunnersPage />);
    expect((await screen.findAllByText('prod')).length).toBeGreaterThan(0);
    expect(within(row('prod')).getByTestId('runner-version')).toHaveTextContent('6.5.24 → 6.5.25 available');
    expect(within(row('staging')).getByTestId('runner-version')).toHaveTextContent('Up to date');
    expect(within(row('prod')).getByText('Healthy')).toBeInTheDocument();
    expect(within(row('prod')).getByText('111111111111 · us-east-1')).toBeInTheDocument();
    const tiles = screen.getByTestId('runner-summary');
    expect(within(tiles).getByText('Update available').previousSibling).toHaveTextContent('1');
    expect(within(tiles).getByText('Up to date').previousSibling).toHaveTextContent('1');
    expect(screen.getByRole('link', { name: 'Connector settings' })).toHaveAttribute('href', expect.stringContaining('pipeline-runners'));
  });

  it('Upgrade: steps up, POSTs, then follows the upgrade under the row until it succeeds', async () => {
    api.upgradePipelineRunner.mockResolvedValue(ok({ ...upgrade(), reused: false }));
    api.getPipelineRunnerUpgrade
      .mockResolvedValueOnce(ok(upgrade({ status: 'running', stage: 'verifying' })))
      .mockResolvedValue(ok(upgrade({ status: 'succeeded', stage: 'done', finishedAt: '2026-12-08T10:08:00Z' })));
    render(<RunnersPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Upgrade prod to 6.5.25' }));
    const dialog = screen.getByTestId('stepup-modal');
    expect(dialog).toHaveTextContent('Upgrade prod to 6.5.25?');
    expect(dialog).toHaveTextContent(/Deploys through it pause until it finishes/);

    jest.useFakeTimers();
    api.getPipelineRunners.mockResolvedValue(list([runner({ version: '6.5.25', updateAvailable: false, upgrade: upgrade({ status: 'succeeded', stage: 'done' }) })]));
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm step-up' })); });
    expect(api.upgradePipelineRunner).toHaveBeenCalledWith('r1', 'tok');

    // The first poll runs at once: the stage stepper opens in a row under the connector.
    const progress = await screen.findByTestId('runner-upgrade-progress-r1');
    await waitFor(() => expect(step(progress, 'Verifying the release')).toHaveAttribute('aria-current', 'step'));
    expect(progress.closest('tr')!.previousElementSibling).toBe(row('prod'));
    expect(within(row('prod')).getByText(/Upgrading/)).toBeInTheDocument();

    await act(async () => { jest.advanceTimersByTime(5_000); });
    jest.useRealTimers();
    await waitFor(() => expect(pageToast.success).toHaveBeenCalledWith('prod was upgraded to 6.5.25'));
    await waitFor(() => expect(within(row('prod')).getByTestId('runner-version')).toHaveTextContent('Up to date'));
    expect(screen.queryByTestId('runner-upgrade-progress-r1')).toBeNull();
  });

  it('an upgrade already in flight on load is followed straight away', async () => {
    api.getPipelineRunners.mockResolvedValue(list([runner({ upgrade: upgrade({ status: 'running', stage: 'updating_stack' }) })]));
    api.getPipelineRunnerUpgrade.mockResolvedValue(ok(upgrade({ status: 'running', stage: 'updating_stack' })));
    render(<RunnersPage />);
    const progress = await screen.findByTestId('runner-upgrade-progress-r1');
    expect(step(progress, 'Updating the stack')).toHaveAttribute('aria-current', 'step');
    expect(screen.queryByRole('button', { name: /^Upgrade prod/ })).toBeNull();
    await waitFor(() => expect(api.getPipelineRunnerUpgrade).toHaveBeenCalledWith('r1'));
  });

  it('says when one-click becomes available while the release is too new', async () => {
    api.getPipelineRunners.mockResolvedValue(list([runner({ upgradeAvailableAt: '2099-01-01T00:00:00Z' })]));
    render(<RunnersPage />);
    expect(await screen.findByText(/One-click upgrade available from/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Upgrade prod/ })).toBeNull();
  });

  it('without upgrade:1, shows the setup-account command to run by hand', async () => {
    api.getPipelineRunners.mockResolvedValue(list([runner({ capabilities: [], upgradeInstructions: { command: COMMAND, selfUpgradeAvailable: false } })]));
    render(<RunnersPage />);
    const toggle = await screen.findByRole('button', { name: 'How to upgrade prod' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const detail = screen.getByTestId('runner-upgrade-instructions-r1');
    expect(detail).toHaveTextContent(COMMAND);
    expect(detail).toHaveTextContent(/--self-upgrade/);
  });

  it('a failed upgrade that needs the operator shows its copy and the command, and no retry', async () => {
    api.getPipelineRunners.mockResolvedValue(list([runner({
      upgrade: upgrade({ status: 'failed', stage: 'validating', errorCode: 'UPGRADE_TEMPLATE_REFUSED', finishedAt: '2026-12-08T10:05:00Z' }),
    })]));
    render(<RunnersPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Details of the failed upgrade of prod' }));
    const detail = screen.getByTestId('runner-upgrade-failure-r1');
    expect(detail).toHaveTextContent('The new stack template changes resources an upgrade may not change.');
    expect(detail).toHaveTextContent(COMMAND);
    expect(screen.queryByRole('button', { name: /Try again/ })).toBeNull();
  });

  it('a retryable failure offers Try again', async () => {
    api.getPipelineRunners.mockResolvedValue(list([runner({
      upgrade: upgrade({ status: 'failed', stage: 'resolving', errorCode: 'UPGRADE_REGISTRY_UNREACHABLE', finishedAt: '2026-12-08T10:05:00Z' }),
    })]));
    render(<RunnersPage />);
    expect(await screen.findByRole('button', { name: 'Try again — upgrade prod to 6.5.25' })).toBeInTheDocument();
    expect(within(row('prod')).getByText('Upgrade failed')).toBeInTheDocument();
  });

  it('a parent\'s shared connector is read-only, managed by its owner', async () => {
    api.getPipelineRunners.mockResolvedValue(list([], [{ ...runner({ id: 'r9', label: 'shared', upgradeInstructions: null }), fromOrgId: 'org-p', fromOrgName: 'Parent' }]));
    render(<RunnersPage />);
    expect(await screen.findByText('shared')).toBeInTheDocument();
    expect(within(row('shared')).getByText('Managed by Parent')).toBeInTheDocument();
    expect(within(row('shared')).queryByRole('button')).toBeNull();
  });

  it('a refused upgrade reads the code\'s copy', async () => {
    api.upgradePipelineRunner.mockRejectedValue(new ApiError('busy', 409, 'RUNNER_BUSY'));
    render(<RunnersPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Upgrade prod to 6.5.25' }));
    await act(async () => { fireEvent.click(within(screen.getByTestId('stepup-modal')).getByRole('button', { name: 'Confirm step-up' })); });
    expect(await screen.findByText(/This account connector is busy/)).toBeInTheDocument();
  });

  it('a read-only session cannot start an upgrade', async () => {
    mockAuthGuard({ user: { id: 'u1', organizationId: 'org-1' }, can: () => true, isReadOnly: true });
    render(<RunnersPage />);
    const button = await screen.findByRole('button', { name: 'Upgrade prod to 6.5.25' });
    expect(button.hasAttribute('disabled') || button.getAttribute('aria-disabled') === 'true').toBe(true);
  });

  it('runners unavailable on the deployment: says so instead of a table', async () => {
    api.getPipelineRunners.mockRejectedValue(new ApiError('off', 409, 'RUNNERS_UNAVAILABLE', { reason: 'paused' }));
    render(<RunnersPage />);
    expect(await screen.findByTestId('runners-unavailable')).toBeInTheDocument();
  });
});
