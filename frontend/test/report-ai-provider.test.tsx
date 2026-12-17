// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Report drafts run on ONE of the organization's saved keys, named explicitly:
 *
 *  - "Draft with AI" (ReportReview) offers only the org-key providers, labelled
 *    "Org key" (a Bedrock key with its region). One saved key is preselected;
 *    several start on nothing and the button waits for a choice. The request
 *    names the provider.
 *  - The definition editor's "AI provider for scheduled drafts" offers the same
 *    providers plus "None (no AI draft)", sends `aiProvider` (string | null), and
 *    warns when the saved provider no longer has an org key.
 *  - Any other refusal shows the server's own message (the manual route names a
 *    provider, so `no_ai_provider` is a scheduled-run reason only).
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { AnyFn } from './helpers/mock-fn';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());

const getOrgAIConfig = jest.fn<AnyFn>();
const draftReportSummary = jest.fn<AnyFn>();
const dismissReportAIDraft = jest.fn<AnyFn>();
const createReportDefinition = jest.fn<AnyFn>();
const updateReportDefinition = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getOwnQuotas: async () => ({ success: true, data: null }),
    getOrgAIConfig: (...a: unknown[]) => getOrgAIConfig(...a),
    draftReportSummary: (...a: unknown[]) => draftReportSummary(...a),
    dismissReportAIDraft: (...a: unknown[]) => dismissReportAIDraft(...a),
    createReportDefinition: (...a: unknown[]) => createReportDefinition(...a),
    updateReportDefinition: (...a: unknown[]) => updateReportDefinition(...a),
  },
}));

import {
  REPORT_NO_ORG_KEY_MESSAGE, ReportReview,
} from '../src/components/reports/stakeholder/ReportReview';
import { ReportDefinitionForm } from '../src/components/reports/stakeholder/ReportDefinitionForm';

const orgConfig = (providers: Record<string, unknown>) => ({ success: true, data: { providers, aiEnabled: true } });
const ONE_KEY = { anthropic: { configured: true } };
const TWO_KEYS = { anthropic: { configured: true }, 'amazon-bedrock': { configured: true, region: 'us-east-1' }, openai: { configured: false } };

const run = {
  id: 'run-1', status: 'review', version: 1, periodLabel: 'October 2026',
  periodStart: '2026-10-01T00:00:00.000Z', periodEnd: '2026-10-31T00:00:00.000Z',
  leadNotes: '', snapshot: { sections: [], notes: [] },
} as never;
const renderReview = () => render(
  <ReportReview run={run} canAuthor canShare={false} externalSharing={false} onChanged={jest.fn<AnyFn>()} />,
);

beforeEach(() => { jest.clearAllMocks(); });

