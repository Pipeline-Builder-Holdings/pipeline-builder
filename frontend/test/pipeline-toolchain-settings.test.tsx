// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Settings → Organization → "Pipeline toolchain"
 * (docs/organization-benefits.md, "Pipeline toolchain default").
 *
 * The properties that matter:
 *   - read-only without `toolchain:manage` — shown, not hidden;
 *   - every write goes through the step-up confirmation, which states the
 *     blast radius, and only then calls the API with the token;
 *   - "Follow platform default" DELETES the org default; "Revert to previous"
 *     restores the previous history entry;
 *   - eligibility refusals surface in words; canary has "no effect" while an
 *     org default is set; a team names the root org it inherits from.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { mockOrgHierarchy } from './helpers/pageMocks';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { PipelineToolchainSettings, blastRadiusText } from '../src/components/settings/PipelineToolchainSettings';
import { ApiError } from '../src/lib/api/errors';
import { SYSTEM_ORG_ID } from '../src/lib/constants';
import type { ToolchainOrgDefaultView, ToolchainRelease } from '../src/types/toolchain';

const toast = { success: jest.fn<AnyFn>(), error: jest.fn<AnyFn>(), warning: jest.fn<AnyFn>(), info: jest.fn<AnyFn>() };
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule(() => toast));

// StepUpModal stand-in: shows the action and the details, and confirming yields a token.
jest.mock('@/components/admin/StepUpModal', () => ({
  __esModule: true,
  StepUpModal: ({ action, details, onConfirmed }: { action: string; details?: unknown; onConfirmed: (t: string) => void }) => (
    <div role="dialog" aria-label="step-up">
      <p>{action}</p>
      <div>{details as never}</div>
      <button type="button" onClick={() => onConfirmed('step-up-token')}>Confirm identity</button>
    </div>
  ),
}));

jest.mock('@/hooks/useOrgHierarchy', () => require('./helpers/pageMocks').orgHierarchyModule());
// Reassigned per case: the "Manage releases" link follows the nav's own gate (system org + toolchain:operate).
let authUser: { organizationId: string; permissions?: string[]; isSuperAdmin?: boolean } = { organizationId: 'org-1' };
jest.mock('@/hooks/useAuth', () => require('./helpers/pageMocks').authModule(() => ({ user: authUser })));
const getToolchainOrgDefault = jest.fn<AnyFn>();
const getToolchainEligible = jest.fn<AnyFn>();
const getToolchainOrgDefaultHistory = jest.fn<AnyFn>();
const setToolchainOrgDefault = jest.fn<AnyFn>();
const clearToolchainOrgDefault = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getToolchainOrgDefault: (...a: unknown[]) => getToolchainOrgDefault(...a),
    getToolchainEligible: (...a: unknown[]) => getToolchainEligible(...a),
    getToolchainOrgDefaultHistory: (...a: unknown[]) => getToolchainOrgDefaultHistory(...a),
    setToolchainOrgDefault: (...a: unknown[]) => setToolchainOrgDefault(...a),
    clearToolchainOrgDefault: (...a: unknown[]) => clearToolchainOrgDefault(...a),
  },
}));

const ok = (data: unknown) => Promise.resolve({ success: true, statusCode: 200, data });

const versions = { pipelineManager: '3.4.1', awsCdk: '2.200.0', cdkAssets: '3.1.0', node: '22.12.0' };
const release = (releaseVersion: string, over: Partial<ToolchainRelease> = {}): ToolchainRelease => ({
  releaseVersion,
  status: 'available',
  relation: 'older',
  toolchain: versions,
  releaseNotes: null,
  scan: { scannedAt: '2026-11-01T00:00:00Z', criticalFixable: 0, highFixable: 0, kev: 0 },
  ...over,
});

const view = (over: Partial<ToolchainOrgDefaultView> = {}): ToolchainOrgDefaultView => ({
  effective: { releaseVersion: '1.4.2', resolvedVia: 'default' },
  orgDefault: null,
  inheritedFrom: null,
  canary: { member: false, releaseVersion: null, effective: false },
  platformDefault: '1.4.2',
  counts: { pipelines: 10, pinned: 2, behind: 1 },
  pinnedReleases: [{ releaseVersion: '1.4.1', pipelines: 2 }],
  ...over,
});

const RELEASES = [
  release('1.5.0', { status: 'canary', relation: 'newer', releaseNotes: 'CDK 2.210' }),
  release('1.4.2', { status: 'default', relation: 'current' }),
  release('1.4.1'),
  release('1.3.0', { status: 'yanked' }),
];

