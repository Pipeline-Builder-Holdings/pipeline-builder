// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { AskFeedbackReason, AskSource } from '@/lib/api/domains/ask';
import type { AIServedByInfo, AIUsageInfo } from '@/components/ui/AIServedBy';
import type { Proposal } from './proposal';

/** One bubble of the Ask transcript (a question, or an answer and what came with it). */
export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  sources?: AskSource[];
  /** The reader's verdict, once given. Persisted with the transcript so it
   *  survives a drawer close and does not invite a second vote. */
  rated?: 'up' | 'down';
  /** The optional reason given after a thumbs-down (persisted like `rated`). */
  ratedReason?: AskFeedbackReason;
  /**
   * The answer drafted a proposal that was not kept across a drawer close (see
   * {@link persistable}): a boolean only, so the restored bubble can say why its
   * card is gone. No proposal value is stored.
   */
  hadProposal?: boolean;
  proposal?: Proposal;
  /** Commit state for a proposal on this message. `stale` is its own state: the
   *  live entity moved after the draft was reviewed, so NOTHING was written —
   *  that must not read as a failed write. */
  proposalStatus?: 'creating' | 'created' | 'error' | 'stale';
  proposalError?: string;
  /**
   * Org-settings surfaces that already landed in an earlier, PARTIAL apply of
   * this proposal. A retry skips them in both the staleness check (they now
   * hold the proposed value, so they would read as moved) and the requests (so
   * nothing is written twice).
   */
  proposalApplied?: string[];
  /** True while the assistant message is still streaming. */
  pending?: boolean;
  /** Who answered and what it cost — from the `done` event. */
  servedBy?: AIServedByInfo;
  usage?: AIUsageInfo;
  /** Tokens the turn's in-process tool generations spent (added to the footer's total). */
  toolUsage?: AIUsageInfo;
  /** `aiCalls` quota units the turn drew (0 when waived). */
  slotsCharged?: number;
  /**
   * The answer ended short (from the `done` event): cut at the output cap
   * (`length`), or out of agent steps while still working (`step-limit`).
   */
  incomplete?: 'length' | 'step-limit';
}

/**
 * The part of a transcript worth carrying across a drawer close.
 *
 * Deliberately NOT the whole message. Two things are dropped:
 *
 *   * `proposal` and its commit state. A draft is live session state — restoring
 *     one would show a "created" badge earned in a previous sitting, and the
 *     commit path re-reads the entity first anyway, so a restored card buys
 *     nothing. More importantly a proposal holds RAW field values: redaction is
 *     applied where it renders (`redactionFor`/`describeValue`), and the comment
 *     on that allowlist says it "admits no secret today … defence in depth".
 *     Persisting the raw object would quietly make that assumption load-bearing
 *     for STORAGE, so a later allowlist change could put a credential in
 *     sessionStorage with nothing nearby to say so.
 *   * `pending`, so a half-streamed bubble cannot come back as a stuck one.
 *
 * What remains is what a reader actually wants back: the questions, the answers,
 * their citations, and any verdict already given — plus `hadProposal`, a
 * boolean saying the answer drafted something, so the restored bubble explains
 * the missing card instead of looking broken.
 */
export function persistable(messages: readonly ChatMessage[]): ChatMessage[] {
  return messages
    .filter((m) => !m.pending && m.content)
    .map(({ role, content, sources, rated, ratedReason, proposal, hadProposal }) => ({
      role, content, sources, rated, ratedReason,
      ...(proposal || hadProposal ? { hadProposal: true } : {}),
    }));
}

/** Appended to an answer the reader stopped (or that a close cut short). */
const STOPPED_SUFFIX = ' (stopped)';

/**
 * A pending answer as it stands when its turn ends early: kept, with what
 * streamed so far and the stopped marker, rather than dropped — the reader
 * saw it, and it is the context their next question builds on.
 */
export function settleStopped(m: ChatMessage): ChatMessage {
  if (!m.pending) return m;
  return { ...m, pending: false, content: `${m.content}${STOPPED_SUFFIX}`.trimStart() };
}

/** Example questions offered on an empty transcript. */
export const EXAMPLES = [
  'How do I point my incident tooling at in-cluster Alertmanager?',
  'How do I generate a pipeline from a Git URL?',
  'What environment variables configure billing?',
];
