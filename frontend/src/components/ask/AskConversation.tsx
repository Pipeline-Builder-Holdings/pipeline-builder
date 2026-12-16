// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { memo, useLayoutEffect, useRef, type Ref } from 'react';
import { AlertTriangle, Check, Clock, Copy, Sparkles, ThumbsUp, ThumbsDown, X } from 'lucide-react';
import { useCopyToClipboard } from '@/hooks/useCopyToClipboard';
import { COPY_FEEDBACK_RESET_MS } from '@/lib/constants';
import type { AskFeedbackReason } from '@/lib/api/domains/ask';
import { AIServedBy } from '@/components/ui/AIServedBy';
import { READ_ONLY_REASON } from '@/components/ui/ReadOnlyNotice';
import { AskAnswer } from './AskAnswer';
import { AskSources, sourcesByDoc } from './AskSources';
import { EXAMPLES, type ChatMessage } from './ask-chat';
import type { Proposal } from './proposal';
import { ProposalCard } from './ProposalCard';

interface AskConversationProps {
  /** The scrolling transcript element (the panel keeps it pinned to the newest token). */
  scrollRef: Ref<HTMLDivElement>;
  messages: ChatMessage[];
  /** The turn's failure, shown under the transcript. */
  error: string | null;
  /**
   * Why the platform's model cannot answer right now, when it cannot — shown
   * ABOVE the conversation, which stays readable (the availability answer can
   * arrive after the reader has started, or with a restored transcript).
   */
  notice?: { message: string; temporary: boolean } | null;
  /** Sending is not possible right now (quota spent, or the Platform model is unavailable). */
  sendBlocked: boolean;
  isReadOnly: boolean;
  commitAllowed: (p: Proposal) => boolean;
  onSend: (question: string) => void;
  onRate: (index: number, rating: 'up' | 'down', sources: string[]) => void;
  /** The optional reason chosen after a thumbs-down. */
  onReason: (index: number, reason: AskFeedbackReason, sources: string[]) => void;
  /** Apply draft `k` of message `index`. */
  onCommit: (index: number, k: number) => void;
  onDismiss: (index: number, k: number) => void;
  onClose: () => void;
}

/**
 * The id of the why-Ask-cannot-answer notice above the conversation; the
 * composer's question box points `aria-describedby` at it while it is disabled.
 */
export const ASK_NOTICE_ID = 'ask-unavailable-notice';

/**
 * Why Ask cannot answer right now, above a conversation that stays readable.
 * A status region (announced politely), and focusable: when it appears because
 * the window closed under the reader, the question box they were typing in is
 * disabled — which drops focus — so focus moves here instead of to the page.
 */
function UnavailableNotice({ message, temporary }: { message: string; temporary: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const active = document.activeElement;
    const lost = !active || active === document.body || (active instanceof HTMLTextAreaElement && active.disabled);
    if (lost) ref.current?.focus();
  }, [message]);
  return (
    <div
      ref={ref}
      id={ASK_NOTICE_ID}
      role="status"
      tabIndex={-1}
      className="flex items-start gap-2 rounded-lg border border-default bg-surface-muted px-3 py-2 text-sm text-fg-muted focus:outline-none focus:ring-2 focus:ring-brand"
    >
      {temporary
        ? <Clock className="w-4 h-4 mt-0.5 shrink-0 text-warning" aria-hidden="true" />
        : <Sparkles className="w-4 h-4 mt-0.5 shrink-0 text-fg-subtle" aria-hidden="true" />}
      <span>{message}</span>
    </div>
  );
}

/** The optional reasons offered after a thumbs-down, in display order. */
const REASONS: ReadonlyArray<{ value: AskFeedbackReason; label: string }> = [
  { value: 'wrong', label: 'Wrong' },
  { value: 'outdated', label: 'Outdated' },
  { value: 'unanswered', label: "Didn't answer" },
];

