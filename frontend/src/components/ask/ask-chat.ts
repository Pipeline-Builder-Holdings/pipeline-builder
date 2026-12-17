// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { AskFeedbackReason } from '@pipeline-builder/api-core/ai-catalog';
import type { AskSource, AskTurn } from '@/lib/api/domains/ask';
import type { AIServedByInfo, AIUsageInfo } from '@/components/ui/AIServedBy';
import { PROPOSAL_META, type Proposal } from './proposal';

/**
 * One draft an answer produced, with its own commit state. A turn can draft
 * several (a pipeline and the plugin it needs, or a draft then a declined
 * one), and each stays a separate card until it is applied or dismissed.
 */
export interface ProposalEntry {
  proposal: Proposal;
  /** The single-use id the generator issued with it, for its draft outcome. */
  draftId?: string;
  /**
   * The signed proposal token ask-agent issued with it, sent back on every
   * write that commits it (`X-PB-Proposal-Token`). Not a credential (no route
   * accepts it as a bearer), but it lives only as long as its card: it is never
   * written to storage ({@link persistable} drops every entry) nor sent back as
   * history.
   */
  proposalToken?: string;
  /** Commit state. `stale` is its own state: the live entity moved after the
   *  draft was reviewed, so NOTHING was written — that must not read as a
   *  failed write. `expired` and `unverified` are the server's refusals of the
   *  draft's provenance: neither is fixed by applying again, so Apply stays
   *  disabled. */
  status?: 'creating' | 'created' | 'error' | 'stale' | 'expired' | 'unverified';
  error?: string;
  /**
   * Org-settings surfaces that already landed in an earlier, PARTIAL apply of
   * this proposal. A retry skips them in both the staleness check (they now
   * hold the proposed value, so they would read as moved) and the requests (so
   * nothing is written twice).
   */
  applied?: string[];
  /** After a create: where the new entity opens (a report's own deep link), in place of the kind's page. */
  createdHref?: string;
}

/** A stable React key per draft, by the proposal OBJECT (commit and dismiss address it the same way). */
const proposalKeys = new WeakMap<Proposal, number>();
let nextProposalKey = 0;

/**
 * The key a draft's card renders under. Not its position: dismissing a card
 * shifts every later one down, and an index key would hand a card's DOM state
 * (an open diff) to the draft that took its place.
 */
export function proposalKey(proposal: Proposal): number {
  let key = proposalKeys.get(proposal);
  if (key === undefined) {
    key = nextProposalKey++;
    proposalKeys.set(proposal, key);
  }
  return key;
}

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
  /** Every draft this answer produced, in the order they arrived. */
  proposals?: ProposalEntry[];
  /**
   * What the assistant is doing while the answer streams (a tool it is
   * running, or that the step failed). Live state only: never persisted.
   */
  activity?: string;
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
 *   * `proposals` and their commit state. A draft is live session state — restoring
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
    .map(({ role, content, sources, rated, ratedReason, proposals, hadProposal }) => ({
      role, content, sources, rated, ratedReason,
      ...((proposals?.length ?? 0) > 0 || hadProposal ? { hadProposal: true } : {}),
    }));
}

/** Appended to an answer the reader stopped (or that a close cut short). */
const STOPPED_SUFFIX = ' (stopped)';

/** What an answer that streamed no text says. The panel's, not the model's. */
export const NO_ANSWER = 'No answer was generated.';

/** The longest drafted name a history summary repeats. */
const SUMMARY_NAME_CHARS = 80;

/** "a pipeline", "an organization setting", from the card's own label. */
function kindPhrase(p: Proposal): string {
  const noun = (PROPOSAL_META[p.kind]?.label ?? 'Proposed draft').replace(/^Proposed /, '');
  return `${/^[aeiou]/i.test(noun) ? 'an' : 'a'} ${noun}`;
}

/** The name a CREATE draft carries, when it has one. */
function draftedName(p: Proposal): string | undefined {
  const pick = (rec: Record<string, unknown> | undefined, ...keys: string[]) => {
    for (const k of keys) if (typeof rec?.[k] === 'string' && rec[k]) return rec[k] as string;
    return undefined;
  };
  const name = p.kind === 'pipeline' ? pick(p.props, 'pipelineName', 'project')
    : p.kind === 'plugin' ? pick(p.config, 'name')
      : p.kind === 'template' ? pick(p.template, 'name')
        : p.target;
  return name ? name.slice(0, SUMMARY_NAME_CHARS) : undefined;
}

/** One draft as the history line names it: its kind, name and changed fields — never a value. */
function describeDraft(entry: ProposalEntry): string {
  const p = entry.proposal;
  const name = draftedName(p);
  const fields = p.changedFields?.length ? ` changing ${p.changedFields.join(', ')}` : '';
  const state = entry.status === 'created' ? ' (applied)' : '';
  return `${kindPhrase(p)}${name ? ` "${name}"` : ''}${fields}${state}`;
}

/**
 * The line an answer's drafts add to its history entry, or '' with none. A turn
 * whose only output was a draft otherwise gave the next turn nothing to work
 * from ("add a test stage to that draft"). Names, kinds and field NAMES only:
 * a draft's values (props, env, commands) stay in the browser.
 */
function proposalSummary(entries: readonly ProposalEntry[] | undefined): string {
  if (!entries?.length) return '';
  const drafted = entries.filter((e) => !e.proposal.error).map(describeDraft);
  const declined = entries.filter((e) => e.proposal.error).map((e) => kindPhrase(e.proposal));
  return [
    drafted.length ? `(Drafted for review: ${drafted.join('; ')}.)` : '',
    declined.length ? `(Could not draft: ${declined.join('; ')}.)` : '',
  ].filter(Boolean).join(' ');
}

/**
 * The transcript as the next turn's `history`: settled turns only, each
 * assistant turn without the panel's own markers ("(stopped)", "No answer was
 * generated.") and with its drafts summarized, and no turn that is then empty
 * (the service refuses an empty turn).
 */
export function askHistory(messages: readonly ChatMessage[]): AskTurn[] {
  const out: AskTurn[] = [];
  for (const m of messages) {
    if (m.pending) continue;
    let content = m.content;
    if (m.role === 'assistant') {
      if (content.endsWith(STOPPED_SUFFIX)) content = content.slice(0, -STOPPED_SUFFIX.length);
      if (content.trim() === NO_ANSWER || content.trim() === STOPPED_SUFFIX.trim()) content = '';
      content = [content.trim(), proposalSummary(m.proposals)].filter(Boolean).join('\n\n');
    }
    if (content.trim()) out.push({ role: m.role, content });
  }
  return out;
}

/**
 * A pending answer as it stands when its turn ends early: kept, with what
 * streamed so far and the stopped marker, rather than dropped — the reader
 * saw it, and it is the context their next question builds on.
 */
export function settleStopped(m: ChatMessage): ChatMessage {
  if (!m.pending) return m;
  return { ...m, pending: false, activity: undefined, content: `${m.content}${STOPPED_SUFFIX}`.trimStart() };
}

/** Example questions offered on an empty transcript. */
export const EXAMPLES = [
  'How do I point my incident tooling at in-cluster Alertmanager?',
  'How do I generate a pipeline from a Git URL?',
  'What environment variables configure billing?',
];
