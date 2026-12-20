// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Plugin, compliance, registry, pipeline and report panels while something is
 * in flight, or after a read failed:
 *  - a write can't be sent twice, and the form that sent it can't be closed,
 *    switched to another record or edited until it settles;
 *  - a failed read says so (with Retry) instead of rendering nothing;
 *  - an AI draft never replaces a summary typed and not yet saved.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { AnyFn } from './helpers/mock-fn';
import { apiFn, resetApiMock } from './helpers/apiMock';

jest.mock('@/lib/api', () => require('./helpers/apiMock').apiMockModule());
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/hooks/useAuth', () => require('./helpers/pageMocks').authModule(() => ({ user: { id: 'u1', role: 'member' }, organizations: [] })));
jest.mock('@/hooks/useOrgHierarchy', () => ({ __esModule: true, useOrgHierarchy: () => ({ activeOrg: { id: 'o1' }, hasChildOrgs: false, isChildOrg: false }) }));

import EditPluginModal from '@/components/plugin/EditPluginModal';
import { DeletedPluginBatches } from '@/components/plugin/DeletedPluginBatches';
import ExemptionManager from '@/components/compliance/ExemptionManager';
import ScanScheduleManager from '@/components/compliance/ScanScheduleManager';
import { PluginStorageSection } from '@/components/plugin/PluginStorageSection';
import { BulkDeleteConfirm } from '@/components/registry/BulkDeleteConfirm';
import { DeployedPipelinesPanel } from '@/components/pipeline/DeployedPipelinesPanel';
import { RequestListingUpdateDialog } from '@/components/publisher/RequestListingUpdateDialog';
import { ReportPolicyCard } from '@/components/reports/stakeholder/ReportPolicyCard';
import { ReportRecipients } from '@/components/reports/stakeholder/ReportRecipients';
import { ReportReview } from '@/components/reports/stakeholder/ReportReview';

const onClose = jest.fn<AnyFn>();
const never = () => new Promise<never>(() => {});
const escape = () => fireEvent.keyDown(document, { key: 'Escape' });
/** A promise the test settles. */
function deferred<T = unknown>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

beforeEach(() => {
  jest.clearAllMocks();
  resetApiMock();
});

describe('EditPluginModal', () => {
  const PLUGIN = {
    id: 'p1', name: 'scan', summary: 'old', description: 'security scan', keywords: [], version: '1.0.0', visibility: 'org',
    isActive: true, isDefault: false, orgId: 'o1', updatedAt: '2026-09-01T00:00:00Z', metadata: {},
  } as never;
  const open = async () => {
    apiFn('getPluginById').mockResolvedValue({ success: true, data: { plugin: PLUGIN } });
    render(<EditPluginModal plugin={PLUGIN} canPublish onClose={onClose} onSaved={() => {}} />);
    fireEvent.change(await screen.findByLabelText('Summary'), { target: { value: 'new' } });
  };

  it('stays open while it saves', async () => {
    apiFn('updatePlugin').mockImplementation(never);
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(apiFn('updatePlugin')).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: 'Close dialog' })).toBeDisabled();
    escape();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByText('Discard changes?')).not.toBeInTheDocument();
  });

  it('cannot save again once saved (the second save conflicted with the first)', async () => {
    apiFn('updatePlugin').mockResolvedValue({ success: true, data: { plugin: PLUGIN } });
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(await screen.findByText('Plugin updated successfully!')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
  });

  it('says when the reload after a conflict failed', async () => {
    const { ConflictError } = await conflictOf();
    apiFn('updatePlugin').mockRejectedValue(ConflictError);
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    const reload = await screen.findByRole('button', { name: /reload/i });
    apiFn('getPluginById').mockRejectedValue(new Error('service unavailable'));
    fireEvent.click(reload);
    expect(await screen.findByText('service unavailable')).toBeInTheDocument();
  });

  /** The 412 the API answers when the version moved on. */
  async function conflictOf() {
    const { ApiError } = await import('@/lib/api/errors');
    return { ConflictError: new ApiError('changed since you loaded it', 412, 'PRECONDITION_FAILED') };
  }
});

it('DeletedPluginBatches: a failed read offers Retry', async () => {
  apiFn('listDeletedPlugins').mockRejectedValueOnce(new Error('plugin service down'));
  render(<DeletedPluginBatches />);
  expect(await screen.findByText(/plugin service down/)).toBeInTheDocument();
  apiFn('listDeletedPlugins').mockResolvedValue({ success: true, data: { plugins: [{ name: 'lint', version: '1.0.0', deleteBatchId: 'b1', deletedAt: '2026-11-10T10:00:00Z' }] } });
  fireEvent.click(screen.getByRole('button', { name: /retry|try again/i }));
  expect(await screen.findByText('lint')).toBeInTheDocument();
});

