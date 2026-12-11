// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Scan-step exemptions in the dashboard (the break-glass for a failing
 * security step):
 *  - the pure helpers: a refusal in words per error code (none for an MFA
 *    refusal, which the shell explains), the request form's checks, the badge
 *    per status, which exemption a step shows;
 *  - the pipeline page's Plugin security tab: the "Exempt until …" / pending
 *    badge in the steps table; the panel's Active / Waiting / History lists;
 *    Request exemption (security steps only — picked by each plugin's
 *    category, unknown ones offered apart, free text with no steps), its
 *    refusals by code; Withdraw / Revoke; Approve / Reject through the step-up
 *    dialog with the token, the rejection reason, the refusals by code, the
 *    aal2 requirement and the stale-token replay; every write control gated;
 *  - the Overview's notice;
 *  - the Compliance approver queue (pending / active, approve / reject, gated)
 *    and its sub-tab, offered only with pipelines:read.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { AnyFn } from './helpers/mock-fn';
import { at } from './helpers/at';

const toast = { success: jest.fn<AnyFn>(), error: jest.fn<AnyFn>(), warning: jest.fn<AnyFn>(), info: jest.fn<AnyFn>() };
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule(() => toast));

// The step-up dialog: confirming hands the caller a token, as the real one does after a factor.
jest.mock('@/components/admin/StepUpModal', () => ({
  __esModule: true,
  StepUpModal: ({ title, action, details, onConfirmed, onClose }: { title?: string; action: string; details?: ReactNode; onConfirmed: (t: string) => Promise<void> | void; onClose: () => void }) => (
    <div role="dialog" aria-label={title ?? 'step-up'}>
      <p>{action}</p>
      <div>{details}</div>
      <button type="button" onClick={async () => { await onConfirmed('step-up-token'); onClose(); }}>Confirm identity</button>
      <button type="button" onClick={onClose}>Cancel step-up</button>
    </div>
  ),
}));

let aal: 1 | 2 | null = 2;
jest.mock('@/hooks/useSessionAssurance', () => ({ __esModule: true, useSessionAssurance: () => aal }));

const api = {
  listPipelineStepExemptions: jest.fn<AnyFn>(),
  listOrgStepExemptions: jest.fn<AnyFn>(),
  requestPipelineStepExemption: jest.fn<AnyFn>(),
  reviewPipelineStepExemption: jest.fn<AnyFn>(),
  revokePipelineStepExemption: jest.fn<AnyFn>(),
  lookupPlugin: jest.fn<AnyFn>(),
  getPipelineSecurity: jest.fn<AnyFn>(),
  getPipelineRemediationUpgrades: jest.fn<AnyFn>(),
  previewPluginUpgrades: jest.fn<AnyFn>(),
  getPipelineSecurityReports: jest.fn<AnyFn>(),
  listPipelineExposures: jest.fn<AnyFn>(),
};
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: new Proxy({}, { get: (_t, k: string) => (api as Record<string, unknown>)[k] ?? (() => Promise.reject(new Error(`unmocked ${k}`))) }),
}));

import { ApiError, MfaRequiredError, StepUpRequiredError } from '../src/lib/api/errors';
import {
  exemptionsByStep, splitPluginRef, stepExemptionBadge, stepExemptionErrorText, stepExemptionFormProblem,
} from '../src/lib/step-exemptions';
import { PipelineSecurityTab } from '../src/components/pipeline/security/PipelineSecurityTab';
import { StepExemptionsPanel } from '../src/components/pipeline/security/StepExemptionsPanel';
import { StepExemptionsNotice } from '../src/components/pipeline/detail/StepExemptionsNotice';
import StepExemptionQueue from '../src/components/compliance/StepExemptionQueue';
import ComplianceDashboard from '../src/components/compliance/ComplianceDashboard';
import type { StepExemptionView } from '../src/types/step-exemptions';

jest.mock('next/router', () => ({
  __esModule: true,
  useRouter: () => ({ query: { view: 'exemptions' }, pathname: '/dashboard/compliance', asPath: '/dashboard/compliance?view=exemptions', replace: jest.fn(), push: jest.fn(), isReady: true }),
}));

const ok = <T,>(data: T) => Promise.resolve({ success: true, data });
const refusal = (status: number, code: string, message = 'Refused.') => Promise.reject(new ApiError(message, status, code));

