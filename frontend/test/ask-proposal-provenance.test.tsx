// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Signed provenance on the commit path.
 *
 * ask-agent signs a proposal token beside each draft's id; the confirm path
 * sends it back with the proposer header on EVERY write of that draft, and the
 * receiving route verifies it. What the browser owes that contract:
 *  - a draft with no token is never sent half-marked: it is refused here,
 *    before anything is read or written, as unverifiable;
 *  - the token reaches every write, including each surface of an org-settings
 *    apply and the retry after a partial one (one token, reused);
 *  - the server's PROPOSAL_EXPIRED is the expired card ("This draft expired;
 *    ask again") with Apply disabled, PROPOSAL_UNVERIFIED a clear error that is
 *    not retryable, and a 503 an ordinary error that is.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { act, render, renderHook, screen } from '@testing-library/react';
import { useState } from 'react';
import type { AnyFn } from './helpers/mock-fn';
import type { ChatMessage, ProposalEntry } from '../src/components/ask/ask-chat';
import type { Proposal } from '../src/components/ask/proposal';
import { commitProposal } from '../src/components/ask/proposal-commit';
import {
  PROPOSAL_EXPIRED_MESSAGE, PROPOSAL_UNVERIFIED_MESSAGE, ProposalProvenanceError,
} from '../src/components/ask/proposal-provenance';
import { ProposalCard } from '../src/components/ask/ProposalCard';
import { useProposalActions } from '../src/components/ask/useProposalActions';
import { ApiError } from '../src/lib/api/errors';
import { TEST_PROPOSAL_TOKEN, TEST_PROVENANCE } from './helpers/proposal-token';

const getPipelineById = jest.fn<AnyFn>();
const updatePipeline = jest.fn<AnyFn>();
const createPipeline = jest.fn<AnyFn>();
const getReportDefinition = jest.fn<AnyFn>();
const updateReportDefinition = jest.fn<AnyFn>();
const getPluginSecurityNotifications = jest.fn<AnyFn>();
const updatePluginSecurityNotifications = jest.fn<AnyFn>();
const getComplianceNotificationPreference = jest.fn<AnyFn>();
const updateComplianceNotificationPreference = jest.fn<AnyFn>();

jest.mock('@/lib/api-cache', () => ({
  __esModule: true,
  invalidate: { pipelines: jest.fn(), plugins: jest.fn(), organizations: jest.fn(), reportDefinitions: jest.fn() },
}));
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getPipelineById: (...a: unknown[]) => getPipelineById(...a),
    updatePipeline: (...a: unknown[]) => updatePipeline(...a),
    createPipeline: (...a: unknown[]) => createPipeline(...a),
    getReportDefinition: (...a: unknown[]) => getReportDefinition(...a),
    updateReportDefinition: (...a: unknown[]) => updateReportDefinition(...a),
    getPluginSecurityNotifications: (...a: unknown[]) => getPluginSecurityNotifications(...a),
    updatePluginSecurityNotifications: (...a: unknown[]) => updatePluginSecurityNotifications(...a),
    getComplianceNotificationPreference: (...a: unknown[]) => getComplianceNotificationPreference(...a),
    updateComplianceNotificationPreference: (...a: unknown[]) => updateComplianceNotificationPreference(...a),
  },
}));

const EDIT: Proposal = {
  kind: 'pipeline-edit',
  id: 'p1',
  current: { pipelineName: 'web-ci' },
  proposed: { pipelineName: 'web-ci-v2' },
  changedFields: ['pipelineName'],
};

const CREATE: Proposal = { kind: 'pipeline', props: { project: 'web' } };

const ORG_SETTINGS: Proposal = {
  kind: 'org-settings-edit',
  id: 'org-1',
  current: { 'pluginSecurityNotifications.notifyRescan': true, 'complianceNotifications.emailEnabled': false },
  proposed: { 'pluginSecurityNotifications.notifyRescan': false, 'complianceNotifications.emailEnabled': true },
};

/** The server's refusal of a proposal whose token is past its lifetime. */
const expired = () => new ApiError('This draft expired; ask again.', 400, 'PROPOSAL_EXPIRED');
/** The server's refusal of a missing, forged or mismatched token. */
const unverified = () => new ApiError('This change could not be verified as the Ask draft it claims to be, so nothing was applied. Ask again.', 400, 'PROPOSAL_UNVERIFIED');

