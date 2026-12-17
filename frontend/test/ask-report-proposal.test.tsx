// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The `report` proposal kind: Ask drafts a stakeholder report definition, and
 * the card is where a person reviews and creates it.
 *
 *  - the card shows what will be created (template, cadence, timezone or the
 *    organization default, week start, sections with the locked ones marked,
 *    scope and projects, recipients by display name) and what it never turns
 *    on (auto-send, the AI summary), plus where a published run goes;
 *  - no email address reaches the card, even one the stream put in a name;
 *  - the draft is re-checked against the shared report catalog, so a draft
 *    the create route would refuse is not offered a Create;
 *  - Create commits exactly `buildReportDefinitionRequest(draft)`, with the
 *    provenance header, refreshes the Reports list, and links to the new
 *    definition; afterwards there is no Create to press again.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { act, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { buildReportDefinitionRequest, type ReportDefinitionDraft } from '@pipeline-builder/api-core/report-catalog';
import type { AnyFn } from './helpers/mock-fn';
import type { ChatMessage } from '../src/components/ask/ask-chat';
import type { Proposal } from '../src/components/ask/proposal';

const createReportDefinition = jest.fn<AnyFn>();
const invalidateReports = jest.fn();

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a>,
}));
jest.mock('@/lib/api-cache', () => ({
  __esModule: true,
  invalidate: { pipelines: jest.fn(), plugins: jest.fn(), organizations: jest.fn(), reportDefinitions: () => invalidateReports() },
}));
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: { createReportDefinition: (...a: unknown[]) => createReportDefinition(...a) },
}));

import { PROPOSAL_META, proposalReady, reportDraft, requiredPermissions } from '../src/components/ask/proposal';
import { commitProposal } from '../src/components/ask/proposal-commit';
import { useProposalActions } from '../src/components/ask/useProposalActions';
import { ProposalCard } from '../src/components/ask/ProposalCard';

const DEF_ID = '7d3c9a52-1f7e-4c1b-9a43-2f0e8b6d5c11';
const CANARY = 'lead.canary@example.com';

const DRAFT: ReportDefinitionDraft = {
  name: 'Checkout monthly health',
  template: 'monthly_health',
  cadence: 'monthly',
  sections: ['needs_attention', 'dora', 'success_rate'],
  scope: { kind: 'projects', projects: ['checkout', 'payments'] },
  recipientIds: ['rcp-1', 'rcp-2'],
};

const REPORT: Proposal = {
  kind: 'report',
  description: 'A monthly health report for checkout and payments.',
  provenance: { proposedBy: 'ask-agent' },
  refusedFields: [],
  draft: { ...DRAFT },
  // The second name is an address: the card must never print it.
  recipients: [{ id: 'rcp-1', name: 'Dana Lead' }, { id: 'rcp-2', name: CANARY }],
  lockedSections: ['dora'],
  notices: ['Couldn’t check for an existing report with this name.'],
  commit: { service: 'reporting', method: 'POST', path: '/reports/stakeholder/definitions', permission: 'reports:write' },
};

function card(p: Proposal, extra: Partial<React.ComponentProps<typeof ProposalCard>> = {}) {
  return render(
    <ProposalCard
      proposal={p}
      status={undefined}
      error={undefined}
      commitAllowed={() => true}
      isReadOnly={false}
      onCommit={jest.fn()}
      onDismiss={jest.fn()}
      onClose={jest.fn()}
      {...extra}
    />,
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  createReportDefinition.mockResolvedValue({ success: true, data: { definition: { id: DEF_ID } } });
});