describe('ReportReview: the draft provider', () => {
  it('one saved key: preselected, labelled "Org key", and named in the request', async () => {
    getOrgAIConfig.mockResolvedValue(orgConfig(ONE_KEY));
    draftReportSummary.mockResolvedValue({ success: true, data: { drafted: true, aiDraft: 'Drafted.' } });
    renderReview();
    const select = await screen.findByLabelText('AI provider for this draft');
    expect(select).toHaveValue('anthropic');
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['Anthropic — Org key']);
    fireEvent.click(screen.getByTestId('draft-summary-ai'));
    await waitFor(() => expect(draftReportSummary).toHaveBeenCalledWith('run-1', 'anthropic'));
  });

  it('several saved keys: nothing preselected, the button waits, a Bedrock key shows its region', async () => {
    getOrgAIConfig.mockResolvedValue(orgConfig(TWO_KEYS));
    draftReportSummary.mockResolvedValue({ success: true, data: { drafted: true, aiDraft: 'Drafted.' } });
    renderReview();
    const select = await screen.findByLabelText('AI provider for this draft');
    expect(select).toHaveValue('');
    expect(within(select).getByRole('option', { name: 'Amazon Bedrock — Org key · us-east-1' })).toBeInTheDocument();
    expect(within(select).queryByRole('option', { name: /OpenAI/ })).toBeNull();
    expect(screen.getByTestId('draft-summary-ai')).toBeDisabled();
    fireEvent.change(select, { target: { value: 'amazon-bedrock' } });
    expect(screen.getByTestId('draft-summary-ai')).toBeEnabled();
    fireEvent.click(screen.getByTestId('draft-summary-ai'));
    await waitFor(() => expect(draftReportSummary).toHaveBeenCalledWith('run-1', 'amazon-bedrock'));
  });

  it('no saved key: the admin message, no select and no button', async () => {
    getOrgAIConfig.mockResolvedValue(orgConfig({}));
    renderReview();
    expect(await screen.findByText(REPORT_NO_ORG_KEY_MESSAGE)).toBeInTheDocument();
    expect(screen.queryByLabelText('AI provider for this draft')).toBeNull();
    expect(screen.queryByTestId('draft-summary-ai')).toBeNull();
  });

  it('an unreadable AI config: says drafting is unavailable instead of offering a button that cannot name a key', async () => {
    getOrgAIConfig.mockRejectedValue(new Error('unreadable'));
    renderReview();
    expect(await screen.findByText(/AI providers could not be read/)).toBeInTheDocument();
    expect(screen.queryByTestId('draft-summary-ai')).toBeNull();
  });

  it('any other refusal shows the server\'s own message', async () => {
    getOrgAIConfig.mockResolvedValue(orgConfig(ONE_KEY));
    draftReportSummary.mockResolvedValue({ success: true, data: { drafted: false, reason: 'unavailable', message: 'server words' } });
    renderReview();
    fireEvent.click(await screen.findByTestId('draft-summary-ai'));
    expect(await screen.findByText('server words')).toBeInTheDocument();
  });

  it('a `no_org_key` refusal (the key was removed meanwhile) shows the admin message and withdraws the button', async () => {
    getOrgAIConfig.mockResolvedValue(orgConfig(ONE_KEY));
    draftReportSummary.mockResolvedValue({ success: true, data: { drafted: false, reason: 'no_org_key', message: 'server words' } });
    renderReview();
    fireEvent.click(await screen.findByTestId('draft-summary-ai'));
    expect(await screen.findByText(REPORT_NO_ORG_KEY_MESSAGE)).toBeInTheDocument();
    expect(screen.queryByTestId('draft-summary-ai')).toBeNull();
  });
});

describe('ReportDefinitionForm: AI provider for scheduled drafts', () => {
  const definition = {
    id: 'def-1', name: 'Weekly', template: 'weekly_delivery', sections: [], cadence: 'weekly', timezone: 'UTC',
    weekStart: 'monday', scope: { kind: 'org' }, recipients: [], autoSend: false, isActive: true, pausedReason: null,
    ownerId: 'u1', nextRunAt: null, lastRunAt: null, createdAt: '', updatedAt: '', aiProvider: 'openai',
  } as never;
  const renderForm = (def?: unknown) => render(
    <ReportDefinitionForm {...(def ? { definition: def as never } : {})} recipients={[]} canRollup canPublish onSaved={jest.fn<AnyFn>()} onCancel={jest.fn<AnyFn>()} />,
  );

  it('offers "None (no AI draft)" and the saved-key providers, and sends `aiProvider` on create', async () => {
    getOrgAIConfig.mockResolvedValue(orgConfig(TWO_KEYS));
    createReportDefinition.mockResolvedValue({ success: true, data: { definition: { id: 'def-2' } } });
    renderForm();
    const select = await screen.findByLabelText('AI provider for scheduled drafts');
    await waitFor(() => expect(within(select).getAllByRole('option')).toHaveLength(3));
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual([
      'None (no AI draft)', 'Anthropic — Org key', 'Amazon Bedrock — Org key · us-east-1',
    ]);
    expect(select).toHaveValue('');
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'Weekly' } });
    fireEvent.change(select, { target: { value: 'amazon-bedrock' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create report' }));
    await waitFor(() => expect(createReportDefinition).toHaveBeenCalled());
    expect(createReportDefinition.mock.calls[0]![0]).toMatchObject({ aiProvider: 'amazon-bedrock' });
  });

  it('sends `aiProvider: null` for None', async () => {
    getOrgAIConfig.mockResolvedValue(orgConfig(ONE_KEY));
    createReportDefinition.mockResolvedValue({ success: true, data: { definition: { id: 'def-2' } } });
    renderForm();
    await screen.findByRole('option', { name: 'Anthropic — Org key' });
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'Weekly' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create report' }));
    await waitFor(() => expect(createReportDefinition).toHaveBeenCalled());
    expect(createReportDefinition.mock.calls[0]![0]).toMatchObject({ aiProvider: null });
  });

  it('an edit that leaves a stale provider alone does not re-send it (the server would refuse the save)', async () => {
    getOrgAIConfig.mockResolvedValue(orgConfig(ONE_KEY));
    updateReportDefinition.mockResolvedValue({ success: true, data: { definition: { id: 'def-1' } } });
    renderForm(definition);
    await screen.findByTestId('ai-provider-stale');
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(updateReportDefinition).toHaveBeenCalled());
    expect(updateReportDefinition.mock.calls[0]![1]).not.toHaveProperty('aiProvider');
  });

  it('an unreadable AI config does not label the saved provider "no org key"', async () => {
    getOrgAIConfig.mockRejectedValue(new Error('unreadable'));
    renderForm(definition);
    const select = await screen.findByLabelText('AI provider for scheduled drafts');
    await waitFor(() => expect(getOrgAIConfig).toHaveBeenCalled());
    await waitFor(() => expect(within(select).getByRole('option', { name: 'OpenAI' })).toBeInTheDocument());
    expect(within(select).queryByRole('option', { name: /no org key/ })).toBeNull();
    expect(screen.queryByTestId('ai-provider-stale')).toBeNull();
  });

  it('warns when the saved provider no longer has an org key, and keeps it until changed', async () => {
    getOrgAIConfig.mockResolvedValue(orgConfig(ONE_KEY));
    updateReportDefinition.mockResolvedValue({ success: true, data: { definition: { id: 'def-1' } } });
    renderForm(definition);
    expect(await screen.findByText(/OpenAI no longer has an organization key, so scheduled drafts are refused until you choose one/)).toBeInTheDocument();
    const select = screen.getByLabelText('AI provider for scheduled drafts');
    expect(select).toHaveValue('openai');
    fireEvent.change(select, { target: { value: 'anthropic' } });
    expect(screen.queryByText(/no longer has an organization key/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(updateReportDefinition).toHaveBeenCalledWith('def-1', expect.objectContaining({ aiProvider: 'anthropic' })));
  });
});