it('PluginStorageSection: a failed read is not "No stored versions"', async () => {
  apiFn('listPlugins').mockRejectedValue(new Error('plugin service down'));
  render(<PluginStorageSection name="lint" orgId="o1" canWrite={false} />);
  expect(await screen.findByText(/plugin service down/)).toBeInTheDocument();
  expect(screen.queryByText('No stored versions.')).not.toBeInTheDocument();
});

describe('ExemptionManager', () => {
  const ex = (id: string) => ({ id, orgId: 'o', ruleId: 'r1', entityType: 'plugin', entityId: id, entityName: id, reason: 'x', status: 'pending', createdAt: '2026-11-01T00:00:00Z' });
  beforeEach(() => {
    apiFn('getExemptions').mockResolvedValue({ success: true, data: { exemptions: [ex('ex1'), ex('ex2')], pagination: { offset: 0, limit: 25, total: 2 } } });
  });

  it('imports one file at a time', async () => {
    const answer = deferred();
    apiFn('bulkCreateExemptions').mockReturnValue(answer.promise);
    const { container } = render(<ExemptionManager />);
    await screen.findByText('ex1');
    const text = 'ruleId,entityType,entityId,reason\nr1,plugin,p1,why\n';
    const file = new File([text], 'ex.csv', { type: 'text/csv' });
    Object.defineProperty(file, 'text', { value: () => Promise.resolve(text) });
    const input = container.querySelector('input[type="file"]')!;
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => expect(apiFn('bulkCreateExemptions')).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('button', { name: /Import CSV/ })).toBeDisabled();
    await act(async () => { answer.resolve({ success: true, data: { created: 1, skipped: 0, ids: [] } }); });
    expect(screen.getByRole('button', { name: /Import CSV/ })).toBeEnabled();
  });

  it('reviews one exemption at a time, and names the rejection reason', async () => {
    apiFn('reviewExemption').mockImplementation(never);
    render(<ExemptionManager />);
    await screen.findByText('ex1');
    fireEvent.click(screen.getAllByRole('button', { name: 'Reject' })[0]!);
    expect(screen.getByRole('textbox', { name: 'Reason for rejection (optional)' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Reject' }));
    await waitFor(() => expect(apiFn('reviewExemption')).toHaveBeenCalled());
    // The other row's click was dropped without a word while this one ran.
    for (const b of screen.getAllByRole('button', { name: 'Approve' })) expect(b).toBeDisabled();
  });
});

it('ScanScheduleManager: the form holds its schedule until the save settles', async () => {
  const s = (id: string, target: string) => ({ id, target, cronExpression: '0 0 * * *', isActive: true, lastRunAt: null, nextRunAt: null });
  apiFn('getScanSchedules').mockResolvedValue({ success: true, data: { schedules: [s('s1', 'plugin'), s('s2', 'pipeline')] } });
  apiFn('updateScanSchedule').mockImplementation(never);
  render(<ScanScheduleManager />);
  fireEvent.click((await screen.findAllByRole('button', { name: 'Edit schedule' }))[0]!);
  fireEvent.click(screen.getByRole('button', { name: 'Update' }));
  await waitFor(() => expect(apiFn('updateScanSchedule')).toHaveBeenCalled());
  // Switching rows now would let the first save's success close the second form.
  for (const b of screen.getAllByRole('button', { name: 'Edit schedule' })) expect(b).toBeDisabled();
  expect(screen.getByRole('button', { name: /new schedule/i })).toBeDisabled();
  expect(screen.getByLabelText('Cron expression (UTC)')).toBeDisabled();
});

it('BulkDeleteConfirm: stays open until the batch is done', async () => {
  apiFn('getImageManifest').mockImplementation(async (_r: unknown, ref: unknown) => ({ success: true, data: { digest: `sha256:${String(ref)}` } }));
  apiFn('deleteImageManifest').mockImplementation(never);
  const refs = ['a', 'b'];
  render(<BulkDeleteConfirm repo="org-a/app" refs={refs} onClose={onClose} onProgress={() => {}} onDone={() => {}} />);
  const del = screen.getByRole('button', { name: 'Delete 2' });
  await waitFor(() => expect(del).toBeEnabled());
  fireEvent.click(del);
  await waitFor(() => expect(apiFn('deleteImageManifest')).toHaveBeenCalled());
  escape();
  expect(onClose).not.toHaveBeenCalled();
});

it('RequestListingUpdateDialog: stays open while it is sent', async () => {
  apiFn('submitPublishRequest').mockImplementation(never);
  const listing = { id: 'l1', name: 'lint', summary: 'old', keywords: [], publisherHandle: 'acme', publisherTier: 'community' } as never;
  render(<RequestListingUpdateDialog listing={listing} onClose={onClose} onSubmitted={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'Edit Summary' }));
  fireEvent.change(screen.getByLabelText(/^New summary/), { target: { value: 'new' } });
  fireEvent.click(screen.getByRole('button', { name: /^(Save|Apply|Done)/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Submit update request' }));
  await waitFor(() => expect(apiFn('submitPublishRequest')).toHaveBeenCalled());
  expect(screen.getByRole('button', { name: 'Close dialog' })).toBeDisabled();
});

it('DeployedPipelinesPanel: Refresh and Load more do not run together', async () => {
  const row = (i: number) => ({ id: `r${i}`, pipelineId: `p${i}`, orgId: 'o', pipelineName: `pipe-${i}`, lastDeployed: '2026-11-10T10:00:00Z', createdAt: '', updatedAt: '' });
  apiFn('listPipelineRegistry')
    .mockResolvedValueOnce({ success: true, data: { registry: [row(0)], pagination: { total: 2 } } })
    .mockImplementation(never);
  render(<DeployedPipelinesPanel />);
  fireEvent.click(screen.getByText('Deployed pipelines'));
  fireEvent.click(await screen.findByRole('button', { name: 'Load more' }));
  expect(screen.getByRole('button', { name: 'Refresh deployed pipelines' })).toBeDisabled();
});

it('ReportRecipients: an address is removed once', async () => {
  apiFn('removeReportRecipient').mockImplementation(never);
  const r = { id: 'r1', email: 'a@example.com', deliverable: true, verified: true, unsubscribed: false, bounceCount: 0 } as never;
  render(<ReportRecipients recipients={[r]} policy={null as never} canAuthor onChanged={() => {}} />);
  const remove = screen.getByRole('button', { name: 'Remove a@example.com' });
  fireEvent.click(remove);
  await waitFor(() => expect(apiFn('removeReportRecipient')).toHaveBeenCalledTimes(1));
  expect(remove).toBeDisabled();
});

describe('ReportReview: Draft with AI', () => {
  const run = {
    id: 'r1', status: 'ready_for_review', version: 1, leadNotes: '', periodLabel: '2026-W38',
    periodStart: '2026-09-14T05:00:00.000Z', periodEnd: '2026-09-21T05:00:00.000Z', snapshot: { timezone: 'UTC', sections: [], notes: [] },
  } as never;
  beforeEach(() => {
    apiFn('getOrgAIConfig').mockResolvedValue({ success: true, data: { providers: { openai: { configured: true, hint: '1234' } }, aiEnabled: true } });
    apiFn('getOwnQuotas').mockResolvedValue({ success: true, data: { quota: { quotas: {} } } });
    apiFn('listReportShareLinks').mockResolvedValue({ success: true, data: { links: [] } });
    apiFn('draftReportSummary').mockResolvedValue({ success: true, data: { drafted: true, aiDraft: 'The AI version' } });
  });
  const draft = async (typed?: string) => {
    render(<ReportReview run={run} canAuthor canShare={false} externalSharing={false} onChanged={() => {}} />);
    const button = await screen.findByRole('button', { name: /draft with ai/i });
    if (typed) fireEvent.change(screen.getByLabelText('Your summary'), { target: { value: typed } });
    fireEvent.click(button);
    await screen.findByText('The AI version');
  };

  it('fills an empty box', async () => {
    await draft();
    expect(screen.getByLabelText('Your summary')).toHaveValue('The AI version');
  });

  it('offers the draft beside an unsaved summary instead of replacing it', async () => {
    await draft('We paused deploys on Tuesday');
    expect(screen.getByLabelText('Your summary')).toHaveValue('We paused deploys on Tuesday');
    fireEvent.click(screen.getByTestId('use-ai-draft'));
    expect(screen.getByLabelText('Your summary')).toHaveValue('The AI version');
  });
});

describe('ReportPolicyCard', () => {
  const POLICY = { externalSharing: true, recipientDomains: ['partner.test'], requireApproval: true, defaultTimezone: null, defaultWeekStart: null };

  it('cannot save before the policy has loaded (that would overwrite it with the defaults)', async () => {
    const { rerender } = render(<ReportPolicyCard policy={null} canEdit onChanged={() => {}} />);
    expect(screen.getByRole('button', { name: 'Save policy' })).toBeDisabled();
    expect(screen.getByLabelText('Allowed external domains')).toBeDisabled();
    rerender(<ReportPolicyCard policy={POLICY} canEdit onChanged={() => {}} />);
    expect(screen.getByRole('button', { name: 'Save policy' })).toBeEnabled();
    expect(screen.getByLabelText('Allowed external domains')).toHaveValue('partner.test');
  });
});
