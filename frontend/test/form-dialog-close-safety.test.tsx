// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Every form dialog in the plugin, pipeline, compliance, registry and report
 * areas closes safely: a typed-but-unsent form asks before Escape (or Cancel)
 * throws it away, and while its request is in flight it can't be closed at all —
 * closing then dropped the outcome, so the list behind never showed the change.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import type { AnyFn } from './helpers/mock-fn';
import { apiFn, resetApiMock } from './helpers/apiMock';

jest.mock('@/lib/api', () => require('./helpers/apiMock').apiMockModule());
const toast = { success: jest.fn<AnyFn>(), error: jest.fn<AnyFn>(), warning: jest.fn<AnyFn>(), info: jest.fn<AnyFn>() };
jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule(() => toast));

import { ReportReviewDialog } from '@/components/reviews/ReportReviewDialog';
import { AdvisoryFormDialog } from '@/components/ecosystem/AdvisoryFormDialog';
import { AutoApprovalRulesPanel } from '@/components/ecosystem/AutoApprovalRulesPanel';
import { EcosystemActionDialog } from '@/components/ecosystem/EcosystemActionDialog';
import { ExposureTriageModal } from '@/components/pipeline/security/ExposureTriageModal';
import { StepExemptionsPanel } from '@/components/pipeline/security/StepExemptionsPanel';
import { InstallPolicyDialog } from '@/components/plugin-installs/InstallPolicyDialog';
import { CopyTagModal } from '@/components/registry/CopyTagModal';
import { DeleteRepoConfirm } from '@/components/registry/DeleteRepoConfirm';
import { DeleteTagConfirm } from '@/components/registry/DeleteTagConfirm';
import { ReportTransferDialog } from '@/components/reports/stakeholder/ReportTransferDialog';
import ScanDetail from '@/components/compliance/ScanDetail';
import { PublisherProfilePanel } from '@/components/publisher/PublisherProfilePanel';
import { clearQueryCache } from '@/lib/query-cache';

const onClose = jest.fn<AnyFn>();
const never = () => new Promise<never>(() => {});
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const escape = () => fireEvent.keyDown(document, { key: 'Escape' });

beforeEach(() => {
  jest.clearAllMocks();
  resetApiMock();
  clearQueryCache();
});

const EXPOSURE = { id: 'e1', plugin: 'trivy', version: '1.0.0', criticalCount: 1, highCount: 0, findingCount: 1 } as never;

