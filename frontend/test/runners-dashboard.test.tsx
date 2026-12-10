// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Account connectors (pages/dashboard/runners.tsx): THE place a connector is
 * viewed and managed —
 *  - one table, a ranked Status column (worst first, sorted problems first),
 *    summary tiles, a page-wide banner when connectors are not answering;
 *  - filters (All / Needs attention / Update available / Shared with this
 *    team) and Show revoked;
 *  - `?connector=<id or name>` opens and scrolls to that connector's row;
 *  - a team and its parent's connectors: only Make default / Clear default;
 *  - each upgrade: Upgrade steps up, POSTs, and follows the upgrade in a row
 *    under the connector; "available from" while the release is too new; the
 *    manual command without `upgrade:1`; a failed upgrade's copy;
 *  - while an upgrade is in flight, the connector's own changes are locked;
 *  - Upgrade all: one step-up for every one-click upgrade, each followed,
 *    each refusal listed;
 *  - Connector settings: the org's signing key, on the page.
 */

import { describe, it, expect, jest, beforeEach, afterEach, beforeAll } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { UPGRADE_CAPABILITY, type PipelineRunnerDto, type RunnerSigningKeyDto, type RunnerUpgradeDto } from '@pipeline-builder/api-core/pipeline-runners';
import { mockAuthGuard, pageToast } from './helpers/pageMocks';
import { resolvePageGate } from '../src/lib/page-access';
import { ApiError } from '../src/lib/api/errors';
import { RunnerVersionCell } from '../src/components/runners/RunnerVersionCell';
import RunnersPage from '../pages/dashboard/runners';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/hooks/useAuth', () => require('./helpers/pageMocks').authModule(() => ({ user: { organizationId: 'org-1' } })));
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
let mockQuery: Record<string, string> = {};
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => ({ isReady: true, query: mockQuery, pathname: '/dashboard/runners' })));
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
  upgradePipelineRunners: jest.fn<AnyFn>(),
  getPipelineRunnerUpgrade: jest.fn<AnyFn>(),
  setDefaultPipelineRunner: jest.fn<AnyFn>(),
  clearDefaultPipelineRunner: jest.fn<AnyFn>(),
  rotateRunnerSigningKey: jest.fn<AnyFn>(),
};
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: new Proxy({}, { get: (_t, k: string) => (...a: unknown[]) => (api as Record<string, AnyFn>)[k]?.(...a) }),
}));

const scrollIntoView = jest.fn<AnyFn>();
beforeAll(() => { (Element.prototype as unknown as { scrollIntoView: unknown }).scrollIntoView = scrollIntoView; });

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
const current = (over: Partial<PipelineRunnerDto> = {}) => runner({ version: '6.5.25', updateAvailable: false, upgradeInstructions: null, ...over });
const shared = (over: Partial<PipelineRunnerDto> = {}) => ({ ...current({ id: 'p1', label: 'Parent prod', orgId: 'org-p', shareWithTeams: true, ...over }), fromOrgId: 'org-p', fromOrgName: 'Parent' });
const list = (own: PipelineRunnerDto[], inherited: unknown[] = [], over: Record<string, unknown> = {}) => ({
  success: true,
  data: {
    available: true, unavailableReason: null, platformEgressIps: null, own, inherited, signingKey: null,
    defaultRunnerId: null, defaultExplicit: false, latestRunnerVersion: '6.5.25', ...over,
  },
});
const ok = (data: unknown) => ({ success: true, data });

beforeEach(() => {
  jest.clearAllMocks();
  for (const fn of Object.values(api)) fn.mockReset();
  mockQuery = {};
  mockAuthGuard({ user: { id: 'u1', organizationId: 'org-1' }, can: () => true });
  api.getPipelineRunners.mockResolvedValue(list([runner()]));
});
afterEach(() => { jest.useRealTimers(); });

