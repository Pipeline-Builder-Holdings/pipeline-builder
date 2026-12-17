// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Retrying a PARTIALLY applied org-settings proposal.
 *
 * The three settings surfaces are three services with no transaction between
 * them. When one lands and another fails, the landed one now holds the
 * proposed value — so a retry that re-checked it against the reviewed "from"
 * value refused the whole proposal as stale, and one that re-sent it wrote it
 * twice. The applied surfaces ride on the message and are skipped by both the
 * staleness check and the requests.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { act, renderHook } from '@testing-library/react';
import { useState } from 'react';
import type { AnyFn } from './helpers/mock-fn';
import { TEST_PROPOSAL_TOKEN, TEST_PROVENANCE } from './helpers/proposal-token';
import type { ChatMessage } from '../src/components/ask/ask-chat';
import type { Proposal } from '../src/components/ask/proposal';
import { PartialApplyError, commitProposal } from '../src/components/ask/proposal-commit';
import { useProposalActions } from '../src/components/ask/useProposalActions';

const getPluginSecurityNotifications = jest.fn<AnyFn>();
const updatePluginSecurityNotifications = jest.fn<AnyFn>();
const getComplianceNotificationPreference = jest.fn<AnyFn>();
const updateComplianceNotificationPreference = jest.fn<AnyFn>();

jest.mock('@/lib/api-cache', () => ({ __esModule: true, invalidate: { organizations: jest.fn() } }));
jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: {
    getPluginSecurityNotifications: (...a: unknown[]) => getPluginSecurityNotifications(...a),
    updatePluginSecurityNotifications: (...a: unknown[]) => updatePluginSecurityNotifications(...a),
    getComplianceNotificationPreference: (...a: unknown[]) => getComplianceNotificationPreference(...a),
    updateComplianceNotificationPreference: (...a: unknown[]) => updateComplianceNotificationPreference(...a),
  },
}));

const ORG_SETTINGS: Proposal = {
  kind: 'org-settings-edit',
  id: 'org-1',
  current: {
    'pluginSecurityNotifications.notifyRescan': true,
    'complianceNotifications.emailEnabled': false,
  },
  proposed: {
    'pluginSecurityNotifications.notifyRescan': false,
    'complianceNotifications.emailEnabled': true,
  },
};

/** The plugin-security surface reads back as `notifyRescan`. */
function pluginSecurityReads(notifyRescan: boolean) {
  getPluginSecurityNotifications.mockResolvedValue({ success: true, data: { preferences: { notifyRescan } } });
}

beforeEach(() => {
  jest.clearAllMocks();
  pluginSecurityReads(true);
  getComplianceNotificationPreference.mockResolvedValue({ success: true, data: { preference: { emailEnabled: false } } });
  updatePluginSecurityNotifications.mockResolvedValue({ success: true });
  updateComplianceNotificationPreference.mockRejectedValueOnce(new Error('403 forbidden'));
});

describe('commitProposal — partial apply', () => {
  it('throws PartialApplyError naming the surfaces that landed', async () => {
    const err = await commitProposal(ORG_SETTINGS, TEST_PROVENANCE).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PartialApplyError);
    expect((err as PartialApplyError).applied).toEqual(['pluginSecurityNotifications']);
    expect((err as Error).message).toMatch(/Applied 1 of 2.*Not applied: compliance notifications/);
  });

  it('a retry skipping the applied surface checks and sends only the rest', async () => {
    await commitProposal(ORG_SETTINGS, TEST_PROVENANCE).catch(() => {});
    // The landed surface now holds the proposed value.
    pluginSecurityReads(false);
    updateComplianceNotificationPreference.mockResolvedValue({ success: true });
    await commitProposal(ORG_SETTINGS, { ...TEST_PROVENANCE, skipSurfaces: ['pluginSecurityNotifications'] });
    expect(updatePluginSecurityNotifications).toHaveBeenCalledTimes(1);
    expect(updateComplianceNotificationPreference).toHaveBeenLastCalledWith({ emailEnabled: true }, TEST_PROVENANCE);
  });
});

describe('useProposalActions — retry after a partial apply', () => {
  it('remembers the applied surfaces on the message and the retry succeeds', async () => {
    const { result } = renderHook(() => {
      const [messages, setMessages] = useState<ChatMessage[]>([{ role: 'assistant', content: 'x', proposals: [{ proposal: ORG_SETTINGS, proposalToken: TEST_PROPOSAL_TOKEN }] }]);
      const actions = useProposalActions({
        messages, setMessages, can: () => true, isReadOnly: false,
        draftOutcomes: { accepted: jest.fn(), discarded: jest.fn() } as never,
      });
      return { messages, ...actions };
    });

    await act(async () => { await result.current.commitProposal(0, 0); });
    expect(result.current.messages[0]!.proposals![0]).toMatchObject({ status: 'error', applied: ['pluginSecurityNotifications'] });

    pluginSecurityReads(false);
    updateComplianceNotificationPreference.mockResolvedValue({ success: true });
    await act(async () => { await result.current.commitProposal(0, 0); });
    expect(result.current.messages[0]!.proposals![0]!.status).toBe('created');
    expect(updatePluginSecurityNotifications).toHaveBeenCalledTimes(1);
  });
});

describe('useProposalActions — the transcript changes under a commit in flight', () => {
  it('does not stamp the outcome on a different proposal now at the same index', async () => {
    let release: () => void = () => {};
    updatePluginSecurityNotifications.mockImplementation(() => new Promise((r) => { release = () => r({ success: true }); }));
    updateComplianceNotificationPreference.mockReset();
    updateComplianceNotificationPreference.mockResolvedValue({ success: true });
    const accepted = jest.fn();
    const OTHER: Proposal = { ...ORG_SETTINGS, id: 'org-2' };
    const { result } = renderHook(() => {
      const [messages, setMessages] = useState<ChatMessage[]>([{ role: 'assistant', content: 'x', proposals: [{ proposal: ORG_SETTINGS, proposalToken: TEST_PROPOSAL_TOKEN }] }]);
      const actions = useProposalActions({
        messages, setMessages, can: () => true, isReadOnly: false,
        draftOutcomes: { accepted, discarded: jest.fn() } as never,
      });
      return { messages, setMessages, ...actions };
    });

    let commit: Promise<void> = Promise.resolve();
    act(() => { commit = result.current.commitProposal(0, 0); });
    // Clear, and a new answer with a NEW proposal lands at index 0 before the write returns.
    act(() => { result.current.setMessages([{ role: 'assistant', content: 'y', proposals: [{ proposal: OTHER }] }]); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); release(); await commit; });

    expect(result.current.messages[0]!.proposals![0]!.status).toBeUndefined();
    expect(accepted).not.toHaveBeenCalled();
  });
});