describe('the report kind', () => {
  it('is labelled, buttoned and linked for the Reports page, behind reports:write', () => {
    expect(PROPOSAL_META.report).toMatchObject({
      label: 'Report',
      createLabel: 'Create report',
      href: '/dashboard/reports?tab=stakeholder',
      permission: 'reports:write',
    });
    expect(requiredPermissions(REPORT)).toEqual(['reports:write']);
    // A rollup draft's stricter commit permission is ADDED, never substituted.
    expect(requiredPermissions({ ...REPORT, commit: { ...REPORT.commit, permission: 'reports:rollup' } }).sort())
      .toEqual(['reports:rollup', 'reports:write']);
  });

  it('is ready only for a draft the shared catalog accepts', () => {
    expect(proposalReady(REPORT)).toBe(true);
    expect(proposalReady({ ...REPORT, error: 'declined' })).toBe(false);
    expect(proposalReady({ ...REPORT, draft: undefined })).toBe(false);
    expect(proposalReady({ ...REPORT, draft: { ...DRAFT, name: '   ' } })).toBe(false);
    expect(proposalReady({ ...REPORT, draft: { ...DRAFT, template: 'weekly_chaos' } })).toBe(false);
    expect(proposalReady({ ...REPORT, draft: { ...DRAFT, cadence: 'daily' } })).toBe(false);
    expect(proposalReady({ ...REPORT, draft: { ...DRAFT, sections: ['dora', 'mind_reading'] } })).toBe(false);
    expect(proposalReady({ ...REPORT, draft: { ...DRAFT, scope: { kind: 'everything' } } })).toBe(false);
    expect(proposalReady({ ...REPORT, draft: { ...DRAFT, scope: { kind: 'projects', projects: [] } } })).toBe(false);
    expect(proposalReady({ ...REPORT, draft: { ...DRAFT, timezone: 'Mars/Olympus_Mons' } })).toBe(false);
    expect(proposalReady({ ...REPORT, draft: { ...DRAFT, weekStart: 'friday' } })).toBe(false);
    expect(proposalReady({ ...REPORT, draft: { ...DRAFT, recipientIds: [42] } })).toBe(false);
    expect(proposalReady({ ...REPORT, draft: { ...DRAFT, timezone: 'Europe/Berlin', weekStart: 'sunday' } })).toBe(true);
  });

  it('reads the draft into the catalog types, dropping keys the catalog does not define', () => {
    const draft = reportDraft({ ...REPORT, draft: { ...DRAFT, autoSend: true, aiProvider: 'anthropic' } });
    expect(draft).toEqual(DRAFT);
  });
});