const step = (scope: HTMLElement, text: string) => within(scope).getAllByRole('listitem').find((li) => li.textContent?.includes(text))!;
const row = (id: string) => screen.getByTestId(`runner-name-${id}`).closest('tr')!;
/** The connector names in table order. */
const names = () => screen.queryAllByTestId(/^runner-name-/).map((el) => el.textContent);
const tile = (label: string) => within(screen.getByTestId('runner-summary')).getByText(label).previousSibling;
const openRow = async (id: string) => { fireEvent.click((await screen.findByTestId(`runner-name-${id}`)).closest('button')!); };
const confirm = async () => { await act(async () => { fireEvent.click(within(screen.getByTestId('stepup-modal')).getByRole('button', { name: 'Confirm step-up' })); }); };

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

  it('lists the connectors with version, status and account; nothing points to another page to manage them', async () => {
    api.getPipelineRunners.mockResolvedValue(list([runner(), current({ id: 'r2', label: 'staging' })]));
    render(<RunnersPage />);
    await screen.findByTestId('runner-name-r1');
    expect(within(row('r1')).getByTestId('runner-version')).toHaveTextContent('6.5.24 → 6.5.25 available');
    expect(within(row('r2')).getByTestId('runner-version')).toHaveTextContent('Up to date');
    expect(screen.getByTestId('connector-status-r1')).toHaveTextContent('Healthy');
    expect(within(row('r1')).getByText('111111111111 · us-east-1')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /settings/i })).toBeNull();
  });

  it('the "not answering" banner sits at the top of the page', async () => {
    api.getPipelineRunners.mockResolvedValue(list([current({ health: 'unreachable' }), current({ id: 'r2', label: 'staging', health: 'unreachable' })]));
    render(<RunnersPage />);
    const banner = await screen.findByTestId('runners-unhealthy-banner');
    expect(screen.getByText('2 connectors are not answering')).toBeInTheDocument();
    const order = [...document.querySelectorAll('[data-testid]')].map((el) => el.getAttribute('data-testid'));
    expect(order.indexOf('runners-unhealthy-banner')).toBeLessThan(order.indexOf('runner-summary'));
    expect(banner).toBeInTheDocument();
  });

  it('with no connectors, the install instructions open on the page', async () => {
    api.getPipelineRunners.mockResolvedValue(list([]));
    render(<RunnersPage />);
    expect(await screen.findByTestId('runner-install')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Install a connector' })).toHaveAttribute('aria-expanded', 'true');
  });
});

describe('one ranked Status column', () => {
  it('ranks worst first and sorts problems first by default; the column sorts by severity', async () => {
    api.getPipelineRunners.mockResolvedValue(list([
      current({ id: 'h', label: 'healthy-one' }),
      current({ id: 'p', label: 'pending-one', status: 'pending' }),
      current({ id: 'r', label: 'reporting-one', reporting: { failedEvents: 24, lastEventAt: null } as never }),
      current({ id: 'd', label: 'deploys-off', enableDeploy: { state: 'failed' } as never }),
      current({ id: 'a', label: 'moved-one', accountMismatchId: '222222222222' }),
      current({ id: 'u', label: 'down-one', health: 'unreachable' }),
    ]));
    render(<RunnersPage />);
    await screen.findByTestId('runner-name-h');
    expect(screen.getByTestId('connector-status-a')).toHaveTextContent('Account changed');
    expect(screen.getByTestId('connector-status-u')).toHaveTextContent('Unreachable');
    expect(screen.getByTestId('connector-status-r')).toHaveTextContent('Reporting failing · 24');
    expect(screen.getByTestId('connector-status-p')).toHaveTextContent('Setup not finished');
    expect(screen.getByTestId('connector-status-h')).toHaveTextContent('Healthy');
    expect(names()[0]).toBe('moved-one');
    expect(names()[1]).toBe('down-one');
    expect(names()[2]).toBe('reporting-one');
    expect(names().at(-1)).toBe('healthy-one');
    const header = screen.getAllByRole('columnheader').find((h) => h.textContent?.includes('Status'))!;
    expect(header).toHaveAttribute('aria-sort', 'ascending');
    fireEvent.click(within(header).getByRole('button'));
    expect(names()[0]).toBe('healthy-one');
    expect(names().at(-1)).toBe('moved-one');
  });

  it('a connector whose account changed reads "Account changed" and its row offers Confirm new account', async () => {
    api.getPipelineRunners.mockResolvedValue(list([current({ accountMismatchId: '222222222222', health: 'unreachable' })]));
    render(<RunnersPage />);
    expect(await screen.findByTestId('connector-status-r1')).toHaveTextContent('Account changed');
    await openRow('r1');
    expect(within(screen.getByTestId('runner-account-changed-r1')).getByRole('button', { name: 'Confirm new account 222222222222' })).toBeInTheDocument();
  });
});