const ME = 'u-me';
const exemption = (over: Partial<StepExemptionView> = {}): StepExemptionView => ({
  id: 'se1', pipelineId: 'p1', stepKey: 'build/trivy', plugin: 'acme/trivy', pluginName: 'trivy', pluginVersion: '1.4.0',
  pluginDigest: 'sha256:abc', reason: 'vendor fix lands next sprint', status: 'pending', active: false,
  expiresAt: '2026-12-17T12:00:00.000Z', requestedBy: 'u-other', requestedAt: '2026-12-10T12:00:00.000Z',
  decidedBy: null, decidedAt: null, approval: null, rejectionReason: null, revokedBy: null, revokedAt: null,
  ...over,
});
const ACTIVE = exemption({ id: 'se-active', stepKey: 'build/grype', plugin: 'grype', pluginName: 'grype', status: 'approved', active: true, decidedBy: 'u-approver', decidedAt: '2026-12-10T13:00:00.000Z', approval: 'two_person' });
const PENDING = exemption({ id: 'se-pending' });
const OWN_PENDING = exemption({ id: 'se-own', stepKey: 'test/zap', plugin: 'zap', requestedBy: ME });
const REJECTED = exemption({ id: 'se-rejected', status: 'rejected', decidedBy: 'u-approver', decidedAt: '2026-12-09T00:00:00.000Z', rejectionReason: 'fix it first' });

const step = (stepKey: string, plugin: string | null, version = '1.0.0') => ({
  stepKey, plugin, declaredVersion: version, version, digest: null, withinPolicy: true, resolutionComputedAt: null, lastLookupAt: null,
  warnings: [], refusal: null, catalogState: 'live', scan: null, severity: 'ok', currentWarnings: [], exposures: [],
});
const STEPS = [step('synth', 'cdk-synth'), step('build/trivy', 'acme/trivy', '1.4.0'), step('build/grype', 'grype'), step('build/lint', 'eslint')];
const SECURITY = { pipeline: { id: 'p1', name: 'web' }, severity: 'ok', steps: STEPS, buildImage: null, exposures: [] };

const CATEGORIES: Record<string, string> = { trivy: 'security', grype: 'Security', eslint: 'quality' };

beforeEach(() => {
  aal = 2;
  for (const fn of Object.values(api)) fn.mockReset();
  for (const fn of Object.values(toast)) fn.mockReset();
  api.listPipelineStepExemptions.mockImplementation(() => ok({ exemptions: [ACTIVE, PENDING, OWN_PENDING, REJECTED] }));
  api.listOrgStepExemptions.mockImplementation(() => ok({ exemptions: [{ ...PENDING, pipelineName: 'web', project: 'web' }] }));
  api.lookupPlugin.mockImplementation((filter: { name: string }) => ok({ plugin: { id: filter.name, name: filter.name, version: '1.0.0', category: CATEGORIES[filter.name] }, warnings: [], severity: null }));
  api.getPipelineSecurity.mockImplementation(() => ok(SECURITY));
  api.getPipelineRemediationUpgrades.mockImplementation(() => Promise.resolve({ success: false, message: 'n/a' }));
  api.previewPluginUpgrades.mockImplementation(() => Promise.resolve({ success: false, message: 'n/a' }));
  api.getPipelineSecurityReports.mockImplementation(() => Promise.resolve({ success: false, message: 'n/a' }));
  api.requestPipelineStepExemption.mockImplementation(() => ok({ exemption: exemption({ id: 'se-new' }) }));
  api.reviewPipelineStepExemption.mockImplementation(() => ok({ exemption: { ...PENDING, status: 'approved', active: true } }));
  api.revokePipelineStepExemption.mockImplementation(() => ok({ exemption: { ...ACTIVE, status: 'revoked', active: false } }));
});

// -- helpers -------------------------------------------------------------------------