/** Copies a settled answer's text; says Copied / Failed briefly. */
function CopyAnswerButton({ text }: { text: string }) {
  const { state, copy } = useCopyToClipboard(COPY_FEEDBACK_RESET_MS);
  const Icon = state === 'copied' ? Check : state === 'failed' ? X : Copy;
  return (
    <button
      type="button"
      onClick={() => { void copy(text); }}
      aria-label="Copy answer"
      title={state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy failed' : 'Copy answer'}
      className="p-1 rounded text-fg-muted hover:text-fg transition-colors"
    >
      <Icon className="w-3.5 h-3.5" aria-hidden="true" />
    </button>
  );
}

interface AskMessageProps {
  message: ChatMessage;
  index: number;
  isReadOnly: boolean;
  commitAllowed: (p: Proposal) => boolean;
  onRate: (index: number, rating: 'up' | 'down', sources: string[]) => void;
  onReason: (index: number, reason: AskFeedbackReason, sources: string[]) => void;
  onCommit: (index: number, k: number) => void;
  onDismiss: (index: number, k: number) => void;
  onClose: () => void;
}

/**
 * One bubble of the transcript. Memoized: every streamed token replaces the
 * LAST message only, and the panel's callbacks are stable, so a settled bubble
 * — with its sources, footer and proposal diff — is not re-rendered per token.
 */
const AskMessage = memo(function AskMessageBubble({ message: m, index: i, isReadOnly, commitAllowed, onRate, onReason, onCommit, onDismiss, onClose }: AskMessageProps) {
  // Feedback names the cited DOCS, one per doc — the doc is what gets fixed.
  const ratedDocs = () => sourcesByDoc(m.sources ?? []).map((s) => s.doc);
  return (
    <div className={m.role === 'user' ? 'flex justify-end' : 'flex justify-start'}>
      <div
        className={
          m.role === 'user'
            ? 'max-w-[85%] rounded-2xl px-3 py-2 text-sm text-white'
            : 'max-w-[95%] rounded-2xl px-3 py-2 text-sm bg-surface-muted text-fg'
        }
        style={m.role === 'user' ? { background: 'var(--pb-brand-solid)' } : undefined}
      >
        {/* A settled answer renders its Markdown; a streaming one stays plain
            text until it settles, so a half-open code fence does not flicker. */}
        {m.role === 'assistant' && !m.pending && m.content ? (
          <AskAnswer content={m.content} />
        ) : (
          <div className="whitespace-pre-wrap break-words">
            {m.content}
            {m.pending && <span className="inline-block w-2 h-4 ml-0.5 align-text-bottom animate-pulse bg-current opacity-60" />}
          </div>
        )}
        {/* What the assistant is doing while a tool runs — a delegated draft can
            take minutes, and a blank bubble for that long reads as hung. */}
        {m.role === 'assistant' && m.pending && m.activity && (
          <p className="mt-1 text-2xs text-fg-muted" data-testid="ask-activity">{m.activity}</p>
        )}
        {m.role === 'assistant' && m.hadProposal && !m.proposals?.length && (
          <p className="mt-1 text-2xs text-fg-subtle">
            The draft from this answer isn&apos;t kept after closing Ask — ask again to re-draft it.
          </p>
        )}
        {m.role === 'assistant' && !m.pending && m.incomplete && (
          <p className="mt-1 text-2xs text-fg-subtle">
            Answer cut short. Ask a narrower question, or ask for the rest in a new message.
          </p>
        )}
        {m.sources && m.sources.length > 0 && (
          <AskSources sources={m.sources} onNavigate={onClose} />
        )}
        {m.role === 'assistant' && !m.pending && <AIServedBy servedBy={m.servedBy} usage={m.usage} toolUsage={m.toolUsage} aiCalls={m.slotsCharged} className="mt-1" />}
        {/* Whether the answer was any good — the one thing the turn cannot
            tell us about itself. Shown once the answer has settled, so it never
            appears beside a half-streamed sentence. */}
        {m.role === 'assistant' && !m.pending && m.content && (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <CopyAnswerButton text={m.content} />
            {m.rated ? (
              <span className="text-2xs text-fg-muted inline-flex items-center gap-1">
                <Check className="w-3 h-3" aria-hidden="true" />
                Thanks — noted.
              </span>
            ) : (
              <>
                <span className="text-2xs text-fg-muted">Was this helpful?</span>
                <button
                  type="button"
                  onClick={() => onRate(i, 'up', ratedDocs())}
                  aria-label="This answer was helpful"
                  className="p-1 rounded text-fg-muted hover:text-success-strong transition-colors"
                >
                  <ThumbsUp className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => onRate(i, 'down', ratedDocs())}
                  aria-label="This answer was not helpful"
                  className="p-1 rounded text-fg-muted hover:text-danger transition-colors"
                >
                  <ThumbsDown className="w-3.5 h-3.5" />
                </button>
              </>
            )}
            {m.rated === 'down' && !m.ratedReason && (
              <div role="group" aria-label="What was wrong?" className="flex flex-wrap items-center gap-1">
                {REASONS.map((r) => (
                  <button
                    key={r.value}
                    type="button"
                    onClick={() => onReason(i, r.value, ratedDocs())}
                    className="px-2 py-0.5 rounded-full border border-default text-2xs text-fg-muted hover:border-brand hover:text-brand transition-colors"
                  >
                    {r.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        {/* One card per draft the answer produced, in the order they arrived. */}
        {m.proposals?.map((entry, k) => (
          <ProposalCard
            // Position is identity here: drafts only append, and a dismissed
            // one is removed together with every later key re-rendering.
            key={k}
            proposal={entry.proposal}
            status={entry.status}
            error={entry.error}
            commitAllowed={commitAllowed}
            isReadOnly={isReadOnly}
            onCommit={() => onCommit(i, k)}
            onDismiss={() => onDismiss(i, k)}
            onClose={onClose}
          />
        ))}
      </div>
    </div>
  );
});

/** The Ask transcript: the availability notice, example prompts, the bubbles, and the turn's error. */
export function AskConversation({
  scrollRef, messages, error, notice, sendBlocked, isReadOnly, commitAllowed, onSend, onRate, onReason, onCommit, onDismiss, onClose,
}: AskConversationProps) {
  return (
    <div ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto space-y-4 pr-1">
      {notice && <UnavailableNotice message={notice.message} temporary={notice.temporary} />}

      {messages.length === 0 && (
        <div className="text-sm text-fg-muted space-y-3">
          <p>Ask how to use the platform — deployments, pipelines, plugins, billing, and more.</p>
          <div className="space-y-2">
            {EXAMPLES.map((ex) => (
              <button
                key={ex}
                type="button"
                onClick={() => onSend(ex)}
                disabled={sendBlocked || isReadOnly}
                title={isReadOnly ? READ_ONLY_REASON : undefined}
                className="block w-full text-left px-3 py-2 rounded-lg border border-default hover:border-brand hover:text-brand transition-colors disabled:opacity-50 disabled:hover:border-default disabled:hover:text-fg-muted"
              >
                {ex}
              </button>
            ))}
          </div>
        </div>
      )}

      {messages.map((m, i) => (
        <AskMessage
          // Index keys are right here: the transcript only ever appends, and a
          // message's identity IS its position (proposal actions address it by index).
          key={i}
          message={m}
          index={i}
          isReadOnly={isReadOnly}
          commitAllowed={commitAllowed}
          onRate={onRate}
          onReason={onReason}
          onCommit={onCommit}
          onDismiss={onDismiss}
          onClose={onClose}
        />
      ))}

      {error && (
        <div role="alert" className="flex items-start gap-2 text-sm text-danger">
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

    </div>
  );
}