describe('summary tiles', () => {
  it('Connectors, Needs attention, Update available and Upgrading: own and shared alike; upgrading only own; revoked never', async () => {
    api.getPipelineRunners.mockResolvedValue(list(
      [
        runner(),
        current({ id: 'r2', label: 'down', health: 'unreachable' }),
        runner({ id: 'r3', label: 'upgrading', upgrade: upgrade({ status: 'running', stage: 'verifying' }) }),
        runner({ id: 'r4', label: 'gone', status: 'revoked', health: 'unreachable' }),
      ],
      [shared({ updateAvailable: true, version: '6.5.24', reporting: { failedEvents: 1, lastEventAt: null } as never })],
    ));
    api.getPipelineRunnerUpgrade.mockResolvedValue(ok(upgrade({ status: 'running', stage: 'verifying' })));
    render(<RunnersPage />);
    await screen.findByTestId('runner-name-r1');
    expect(tile('Connectors')).toHaveTextContent('4');
    expect(tile('Needs attention')).toHaveTextContent('2');
    expect(tile('Update available')).toHaveTextContent('3');
    expect(tile('Upgrading')).toHaveTextContent('1');
  });
});

describe('filters', () => {
  beforeEach(() => {
    api.getPipelineRunners.mockResolvedValue(list(
      [current({ label: 'fine' }), current({ id: 'r2', label: 'down', health: 'unreachable' }), runner({ id: 'r3', label: 'behind' }), current({ id: 'r4', label: 'gone', status: 'revoked' })],
      [shared()],
    ));
  });
  const filterButton = (name: string) => within(screen.getByRole('group', { name: 'Show connectors' })).getByRole('button', { name });

  it('All by default (revoked hidden); Needs attention, Update available, Shared with this team', async () => {
    render(<RunnersPage />);
    await screen.findByTestId('runner-name-r1');
    expect(filterButton('All')).toHaveAttribute('aria-pressed', 'true');
    expect(names().sort()).toEqual(['Parent prod', 'behind', 'down', 'fine']);
    fireEvent.click(filterButton('Needs attention'));
    expect(names()).toEqual(['down']);
    fireEvent.click(filterButton('Update available'));
    expect(names()).toEqual(['behind']);
    fireEvent.click(filterButton('Shared with this team'));
    expect(names()).toEqual(['Parent prod']);
  });

  it('Show revoked lists revoked connectors, greyed', async () => {
    render(<RunnersPage />);
    await screen.findByTestId('runner-name-r1');
    expect(screen.queryByTestId('runner-name-r4')).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show revoked' }));
    expect(screen.getByTestId('connector-status-r4')).toHaveTextContent('Revoked');
    expect(row('r4')).toHaveClass('opacity-60');
    expect(row('r1')).not.toHaveClass('opacity-60');
  });

  it('no Shared filter or Show revoked when there is nothing for them to show', async () => {
    api.getPipelineRunners.mockResolvedValue(list([runner()]));
    render(<RunnersPage />);
    await screen.findByTestId('runner-name-r1');
    expect(within(screen.getByRole('group', { name: 'Show connectors' })).queryByRole('button', { name: 'Shared with this team' })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: 'Show revoked' })).toBeNull();
  });
});

describe('?connector= deep link', () => {
  it("opens that connector's row and scrolls to it", async () => {
    api.getPipelineRunners.mockResolvedValue(list([current(), current({ id: 'r2', label: 'staging' })]));
    mockQuery = { connector: 'r2' };
    render(<RunnersPage />);
    expect(await screen.findByTestId('runner-r2')).toBeInTheDocument();
    expect(screen.queryByTestId('runner-r1')).toBeNull();
    expect(screen.getByTestId('runner-name-r2').closest('button')).toHaveAttribute('aria-expanded', 'true');
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());
    expect(scrollIntoView.mock.contexts[0]).toBe(document.getElementById('connector-r2'));
  });

  it('finds a connector by name too (run errors know only the name), and shows a revoked one', async () => {
    api.getPipelineRunners.mockResolvedValue(list([current(), current({ id: 'r9', label: 'Old Prod', status: 'revoked' })]));
    mockQuery = { connector: 'old prod' };
    render(<RunnersPage />);
    expect(await screen.findByTestId('runner-r9')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Show revoked' })).toBeChecked();
  });

  it('says so when the link names a connector this org does not have', async () => {
    mockQuery = { connector: 'nope' };
    render(<RunnersPage />);
    expect(await screen.findByTestId('connector-not-found')).toBeInTheDocument();
  });
});