describe('step-exemption helpers', () => {
  it('words each refusal by its code', () => {
    const text = (status: number, code: string, message = 'Server words.') => stepExemptionErrorText(new ApiError(message, status, code), 'fallback');
    expect(text(400, 'STEP_EXEMPTION_NOT_ALLOWED', 'Step "x" is not a security scan step.')).toBe('Only a security scan step of this pipeline can be exempted. Step "x" is not a security scan step.');
    expect(text(409, 'STEP_EXEMPTION_EXISTS')).toMatch(/already has a pending or active exemption/);
    expect(text(403, 'STEP_EXEMPTION_HUMAN_REQUIRED')).toMatch(/not by an access key or service account/);
    expect(text(403, 'STEP_EXEMPTION_SELF_APPROVE', 'A second person must approve.')).toBe('You requested this exemption, so someone else with compliance approval rights must approve it. A second person must approve.');
    expect(text(409, 'STEP_EXEMPTION_NOT_PENDING')).toMatch(/no longer pending/);
    expect(text(409, 'STEP_EXEMPTION_STALE')).toMatch(/must withdraw it and request a new exemption/);
    expect(text(400, 'VALIDATION_ERROR', 'days must be at most 14')).toBe('The request was not accepted: days must be at most 14');
    expect(text(404, 'NOT_FOUND')).toMatch(/nothing to revoke/);
    expect(text(500, 'INTERNAL', 'Boom.')).toBe('Boom.');
    expect(stepExemptionErrorText(new Error('network down'), 'fallback')).toBe('network down');
    expect(stepExemptionErrorText('weird', 'fallback')).toBe('weird');
    // The shell's own dialog explains an MFA refusal.
    expect(stepExemptionErrorText(new MfaRequiredError('Two-factor required', 'MFA_REQUIRED'), 'fallback')).toBeNull();
  });

  it('checks the request form before it is sent', () => {
    const form = { stepKey: 'build/trivy', reason: 'a long enough reason', days: '7' };
    expect(stepExemptionFormProblem(form)).toBeNull();
    expect(stepExemptionFormProblem({ ...form, stepKey: ' ' })).toBe('Choose the step to exempt.');
    expect(stepExemptionFormProblem({ ...form, reason: 'too short' })).toBe('Give a reason of at least 10 characters.');
    expect(stepExemptionFormProblem({ ...form, reason: 'x'.repeat(2001) })).toBe('Keep the reason to 2000 characters.');
    for (const days of ['0', '15', '2.5', '', 'abc']) expect(stepExemptionFormProblem({ ...form, days })).toBe('Choose between 1 and 14 days.');
    expect(stepExemptionFormProblem({ ...form, days: '14' })).toBeNull();
    expect(stepExemptionFormProblem({ ...form, days: '1' })).toBeNull();
  });

  it('shows each status as a badge, active first', () => {
    expect(stepExemptionBadge(ACTIVE)).toEqual({ color: 'yellow', label: 'Active' });
    expect(stepExemptionBadge(PENDING).label).toBe('Pending approval');
    expect(stepExemptionBadge(REJECTED).label).toBe('Rejected');
    expect(stepExemptionBadge({ status: 'revoked', active: false }).label).toBe('Revoked');
    expect(stepExemptionBadge({ status: 'expired', active: false }).label).toBe('Expired');
    expect(stepExemptionBadge({ status: 'approved', active: false }).label).toBe('Expired');
  });

  it('gives a step its active exemption over a pending request, and ignores the history', () => {
    const activeTrivy = { ...ACTIVE, stepKey: 'build/trivy', id: 'a' };
    const map = exemptionsByStep([PENDING, activeTrivy, REJECTED, OWN_PENDING]);
    expect(map.get('build/trivy')?.id).toBe('a');
    expect(map.get('test/zap')?.id).toBe('se-own');
    expect([...map.keys()].sort()).toEqual(['build/trivy', 'test/zap']);
    expect(exemptionsByStep([activeTrivy, PENDING]).get('build/trivy')?.id).toBe('a');
  });

  it('splits a publisher-qualified plugin', () => {
    expect(splitPluginRef('acme/trivy')).toEqual({ publisher: 'acme', name: 'trivy' });
    expect(splitPluginRef('trivy')).toEqual({ name: 'trivy' });
  });
});

// -- the pipeline page -----------------------------------------------------------------

const renderTab = (props: Partial<Parameters<typeof PipelineSecurityTab>[0]> = {}) =>
  render(<PipelineSecurityTab pipelineId="p1" canWrite canReview currentUserId={ME} memberNames={{ 'u-other': 'sam' }} {...props} />);

/** The panel's body once the list has loaded (the fixtures always hold a pending request). */
const panel = async () => {
  await screen.findByTestId('step-exemption-se-pending');
  return screen.getByTestId('step-exemptions-panel');
};
/** The panel's own Request exemption button (in its header, outside the body). */
const requestButton = () => screen.getByRole('button', { name: 'Request exemption' });

