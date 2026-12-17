// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { Permission } from '@pipeline-builder/api-core/permissions';
import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from 'react';
import type { useAiDraftOutcomes } from '@/hooks/useAiDraftOutcome';
import { formatError } from '@/lib/constants';
import type { ChatMessage, ProposalEntry } from './ask-chat';
import type { Proposal } from './proposal';
import { requiredPermissions } from './proposal';
import { PartialApplyError, StaleDraftError, commitProposal as runCommit } from './proposal-commit';
import { provenanceRefusal } from './proposal-provenance';

interface ProposalActionsArgs {
  messages: ChatMessage[];
  setMessages: Dispatch<SetStateAction<ChatMessage[]>>;
  can: (perm: Permission) => boolean;
  isReadOnly: boolean;
  /** What became of each draft, tracked under its own draft id. */
  draftOutcomes: ReturnType<typeof useAiDraftOutcomes>;
}

/**
 * Replace the entry holding `proposal` on message `index`, leaving every other
 * message and entry as it is. Addressed by the proposal OBJECT, not by its
 * position: the transcript can be cleared (and a new answer land at the same
 * index) while a write is in flight, and a sibling card can be dismissed —
 * the outcome belongs to this proposal, not to whatever sits there now.
 */
function patchEntry(
  prev: ChatMessage[],
  index: number,
  proposal: Proposal,
  update: (e: ProposalEntry) => ProposalEntry | null,
): ChatMessage[] {
  return prev.map((m, i) => {
    if (i !== index || !m.proposals?.some((e) => e.proposal === proposal)) return m;
    const proposals = m.proposals.flatMap((e) => {
      if (e.proposal !== proposal) return [e];
      const next = update(e);
      return next ? [next] : [];
    });
    return { ...m, proposals };
  });
}

/** Apply / Dismiss for the proposals in the Ask transcript, and who may apply them. */
export function useProposalActions({ messages, setMessages, can, isReadOnly, draftOutcomes }: ProposalActionsArgs) {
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

  // Proposals with a commit in flight or done. A ref, not the `creating` status:
  // that is state, so a double click lands both calls before the button
  // disables, and a create kind committed twice is two pipelines. A committed
  // proposal stays in the set, so a click before the card re-renders without
  // its button writes nothing either; a failed one leaves it, to be retried —
  // unless its provenance was refused, which no retry can fix.
  const committing = useRef(new WeakSet<Proposal>());

  // The transcript as of the last render, read through a ref so `commitProposal`
  // keeps one identity while answers stream: it is a prop of every memoized
  // bubble, and a callback that changed per token re-rendered them all.
  const messagesRef = useRef(messages);
  useEffect(() => { messagesRef.current = messages; }, [messages]);

  /** Commit draft `k` of message `index` via the normal write API (the user's own session). */
  const commitProposal = useCallback(async (index: number, k: number) => {
    const entry = messagesRef.current[index]?.proposals?.[k];
    const p = entry?.proposal;
    if (!entry || !p || committing.current.has(p)) return;
    // What an earlier partial apply of this proposal already wrote.
    const alreadyApplied = entry.applied ?? [];
    // Re-checked here, not only on the button: the write call would 403 anyway,
    // and a refused proposal should never look like a failed draft.
    if (!commitAllowed(p)) return;
    const patch = (u: Partial<ProposalEntry>) => setMessages((prev) => patchEntry(prev, index, p, (e) => ({ ...e, ...u })));
    committing.current.add(p);
    patch({ status: 'creating', error: undefined });
    try {
      const outcome = await runCommit(p, { proposalToken: entry.proposalToken, skipSurfaces: alreadyApplied });
      patch({ status: 'created', ...(outcome.href ? { createdHref: outcome.href } : {}) });
      // Credited only while the draft is still on screen: a conversation
      // cleared under the write already reported it discarded.
      if (messagesRef.current[index]?.proposals?.some((e) => e.proposal === p)) draftOutcomes.accepted(entry.draftId);
    } catch (e) {
      // An expired or unverifiable draft: its own state, and Apply stays off.
      const refused = provenanceRefusal(e);
      // What an apply wrote before it failed (org settings only).
      const landed = e instanceof PartialApplyError ? e.applied : refused?.applied ?? [];
      patch({
        // A stale draft is not a failed write — nothing was applied, and saying
        // so is the whole point of the re-read.
        status: refused ? refused.reason : e instanceof StaleDraftError ? 'stale' : 'error',
        error: refused ? refused.message : formatError(e, 'Failed to apply.'),
        // A partial apply: remember what landed so the retry skips it.
        ...(landed.length > 0 ? { applied: [...new Set([...alreadyApplied, ...landed])] } : {}),
      });
      if (!refused) committing.current.delete(p);
    }
  }, [setMessages, commitAllowed, draftOutcomes]);

  /** Dismiss draft `k` of message `index`: its card goes, and the draft is reported discarded. */
  const dismissProposal = useCallback((index: number, k: number) => {
    const entry = messagesRef.current[index]?.proposals?.[k];
    if (!entry) return;
    setMessages((prev) => patchEntry(prev, index, entry.proposal, () => null));
    draftOutcomes.discarded(entry.draftId);
  }, [setMessages, draftOutcomes]);

  return { commitAllowed, commitProposal, dismissProposal };
}