describe("a team and its parent's connectors", () => {
  it("a team makes a parent's connector its default, then clears it: the only actions it has", async () => {
    api.getPipelineRunners.mockResolvedValue(list([], [shared({ shareDeploysWithTeams: true })]));
    api.setDefaultPipelineRunner.mockResolvedValue(ok({ defaultRunnerId: 'p1', defaultExplicit: true }));
    api.clearDefaultPipelineRunner.mockResolvedValue(ok({ defaultRunnerId: null, defaultExplicit: false }));
    render(<RunnersPage />);
    await screen.findByTestId('runner-name-p1');
    expect(within(row('p1')).getByText('Managed by Parent')).toBeInTheDocument();
    await openRow('p1');
    const details = screen.getByTestId('runner-inherited-p1');
    expect(within(details).getByTestId('runner-inherited-key-p1')).toHaveTextContent("Uses Parent's signing key");
    const actions = within(details).getAllByRole('button').filter((b) => !/^Copy/.test(b.getAttribute('aria-label') ?? ''));
    expect(actions.map((b) => b.textContent)).toEqual(['Make default']);
    expect(within(details).queryByRole('switch')).toBeNull();

    api.getPipelineRunners.mockResolvedValue(list([], [shared({ shareDeploysWithTeams: true, isDefault: true })], { defaultRunnerId: 'p1', defaultExplicit: true }));
    fireEvent.click(within(details).getByRole('button', { name: 'Make default' }));
    expect(screen.getByRole('heading', { name: 'Make Parent prod the default connector?' })).toBeInTheDocument();
    await confirm();
    expect(api.setDefaultPipelineRunner).toHaveBeenCalledWith('p1', 'tok');
    expect(pageToast.success).toHaveBeenCalledWith('Parent prod is now the default connector');
    const clear = await within(screen.getByTestId('runner-inherited-p1')).findByRole('button', { name: 'Clear default' });
    expect(within(screen.getByTestId('runner-inherited-p1')).queryByRole('button', { name: 'Make default' })).toBeNull();

    api.getPipelineRunners.mockResolvedValue(list([], [shared({ shareDeploysWithTeams: true })]));
    fireEvent.click(clear);
    await confirm();
    expect(api.clearDefaultPipelineRunner).toHaveBeenCalledWith('tok');
    expect(await within(screen.getByTestId('runner-inherited-p1')).findByRole('button', { name: 'Make default' })).toBeInTheDocument();
  });

  it("a parent's connector not shared for deploys offers no Make default", async () => {
    api.getPipelineRunners.mockResolvedValue(list([], [shared()]));
    render(<RunnersPage />);
    await openRow('p1');
    expect(within(screen.getByTestId('runner-inherited-p1')).queryByRole('button', { name: 'Make default' })).toBeNull();
  });
});

