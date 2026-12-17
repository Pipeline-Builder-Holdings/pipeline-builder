// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The `report-edit` proposal kind: Ask drafts a change to an existing
 * stakeholder report definition, and the card is where a person reviews and
 * applies it.
 *
 *  - the card is a CURRENT -> PROPOSED diff whose values read through the
 *    shared report catalog (template, cadence, section and week-start labels,
 *    the scope kind's label) and recipients by display name, never an address;
 *  - Apply sends exactly `buildReportDefinitionPatch(current, proposed)` (only
 *    the changed fields) plus the draft's `baseUpdatedAt` as
 *    `expectedUpdatedAt`, with the provenance header;
 *  - the report is re-read first, and a moved reviewed field is refused by
 *    name; the server's 412 is the same "changed since drafted" refusal every
 *    edit kind shows;
 *  - what Apply needs is `reportEditPermissions` of the draft's own sides;
 *  - afterwards the card links the report and the Reports list is refreshed.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { render, screen, within } from '@testing-library/react';
import { REPORT_SECTIONS, REPORT_TEMPLATES, type ReportEditState } from '@pipeline-builder/api-core/report-catalog';
import type { AnyFn } from './helpers/mock-fn';
import { TEST_PROPOSAL_TOKEN, TEST_PROVENANCE } from './helpers/proposal-token';
import type { Proposal } from '../src/components/ask/proposal';
import { ApiError } from '../src/lib/api/errors';

const getReportDefinition = jest.fn<AnyFn>();
const updateReportDefinition = jest.fn<AnyFn>();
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
  default: {
    getReportDefinition: (...a: unknown[]) => getReportDefinition(...a),
    updateReportDefinition: (...a: unknown[]) => updateReportDefinition(...a),
  },
}));

import { PROPOSAL_META, isDiffProposal, proposalDiff, proposalReady, requiredPermissions } from '../src/components/ask/proposal';
import { StaleDraftError, commitProposal } from '../src/components/ask/proposal-commit';
import { ProposalCard } from '../src/components/ask/ProposalCard';

const DEF_ID = '5b0f3c1e-8a2d-4e6f-9b7a-1c2d3e4f5a6b';
const BASE = '2026-12-01T10:00:00.123Z';
const CANARY = ['dana', 'example.com'].join('@');

const CURRENT: ReportEditState = {
  name: 'Platform weekly',
  template: 'weekly_delivery',
  cadence: 'weekly',
  sections: [...REPORT_TEMPLATES.weekly_delivery.sections],
  scope: { kind: 'org' },
  recipients: ['rcp-1', 'rcp-2'],
  timezone: 'UTC',
  weekStart: 'monday',
  isActive: true,
  autoSend: false,
};

/** A stored definition as GET /definitions/:id returns it (the live re-read). */
const stored = (over: Partial<ReportEditState> = {}) => ({
  id: DEF_ID, ...CURRENT, ...over, aiProvider: null, pausedReason: null, ownerId: 'u1',
  nextRunAt: null, lastRunAt: null, createdAt: BASE, updatedAt: BASE,
});

/** A draft as ask-agent streams it: `changedFields` is the patch's keys. */
function edit(proposed: Partial<ReportEditState>, changedFields: string[], extra: Partial<Proposal> = {}): Proposal {
  return {
    kind: 'report-edit',
    id: DEF_ID,
    target: 'Platform weekly',
    description: 'A change to the report.',
    provenance: { proposedBy: 'ask-agent' },
    refusedFields: [],
    changedFields,
    changedPaths: [],
    current: { ...CURRENT },
    proposed: { ...CURRENT, ...proposed },
    baseUpdatedAt: BASE,
    commit: { service: 'reporting', method: 'PUT', path: '/reports/stakeholder/definitions/:id', permission: 'reports:write' },
    ...extra,
  };
}

const RENAME = edit({ name: 'Platform weekly digest' }, ['name']);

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
  getReportDefinition.mockResolvedValue({ success: true, data: { definition: stored() } });
  updateReportDefinition.mockResolvedValue({ success: true, data: { definition: stored() } });
});

