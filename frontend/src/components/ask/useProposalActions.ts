// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { Permission } from '@pipeline-builder/api-core/permissions';
import { useCallback, useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { useAiDraftOutcome } from '@/hooks/useAiDraftOutcome';
import { formatError } from '@/lib/constants';
import type { ChatMessage } from './ask-chat';
import type { Proposal } from './proposal';
import { requiredPermissions } from './proposal';
import { PartialApplyError, StaleDraftError, commitProposal as runCommit } from './proposal-commit';

interface ProposalActionsArgs {
  messages: ChatMessage[];
  setMessages: Dispatch<SetStateAction<ChatMessage[]>>;
  can: (perm: Permission) => boolean;
  isReadOnly: boolean;
  draftOutcome: ReturnType<typeof useAiDraftOutcome>;
  /** Index of the message whose proposal is the draft `draftOutcome` tracks. */
  pendingDraftIndex: MutableRefObject<number | null>;
}

/** Apply / Dismiss for the proposals in the Ask transcript, and who may apply them. */
export function useProposalActions({ messages, setMessages, can, isReadOnly, draftOutcome, pendingDraftIndex }: ProposalActionsArgs) {
  /**
   * Whether this viewer may commit this proposal — EVERY permission its route
   * (or routes: an org-settings change spans services) requires, not just one.
   *
   * `can()` is impersonation-aware, but only for permissions it classifies as
   * mutations — and one of these kinds FILES A REQUEST behind a read permission
   * (any member may request a compliance exemption). Every commit here is a
   * write, so the read-only-session check is applied to all of them rather than
   * left to each permission's own classification.
   */
  const commitAllowed = useCallback(
    (p: Proposal) => !isReadOnly && requiredPermissions(p).every((perm) => can(perm)),
    [can, isReadOnly],
  );

  // Cards with a commit in flight. A ref, not the `creating` status: that is
  // state, so a double click lands both calls before the button disables, and
  // a create kind committed twice is two pipelines.
  const committing = useRef(new Set<number>());

  // The transcript as of the last render, read through a ref so `commitProposal`
  // keeps one identity while answers stream: it is a prop of every memoized
  // bubble, and a callback that changed per token re-rendered them all.
  const messagesRef = useRef(messages);
  useEffect(() => { messagesRef.current = messages; }, [messages]);

  /** Commit a proposal via the normal write API (the user's own session). */
  const commitProposal = useCallback(async (index: number) => {
    const message = messagesRef.current[index];
    const p = message?.proposal;
    if (!p || committing.current.has(index)) return;
    // What an earlier partial apply of this proposal already wrote.
    const alreadyApplied = message?.proposalApplied ?? [];
    // Re-checked here, not only on the button: the write call would 403 anyway,
    // and a refused proposal should never look like a failed draft.
    if (!commitAllowed(p)) return;
    // Addressed by index AND proposal: the transcript can be cleared (and a new
    // answer land at the same index) while the write is in flight, and its
    // outcome belongs to this proposal, not to whatever sits there now.
    const patch = (u: Partial<ChatMessage>) => setMessages((prev) => prev.map((m, i) => (i === index && m.proposal === p ? { ...m, ...u } : m)));
    committing.current.add(index);
    patch({ proposalStatus: 'creating', proposalError: undefined });
    try {
      await runCommit(p, { skipSurfaces: alreadyApplied });
      patch({ proposalStatus: 'created' });
      if (pendingDraftIndex.current === index && messagesRef.current[index]?.proposal === p) {
        pendingDraftIndex.current = null;
        draftOutcome.accepted();
      }
    } catch (e) {
      // A stale draft is not a failed write — nothing was applied, and saying so
      // is the whole point of the re-read.
      patch({
        proposalStatus: e instanceof StaleDraftError ? 'stale' : 'error',
        proposalError: formatError(e, 'Failed to apply.'),
        // A partial apply: remember what landed so the retry skips it.
        ...(e instanceof PartialApplyError ? { proposalApplied: [...new Set([...alreadyApplied, ...e.applied])] } : {}),
      });
    } finally {
      committing.current.delete(index);
    }
  }, [setMessages, commitAllowed, draftOutcome, pendingDraftIndex]);

  /** Dismiss a proposal: its card goes, and a pending draft is reported discarded. */
  const dismissProposal = useCallback((index: number) => {
    setMessages((prev) => prev.map((m, i) => (i === index ? { ...m, proposal: undefined, proposalStatus: undefined, proposalError: undefined } : m)));
    if (pendingDraftIndex.current === index) {
      pendingDraftIndex.current = null;
      draftOutcome.discarded();
    }
  }, [setMessages, draftOutcome, pendingDraftIndex]);

  return { commitAllowed, commitProposal, dismissProposal };
}