describe('the report card', () => {
  it('shows what will be created, with the organization default where the draft named none', () => {
    card(REPORT);
    const body = screen.getByTestId('ask-report-draft');
    expect(within(body).getByText('Monthly health')).toBeTruthy();
    expect(within(body).getByText('Monthly')).toBeTruthy();
    expect(within(body).getAllByText('Your organization’s default')).toHaveLength(2);
    expect(within(body).getByText('Selected projects: checkout, payments')).toBeTruthy();
    expect(within(body).getByText(/Needs attention/)).toBeTruthy();
    expect(within(body).getByText(/Success rate/)).toBeTruthy();
    expect(screen.getByText(/Auto-send off/)).toBeTruthy();
    expect(screen.getByText(/AI summary off/)).toBeTruthy();
    expect(screen.getByTestId('ask-report-delivery').textContent).toBe(
      'When published: emailed to 2 recipients, shown in-app to report readers, and posted to your organization’s enabled Slack/Teams alert destinations.',
    );
    expect(screen.getByTestId('ask-notices').textContent).toMatch(/existing report with this name/);
    expect(screen.getByRole('button', { name: 'Create report' })).toHaveProperty('disabled', false);
  });

  it('shows a named timezone and week start as drafted', () => {
    card({ ...REPORT, draft: { ...DRAFT, timezone: 'Europe/Berlin', weekStart: 'sunday' } });
    const body = screen.getByTestId('ask-report-draft');
    expect(within(body).getByText('Europe/Berlin')).toBeTruthy();
    expect(within(body).getByText('Sunday')).toBeTruthy();
  });

  it('marks a locked section, and keeps it in the report', () => {
    card(REPORT);
    const locked = screen.getByTestId('ask-report-section-dora');
    expect(locked.textContent).toMatch(/Delivery metrics \(DORA\).*locked on your plan/);
    expect(locked.textContent).not.toMatch(/Advanced Reporting/);
    expect(screen.getByTestId('ask-report-section-success_rate').textContent).not.toMatch(/locked/);
  });

  it('names recipients by display name and never prints an email address', () => {
    const { container } = card(REPORT);
    expect(screen.getByText(/Dana Lead/)).toBeTruthy();
    expect(container.textContent).not.toContain(CANARY);
    expect(container.textContent).not.toMatch(/@/);
  });

  it('a draft the catalog refuses says so and offers no Create', () => {
    card({ ...REPORT, draft: { ...DRAFT, sections: ['mind_reading'] } });
    expect(screen.getByTestId('ask-report-invalid')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Create report' })).toHaveProperty('disabled', true);
  });

  it('once created: no Create to press again, and the link opens the new definition', () => {
    card(REPORT, { status: 'created', createdHref: `/dashboard/reports?tab=stakeholder&definition=${DEF_ID}` });
    expect(screen.queryByRole('button', { name: 'Create report' })).toBeNull();
    expect(screen.getByRole('link', { name: /open the report/i }).getAttribute('href'))
      .toBe(`/dashboard/reports?tab=stakeholder&definition=${DEF_ID}`);
  });
});

describe('committing a report', () => {
  it('sends exactly the built request, with the provenance header, and refreshes the Reports list', async () => {
    const outcome = await commitProposal(REPORT);
    expect(createReportDefinition).toHaveBeenCalledTimes(1);
    expect(createReportDefinition).toHaveBeenCalledWith(buildReportDefinitionRequest(DRAFT), { proposedByAgent: true });
    const [body] = createReportDefinition.mock.calls[0] as [Record<string, unknown>];
    expect(body.autoSend).toBe(false);
    expect(body.aiProvider).toBeNull();
    expect('timezone' in body).toBe(false);
    expect(invalidateReports).toHaveBeenCalledTimes(1);
    expect(outcome).toEqual({ href: `/dashboard/reports?tab=stakeholder&definition=${DEF_ID}` });
  });

  it('refuses a draft the catalog refuses, and writes nothing', async () => {
    await expect(commitProposal({ ...REPORT, draft: { ...DRAFT, cadence: 'daily' } })).rejects.toThrow(/incomplete/i);
    expect(createReportDefinition).not.toHaveBeenCalled();
  });

  it('a refused create is a failure, not a created report', async () => {
    createReportDefinition.mockResolvedValue({ success: false });
    await expect(commitProposal(REPORT)).rejects.toThrow(/could not create/i);
    expect(invalidateReports).not.toHaveBeenCalled();
  });

  it('Apply records the link to the new definition on the entry, so the card can show it', async () => {
    let messages: ChatMessage[] = [{ role: 'assistant', content: '', proposals: [{ proposal: REPORT }] }];
    const setMessages = jest.fn((u: unknown) => { messages = typeof u === 'function' ? (u as (m: ChatMessage[]) => ChatMessage[])(messages) : u as ChatMessage[]; });
    const { result } = renderHook(() => useProposalActions({
      messages,
      setMessages: setMessages as never,
      can: () => true,
      isReadOnly: false,
      draftOutcomes: { accepted: jest.fn(), discarded: jest.fn() } as never,
    }));
    await act(async () => { await result.current.commitProposal(0, 0); });
    expect(messages[0]?.proposals?.[0]).toMatchObject({
      status: 'created',
      createdHref: `/dashboard/reports?tab=stakeholder&definition=${DEF_ID}`,
    });
  });

  it('the card button commits', () => {
    const onCommit = jest.fn();
    card(REPORT, { onCommit });
    fireEvent.click(screen.getByRole('button', { name: 'Create report' }));
    expect(onCommit).toHaveBeenCalledTimes(1);
  });
});