describe('the report-edit kind', () => {
  it('is an Apply-a-change diff kind behind reports:write, landing on the Reports page', () => {
    expect(isDiffProposal(RENAME)).toBe(true);
    expect(PROPOSAL_META['report-edit']).toMatchObject({
      label: 'Proposed report change',
      createLabel: 'Apply change',
      href: '/dashboard/reports?tab=stakeholder',
      permission: 'reports:write',
    });
    expect(proposalReady(RENAME)).toBe(true);
  });

  it('needs what the update route needs, read off the draft itself', () => {
    expect(requiredPermissions(RENAME)).toEqual(['reports:write']);
    // A rollup scope SENT needs reports:rollup.
    expect(requiredPermissions(edit({ scope: { kind: 'rollup' } }, ['scope'])).sort()).toEqual(['reports:rollup', 'reports:write']);
    // Moving a rollup report off rollup does not.
    expect(requiredPermissions(edit({ scope: { kind: 'org' } }, ['scope'], { current: { ...CURRENT, scope: { kind: 'rollup' } } })))
      .toEqual(['reports:write']);
    // Renaming a rollup report does not either: the scope is not sent.
    const rollupBase: ReportEditState = { ...CURRENT, scope: { kind: 'rollup' } };
    expect(requiredPermissions(edit({ ...rollupBase, name: 'X' }, ['name'], { current: { ...rollupBase } }))).toEqual(['reports:write']);
    // New recipients on an auto-sending report need reports:publish.
    const autoBase: ReportEditState = { ...CURRENT, autoSend: true };
    expect(requiredPermissions(edit({ ...autoBase, recipients: ['rcp-1'] }, ['recipients'], { current: { ...autoBase } })).sort())
      .toEqual(['reports:publish', 'reports:write']);
    // ...and not on one that waits for review.
    expect(requiredPermissions(edit({ recipients: ['rcp-1'] }, ['recipients']))).toEqual(['reports:write']);
    // Both at once.
    expect(requiredPermissions(edit({ ...autoBase, recipients: ['rcp-1'], scope: { kind: 'rollup' } }, ['scope', 'recipients'], { current: { ...autoBase } })).sort())
      .toEqual(['reports:publish', 'reports:rollup', 'reports:write']);
  });

  it('a draft whose sides the catalog refuses is not offered an Apply', () => {
    expect(proposalReady(edit({ cadence: 'daily' as never }, ['cadence']))).toBe(false);
    expect(proposalReady({ ...RENAME, current: { ...CURRENT, sections: ['mind_reading'] } })).toBe(false);
    expect(proposalReady({ ...RENAME, id: undefined })).toBe(false);
    expect(proposalReady({ ...RENAME, error: 'declined' })).toBe(false);
  });

  it('a change the draft does not declare is refused, and the draft is not offered an Apply', () => {
    // The stream says it changes the name only, but the sides also differ in recipients.
    const sneaky = edit({ name: 'Renamed', recipients: ['rcp-9'] }, ['name']);
    expect(proposalDiff(sneaky).refused).toEqual(['recipients']);
    expect(proposalReady(sneaky)).toBe(false);
  });
});