beforeEach(() => {
  jest.clearAllMocks();
  getPipelineById.mockResolvedValue({ success: true, data: { pipeline: { pipelineName: 'web-ci' } } });
  updatePipeline.mockResolvedValue({ success: true });
  createPipeline.mockResolvedValue({ success: true });
  getPluginSecurityNotifications.mockResolvedValue({ success: true, data: { preferences: { notifyRescan: true } } });
  getComplianceNotificationPreference.mockResolvedValue({ success: true, data: { preference: { emailEnabled: false } } });
  updatePluginSecurityNotifications.mockResolvedValue({ success: true });
  updateComplianceNotificationPreference.mockResolvedValue({ success: true });
});

describe('commitProposal — a draft with no proposal token', () => {
  for (const [name, p] of [['an edit', EDIT], ['a create', CREATE], ['org settings', ORG_SETTINGS], ['a report edit', { kind: 'report-edit', id: 'd1' } as Proposal]] as const) {
    it(`refuses ${name} as unverified before reading or writing anything`, async () => {
      for (const token of [undefined, '']) {
        const err = await commitProposal(p, { proposalToken: token }).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(ProposalProvenanceError);
        expect(err).toMatchObject({ reason: 'unverified', message: PROPOSAL_UNVERIFIED_MESSAGE });
      }
      for (const fn of [getPipelineById, updatePipeline, createPipeline, getReportDefinition, updateReportDefinition,
        getPluginSecurityNotifications, updatePluginSecurityNotifications, getComplianceNotificationPreference, updateComplianceNotificationPreference]) {
        expect(fn).not.toHaveBeenCalled();
      }
    });
  }
});

describe('commitProposal — the token on every write', () => {
  it('an edit and a create send it', async () => {
    await commitProposal(EDIT, { proposalToken: TEST_PROPOSAL_TOKEN });
    expect(updatePipeline).toHaveBeenCalledWith('p1', { pipelineName: 'web-ci-v2' }, TEST_PROVENANCE);
    await commitProposal(CREATE, { proposalToken: TEST_PROPOSAL_TOKEN });
    expect(createPipeline).toHaveBeenCalledWith(expect.objectContaining({ project: 'web' }), TEST_PROVENANCE);
  });

  it('org settings send the ONE token on each surface, and again on the retry after a partial apply', async () => {
    updateComplianceNotificationPreference.mockRejectedValueOnce(new Error('403 forbidden'));
    await commitProposal(ORG_SETTINGS, { proposalToken: TEST_PROPOSAL_TOKEN }).catch(() => {});
    getPluginSecurityNotifications.mockResolvedValue({ success: true, data: { preferences: { notifyRescan: false } } });
    await commitProposal(ORG_SETTINGS, { proposalToken: TEST_PROPOSAL_TOKEN, skipSurfaces: ['pluginSecurityNotifications'] });
    expect(updatePluginSecurityNotifications.mock.calls).toEqual([[{ notifyRescan: false }, TEST_PROVENANCE]]);
    expect(updateComplianceNotificationPreference.mock.calls).toEqual([
      [{ emailEnabled: true }, TEST_PROVENANCE],
      [{ emailEnabled: true }, TEST_PROVENANCE],
    ]);
  });

  it('an org-settings apply the server finds expired stops there, and says which surfaces landed', async () => {
    // Surfaces apply in the allowlist's order: compliance notifications first.
    updatePluginSecurityNotifications.mockRejectedValueOnce(expired());
    const err = await commitProposal(ORG_SETTINGS, { proposalToken: TEST_PROPOSAL_TOKEN }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProposalProvenanceError);
    expect(err).toMatchObject({ reason: 'expired', applied: ['complianceNotifications'] });
    expect((err as Error).message).toBe(`Applied 1 of 2 settings groups. ${PROPOSAL_EXPIRED_MESSAGE}`);
  });

  it('an org-settings apply refused on its FIRST surface writes no other', async () => {
    updateComplianceNotificationPreference.mockRejectedValueOnce(unverified());
    const err = await commitProposal(ORG_SETTINGS, { proposalToken: TEST_PROPOSAL_TOKEN }).catch((e: unknown) => e);
    expect(err).toMatchObject({ reason: 'unverified', applied: [], message: PROPOSAL_UNVERIFIED_MESSAGE });
    expect(updatePluginSecurityNotifications).not.toHaveBeenCalled();
  });
});

/** The hook over a one-card transcript, with live state. */
function actionsFor(entry: ProposalEntry) {
  return renderHook(() => {
    const [messages, setMessages] = useState<ChatMessage[]>([{ role: 'assistant', content: 'x', proposals: [entry] }]);
    const actions = useProposalActions({
      messages, setMessages, can: () => true, isReadOnly: false,
      draftOutcomes: { accepted: jest.fn(), discarded: jest.fn() } as never,
    });
    return { messages, ...actions };
  });
}