describe('Plugin security tab: exempted steps', () => {
  it('badges an exempted step "Exempt until <date>" and a requested one "Exemption pending"', async () => {
    renderTab();
    const grype = await screen.findByTestId('security-step-build/grype');
    expect(within(grype).getByTestId('step-exemption-badge-build/grype')).toHaveTextContent(`Exempt until ${new Date(ACTIVE.expiresAt).toLocaleDateString()}`);
    expect(within(screen.getByTestId('security-step-build/trivy')).getByText('Exemption pending')).toBeInTheDocument();
    expect(within(screen.getByTestId('security-step-build/lint')).queryByTestId(/step-exemption-badge/)).toBeNull();
  });

  it('lists active, waiting and past exemptions with who asked and decided', async () => {
    renderTab();
    const p = await panel();
    await within(p).findByRole('region', { name: 'Active exemptions' });
    const active = within(p).getByTestId('step-exemption-se-active');
    expect(active).toHaveTextContent('build/grype');
    expect(active).toHaveTextContent('grype@1.4.0');
    expect(active).toHaveTextContent('“vendor fix lands next sprint”');
    const waiting = within(p).getByRole('region', { name: 'Pending exemption requests' });
    expect(within(waiting).getByTestId('step-exemption-se-pending')).toHaveTextContent('Requested by sam');
    expect(within(waiting).getByTestId('step-exemption-se-own')).toHaveTextContent('Requested by you');
    const history = within(p).getByTestId('step-exemption-history');
    expect(history).toHaveTextContent('History (1)');
    expect(history).toHaveTextContent('Rejected: “fix it first”');
  });

  it('says so when nothing is exempted, and shows a refused read with Retry', async () => {
    api.listPipelineStepExemptions.mockImplementationOnce(() => ok({ exemptions: [] }));
    const { unmount } = renderTab();
    expect(await screen.findByText(/No exemptions\. Every security scan step stops the pipeline/)).toBeInTheDocument();
    unmount();
    api.listPipelineStepExemptions.mockImplementation(() => refusal(500, 'INTERNAL', 'Database unavailable'));
    renderTab();
    expect(await screen.findByText('Database unavailable')).toBeInTheDocument();
  });

  it('marks a sole-member approval', async () => {
    api.listPipelineStepExemptions.mockImplementation(() => ok({ exemptions: [{ ...ACTIVE, approval: 'sole_member', requestedBy: ME, decidedBy: ME }] }));
    renderTab();
    expect(await screen.findByText('Self-approved (sole member)')).toBeInTheDocument();
  });
});