describe('the report-edit card', () => {
  it('shows a rename as one row, and nothing else', () => {
    card(RENAME);
    const diff = screen.getByTestId('ask-diff');
    expect(within(diff).getByTestId('ask-diff-name').textContent).toContain('Platform weekly digest');
    expect(within(diff).queryByTestId('ask-diff-recipients')).toBeNull();
    expect(within(diff).queryByTestId('ask-diff-sections')).toBeNull();
    expect(screen.getByRole('button', { name: 'Apply change' })).toHaveProperty('disabled', false);
  });

  it('reads template, cadence, sections, scope, week start and status through the catalog', () => {
    card(edit({
      template: 'monthly_health',
      cadence: 'monthly',
      sections: [...REPORT_TEMPLATES.monthly_health.sections],
      scope: { kind: 'projects', projects: ['checkout', 'payments'] },
      weekStart: 'sunday',
      isActive: false,
    }, ['template', 'cadence', 'sections', 'scope', 'weekStart', 'isActive']));
    const row = (f: string) => screen.getByTestId(`ask-diff-${f}`).textContent ?? '';
    expect(row('template')).toContain(REPORT_TEMPLATES.weekly_delivery.label);
    expect(row('template')).toContain(REPORT_TEMPLATES.monthly_health.label);
    expect(row('cadence')).toMatch(/Weekly.*Monthly/);
    expect(row('weekStart')).toMatch(/Monday.*Sunday/);
    expect(row('isActive')).toMatch(/Active.*Paused/);
    expect(row('scope')).toContain('The whole organization');
    expect(row('scope')).toContain('Selected projects: checkout, payments');
    // Section ids never reach the card; their catalog labels do.
    expect(row('sections')).toContain(REPORT_SECTIONS.needs_attention.label);
    expect(row('sections')).not.toContain('needs_attention');
    expect(screen.getByTestId('ask-diff').textContent).not.toMatch(/weekly_delivery|monthly_health|isActive/);
  });

  it('marks a locked proposed section', () => {
    card(edit({ sections: [...CURRENT.sections, 'dora'] }, ['sections'], { lockedSections: ['dora'] }));
    expect(screen.getByTestId('ask-diff-sections').textContent).toMatch(/Delivery metrics \(DORA\) \(locked on your plan\)/);
  });

  it('names recipients by display name, says which are no longer on the list, and never prints an address', () => {
    const { container } = card(edit({ recipients: ['rcp-1', 'rcp-3'] }, ['recipients'], {
      recipientNames: { 'rcp-1': 'Dana Lead', 'rcp-2': 'No longer on the recipient list', 'rcp-3': CANARY },
      notices: ['1 recipient is no longer on the recipient list and is dropped from this report.'],
    }));
    const row = screen.getByTestId('ask-diff-recipients').textContent ?? '';
    expect(row).toContain('Dana Lead');
    expect(row).toContain('No longer on the recipient list');
    expect(row).toContain('Unnamed recipient');
    expect(row).not.toMatch(/rcp-/);
    expect(container.textContent).not.toContain(CANARY);
    expect(screen.getByTestId('ask-notices').textContent).toMatch(/no longer on the recipient list/);
  });

  it('shows the owner and rollup notes the tool attached', () => {
    card(edit({ scope: { kind: 'rollup' } }, ['scope'], {
      notices: ['Owned by another member; scheduled runs keep running as them.', 'The owner must hold ‘Roll up team reports’, or the next scheduled run pauses.'],
    }));
    const notes = screen.getByTestId('ask-notices');
    expect(notes.textContent).toMatch(/Owned by another member/);
    expect(notes.textContent).toMatch(/next scheduled run pauses/);
  });

  it('a draft the catalog refuses says so and offers no Apply', () => {
    card(edit({ cadence: 'daily' as never }, ['cadence']));
    expect(screen.getByTestId('ask-report-edit-invalid')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Apply change' })).toHaveProperty('disabled', true);
  });

  it('once applied: links the report itself', () => {
    card(RENAME, { status: 'created', createdHref: `/dashboard/reports?tab=stakeholder&definition=${DEF_ID}` });
    expect(screen.queryByRole('button', { name: 'Apply change' })).toBeNull();
    expect(screen.getByRole('link', { name: /open the report/i }).getAttribute('href'))
      .toBe(`/dashboard/reports?tab=stakeholder&definition=${DEF_ID}`);
  });
});

describe('applying a report edit', () => {
  it('a rename sends the name and the token only, with the provenance header', async () => {
    const outcome = await commitProposal(RENAME, TEST_PROVENANCE);
    expect(getReportDefinition).toHaveBeenCalledWith(DEF_ID);
    expect(updateReportDefinition).toHaveBeenCalledTimes(1);
    expect(updateReportDefinition).toHaveBeenCalledWith(
      DEF_ID,
      { name: 'Platform weekly digest', expectedUpdatedAt: BASE },
      TEST_PROVENANCE,
    );
    expect(invalidateReports).toHaveBeenCalledTimes(1);
    expect(outcome).toEqual({ href: `/dashboard/reports?tab=stakeholder&definition=${DEF_ID}` });
  });

  it('a template change sends the sections with it', async () => {
    await commitProposal(edit({ template: 'monthly_health', sections: [...REPORT_TEMPLATES.monthly_health.sections] }, ['template', 'sections']), TEST_PROVENANCE);
    expect(updateReportDefinition).toHaveBeenCalledWith(
      DEF_ID,
      { template: 'monthly_health', sections: [...REPORT_TEMPLATES.monthly_health.sections], expectedUpdatedAt: BASE },
      TEST_PROVENANCE,
    );
  });

  it('a pause sends isActive only; a recipient change sends the list, never auto-send', async () => {
    await commitProposal(edit({ isActive: false }, ['isActive']), TEST_PROVENANCE);
    expect(updateReportDefinition).toHaveBeenLastCalledWith(DEF_ID, { isActive: false, expectedUpdatedAt: BASE }, TEST_PROVENANCE);
    await commitProposal(edit({ recipients: ['rcp-1'], autoSend: true }, ['recipients']), TEST_PROVENANCE);
    expect(updateReportDefinition).toHaveBeenLastCalledWith(DEF_ID, { recipients: ['rcp-1'], expectedUpdatedAt: BASE }, TEST_PROVENANCE);
  });

  it('a 412 is the "changed since drafted" refusal, and the list is not refreshed', async () => {
    updateReportDefinition.mockRejectedValue(new ApiError('Precondition failed', 412, 'PRECONDITION_FAILED'));
    const err = await commitProposal(RENAME, TEST_PROVENANCE).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StaleDraftError);
    expect((err as Error).message).toMatch(/changed since the proposal was drafted, so nothing was applied/);
    expect(invalidateReports).not.toHaveBeenCalled();
  });

  it('a reviewed field that moved since the draft is refused by name before anything is sent', async () => {
    getReportDefinition.mockResolvedValue({ success: true, data: { definition: stored({ name: 'Someone else renamed it' }) } });
    const err = await commitProposal(RENAME, TEST_PROVENANCE).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StaleDraftError);
    expect((err as StaleDraftError).fields).toEqual(['Name']);
    expect(updateReportDefinition).not.toHaveBeenCalled();
  });

  it('a field outside the change moving is left to the server\'s token', async () => {
    getReportDefinition.mockResolvedValue({ success: true, data: { definition: stored({ cadence: 'monthly' }) } });
    await commitProposal(RENAME, TEST_PROVENANCE);
    expect(updateReportDefinition).toHaveBeenCalledTimes(1);
  });

  it('a deleted report is refused, and nothing is sent', async () => {
    getReportDefinition.mockResolvedValue({ success: true, data: {} });
    await expect(commitProposal(RENAME, TEST_PROVENANCE)).rejects.toThrow(/no longer exists/i);
    // The reporting service answers a deleted report's re-read with a 404.
    getReportDefinition.mockRejectedValue(new ApiError('Report definition not found', 404, 'NOT_FOUND'));
    await expect(commitProposal(RENAME, TEST_PROVENANCE)).rejects.toThrow('That report no longer exists, so nothing was applied.');
    expect(updateReportDefinition).not.toHaveBeenCalled();
  });

  it('refuses a draft the catalog refuses, or one with an undeclared change, and reads nothing', async () => {
    await expect(commitProposal(edit({ cadence: 'daily' as never }, ['cadence']), TEST_PROVENANCE)).rejects.toThrow(/incomplete/i);
    await expect(commitProposal(edit({ name: 'Renamed', recipients: ['rcp-9'] }, ['name']), TEST_PROVENANCE)).rejects.toThrow(/incomplete/i);
    await expect(commitProposal(edit({}, ['name']), TEST_PROVENANCE)).rejects.toThrow(/incomplete/i);
    expect(getReportDefinition).not.toHaveBeenCalled();
    expect(updateReportDefinition).not.toHaveBeenCalled();
  });

  it('a refused write is a failure, not an applied change', async () => {
    updateReportDefinition.mockResolvedValue({ success: false });
    await expect(commitProposal(RENAME, TEST_PROVENANCE)).rejects.toThrow(/could not apply/i);
    expect(invalidateReports).not.toHaveBeenCalled();
  });

  it('links the report list, not a crafted URL, when the id is not a UUID', async () => {
    const odd = { ...RENAME, id: 'x&tab=settings' };
    getReportDefinition.mockResolvedValue({ success: true, data: { definition: { ...stored(), id: 'x&tab=settings' } } });
    await expect(commitProposal(odd, TEST_PROVENANCE)).resolves.toEqual({ href: '/dashboard/reports?tab=stakeholder' });
  });
});