beforeEach(() => {
  jest.clearAllMocks();
  authUser = { organizationId: 'org-1' };
  mockOrgHierarchy();
  getToolchainOrgDefault.mockImplementation(() => ok(view()));
  getToolchainEligible.mockImplementation(() => ok({ platformDefault: '1.4.2', releases: RELEASES, retiredInUse: [] }));
  getToolchainOrgDefaultHistory.mockImplementation(() => ok({ history: [] }));
  setToolchainOrgDefault.mockImplementation(() => ok({ orgDefault: { releaseVersion: '1.4.1', setBy: 'u1', setAt: '2026-11-13T00:00:00Z', reason: null } }));
  clearToolchainOrgDefault.mockImplementation(() => ok({ orgDefault: null }));
});

const renderPanel = (canEdit = true, readOnly = false) =>
  render(<PipelineToolchainSettings canEdit={canEdit} readOnly={readOnly} />);

describe('PipelineToolchainSettings', () => {
  it('shows the effective release and why, plus the counts', async () => {
    renderPanel();
    const status = await screen.findByTestId('toolchain-status');
    expect(status).toHaveTextContent(/effective release: 1\.4\.2/i);
    expect(status).toHaveTextContent(/the platform default/i);
    expect(screen.getByTestId('toolchain-counts')).toHaveTextContent('10 pipelines · 2 pinned · 1 behind default');
  });

  it('is READ-ONLY without toolchain:manage: shown, every control locked, no save', async () => {
    renderPanel(false);
    const follow = await screen.findByRole('radio', { name: /follow platform default \(currently 1\.4\.2\)/i });
    expect(follow).toBeChecked();
    expect(follow).toBeDisabled();
    expect(screen.getByRole('radio', { name: 'Release 1.4.1' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: /save toolchain default/i })).not.toBeInTheDocument();
    expect(screen.getByText(/needs the manage pipeline toolchain permission/i)).toBeInTheDocument();
  });

  it('is editable with toolchain:manage; Save waits for a change', async () => {
    renderPanel(true);
    const r = await screen.findByRole('radio', { name: 'Release 1.4.1' });
    expect(r).toBeEnabled();
    const save = screen.getByRole('button', { name: /save toolchain default/i });
    expect(save).toBeDisabled();
    fireEvent.click(r);
    expect(save).toBeEnabled();
  });

  it('lists eligible releases with notes, toolchain versions, scan and newer/older labels', async () => {
    getToolchainEligible.mockImplementation(() => ok({ platformDefault: '1.4.2', retiredInUse: [], releases: [
      release('1.5.0', { status: 'canary', relation: 'newer', releaseNotes: 'CDK 2.210' }),
      release('1.4.2', { status: 'default', relation: 'current', scan: { scannedAt: '2026-11-01T00:00:00Z', criticalFixable: 0, highFixable: 3, kev: 0 } }),
      release('1.4.1'),
    ] }));
    getToolchainOrgDefault.mockImplementation(() => ok(view({ pinnedReleases: [] })));
    renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: /show 1 older release$/i }));
    const label = (await screen.findByRole('radio', { name: 'Release 1.5.0' })).closest('label')!;
    expect(label).toHaveTextContent('Canary');
    expect(label).toHaveTextContent('newer');
    expect(label).toHaveTextContent('CDK 2.210');
    expect(label).toHaveTextContent(/aws-cdk 2\.200\.0/);
    expect(label).toHaveTextContent(/no fixable critical or high findings/i);
    expect(screen.getByRole('radio', { name: 'Release 1.4.1' }).closest('label')).toHaveTextContent('older');
  });

  it('a yanked release nobody uses is not listed at all, not even behind "older"', async () => {
    renderPanel();
    await screen.findByRole('radio', { name: 'Release 1.4.1' });
    expect(screen.getByRole('radio', { name: 'Release 1.5.0' })).toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: 'Release 1.3.0' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /older release/i })).not.toBeInTheDocument();
  });

  it('a canary member with its own default still sees its canary release up front', async () => {
    getToolchainOrgDefault.mockImplementation(() => ok(view({
      effective: { releaseVersion: '1.4.1', resolvedVia: 'org-default' },
      orgDefault: { releaseVersion: '1.4.1', setBy: 'u1', setAt: '2026-11-01T00:00:00Z', reason: null },
      canary: { member: true, releaseVersion: '1.5.0', effective: false },
      pinnedReleases: [],
    })));
    getToolchainEligible.mockImplementation(() => ok({ platformDefault: '1.4.2', retiredInUse: [], releases: [...RELEASES, release('1.4.0'), release('1.3.5')] }));
    renderPanel();
    expect(await screen.findByRole('radio', { name: 'Release 1.5.0' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Release 1.4.1' })).toBeChecked();
    expect(screen.getByRole('button', { name: 'Show 2 older releases' })).toBeInTheDocument();
  });

  it('save opens the step-up with the blast radius, THEN PUTs releaseVersion + reason with the token', async () => {
    renderPanel();
    fireEvent.click(await screen.findByRole('radio', { name: 'Release 1.4.1' }));
    fireEvent.change(screen.getByPlaceholderText(/hold at/i), { target: { value: 'hold for CDK upgrade' } });
    fireEvent.click(screen.getByRole('button', { name: /save toolchain default/i }));

    const dialog = screen.getByRole('dialog', { name: 'step-up' });
    expect(setToolchainOrgDefault).not.toHaveBeenCalled();
    expect(dialog).toHaveTextContent(/set the organization toolchain default to 1\.4\.1/i);
    expect(dialog).toHaveTextContent("8 of your 10 pipelines will move on their next run; 2 pinned pipelines won't.");

    fireEvent.click(within(dialog).getByRole('button', { name: /confirm identity/i }));
    await waitFor(() => expect(setToolchainOrgDefault).toHaveBeenCalledWith(
      { releaseVersion: '1.4.1', reason: 'hold for CDK upgrade' }, 'step-up-token',
    ));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Organization default set to 1.4.1'));
    await waitFor(() => expect(getToolchainOrgDefault).toHaveBeenCalledTimes(2)); // refreshed after the write
  });

  it('passes the write\'s warnings on', async () => {
    setToolchainOrgDefault.mockImplementation(() => ok({ orgDefault: {}, warnings: ['Release 1.4.1 has 1 fixable critical finding'] }));
    renderPanel();
    fireEvent.click(await screen.findByRole('radio', { name: 'Release 1.4.1' }));
    fireEvent.click(screen.getByRole('button', { name: /save toolchain default/i }));
    fireEvent.click(screen.getByRole('button', { name: /confirm identity/i }));
    await waitFor(() => expect(toast.warning).toHaveBeenCalledWith('Release 1.4.1 has 1 fixable critical finding'));
  });

  it('surfaces an ineligibility refusal in words', async () => {
    setToolchainOrgDefault.mockImplementation(() => Promise.reject(
      new ApiError('Release 1.4.1 is not eligible', 400, 'TOOLCHAIN_RELEASE_NOT_ELIGIBLE'),
    ));
    renderPanel();
    fireEvent.click(await screen.findByRole('radio', { name: 'Release 1.4.1' }));
    fireEvent.click(screen.getByRole('button', { name: /save toolchain default/i }));
    fireEvent.click(screen.getByRole('button', { name: /confirm identity/i }));
    expect(await screen.findByText(/that release can.t be chosen/i)).toBeInTheDocument();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('"Follow platform default" DELETEs the org default (after step-up)', async () => {
    getToolchainOrgDefault.mockImplementation(() => ok(view({
      effective: { releaseVersion: '1.4.1', resolvedVia: 'org-default' },
      orgDefault: { releaseVersion: '1.4.1', setBy: 'u1', setAt: '2026-11-01T00:00:00Z', reason: null },
    })));
    renderPanel();
    expect(await screen.findByRole('radio', { name: 'Release 1.4.1' })).toBeChecked();
    fireEvent.click(screen.getByRole('radio', { name: /follow platform default/i }));
    fireEvent.click(screen.getByRole('button', { name: /save toolchain default/i }));
    const dialog = screen.getByRole('dialog', { name: 'step-up' });
    expect(dialog).toHaveTextContent(/follow the platform toolchain default/i);
    fireEvent.click(within(dialog).getByRole('button', { name: /confirm identity/i }));
    await waitFor(() => expect(clearToolchainOrgDefault).toHaveBeenCalledWith('step-up-token'));
    expect(setToolchainOrgDefault).not.toHaveBeenCalled();
  });

  it('"Revert to previous" restores the previous history entry', async () => {
    getToolchainOrgDefault.mockImplementation(() => ok(view({
      effective: { releaseVersion: '1.4.2', resolvedVia: 'org-default' },
      orgDefault: { releaseVersion: '1.4.2', setBy: 'u1', setAt: '2026-11-10T00:00:00Z', reason: null },
    })));
    getToolchainOrgDefaultHistory.mockImplementation(() => ok({ history: [
      { releaseVersion: '1.4.2', setBy: 'alice', setAt: '2026-11-10T00:00:00Z', reason: 'try new' },
      { releaseVersion: '1.4.1', setBy: 'bob', setAt: '2026-11-01T00:00:00Z', reason: null },
    ] }));
    renderPanel();
    expect(await screen.findByTestId('toolchain-history')).toHaveTextContent('alice');
    fireEvent.click(screen.getByRole('button', { name: /revert to previous/i }));
    const dialog = screen.getByRole('dialog', { name: 'step-up' });
    expect(dialog).toHaveTextContent(/revert the organization toolchain default to 1\.4\.1/i);
    fireEvent.click(within(dialog).getByRole('button', { name: /confirm identity/i }));
    await waitFor(() => expect(setToolchainOrgDefault).toHaveBeenCalledWith(
      { releaseVersion: '1.4.1', reason: 'Revert to previous' }, 'step-up-token',
    ));
  });

  it('reverting to a "followed the platform default" entry DELETEs', async () => {
    getToolchainOrgDefault.mockImplementation(() => ok(view({
      effective: { releaseVersion: '1.4.1', resolvedVia: 'org-default' },
      orgDefault: { releaseVersion: '1.4.1', setBy: 'u1', setAt: '2026-11-10T00:00:00Z', reason: null },
    })));
    getToolchainOrgDefaultHistory.mockImplementation(() => ok({ history: [
      { releaseVersion: '1.4.1', setBy: 'alice', setAt: '2026-11-10T00:00:00Z', reason: null },
      { releaseVersion: null, setBy: 'bob', setAt: '2026-11-01T00:00:00Z', reason: null },
    ] }));
    renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: /revert to previous/i }));
    fireEvent.click(screen.getByRole('button', { name: /confirm identity/i }));
    await waitFor(() => expect(clearToolchainOrgDefault).toHaveBeenCalledWith('step-up-token'));
  });

  it('no Revert without a previous entry, and none for a read-only viewer', async () => {
    getToolchainOrgDefaultHistory.mockImplementation(() => ok({ history: [
      { releaseVersion: '1.4.1', setBy: 'alice', setAt: '2026-11-10T00:00:00Z', reason: null },
    ] }));
    renderPanel(false);
    await screen.findByTestId('toolchain-history');
    expect(screen.queryByRole('button', { name: /revert to previous/i })).not.toBeInTheDocument();
  });

  it('a team names the root org it inherits from', async () => {
    mockOrgHierarchy({ parentOrgId: 'root-1', parentOrgName: 'Acme Corp' });
    getToolchainOrgDefault.mockImplementation(() => ok(view({
      effective: { releaseVersion: '1.4.1', resolvedVia: 'org-default' },
      inheritedFrom: 'root-1',
    })));
    renderPanel();
    expect(await screen.findByRole('radio', { name: /inherit from acme corp \(currently 1\.4\.1\)/i })).toBeChecked();
    expect(screen.getByTestId('toolchain-status')).toHaveTextContent(/inherited from acme corp/i);
  });

  it('a team WITH its own default still offers "Inherit from <root>", which DELETEs', async () => {
    mockOrgHierarchy({ parentOrgId: 'root-1', parentOrgName: 'Acme Corp' });
    getToolchainOrgDefault.mockImplementation(() => ok(view({
      effective: { releaseVersion: '1.4.1', resolvedVia: 'org-default' },
      orgDefault: { releaseVersion: '1.4.1', setBy: 'u1', setAt: '2026-11-01T00:00:00Z', reason: null },
    })));
    renderPanel();
    fireEvent.click(await screen.findByRole('radio', { name: /^inherit from acme corp$/i }));
    fireEvent.click(screen.getByRole('button', { name: /save toolchain default/i }));
    expect(screen.getByRole('dialog', { name: 'step-up' })).toHaveTextContent(/inherit the toolchain from acme corp/i);
    fireEvent.click(screen.getByRole('button', { name: /confirm identity/i }));
    await waitFor(() => expect(clearToolchainOrgDefault).toHaveBeenCalledWith('step-up-token'));
  });

  it('canary: says it applies when it does, and "no effect" while an org default is set', async () => {
    getToolchainOrgDefault.mockImplementation(() => ok(view({
      effective: { releaseVersion: '1.5.0', resolvedVia: 'canary' },
      canary: { member: true, releaseVersion: '1.5.0', effective: true },
    })));
    const { unmount } = renderPanel();
    expect(await screen.findByTestId('toolchain-canary')).toHaveTextContent(/in the canary for 1\.5\.0\./i);
    expect(screen.getByTestId('toolchain-canary')).not.toHaveTextContent(/no effect/i);
    unmount();

    getToolchainOrgDefault.mockImplementation(() => ok(view({
      effective: { releaseVersion: '1.4.1', resolvedVia: 'org-default' },
      orgDefault: { releaseVersion: '1.4.1', setBy: 'u1', setAt: '2026-11-01T00:00:00Z', reason: null },
      canary: { member: true, releaseVersion: '1.5.0', effective: false },
    })));
    renderPanel();
    expect(await screen.findByTestId('toolchain-canary')).toHaveTextContent(/no effect while your org default is set/i);
  });

  it('warns when the org default is yanked or far behind', async () => {
    getToolchainOrgDefault.mockImplementation(() => ok(view({
      effective: { releaseVersion: '1.3.0', resolvedVia: 'org-default' },
      orgDefault: { releaseVersion: '1.3.0', setBy: 'u1', setAt: '2026-11-01T00:00:00Z', reason: null },
      platformDefault: '1.4.2',
    })));
    getToolchainEligible.mockImplementation(() => ok({ platformDefault: '1.4.2', retiredInUse: [], releases: [
      ...RELEASES, release('1.3.5'), release('1.4.0', { scan: { scannedAt: 'x', criticalFixable: 2, highFixable: 0, kev: 0 } }),
    ] }));
    renderPanel();
    const list = await screen.findByTestId('toolchain-warnings');
    expect(list).toHaveTextContent(/4 releases behind the platform default/i);
    // The org's own yanked release stays checked (it still resolves) even though it can't be newly chosen.
    const radio = screen.getByRole('radio', { name: 'Release 1.3.0' });
    expect(radio).toBeChecked();
    // "Yanked" is said once, on the release's own card, not again in the callout.
    expect(within(radio.closest('label')!).getByTestId('toolchain-retired-default')).toHaveTextContent(/yanked/i);
    expect(list).not.toHaveTextContent(/yanked/i);
  });

  it('a pipeline pinned to a yanked release (served in retiredInUse) keeps it listed, labelled, not choosable', async () => {
    getToolchainOrgDefault.mockImplementation(() => ok(view({ pinnedReleases: [{ releaseVersion: '1.2.0', pipelines: 1 }] })));
    getToolchainEligible.mockImplementation(() => ok({ platformDefault: '1.4.2', releases: RELEASES, retiredInUse: [release('1.2.0', { status: 'yanked' })] }));
    renderPanel();
    const yanked = await screen.findByRole('radio', { name: 'Release 1.2.0' });
    expect(yanked).toBeDisabled();
    const label = yanked.closest('label')!;
    expect(label).toHaveTextContent('Yanked');
    expect(label).toHaveTextContent(/pinned by 1 pipeline(?!s)/i);
    // Only the org's default gets the "move off it" warning on its card.
    expect(within(label).queryByTestId('toolchain-retired-default')).not.toBeInTheDocument();
  });

  it('a deprecated org default (served in retiredInUse) is listed, checked, badged, and warned about on its card', async () => {
    getToolchainOrgDefault.mockImplementation(() => ok(view({
      effective: { releaseVersion: '1.2.0', resolvedVia: 'org-default' },
      orgDefault: { releaseVersion: '1.2.0', setBy: 'u1', setAt: '2026-11-01T00:00:00Z', reason: null },
      pinnedReleases: [],
    })));
    getToolchainEligible.mockImplementation(() => ok({ platformDefault: '1.4.2', releases: RELEASES, retiredInUse: [release('1.2.0', { status: 'deprecated' })] }));
    renderPanel();
    const radio = await screen.findByRole('radio', { name: 'Release 1.2.0' });
    expect(radio).toBeChecked();
    const label = radio.closest('label')!;
    expect(label).toHaveTextContent('Deprecated');
    expect(label).toHaveTextContent('Your default');
    expect(within(label).getByTestId('toolchain-retired-default')).toHaveTextContent(/deprecated.*choose another release/i);
    // Said once, on the card: the callout (here only "behind") does not repeat it, nor call it "no longer offered".
    expect(screen.getByTestId('toolchain-warnings')).not.toHaveTextContent(/deprecated|no longer offered/i);
  });

  it('a team inheriting a retired root default sees it listed, badged "Inherited default", and warned about', async () => {
    mockOrgHierarchy({ parentOrgId: 'root-1', parentOrgName: 'Acme Corp' });
    getToolchainOrgDefault.mockImplementation(() => ok(view({
      effective: { releaseVersion: '1.2.0', resolvedVia: 'org-default' },
      inheritedFrom: 'root-1',
      pinnedReleases: [],
    })));
    getToolchainEligible.mockImplementation(() => ok({ platformDefault: '1.4.2', releases: RELEASES, retiredInUse: [release('1.2.0', { status: 'yanked' })] }));
    renderPanel();
    const radio = await screen.findByRole('radio', { name: 'Release 1.2.0' });
    expect(radio).toBeDisabled();
    expect(radio).not.toBeChecked(); // the team itself follows ("Inherit from …")
    const label = radio.closest('label')!;
    expect(label).toHaveTextContent('Yanked');
    expect(label).toHaveTextContent('Inherited default');
    expect(within(label).getByTestId('toolchain-retired-default')).toHaveTextContent(/inherited default is yanked/i);
  });

  it('a deprecated platform default is still listed, badged, and scans still compare against it', async () => {
    getToolchainOrgDefault.mockImplementation(() => ok(view({ pinnedReleases: [{ releaseVersion: '1.4.1', pipelines: 1 }, { releaseVersion: '1.4.0', pipelines: 1 }] })));
    const scanOf = (highFixable: number) => ({ scannedAt: '2026-11-01T00:00:00Z', criticalFixable: 0, highFixable, kev: 0 });
    getToolchainEligible.mockImplementation(() => ok({
      platformDefault: '1.4.2',
      releases: [release('1.4.1', { scan: scanOf(5) }), release('1.4.0', { scan: scanOf(9) })],
      retiredInUse: [release('1.4.2', { status: 'deprecated', relation: 'current', scan: scanOf(5) })],
    }));
    renderPanel();
    const pd = await screen.findByRole('radio', { name: 'Release 1.4.2' });
    expect(pd).toBeDisabled();
    expect(pd.closest('label')).toHaveTextContent('Deprecated');
    expect(pd.closest('label')).toHaveTextContent('Scan: 5 fixable high');
    expect(screen.getByRole('radio', { name: 'Release 1.4.1' }).closest('label')).not.toHaveTextContent(/scan:/i);
    expect(screen.getByRole('radio', { name: 'Release 1.4.0' }).closest('label')).toHaveTextContent('More vulnerabilities than the default');
  });

  describe('only the releases that matter, up front', () => {
    const MANY = [
      release('1.6.0', { status: 'canary', relation: 'newer' }),
      release('1.5.0', { relation: 'newer' }),
      release('1.4.2', { status: 'default', relation: 'current' }),
      release('1.4.1'),
      release('1.4.0'),
      release('1.3.0'),
      release('1.2.0'),
      release('1.1.0'),
    ];
    beforeEach(() => {
      getToolchainEligible.mockImplementation(() => ok({ platformDefault: '1.4.2', releases: MANY, retiredInUse: [] }));
    });

    it('is collapsed by default: the platform default, the pinned release, the canary and newer; the older rest behind a closed toggle', async () => {
      renderPanel();
      await screen.findByRole('radio', { name: 'Release 1.4.2' });
      for (const v of ['1.6.0', '1.5.0', '1.4.1']) expect(screen.getByRole('radio', { name: `Release ${v}` })).toBeInTheDocument();
      for (const v of ['1.4.0', '1.3.0', '1.2.0', '1.1.0']) expect(screen.queryByRole('radio', { name: `Release ${v}` })).not.toBeInTheDocument();
      const toggle = screen.getByRole('button', { name: 'Show 4 older releases' });
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
      expect(toggle).not.toHaveAttribute('aria-controls');
    });

    it('shows the org\'s own default and the selected release up front too', async () => {
      getToolchainOrgDefault.mockImplementation(() => ok(view({
        effective: { releaseVersion: '1.4.0', resolvedVia: 'org-default' },
        orgDefault: { releaseVersion: '1.4.0', setBy: 'u1', setAt: '2026-11-01T00:00:00Z', reason: null },
      })));
      renderPanel();
      const own = await screen.findByRole('radio', { name: 'Release 1.4.0' });
      expect(own.closest('label')).toHaveTextContent('Your default');
      expect(screen.getByRole('radio', { name: 'Release 1.4.1' }).closest('label')).toHaveTextContent(/pinned by 2 pipelines/i);
      // Choosing an older release keeps it in view after collapsing again.
      fireEvent.click(screen.getByRole('button', { name: 'Show 3 older releases' }));
      fireEvent.click(screen.getByRole('radio', { name: 'Release 1.3.0' }));
      fireEvent.click(screen.getByRole('button', { name: /hide older releases/i }));
      expect(screen.getByRole('radio', { name: 'Release 1.3.0' })).toBeChecked();
      expect(screen.getByRole('button', { name: 'Show 2 older releases' })).toBeInTheDocument();
    });

    it('the toggle expands and collapses the older releases, wiring aria-controls only while they are rendered', async () => {
      renderPanel();
      const toggle = await screen.findByRole('button', { name: 'Show 4 older releases' });
      fireEvent.click(toggle);
      expect(toggle).toHaveAttribute('aria-expanded', 'true');
      expect(toggle).toHaveAccessibleName(/hide older releases/i);
      const panelId = toggle.getAttribute('aria-controls');
      expect(panelId).toBeTruthy();
      const panel = document.getElementById(panelId!)!;
      expect(within(panel).getAllByRole('radio').map((r) => r.getAttribute('aria-label'))).toEqual([
        'Release 1.4.0', 'Release 1.3.0', 'Release 1.2.0', 'Release 1.1.0',
      ]);
      fireEvent.click(toggle);
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
      expect(toggle).not.toHaveAttribute('aria-controls');
      expect(screen.queryByRole('radio', { name: 'Release 1.3.0' })).not.toBeInTheDocument();
    });

    it.each([
      ['without toolchain:manage', false, false],
      ['in a read-only session', true, true],
    ])('%s the toggle stays usable (outside the locked fieldset) while the radios stay locked', async (_name, canEdit, readOnly) => {
      renderPanel(canEdit, readOnly);
      const toggle = await screen.findByRole('button', { name: 'Show 4 older releases' });
      // A disabled <fieldset> disables every button inside it in a browser (jsdom does not), so it must sit outside.
      expect(toggle.closest('fieldset')).toBeNull();
      expect(toggle).toBeEnabled();
      fireEvent.click(toggle);
      expect(toggle).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getByRole('radio', { name: 'Release 1.1.0' })).toBeDisabled();
    });

    it('a long list shows 20 older releases, then "Show N more" (also outside the fieldset)', async () => {
      const older = Array.from({ length: 27 }, (_, i) => release(`1.0.${26 - i}`));
      getToolchainEligible.mockImplementation(() => ok({ platformDefault: '1.4.2', retiredInUse: [], releases: [release('1.4.2', { status: 'default', relation: 'current' }), ...older] }));
      getToolchainOrgDefault.mockImplementation(() => ok(view({ pinnedReleases: [] })));
      renderPanel(false);
      fireEvent.click(await screen.findByRole('button', { name: 'Show 27 older releases' }));
      const panel = screen.getByTestId('toolchain-older-releases');
      expect(within(panel).getAllByRole('radio')).toHaveLength(20);
      const more = screen.getByRole('button', { name: 'Show 7 more' });
      expect(more.closest('fieldset')).toBeNull();
      fireEvent.click(more);
      expect(within(panel).getAllByRole('radio')).toHaveLength(27);
      expect(screen.queryByRole('button', { name: /show \d+ more/i })).not.toBeInTheDocument();
    });

    it('choosing an older release while expanded leaves it where it is (nothing jumps under the pointer)', async () => {
      renderPanel();
      fireEvent.click(await screen.findByRole('button', { name: 'Show 4 older releases' }));
      fireEvent.click(screen.getByRole('radio', { name: 'Release 1.4.0' }));
      const panel = screen.getByTestId('toolchain-older-releases');
      expect(within(panel).getByRole('radio', { name: 'Release 1.4.0' })).toBeChecked();
    });

    it('no toggle when there is nothing older', async () => {
      getToolchainEligible.mockImplementation(() => ok({ platformDefault: '1.4.2', releases: [release('1.4.2', { status: 'default', relation: 'current' })], retiredInUse: [] }));
      renderPanel();
      await screen.findByRole('radio', { name: 'Release 1.4.2' });
      expect(screen.queryByRole('button', { name: /older release/i })).not.toBeInTheDocument();
    });
  });

  it('long release notes sit behind a "Release notes" disclosure; short ones are shown as they are', async () => {
    const long = `Highlights:\n${'- a change worth reading about\n'.repeat(12)}`;
    getToolchainEligible.mockImplementation(() => ok({ platformDefault: '1.4.2', retiredInUse: [], releases: [
      release('1.5.0', { status: 'canary', relation: 'newer', releaseNotes: long }),
      release('1.4.2', { status: 'default', relation: 'current', releaseNotes: 'CDK 2.210' }),
    ] }));
    renderPanel();
    const short = (await screen.findByRole('radio', { name: 'Release 1.4.2' })).closest('label')!;
    expect(short).toHaveTextContent('CDK 2.210');
    const card = screen.getByTestId('toolchain-release-1.5.0');
    const details = card.querySelector('details')!;
    expect(details).not.toHaveAttribute('open');
    expect(within(details).getByText('Release notes')).toBeInTheDocument();
    expect(details).toHaveTextContent('a change worth reading about');
    // Outside the radio's label, so opening it never selects the release.
    expect(details.closest('label')).toBeNull();
  });

  describe('the scan line', () => {
    const scan = (highFixable: number, criticalFixable = 0) => ({ scannedAt: '2026-11-01T00:00:00Z', criticalFixable, highFixable, kev: 0 });

    it('shows on the platform default and on releases whose scan differs; not on ones identical to the default', async () => {
      getToolchainOrgDefault.mockImplementation(() => ok(view({ pinnedReleases: [{ releaseVersion: '1.4.1', pipelines: 1 }, { releaseVersion: '1.4.0', pipelines: 1 }] })));
      getToolchainEligible.mockImplementation(() => ok({ platformDefault: '1.4.2', retiredInUse: [], releases: [
        release('1.4.2', { status: 'default', relation: 'current', scan: scan(54) }),
        release('1.4.1', { scan: scan(54) }),
        release('1.4.0', { scan: scan(12) }),
      ] }));
      renderPanel();
      const card = (v: string) => screen.getByRole('radio', { name: `Release ${v}` }).closest('label')!;
      await screen.findByRole('radio', { name: 'Release 1.4.2' });
      expect(card('1.4.2')).toHaveTextContent('Scan: 54 fixable high');
      expect(card('1.4.1')).not.toHaveTextContent(/scan:/i);
      expect(card('1.4.0')).toHaveTextContent('Scan: 12 fixable high');
      expect(card('1.4.0')).not.toHaveTextContent(/more vulnerabilities than the default/i);
    });

    it('marks a release with more fixable findings than the default', async () => {
      getToolchainEligible.mockImplementation(() => ok({ platformDefault: '1.4.2', retiredInUse: [], releases: [
        release('1.4.2', { status: 'default', relation: 'current', scan: scan(54) }),
        release('1.4.1', { scan: scan(54, 2) }),
      ] }));
      renderPanel();
      const label = (await screen.findByRole('radio', { name: 'Release 1.4.1' })).closest('label')!;
      expect(label).toHaveTextContent('Scan: 2 fixable critical, 54 fixable high');
      expect(within(label).getByText('More vulnerabilities than the default')).toBeInTheDocument();
      expect(screen.getByRole('radio', { name: 'Release 1.4.2' }).closest('label')).not.toHaveTextContent(/more vulnerabilities/i);
    });
  });

  describe('"Manage releases" link', () => {
    it('is shown to a system-org toolchain:operate holder, to the console\'s Releases and Cleanup tabs', async () => {
      authUser = { organizationId: SYSTEM_ORG_ID, permissions: ['toolchain:operate', 'pipelines:read'] };
      renderPanel();
      const link = await screen.findByRole('link', { name: /manage releases/i });
      expect(link).toHaveAttribute('href', '/dashboard/toolchain?tab=releases');
      expect(screen.getByRole('link', { name: /clean up old releases/i })).toHaveAttribute('href', '/dashboard/toolchain?tab=cleanup');
    });

    it.each([
      ['a tenant org, whatever it holds', { organizationId: 'org-1', permissions: ['toolchain:operate', 'toolchain:manage'] }],
      ['a tenant org\'s superadmin session', { organizationId: 'org-1', isSuperAdmin: true }],
      ['the system org without toolchain:operate', { organizationId: SYSTEM_ORG_ID, permissions: ['toolchain:manage', 'pipelines:read'] }],
    ])('is hidden for %s', async (_name, user) => {
      authUser = user;
      renderPanel();
      await screen.findByRole('radio', { name: 'Release 1.4.2' });
      expect(screen.queryByRole('link', { name: /manage releases/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('link', { name: /clean up old releases/i })).not.toBeInTheDocument();
    });
  });

  it('blastRadiusText: nothing moves when the target is already effective', () => {
    expect(blastRadiusText(view(), '1.4.2')).toBe('Your pipelines stay on 1.4.2; nothing moves.');
    expect(blastRadiusText(view({ counts: { pipelines: 1, pinned: 0, behind: 0 } }), '1.4.1'))
      .toBe('1 of your 1 pipeline will move on their next run.');
  });
});