describe('upgrades', () => {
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
    expect(progress.closest('tr')!.previousElementSibling).toBe(row('r1'));
    expect(within(row('r1')).getByText(/Upgrading/)).toBeInTheDocument();

    await act(async () => { jest.advanceTimersByTime(5_000); });
    jest.useRealTimers();
    await waitFor(() => expect(pageToast.success).toHaveBeenCalledWith('prod was upgraded to 6.5.25'));
    await waitFor(() => expect(within(row('r1')).getByTestId('runner-version')).toHaveTextContent('Up to date'));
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

  it("while its upgrade is in flight, the connector's Rename, Revoke, Test and toggles are locked, with the reason", async () => {
    api.getPipelineRunners.mockResolvedValue(list([runner({ upgrade: upgrade({ status: 'running', stage: 'verifying' }) }), current({ id: 'r2', label: 'staging' })]));
    api.getPipelineRunnerUpgrade.mockResolvedValue(ok(upgrade({ status: 'running', stage: 'verifying' })));
    render(<RunnersPage />);
    await openRow('r1');
    const details = await screen.findByTestId('runner-r1');
    const reason = 'prod is upgrading: changes to it wait until the upgrade finishes.';
    expect(within(details).getByTestId('runner-upgrade-lock-r1')).toHaveTextContent(reason);
    for (const name of ['Test', 'Rename', 'Revoke']) {
      const b = within(details).getByRole('button', { name });
      expect(b).toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(b);
    }
    expect(screen.queryByTestId('stepup-modal')).toBeNull();
    expect(within(details).queryByRole('textbox')).toBeNull();
    for (const s of within(details).getAllByRole('switch')) expect(s).toBeDisabled();
    // Another connector is not locked by it.
    await openRow('r2');
    const other = screen.getByTestId('runner-r2');
    expect(within(other).getByRole('button', { name: 'Rename' })).not.toHaveAttribute('aria-disabled', 'true');
    for (const s of within(other).getAllByRole('switch')) expect(s).toBeEnabled();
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
    expect(within(row('r1')).getByText('Upgrade failed')).toBeInTheDocument();
  });

  it("a parent's shared connector has no upgrade: its owner upgrades it", async () => {
    api.getPipelineRunners.mockResolvedValue(list([], [shared({ version: '6.5.24', updateAvailable: true })]));
    render(<RunnersPage />);
    await screen.findByTestId('runner-name-p1');
    expect(within(row('p1')).getByText('Upgraded by its owner')).toBeInTheDocument();
    expect(within(row('p1')).getAllByRole('button').map((b) => b.textContent)).toEqual(['Parent prod']);
  });

  it("a refused upgrade reads the code's copy", async () => {
    api.upgradePipelineRunner.mockRejectedValue(new ApiError('busy', 409, 'RUNNER_BUSY'));
    render(<RunnersPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Upgrade prod to 6.5.25' }));
    await confirm();
    expect(await screen.findByText(/This account connector is busy/)).toBeInTheDocument();
  });

  it('a read-only session cannot start an upgrade', async () => {
    mockAuthGuard({ user: { id: 'u1', organizationId: 'org-1' }, can: () => true, isReadOnly: true });
    render(<RunnersPage />);
    const button = await screen.findByRole('button', { name: 'Upgrade prod to 6.5.25' });
    expect(button.hasAttribute('disabled') || button.getAttribute('aria-disabled') === 'true').toBe(true);
  });
});

describe('Upgrade all', () => {
  const four = () => list([
    runner(),
    runner({ id: 'r2', label: 'staging' }),
    runner({ id: 'r3', label: 'too-new', upgradeAvailableAt: '2099-01-01T00:00:00Z' }),
    runner({ id: 'r4', label: 'qa' }),
  ]);
  const running = () => ok(upgrade({ status: 'running', stage: 'verifying' }));

  it('is offered only when at least two connectors can be upgraded with one click', async () => {
    api.getPipelineRunners.mockResolvedValue(list([runner(), runner({ id: 'r2', label: 'staging', capabilities: [] })]));
    render(<RunnersPage />);
    await screen.findByTestId('runner-name-r1');
    expect(screen.queryByRole('button', { name: /^Upgrade all/ })).toBeNull();
  });

  it('all succeed: ONE step-up lists them, one request carries them all, and each upgrade is followed', async () => {
    api.getPipelineRunners.mockResolvedValue(four());
    api.upgradePipelineRunners.mockResolvedValue(ok({ results: [
      { runnerId: 'r1', ok: true, upgrade: { ...upgrade({ requestId: 'u1' }), reused: false } },
      { runnerId: 'r2', ok: true, upgrade: { ...upgrade({ requestId: 'u2' }), reused: false } },
      { runnerId: 'r4', ok: true, upgrade: { ...upgrade({ requestId: 'u4' }), reused: false } },
    ] }));
    api.getPipelineRunnerUpgrade.mockImplementation(async () => running());
    render(<RunnersPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Upgrade all (3)' }));
    const dialog = screen.getByTestId('stepup-modal');
    expect(within(within(dialog).getByTestId('upgrade-all-list')).getAllByRole('listitem').map((li) => li.textContent).sort()).toEqual([
      'prod: 6.5.24 → 6.5.25', 'qa: 6.5.24 → 6.5.25', 'staging: 6.5.24 → 6.5.25',
    ]);
    await confirm();
    expect(api.upgradePipelineRunners).toHaveBeenCalledTimes(1);
    const [ids, token] = api.upgradePipelineRunners.mock.calls[0]!;
    expect((ids as string[]).slice().sort()).toEqual(['r1', 'r2', 'r4']);
    expect(token).toBe('tok');
    expect(api.upgradePipelineRunner).not.toHaveBeenCalled();
    expect(pageToast.success).toHaveBeenCalledWith('Upgrading 3 connectors');
    for (const id of ['r1', 'r2', 'r4']) expect(await screen.findByTestId(`runner-upgrade-progress-${id}`)).toBeInTheDocument();
    expect(screen.queryByTestId('runner-upgrade-progress-r3')).toBeNull();
    await waitFor(() => expect(api.getPipelineRunnerUpgrade).toHaveBeenCalledWith('r4'));
    expect(screen.queryByTestId('upgrade-all-failures')).toBeNull();
  });

  it('one fails: the others are followed, and the refused one is listed with its reason', async () => {
    api.getPipelineRunners.mockResolvedValue(four());
    api.upgradePipelineRunners.mockResolvedValue(ok({ results: [
      { runnerId: 'r1', ok: true, upgrade: { ...upgrade({ requestId: 'u1' }), reused: false } },
      { runnerId: 'r2', ok: true, upgrade: { ...upgrade({ requestId: 'u2' }), reused: false } },
      { runnerId: 'r4', ok: false, code: 'RUNNER_UPGRADE_RATE_LIMITED', message: 'At most 3 upgrades per hour.' },
    ] }));
    api.getPipelineRunnerUpgrade.mockImplementation(async () => running());
    render(<RunnersPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Upgrade all (3)' }));
    await confirm();
    const failures = await screen.findByTestId('upgrade-all-failures');
    expect(failures).toHaveTextContent('A connector could not start upgrading');
    const items = within(failures).getAllByRole('listitem');
    expect(items).toHaveLength(1);
    expect(items[0]!.textContent).toMatch(/^qa: /);
    expect(pageToast.success).toHaveBeenCalledWith('Upgrading 2 connectors');
    expect(pageToast.error).toHaveBeenCalledWith('1 connector could not start upgrading');
    expect(await screen.findByTestId('runner-upgrade-progress-r1')).toBeInTheDocument();
    expect(screen.getByTestId('runner-upgrade-progress-r2')).toBeInTheDocument();
    expect(screen.queryByTestId('runner-upgrade-progress-r4')).toBeNull();
    expect(screen.getByRole('button', { name: 'Upgrade qa to 6.5.25' })).toBeInTheDocument();
  });
});

describe('Connector settings', () => {
  const signingKey = {
    mode: 'own', isRootOrg: true, rotation: 'none', next: null, retiring: null, inheritedFrom: null,
    active: { kid: 'kid-active-0123456789abcdef', state: 'active', createdAt: '2026-01-01T00:00:00Z', createdBy: 'u1', activatesAt: '2026-01-01T00:00:00Z', retireAfter: null, ageDays: 40 },
    inheritingTeams: 0, inheritingTeamNames: [], inheritingRunners: 1, transition: null, unreadable: false, maxAgeDays: 365,
  } as unknown as RunnerSigningKeyDto;

  it("opens the org's signing key on the page; its writes go through the page's step-up dialog", async () => {
    api.getPipelineRunners.mockResolvedValue(list([runner()], [], { signingKey }));
    api.rotateRunnerSigningKey.mockResolvedValue(ok(signingKey));
    render(<RunnersPage />);
    const button = await screen.findByRole('button', { name: 'Connector settings' });
    expect(screen.queryByTestId('runner-signing-key')).toBeNull();
    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    const card = screen.getByTestId('runner-signing-key');
    fireEvent.click(within(card).getByRole('button', { name: /Rotate key/ }));
    await confirm();
    expect(api.rotateRunnerSigningKey).toHaveBeenCalledWith('tok');
  });
});

describe('unavailable', () => {
  it('runners unavailable on the deployment: says so instead of a table', async () => {
    api.getPipelineRunners.mockRejectedValue(new ApiError('off', 409, 'RUNNERS_UNAVAILABLE', { reason: 'paused' }));
    render(<RunnersPage />);
    expect(await screen.findByTestId('runners-unavailable')).toBeInTheDocument();
  });
});
