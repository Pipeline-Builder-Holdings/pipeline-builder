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
import { TEST_PROPOSAL_TOKEN, TEST_PROVENANCE } from './helpers/proposal-token';
import type { ChatMessage } from '../src/components/ask/ask-chat';
import type { Proposal } from '../src/components/ask/proposal';

// The create route's own body schema is the reference for the card's re-read,
// loaded from its SOURCE, untyped: an `import` would pull it into the
// frontend's typecheck (outside its rootDir). Its `.js`-suffixed catalog import
// is pointed at the same catalog module the card uses.
jest.mock('../../packages/api-core/src/types/report-catalog.js', () => jest.requireActual('@pipeline-builder/api-core/report-catalog'), { virtual: true });
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { reportDefinitionBody } = require('../../packages/api-core/src/validation/report-definition-schemas.ts') as {
  reportDefinitionBody: { safeParse: (v: unknown) => { success: boolean } };
};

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
    // A rollup draft needs it whatever the stream's commit target says.
    expect(requiredPermissions({ ...REPORT, draft: { ...DRAFT, scope: { kind: 'rollup' } } }).sort())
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

  it('accepts exactly the drafts whose request the create route accepts', () => {
    const serverAccepts = (raw: Record<string, unknown>) => {
      try {
        return reportDefinitionBody.safeParse(buildReportDefinitionRequest(raw as unknown as ReportDefinitionDraft)).success;
      } catch {
        return false;
      }
    };
    const fifty = Array.from({ length: 50 }, (_, i) => `p${i}`);
    const cases: Array<[string, Record<string, unknown>]> = [
      ['the draft as drafted', { ...DRAFT }],
      ['a blank name', { ...DRAFT, name: '   ' }],
      ['the longest name, padded', { ...DRAFT, name: ` ${'n'.repeat(200)} ` }],
      ['a name one over', { ...DRAFT, name: 'n'.repeat(201) }],
      ['an unknown template', { ...DRAFT, template: 'weekly_chaos' }],
      ['an unknown cadence', { ...DRAFT, cadence: 'daily' }],
      ['no sections (the template\'s own)', { ...DRAFT, sections: [] }],
      ['an unknown section', { ...DRAFT, sections: ['dora', 'mind_reading'] }],
      ['too many sections', { ...DRAFT, sections: Array.from({ length: 25 }, () => 'dora') }],
      ['no scope', { ...DRAFT, scope: undefined }],
      ['an unknown scope', { ...DRAFT, scope: { kind: 'everything' } }],
      ['an org scope with stray projects', { ...DRAFT, scope: { kind: 'org', projects: ['x'] } }],
      ['a projects scope naming none', { ...DRAFT, scope: { kind: 'projects', projects: [] } }],
      ['a whitespace-only project name (both refuse)', { ...DRAFT, scope: { kind: 'projects', projects: [' '] } }],
      ['an empty project name', { ...DRAFT, scope: { kind: 'projects', projects: [''] } }],
      ['a project name one over', { ...DRAFT, scope: { kind: 'projects', projects: ['p'.repeat(201)] } }],
      ['50 projects plus a repeat', { ...DRAFT, scope: { kind: 'projects', projects: [...fifty, 'p0'] } }],
      ['51 projects', { ...DRAFT, scope: { kind: 'projects', projects: [...fifty, 'p50'] } }],
      ['no recipients', { ...DRAFT, recipientIds: [] }],
      ['a non-string recipient', { ...DRAFT, recipientIds: [42] }],
      ['an empty recipient id', { ...DRAFT, recipientIds: [''] }],
      ['a recipient id one over', { ...DRAFT, recipientIds: ['r'.repeat(256)] }],
      ['50 recipients plus a repeat', { ...DRAFT, recipientIds: [...Array.from({ length: 50 }, (_, i) => `r${i}`), 'r0'] }],
      ['51 recipients', { ...DRAFT, recipientIds: Array.from({ length: 51 }, (_, i) => `r${i}`) }],
      ['a named timezone', { ...DRAFT, timezone: 'Europe/Berlin' }],
      ['an empty timezone', { ...DRAFT, timezone: '' }],
      ['a null timezone', { ...DRAFT, timezone: null }],
      ['an offset for a timezone', { ...DRAFT, timezone: '+05:00' }],
      ['an unknown timezone', { ...DRAFT, timezone: 'Mars/Olympus_Mons' }],
      ['a week start', { ...DRAFT, weekStart: 'sunday' }],
      ['an unknown week start', { ...DRAFT, weekStart: 'friday' }],
      ['auto-send and a provider asked for', { ...DRAFT, autoSend: true, aiProvider: 'anthropic' }],
    ];
    const disagree = cases.filter(([, raw]) => {
      const read = reportDraft({ ...REPORT, draft: raw });
      // What the card would send must itself be a body the route accepts.
      const sendable = read === null || reportDefinitionBody.safeParse(buildReportDefinitionRequest(read)).success;
      return !sendable || (read !== null) !== serverAccepts(raw);
    }).map(([label]) => label);
    expect(disagree).toEqual([]);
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

  it('shows each section once, as the request sends it', () => {
    card({ ...REPORT, draft: { ...DRAFT, sections: ['dora', 'dora', 'success_rate'] } });
    expect(within(screen.getByRole('list', { name: 'Sections' })).getAllByRole('listitem')).toHaveLength(2);
  });

  it('prints what it never turns on once, from its own review, not again from the tool\'s description', () => {
    const { container } = card({ ...REPORT, description: 'Auto-send is off: the report lead reviews each run.' });
    expect(container.textContent).not.toContain('Auto-send is off');
    expect(screen.getAllByText(/Auto-send off/)).toHaveLength(1);
  });

  it('a declined draft shows why, and no review of a draft it does not have', () => {
    const { container } = card({ kind: 'report', error: 'Your organization already has a report with this name.', provenance: { proposedBy: 'ask-agent' } });
    expect(screen.getByText(/already has a report with this name/)).toBeTruthy();
    expect(screen.queryByTestId('ask-report-invalid')).toBeNull();
    expect(container.querySelector('details')).toBeNull();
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
    expect(within(screen.getByRole('list', { name: 'Sections' })).getAllByRole('listitem')).toHaveLength(3);
  });

  it('names recipients by display name and never prints an email address', () => {
    const { container } = card(REPORT);
    expect(screen.getByText(/Dana Lead/)).toBeTruthy();
    expect(container.textContent).not.toContain(CANARY);
    expect(container.textContent).not.toMatch(/@/);
  });

  it('shows the tool\'s notes as text, never markup', () => {
    const { container } = card({ ...REPORT, notices: ['<img src=x onerror=alert(1)> could not check'] });
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByTestId('ask-notices').textContent).toBe('<img src=x onerror=alert(1)> could not check');
  });

  it('opens its review by default, where a drafted create of another kind stays folded', () => {
    const { container, unmount } = card(REPORT);
    expect(container.querySelector('details')?.open).toBe(true);
    expect(screen.getByText('Review the report')).toBeTruthy();
    unmount();
    const other = card({ kind: 'template', template: { name: 't', props: {} }, provenance: { proposedBy: 'ask-agent' } });
    expect(other.container.querySelector('details')?.open).toBe(false);
    expect(screen.getByText('Review full spec')).toBeTruthy();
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
    const outcome = await commitProposal(REPORT, TEST_PROVENANCE);
    expect(createReportDefinition).toHaveBeenCalledTimes(1);
    expect(createReportDefinition).toHaveBeenCalledWith(buildReportDefinitionRequest(DRAFT), TEST_PROVENANCE);
    const [body] = createReportDefinition.mock.calls[0] as [Record<string, unknown>];
    expect(body.autoSend).toBe(false);
    expect(body.aiProvider).toBeNull();
    expect('timezone' in body).toBe(false);
    expect(invalidateReports).toHaveBeenCalledTimes(1);
    expect(outcome).toEqual({ href: `/dashboard/reports?tab=stakeholder&definition=${DEF_ID}` });
  });

  it('refuses a draft the catalog refuses, and writes nothing', async () => {
    await expect(commitProposal({ ...REPORT, draft: { ...DRAFT, cadence: 'daily' } }, TEST_PROVENANCE)).rejects.toThrow(/incomplete/i);
    expect(createReportDefinition).not.toHaveBeenCalled();
  });

  it('a refused create is a failure, not a created report', async () => {
    createReportDefinition.mockResolvedValue({ success: false });
    await expect(commitProposal(REPORT, TEST_PROVENANCE)).rejects.toThrow(/could not create/i);
    expect(invalidateReports).not.toHaveBeenCalled();
  });

  it('Apply records the link to the new definition on the entry, so the card can show it', async () => {
    let messages: ChatMessage[] = [{ role: 'assistant', content: '', proposals: [{ proposal: REPORT, proposalToken: TEST_PROPOSAL_TOKEN }] }];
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

  it('a second Apply after the report was created writes nothing', async () => {
    const messages: ChatMessage[] = [{ role: 'assistant', content: '', proposals: [{ proposal: REPORT, proposalToken: TEST_PROPOSAL_TOKEN }] }];
    const { result } = renderHook(() => useProposalActions({
      messages,
      setMessages: jest.fn() as never,
      can: () => true,
      isReadOnly: false,
      draftOutcomes: { accepted: jest.fn(), discarded: jest.fn() } as never,
    }));
    // The second click lands before the card re-renders without its button.
    await act(async () => { await result.current.commitProposal(0, 0); });
    await act(async () => { await result.current.commitProposal(0, 0); });
    expect(createReportDefinition).toHaveBeenCalledTimes(1);
  });

  it('links only to a created id that is a UUID', async () => {
    createReportDefinition.mockResolvedValue({ success: true, data: { definition: { id: 'x&tab=settings' } } });
    await expect(commitProposal(REPORT, TEST_PROVENANCE)).resolves.toEqual({ href: '/dashboard/reports?tab=stakeholder' });
  });

  it('the card button commits', () => {
    const onCommit = jest.fn();
    card(REPORT, { onCommit });
    fireEvent.click(screen.getByRole('button', { name: 'Create report' }));
    expect(onCommit).toHaveBeenCalledTimes(1);
  });
});
