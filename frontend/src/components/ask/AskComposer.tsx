// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useRef } from 'react';
import Link from 'next/link';
import { BookOpen, Send, Square, Trash2 } from 'lucide-react';
import { AIQuotaHint } from '@/components/ui/AIQuotaHint';
import { ReadOnlyNotice, READ_ONLY_REASON } from '@/components/ui/ReadOnlyNotice';
import type { AIQuota } from '@/hooks/useAIQuota';

interface AskComposerProps {
  input: string;
  onInputChange: (value: string) => void;
  onSend: (question: string) => Promise<void>;
  /** End the turn in flight, keeping what has streamed so far. */
  onStop: () => void;
  /** End the conversation: drop the transcript (and any pending draft). */
  onClear: () => void;
  hasMessages: boolean;
  busy: boolean;
  /** Sending is not possible right now: quota spent, or the Platform model is unavailable. */
  sendBlocked: boolean;
  /** The Platform model — the only one Ask answers with — cannot answer: nothing typed here could be sent. */
  unavailable: boolean;
  /** The id of the notice saying why, while `unavailable`: the disabled box is described by it. */
  noticeId?: string;
  isReadOnly: boolean;
  quota: AIQuota | null;
  onClose: () => void;
}

/**
 * The Ask question box: quota and read-only notices, the textarea and
 * Send / Stop, Clear, and the help link.
 *
 * While a turn streams the textarea is `readOnly` + `aria-disabled`, NOT
 * `disabled`: a disabled control drops focus to the document body, so a
 * keyboard or screen-reader user who pressed Enter was thrown out of the
 * composer for every answer and had to find their way back.
 */
export function AskComposer({
  input, onInputChange, onSend, onStop, onClear, hasMessages, busy, sendBlocked, unavailable, noticeId, isReadOnly, quota, onClose,
}: AskComposerProps) {
  const boxRef = useRef<HTMLTextAreaElement>(null);
  const submit = () => {
    if (busy) return;
    void onSend(input);
    // A click on Send moves focus to the button, which then becomes Stop;
    // the composer is where the reader's next question goes.
    boxRef.current?.focus();
  };
  return (
    <form
      className="mt-3 pt-3 border-t border-default"
      onSubmit={(e) => { e.preventDefault(); submit(); }}
    >
      <ReadOnlyNotice show={isReadOnly} className="mb-2" />
      {/* Every turn runs on the Platform model, so it always draws on the org's AI calls. */}
      <AIQuotaHint quota={quota} keySource="platform" className="mb-2" />
      <div className="flex items-end gap-2">
        <textarea
          ref={boxRef}
          value={input}
          aria-label="Ask a question"
          onChange={(e) => onInputChange(e.target.value)}
          onKeyDown={(e) => {
            // Enter while an IME is composing confirms the CANDIDATE (Japanese,
            // Chinese, Korean input); sending then would send half a word.
            // keyCode 229 covers browsers that report the composing key that way.
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); }
          }}
          rows={2}
          placeholder={isReadOnly ? 'Unavailable in a read-only session' : 'Ask a question…'}
          readOnly={busy}
          aria-disabled={busy || undefined}
          // A read-only SESSION, or a model nobody can reach: nothing typed here can be sent.
          disabled={isReadOnly || unavailable}
          // A disabled control with no reason says nothing to a screen reader.
          aria-describedby={unavailable && noticeId ? noticeId : undefined}
          title={isReadOnly ? READ_ONLY_REASON : undefined}
          className="flex-1 resize-none rounded-lg border border-default bg-surface px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand disabled:opacity-60 read-only:opacity-60"
        />
        {busy ? (
          <button
            type="button"
            onClick={onStop}
            aria-label="Stop"
            title="Stop the answer"
            className="p-2 rounded-lg border border-default text-fg hover:text-danger"
          >
            <Square className="w-4 h-4" aria-hidden="true" />
          </button>
        ) : (
          <button
            type="submit"
            // A turn is POST /ask-agent/agent/stream, and `requireAuth` refuses every
            // non-GET under a read-only impersonation token — so the whole
            // assistant, documentation lookups included, is unavailable here.
            disabled={sendBlocked || isReadOnly || !input.trim()}
            title={isReadOnly ? READ_ONLY_REASON : undefined}
            aria-label="Send"
            className="p-2 rounded-lg text-white disabled:opacity-40"
            style={{ background: 'var(--pb-brand-solid)' }}
          >
            <Send className="w-4 h-4" aria-hidden="true" />
          </button>
        )}
      </div>
      <div className="mt-2 flex items-center justify-between gap-3 text-xs text-fg-muted">
        <span>The assistant only reads and drafts — you apply changes yourself</span>
        <div className="flex items-center gap-3">
          {hasMessages && (
            <button
              type="button"
              onClick={onClear}
              disabled={busy}
              className="inline-flex items-center gap-1 hover:text-brand disabled:opacity-40"
            >
              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" /> Clear
            </button>
          )}
          <Link href="/dashboard/help" onClick={onClose} className="inline-flex items-center gap-1 hover:text-brand">
            <BookOpen className="w-3.5 h-3.5" aria-hidden="true" /> Browse all help
          </Link>
        </div>
      </div>
    </form>
  );
}