describe('a typed form asks before it is discarded', () => {
  const cases: Array<{ name: string; element: () => ReactElement; edit: () => void | Promise<void> }> = [
    {
      name: 'report a review',
      element: () => <ReportReviewDialog reviewId="r1" onReported={() => {}} onClose={onClose} />,
      edit: () => type('Details', 'spam'),
    },
    {
      name: 'security advisory',
      element: () => <AdvisoryFormDialog title="Submit advisory" confirmLabel="Submit" listings={[]} onSubmit={async () => {}} onClose={onClose} />,
      edit: () => type(/^Summary/, 'RCE in the runner'),
    },
    {
      name: 'security advisory sent back by a refusal',
      element: () => (
        <AdvisoryFormDialog
          title="Submit advisory"
          confirmLabel="Submit"
          listings={[]}
          draft={{ listingId: 'l1', advisory: { affectedRange: '>=1.0.0', severity: 'high', summary: 'typed earlier' } }}
          onSubmit={async () => {}}
          onClose={onClose}
        />
      ),
      edit: () => {},
    },
    {
      name: 'ecosystem action with a reason',
      element: () => <EcosystemActionDialog title="Claim" action="Claim it" reasonLabel="Why" stepUp={false} onSubmit={async () => {}} onClose={onClose} />,
      edit: () => type('Why', 'we maintain it'),
    },
    {
      name: 'exposure triage',
      element: () => <ExposureTriageModal pipelineId="p1" exposure={EXPOSURE} action="false_positive" needsKev={false} onClose={onClose} onDone={() => {}} />,
      edit: () => type('Reason', 'not reachable'),
    },
    {
      name: 'copy tag',
      element: () => <CopyTagModal sourceRepo="org-a/app" sourceRef="v1" knownRepos={[]} onClose={onClose} onSuccess={() => {}} />,
      edit: () => type('Target repo', 'org-a/other'),
    },
  ];

  it.each(cases)('$name', async ({ element, edit }) => {
    render(element());
    await edit();
    escape();
    expect(await screen.findByText('Discard changes?')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it.each(cases.filter((c) => c.name !== 'security advisory sent back by a refusal'))('$name: an untouched one just closes', ({ element }) => {
    render(element());
    escape();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('scan-step exemption request: Cancel asks too', async () => {
    const read = { data: [], loading: false, error: null, refetch: async () => {} } as never;
    render(<StepExemptionsPanel pipelineId="p1" read={read} steps={[]} canWrite canReview={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Request exemption' }));
    type(/^Reason/, 'The fix ships tomorrow');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByText('Discard changes?')).toBeInTheDocument();
  });

  it('auto-approval rule', async () => {
    apiFn('listAutoRules').mockResolvedValue({ success: true, data: { rules: [] } });
    render(<AutoApprovalRulesPanel can={() => true} currentUserId="u1" />);
    fireEvent.click(await screen.findByRole('button', { name: /new rule/i }));
    type(/^Name/, 'Patches');
    escape();
    expect(await screen.findByText('Discard changes?')).toBeInTheDocument();
  });

  it('publisher handle change: the typed handle counts, and is gone when the dialog is opened again', async () => {
    const ctx = {
      publishingEnabled: true, isRootOrg: true, verifiedEligible: true, terms: { accepted: true, currentVersion: '1' }, listingsQuota: { used: 0, limit: 5 },
      publisher: { id: 'p', handle: 'acme', displayName: 'Acme', tier: 'community', description: null, homepageUrl: null, suspendedAt: null },
    } as never;
    render(<PublisherProfilePanel ctx={ctx} canManage onChanged={() => {}} />);
    const open = () => fireEvent.click(screen.getByRole('button', { name: /Request handle or name change/ }));
    open();
    type(/New handle/, 'acme-corp');
    escape();
    expect(await screen.findByText('Discard changes?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    open();
    expect(screen.getByLabelText(/New handle/)).toHaveValue('');
  });
});

describe('a request in flight keeps the dialog open', () => {
  it.each<{ name: string; element: () => ReactElement; send: () => void | Promise<void> }>([
    {
      name: 'copy tag',
      element: () => { apiFn('copyImage').mockImplementation(never); return <CopyTagModal sourceRepo="org-a/app" sourceRef="v1" knownRepos={[]} onClose={onClose} onSuccess={() => {}} />; },
      send: async () => { type('Target repo', 'org-a/other'); fireEvent.click(screen.getByRole('button', { name: 'Copy' })); await waitFor(() => expect(apiFn('copyImage')).toHaveBeenCalled()); },
    },
    {
      name: 'delete repository',
      element: () => { apiFn('deleteRepository').mockImplementation(never); return <DeleteRepoConfirm repo="org-a/app" onClose={onClose} onDeleted={() => {}} />; },
      send: async () => { await waitFor(() => expect(screen.getByRole('button', { name: 'Prune' })).toBeEnabled()); fireEvent.click(screen.getByRole('button', { name: 'Prune' })); await waitFor(() => expect(apiFn('deleteRepository')).toHaveBeenCalled()); },
    },
    {
      name: 'delete tag',
      element: () => {
        apiFn('getImageManifest').mockRejectedValue(new Error('unreadable'));
        apiFn('deleteImageManifest').mockImplementation(never);
        return <DeleteTagConfirm repo="org-a/app" tagRef="v1" onClose={onClose} onDeleted={() => {}} />;
      },
      send: async () => { await waitFor(() => expect(screen.getByRole('button', { name: 'Delete' })).toBeEnabled()); fireEvent.click(screen.getByRole('button', { name: 'Delete' })); await waitFor(() => expect(apiFn('deleteImageManifest')).toHaveBeenCalled()); },
    },
    {
      name: 'install policy',
      element: () => <InstallPolicyDialog publisher="acme" name="lint" title="Change policy" onSubmit={never} onClose={onClose} />,
      send: () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); },
    },
    {
      name: 'report transfer',
      element: () => {
        apiFn('listOrganizationMembers').mockResolvedValue({ success: true, data: { members: [{ id: 'u2', username: 'bob', email: 'b@example.com', role: 'member' }], pagination: { total: 1, limit: 100, offset: 0, hasMore: false } } });
        apiFn('getOrganizationMembers').mockResolvedValue({ success: true, data: { members: [{ id: 'u2', username: 'bob', email: 'b@example.com', role: 'member' }], pagination: { total: 1, limit: 100, offset: 0, hasMore: false } } });
        apiFn('transferReportOwnership').mockImplementation(never);
        return <ReportTransferDialog definition={{ id: 'd1', name: 'Weekly', ownerId: 'u1' } as never} orgId="org-1" onClose={onClose} onTransferred={() => {}} />;
      },
      send: async () => {
        await screen.findByRole('option', { name: /bob/ });
        fireEvent.change(screen.getByTestId('report-transfer-owner'), { target: { value: 'u2' } });
        fireEvent.click(screen.getByRole('button', { name: 'Transfer' }));
        await waitFor(() => expect(apiFn('transferReportOwnership')).toHaveBeenCalled());
      },
    },
  ])('$name', async ({ element, send }) => {
    render(element());
    await send();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Close dialog' })).toBeDisabled());
    escape();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('scan exemption request: asks before discarding, and stays open while it is sent', async () => {
    apiFn('getScan').mockResolvedValue({ success: true, data: { scan: { id: 's1', status: 'completed', target: 'plugin', totalEntities: 1, processedEntities: 1, passCount: 0, warnCount: 0, blockCount: 1, createdAt: '2026-01-01T00:00:00Z' } } });
    apiFn('getComplianceAuditLog').mockResolvedValue({ success: true, data: {
      entries: [{ id: 'a1', target: 'plugin', entityId: 'e1', entityName: 'lint', result: 'block', ruleCount: 1, violations: [{ ruleId: 'r1', ruleName: 'Pinned base' }], createdAt: '2026-01-01T00:00:00Z' }],
      pagination: { offset: 0, limit: 25, total: 1 },
    } });
    apiFn('createExemption').mockImplementation(never);
    render(<ScanDetail scanId="s1" onBack={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Exempt' }));
    type('Reason *', 'Accepted for this release');
    escape();
    expect(await screen.findByText('Discard changes?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
    fireEvent.click(screen.getByRole('button', { name: 'Submit Request' }));
    await waitFor(() => expect(apiFn('createExemption')).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: 'Close dialog' })).toBeDisabled();
  });
});