describe('Request exemption', () => {
  const open = async () => {
    renderTab();
    await panel();
    fireEvent.click(requestButton());
    return screen.findByRole('dialog', { name: 'Request a scan-step exemption' });
  };

  it('is inert without pipelines:write', async () => {
    renderTab({ canWrite: false });
    await panel();
    const button = requestButton();
    expect(button).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(button);
    expect(screen.queryByRole('dialog', { name: 'Request a scan-step exemption' })).toBeNull();
  });

  it('offers only the security steps (by plugin category) and sends step, reason and days', async () => {
    const dialog = await open();
    const select = await within(dialog).findByLabelText(/^Step/);
    await waitFor(() => expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Choose a security step…', 'build/trivy — acme/trivy@1.4.0', 'build/grype — grype@1.0.0',
    ]));
    // Each distinct plugin version looked up once, publisher split out; synth never.
    expect(api.lookupPlugin.mock.calls.map((c) => c[0])).toEqual(expect.arrayContaining([
      { publisher: 'acme', name: 'trivy', version: '1.4.0' }, { name: 'grype', version: '1.0.0' }, { name: 'eslint', version: '1.0.0' },
    ]));
    expect(api.lookupPlugin).toHaveBeenCalledTimes(3);

    const send = within(dialog).getByRole('button', { name: 'Request exemption' });
    expect(send).toBeDisabled();
    fireEvent.change(select, { target: { value: 'build/trivy' } });
    fireEvent.change(within(dialog).getByLabelText(/^Reason/), { target: { value: 'short' } });
    expect(within(dialog).getByTestId('step-exemption-form-problem')).toHaveTextContent('Give a reason of at least 10 characters.');
    fireEvent.change(within(dialog).getByLabelText(/^Reason/), { target: { value: '  CVE-2026-1 has no fix yet; vendor patch due Friday  ' } });
    fireEvent.change(within(dialog).getByLabelText(/^Days/), { target: { value: '15' } });
    expect(send).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText(/^Days/), { target: { value: '5' } });
    expect(send).not.toBeDisabled();
    await act(async () => { fireEvent.click(send); });

    expect(api.requestPipelineStepExemption).toHaveBeenCalledWith('p1', { stepKey: 'build/trivy', reason: 'CVE-2026-1 has no fix yet; vendor patch due Friday', days: 5 });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Request a scan-step exemption' })).toBeNull());
    expect(toast.success).toHaveBeenCalledWith('Exemption requested for build/trivy. It applies once someone else approves it.');
    expect(api.listPipelineStepExemptions).toHaveBeenCalledTimes(2);
  });

  it('offers a step whose category could not be read apart, for the server to decide', async () => {
    api.lookupPlugin.mockImplementation((filter: { name: string }) => (filter.name === 'grype'
      ? refusal(404, 'NOT_FOUND')
      : ok({ plugin: { id: filter.name, name: filter.name, version: '1', category: CATEGORIES[filter.name] }, warnings: [], severity: null })));
    const dialog = await open();
    const group = await within(dialog).findByRole('group', { name: 'Category not known (the server checks)' });
    expect(within(group).getAllByRole('option').map((o) => o.textContent)).toEqual(['build/grype — grype@1.0.0']);
  });

  it('says there is nothing to exempt when no step is a security step', async () => {
    api.lookupPlugin.mockImplementation((filter: { name: string }) => ok({ plugin: { id: filter.name, name: filter.name, version: '1', category: 'quality' }, warnings: [], severity: null }));
    const dialog = await open();
    expect(await within(dialog).findByTestId('no-security-steps')).toHaveTextContent('no security scan steps');
    expect(within(dialog).getByRole('button', { name: 'Request exemption' })).toBeDisabled();
  });

  it('takes a step label as text when the security read has no steps', async () => {
    api.getPipelineSecurity.mockImplementation(() => ok({ ...SECURITY, steps: [] }));
    const dialog = await open();
    fireEvent.change(within(dialog).getByLabelText(/^Step/), { target: { value: 'build/trivy' } });
    fireEvent.change(within(dialog).getByLabelText(/^Reason/), { target: { value: 'a reason that is long enough' } });
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Request exemption' })); });
    expect(api.requestPipelineStepExemption).toHaveBeenCalledWith('p1', { stepKey: 'build/trivy', reason: 'a reason that is long enough', days: 7 });
    expect(api.lookupPlugin).not.toHaveBeenCalled();
  });

  it.each([
    [409, 'STEP_EXEMPTION_EXISTS', /already has a pending or active exemption/],
    [400, 'STEP_EXEMPTION_NOT_ALLOWED', /Only a security scan step of this pipeline can be exempted/],
    [403, 'STEP_EXEMPTION_HUMAN_REQUIRED', /not by an access key or service account/],
    [400, 'VALIDATION_ERROR', /The request was not accepted: Refused\./],
  ])('keeps the form open with the %s %s refusal in words', async (status, code, words) => {
    api.requestPipelineStepExemption.mockImplementation(() => refusal(status, code));
    const dialog = await open();
    const select = await within(dialog).findByLabelText(/^Step/);
    await waitFor(() => expect(within(select).getAllByRole('option')).toHaveLength(3));
    fireEvent.change(select, { target: { value: 'build/grype' } });
    fireEvent.change(within(dialog).getByLabelText(/^Reason/), { target: { value: 'a reason that is long enough' } });
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Request exemption' })); });
    expect(await within(dialog).findByText(words)).toBeInTheDocument();
    expect(toast.success).not.toHaveBeenCalled();
  });
});