describe('useProposalActions — provenance refusals', () => {
  it('passes the entry\'s own token to the write', async () => {
    const { result } = actionsFor({ proposal: CREATE, draftId: 'd-1', proposalToken: TEST_PROPOSAL_TOKEN });
    await act(async () => { await result.current.commitProposal(0, 0); });
    expect(createPipeline).toHaveBeenCalledWith(expect.anything(), TEST_PROVENANCE);
    expect(result.current.messages[0]!.proposals![0]!.status).toBe('created');
  });

  it('PROPOSAL_EXPIRED marks the card expired, and a second click sends nothing', async () => {
    createPipeline.mockRejectedValueOnce(expired());
    const { result } = actionsFor({ proposal: CREATE, proposalToken: TEST_PROPOSAL_TOKEN });
    await act(async () => { await result.current.commitProposal(0, 0); });
    expect(result.current.messages[0]!.proposals![0]).toMatchObject({ status: 'expired', error: PROPOSAL_EXPIRED_MESSAGE });
    await act(async () => { await result.current.commitProposal(0, 0); });
    expect(createPipeline).toHaveBeenCalledTimes(1);
  });

  it('PROPOSAL_UNVERIFIED is a clear error that is not retried', async () => {
    createPipeline.mockRejectedValueOnce(unverified());
    const { result } = actionsFor({ proposal: CREATE, proposalToken: TEST_PROPOSAL_TOKEN });
    await act(async () => { await result.current.commitProposal(0, 0); });
    expect(result.current.messages[0]!.proposals![0]).toMatchObject({ status: 'unverified', error: PROPOSAL_UNVERIFIED_MESSAGE });
    await act(async () => { await result.current.commitProposal(0, 0); });
    expect(createPipeline).toHaveBeenCalledTimes(1);
  });

  it('a draft that arrived without a token is unverified on Apply, with nothing sent', async () => {
    const { result } = actionsFor({ proposal: CREATE, draftId: 'd-1' });
    await act(async () => { await result.current.commitProposal(0, 0); });
    expect(result.current.messages[0]!.proposals![0]).toMatchObject({ status: 'unverified', error: PROPOSAL_UNVERIFIED_MESSAGE });
    expect(createPipeline).not.toHaveBeenCalled();
  });

  it('a 503 (the key bundle could not be read) is an ordinary error, and Apply can be retried', async () => {
    createPipeline.mockRejectedValueOnce(new ApiError('Service temporarily unavailable', 503, 'SERVICE_UNAVAILABLE'));
    const { result } = actionsFor({ proposal: CREATE, proposalToken: TEST_PROPOSAL_TOKEN });
    await act(async () => { await result.current.commitProposal(0, 0); });
    expect(result.current.messages[0]!.proposals![0]!.status).toBe('error');
    await act(async () => { await result.current.commitProposal(0, 0); });
    expect(createPipeline).toHaveBeenCalledTimes(2);
    expect(result.current.messages[0]!.proposals![0]!.status).toBe('created');
  });
});

describe('ProposalCard — expired and unverified', () => {
  const card = (status: ProposalEntry['status'], error: string) => render(
    <ProposalCard
      proposal={CREATE}
      status={status}
      error={error}
      commitAllowed={() => true}
      isReadOnly={false}
      onCommit={jest.fn()}
      onDismiss={jest.fn()}
      onClose={jest.fn()}
    />,
  );

  it('an expired draft says so, with Apply disabled and Dismiss still offered', () => {
    card('expired', PROPOSAL_EXPIRED_MESSAGE);
    expect(screen.getByTestId('ask-expired')).toHaveTextContent('This draft expired; ask again.');
    expect(screen.getByRole('button', { name: /Create pipeline/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Dismiss' })).toBeEnabled();
  });

  it('an unverified draft says why, with Apply disabled', () => {
    card('unverified', PROPOSAL_UNVERIFIED_MESSAGE);
    expect(screen.getByRole('alert')).toHaveTextContent(PROPOSAL_UNVERIFIED_MESSAGE);
    expect(screen.getByRole('button', { name: /Create pipeline/i })).toBeDisabled();
  });

  it('an ordinary error leaves Apply enabled for a retry', () => {
    card('error', 'Service temporarily unavailable');
    expect(screen.getByRole('button', { name: /Create pipeline/i })).toBeEnabled();
  });
});