describe('ReportReview: the stored AI draft and the reason for a missing one', () => {
  const withRun = (over: Record<string, unknown>) => {
    const onChanged = jest.fn<AnyFn>();
    render(<ReportReview run={{ ...(run as object), ...over } as never} canAuthor canShare={false} externalSharing={false} onChanged={onChanged} />);
    return onChanged;
  };

  it('offers a stored (scheduled) draft as its own block, and "Use AI draft" copies it into the notes', async () => {
    getOrgAIConfig.mockResolvedValue(orgConfig(ONE_KEY));
    withRun({ aiDraft: 'Success held at 91%.', aiDraftRefusal: null });
    const block = await screen.findByTestId('stored-ai-draft');
    expect(within(block).getByText('Success held at 91%.')).toBeInTheDocument();
    // Never pasted unasked: the notes box still holds the lead's own (empty) words.
    expect(screen.getByRole('textbox')).toHaveValue('');
    fireEvent.click(screen.getByTestId('use-ai-draft'));
    expect(screen.getByRole('textbox')).toHaveValue('Success held at 91%.');
    expect(screen.queryByTestId('stored-ai-draft')).toBeNull();
  });

  it('hides the block when the notes already say the same thing', async () => {
    getOrgAIConfig.mockResolvedValue(orgConfig(ONE_KEY));
    withRun({ aiDraft: 'Same words.', leadNotes: 'Same words.', aiDraftRefusal: null });
    await screen.findByLabelText('AI provider for this draft');
    expect(screen.queryByTestId('stored-ai-draft')).toBeNull();
  });

  it('"Dismiss" discards the stored draft on the server', async () => {
    getOrgAIConfig.mockResolvedValue(orgConfig(ONE_KEY));
    dismissReportAIDraft.mockResolvedValue({ success: true, data: { run: {} } });
    const onChanged = withRun({ aiDraft: 'Model text.', aiDraftRefusal: null });
    fireEvent.click(await screen.findByTestId('dismiss-ai-draft'));
    await waitFor(() => expect(dismissReportAIDraft).toHaveBeenCalledWith('run-1'));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it('says why there is no draft when the last attempt was refused', async () => {
    getOrgAIConfig.mockResolvedValue(orgConfig(ONE_KEY));
    withRun({ aiDraft: null, aiDraftRefusal: { reason: 'over_quota', message: 'Over the AI-call quota.' } });
    expect(await screen.findByText('No AI draft: Over the AI-call quota.')).toBeInTheDocument();
  });
});