describe('Withdraw / Revoke', () => {
  it('withdraws my own pending request after confirming', async () => {
    renderTab();
    const p = await panel();
    const own = within(p).getByTestId('step-exemption-se-own');
    fireEvent.click(within(own).getByRole('button', { name: 'Withdraw' }));
    const dialog = await screen.findByRole('dialog', { name: 'Withdraw this exemption request?' });
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Withdraw request' })); });
    expect(api.revokePipelineStepExemption).toHaveBeenCalledWith('p1', 'se-own');
    expect(toast.success).toHaveBeenCalledWith('Exemption request withdrawn');
  });

  it("cancels someone else's pending request, and revokes an active exemption", async () => {
    renderTab();
    const p = await panel();
    expect(within(within(p).getByTestId('step-exemption-se-pending')).getByRole('button', { name: 'Cancel request' })).toBeInTheDocument();
    fireEvent.click(within(within(p).getByTestId('step-exemption-se-active')).getByRole('button', { name: 'Revoke' }));
    const dialog = await screen.findByRole('dialog', { name: 'Revoke the exemption for build/grype?' });
    expect(dialog).toHaveTextContent('From the next synth or run, a failing grype scan in build/grype stops the pipeline again.');
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Revoke exemption' })); });
    expect(api.revokePipelineStepExemption).toHaveBeenCalledWith('p1', 'se-active');
    expect(toast.success).toHaveBeenCalledWith('Exemption for build/grype revoked');
  });

  it('says why a revoke found nothing to revoke, and refreshes', async () => {
    api.revokePipelineStepExemption.mockImplementation(() => refusal(404, 'NOT_FOUND', 'Step exemption not found'));
    renderTab();
    const p = await panel();
    fireEvent.click(within(within(p).getByTestId('step-exemption-se-active')).getByRole('button', { name: 'Revoke' }));
    await act(async () => { fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Revoke exemption' })); });
    expect(await within(p).findByText(/nothing to revoke/)).toBeInTheDocument();
    expect(api.listPipelineStepExemptions).toHaveBeenCalledTimes(2);
  });

  it('is inert without pipelines:write', async () => {
    renderTab({ canWrite: false });
    const p = await panel();
    for (const name of ['Withdraw', 'Cancel request', 'Revoke']) {
      const b = within(p).getByRole('button', { name });
      expect(b).toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(b);
    }
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('Approve / Reject on the pipeline page', () => {
  const pendingRow = async () => within(await panel()).getByTestId('step-exemption-se-pending');

  it('approves through the step-up dialog, carrying its token', async () => {
    renderTab();
    fireEvent.click(within(await pendingRow()).getByRole('button', { name: 'Approve' }));
    const dialog = await screen.findByRole('dialog', { name: 'Approve the exemption for build/trivy?' });
    expect(dialog).toHaveTextContent('a failing acme/trivy@1.4.0 scan in this step no longer stops the pipeline');
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm identity' })); });
    expect(api.reviewPipelineStepExemption).toHaveBeenCalledWith('p1', 'se-pending', { decision: 'approved' }, 'step-up-token');
    expect(toast.success).toHaveBeenCalledWith('Exemption for build/trivy approved');
    expect(api.listPipelineStepExemptions).toHaveBeenCalledTimes(2);
  });

  it('rejects with the reason typed into the step-up dialog', async () => {
    renderTab();
    fireEvent.click(within(await pendingRow()).getByRole('button', { name: 'Reject' }));
    const dialog = await screen.findByRole('dialog', { name: 'Reject the exemption for build/trivy?' });
    fireEvent.change(within(dialog).getByLabelText(/Reason for rejecting/), { target: { value: '  patch the base image instead  ' } });
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm identity' })); });
    expect(api.reviewPipelineStepExemption).toHaveBeenCalledWith('p1', 'se-pending', { decision: 'rejected', rejectionReason: 'patch the base image instead' }, 'step-up-token');
    expect(toast.success).toHaveBeenCalledWith('Exemption request rejected');
  });

  it('rejects without a reason when none is given', async () => {
    renderTab();
    fireEvent.click(within(await pendingRow()).getByRole('button', { name: 'Reject' }));
    await act(async () => { fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Confirm identity' })); });
    expect(api.reviewPipelineStepExemption).toHaveBeenCalledWith('p1', 'se-pending', { decision: 'rejected' }, 'step-up-token');
  });

  it('cancelling the step-up sends nothing', async () => {
    renderTab();
    fireEvent.click(within(await pendingRow()).getByRole('button', { name: 'Approve' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel step-up' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.reviewPipelineStepExemption).not.toHaveBeenCalled();
  });

  it.each([
    [403, 'STEP_EXEMPTION_SELF_APPROVE', /someone else with compliance approval rights must approve it/],
    [409, 'STEP_EXEMPTION_STALE', /The step changed since this was requested/],
    [409, 'STEP_EXEMPTION_NOT_PENDING', /This request is no longer pending/],
  ])('shows the %s %s refusal in words and refreshes', async (status, code, words) => {
    api.reviewPipelineStepExemption.mockImplementation(() => refusal(status, code));
    renderTab();
    fireEvent.click(within(await pendingRow()).getByRole('button', { name: 'Approve' }));
    await act(async () => { fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Confirm identity' })); });
    expect(await within(await panel()).findByText(words)).toBeInTheDocument();
    expect(toast.success).not.toHaveBeenCalled();
    expect(api.listPipelineStepExemptions).toHaveBeenCalledTimes(2);
  });

  it('leaves an MFA refusal to the shell dialog (nothing shown in the panel)', async () => {
    api.reviewPipelineStepExemption.mockImplementation(() => Promise.reject(new MfaRequiredError('Two-factor authentication required', 'MFA_REQUIRED')));
    renderTab();
    fireEvent.click(within(await pendingRow()).getByRole('button', { name: 'Approve' }));
    await act(async () => { fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Confirm identity' })); });
    expect(within(await panel()).queryByText(/Two-factor authentication required/)).toBeNull();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('completes through the replay when the token was refused as stale', async () => {
    const stale = new StepUpRequiredError('Step-up expired', 'STEP_UP_INVALID');
    stale.attachResume(Promise.resolve({ success: true, data: { exemption: PENDING } }));
    api.reviewPipelineStepExemption.mockImplementation(() => Promise.reject(stale));
    renderTab();
    fireEvent.click(within(await pendingRow()).getByRole('button', { name: 'Approve' }));
    await act(async () => { fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Confirm identity' })); });
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Exemption for build/trivy approved'));
  });

  it('a single-factor session is told approving needs MFA, with the buttons inert', async () => {
    aal = 1;
    renderTab();
    const row = await pendingRow();
    expect(screen.getByTestId('step-exemption-needs-mfa')).toHaveTextContent('two-factor sign-in');
    const approve = within(row).getByRole('button', { name: 'Approve' });
    expect(approve).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(approve);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('offers no Approve / Reject without compliance:write', async () => {
    renderTab({ canReview: false });
    const row = await pendingRow();
    expect(within(row).queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(within(row).queryByRole('button', { name: 'Reject' })).toBeNull();
  });
});

describe('the panel on its own', () => {
  it('passes the security read steps through to the picker, and tolerates them still loading', async () => {
    const read = { data: [], loading: false, error: null, refetch: jest.fn<() => Promise<boolean>>().mockResolvedValue(true) };
    render(<StepExemptionsPanel pipelineId="p1" read={read} steps={null} canWrite canReview={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Request exemption' }));
    // No steps known: a free-text label.
    expect(await screen.findByPlaceholderText('build/trivy-scan')).toBeInTheDocument();
  });
});

// -- the Overview ---------------------------------------------------------------------

describe('Overview notice', () => {
  it('lists the exempted and requested steps, and Manage opens the security tab', async () => {
    const onOpen = jest.fn();
    render(<StepExemptionsNotice pipelineId="p1" onOpenSecurity={onOpen} />);
    const card = await screen.findByTestId('step-exemptions-notice');
    expect(card).toHaveTextContent('One security scan step runs without stopping the pipeline when the scan fails.');
    expect(within(card).getByTestId('step-exemption-badge-build/grype')).toHaveTextContent('Exempt until');
    expect(within(card).getByTestId('step-exemption-badge-build/trivy')).toHaveTextContent('Exemption pending');
    fireEvent.click(within(card).getByRole('button', { name: 'Manage' }));
    expect(onOpen).toHaveBeenCalled();
  });

  it('renders nothing while no step is exempted or requested', async () => {
    api.listPipelineStepExemptions.mockImplementation(() => ok({ exemptions: [REJECTED] }));
    render(<StepExemptionsNotice pipelineId="p1" onOpenSecurity={() => {}} />);
    await waitFor(() => expect(api.listPipelineStepExemptions).toHaveBeenCalled());
    expect(screen.queryByTestId('step-exemptions-notice')).toBeNull();
  });
});

// -- the Compliance queue -------------------------------------------------------------

describe('Compliance approver queue', () => {
  it('lists the pending requests org-wide, linked to their pipeline', async () => {
    render(<StepExemptionQueue canReview currentUserId={ME} />);
    const row = await screen.findByTestId('queue-exemption-se-pending');
    expect(api.listOrgStepExemptions).toHaveBeenCalledWith({ status: 'pending' }, expect.anything());
    expect(within(row).getByRole('link', { name: 'web' })).toHaveAttribute('href', '/dashboard/pipelines/p1?tab=security');
    expect(row).toHaveTextContent('build/trivy');
    expect(row).toHaveTextContent('acme/trivy@1.4.0');
    expect(row).toHaveTextContent('“vendor fix lands next sprint”');
  });

  it('approves through the step-up dialog naming the pipeline, and refreshes', async () => {
    render(<StepExemptionQueue canReview currentUserId={ME} />);
    fireEvent.click(within(await screen.findByTestId('queue-exemption-se-pending')).getByRole('button', { name: 'Approve' }));
    const dialog = await screen.findByRole('dialog', { name: 'Approve the exemption for build/trivy?' });
    expect(dialog).toHaveTextContent('Approve the scan-step exemption for build/trivy on web');
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm identity' })); });
    expect(api.reviewPipelineStepExemption).toHaveBeenCalledWith('p1', 'se-pending', { decision: 'approved' }, 'step-up-token');
    expect(toast.success).toHaveBeenCalledWith('Exemption for build/trivy on web approved');
    expect(api.listOrgStepExemptions).toHaveBeenCalledTimes(2);
  });

  it('shows a self-approval refusal in words', async () => {
    api.reviewPipelineStepExemption.mockImplementation(() => refusal(403, 'STEP_EXEMPTION_SELF_APPROVE', 'A second person must approve: this account has teams.'));
    render(<StepExemptionQueue canReview currentUserId={ME} />);
    fireEvent.click(within(await screen.findByTestId('queue-exemption-se-pending')).getByRole('button', { name: 'Reject' }));
    await act(async () => { fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Confirm identity' })); });
    expect(await screen.findByText(/A second person must approve: this account has teams\./)).toBeInTheDocument();
  });

  it('switches to the active exemptions', async () => {
    api.listOrgStepExemptions.mockImplementation((q: { status: string }) => ok({
      exemptions: q.status === 'active' ? [{ ...ACTIVE, pipelineName: null, project: 'api', approval: 'sole_member', decidedBy: ME }] : [],
    }));
    render(<StepExemptionQueue canReview currentUserId={ME} />);
    expect(await screen.findByText('No scan-step exemption requests are waiting for a decision.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Active' }));
    const row = await screen.findByTestId('queue-exemption-se-active');
    expect(at(api.listOrgStepExemptions.mock.calls, -1)[0]).toEqual({ status: 'active' });
    expect(within(row).getByRole('link', { name: 'api' })).toBeInTheDocument();
    expect(row).toHaveTextContent(`Exempt until ${new Date(ACTIVE.expiresAt).toLocaleDateString()}`);
    expect(row).toHaveTextContent('you');
    expect(row).toHaveTextContent('Self-approved (sole member)');
    expect(within(row).queryByRole('button', { name: 'Approve' })).toBeNull();
  });

  it('says when nothing is exempted, and shows a refused read rather than an empty queue', async () => {
    api.listOrgStepExemptions.mockImplementation(() => ok({ exemptions: [] }));
    const { unmount } = render(<StepExemptionQueue canReview />);
    fireEvent.click(await screen.findByRole('button', { name: 'Active' }));
    expect(await screen.findByText('No scan steps are exempted right now.')).toBeInTheDocument();
    unmount();
    api.listOrgStepExemptions.mockImplementation(() => refusal(403, 'FORBIDDEN', 'Missing permission pipelines:read'));
    render(<StepExemptionQueue canReview />);
    expect(await screen.findByText('Missing permission pipelines:read')).toBeInTheDocument();
  });

  it('offers no decision without compliance:write', async () => {
    render(<StepExemptionQueue canReview={false} />);
    const row = await screen.findByTestId('queue-exemption-se-pending');
    expect(within(row).queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(row).toHaveTextContent('Requires compliance:write to decide');
  });

  it('a single-factor session is told approving needs MFA', async () => {
    aal = 1;
    render(<StepExemptionQueue canReview />);
    const row = await screen.findByTestId('queue-exemption-se-pending');
    expect(screen.getByTestId('step-exemption-needs-mfa')).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Approve' })).toHaveAttribute('aria-disabled', 'true');
  });
});

describe('Compliance → Settings sub-tabs', () => {
  it('offers Scan-step exemptions only with pipelines:read', async () => {
    const { unmount } = render(<ComplianceDashboard canManage canReadPipelines />);
    expect(await screen.findByRole('button', { name: /scan-step exemptions/i })).toBeInTheDocument();
    unmount();
    render(<ComplianceDashboard canManage canReadPipelines={false} />);
    await screen.findByRole('button', { name: /notifications/i });
    expect(screen.queryByRole('button', { name: /scan-step exemptions/i })).toBeNull();
  });
});
