// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useCallback, useEffect, useRef, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { SideDrawer } from '@/components/ui/SideDrawer';
import { useAuthGuard } from '@/hooks/useAuthGuard';
import { useAIProviders } from '@/hooks/useAIProviders';
import api from '@/lib/api';
import type { AskAvailability, AskFeedbackReason, AskSource, AskTurn } from '@/lib/api/domains/ask';
import { useFeatures } from '@/hooks/useFeatures';
import { AskHelpTopics } from './AskHelpTopics';
import { clearTranscript, getTranscriptEpoch, loadTranscript, saveTranscript } from './transcript-store';
import { formatAIError, isAskScheduledOffError, streamEventError } from '@/lib/ai-errors';
import type { AIServedByInfo, AIUsageInfo } from '@/components/ui/AIServedBy';
import { useAIQuota } from '@/hooks/useAIQuota';
import { useAiDraftOutcome } from '@/hooks/useAiDraftOutcome';
import { aiKeySource, aiQuotaBlocked } from '@/lib/ai-quota';
import { useUnmountedRef } from '../../hooks/useUnmountedRef';
import type { Proposal } from './proposal';
import { persistable, settleStopped, type ChatMessage } from './ask-chat';
import { AskComposer } from './AskComposer';
import { AskConversation } from './AskConversation';
import { AskModelSettings } from './AskModelSettings';
import { useAskAvailability } from './useAskAvailability';
import { useProposalActions } from './useProposalActions';

/**
 * The "Ask" agent panel — a streaming chat grounded in the platform docs.
 * Opens from the topbar Ask action. Conversation state is client-side (the
 * transcript is sent back as history each turn, and kept in sessionStorage
 * across a drawer close — see transcript-store). The agent itself changes
 * nothing; a drafted proposal is applied only by the reader's own Apply,
 * through the same write routes (and permissions) as the dashboard.
 */

type UnavailableReason = Extract<AskAvailability, { available: false }>['reason'];

/**
 * What each why-unavailable reason allows. `temporary`: it passes by itself at
 * a window edge (the notice shows a clock). `rescuable`: an AI provider of the
 * reader's choosing (the organization's saved key or their own) gets around
 * it, because only the Platform model is missing. Not `disabled` (the org
 * turned AI off and the server refuses every key), and not `ask-scheduled-off`
 * or `disabled-by-deployment` (Ask itself is closed, whatever the key).
 */
const REASONS = {
  'own-key-only': { temporary: false, rescuable: true },
  'scheduled-off': { temporary: true, rescuable: true },
  'ask-scheduled-off': { temporary: true, rescuable: false },
  'disabled-by-deployment': { temporary: false, rescuable: false },
  disabled: { temporary: false, rescuable: false },
} as const satisfies Record<UnavailableReason, { temporary: boolean; rescuable: boolean }>;

export function AskPanel({ onClose }: { onClose: () => void }) {
  // Committing a proposal calls the SAME create route the dashboard's own button
  // does (`plugins:write` for POST /plugins/deploy-generated, `pipelines:write`
  // for POST /pipelines, `templates:write` for POST /pipeline-templates), so the
  // entitlement that opens this panel is not enough to show its Create action.
  const { can, isReadOnly } = useAuthGuard();
  // Whether this DEPLOYMENT offers the agent (ASK_AGENT_ENABLED via /config) or
  // help topics only. Runtime, because one prebuilt frontend image serves every
  // deploy target.
  const { askAgentEnabled } = useFeatures();
  // Same hook, same picker as the pipeline and plugin AI tabs: the Platform model
  // is the ask-agent service's own (`GET /ask-agent/providers`) and the default
  // while it is available; the BYOK providers follow, with the org's saved keys.
  const ai = useAIProviders(api.getAskProviders);
  // Forwarded to the agent's repo-analysis tool, never shown to the model, and
  // held only for this panel's lifetime — it is what lets "draft me a pipeline
  // for <private repo>" work at all.
  const [repoToken, setRepoToken] = useState('');
  // Seeded from sessionStorage, so closing the drawer keeps the conversation. The lazy initialiser matters: reading storage on every render
  // would be wasted work, and this must run before the first paint so the
  // transcript does not flash empty.
  const [messages, setMessages] = useState<ChatMessage[]>(() => loadTranscript<ChatMessage>());
  // The session generation this panel's transcript belongs to. A logout or org
  // switch bumps it (and clears storage); this panel must then never write its
  // old conversation back. The layout remounts the panel on identity change.
  const epochRef = useRef(getTranscriptEpoch());
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The reader chose "Use an AI provider" from the unavailable notice: show the
  // agent (with model settings open) even though the Platform model is off.
  const [byoKey, setByoKey] = useState(false);
  // The turn in flight: aborted by Stop and by closing the panel, so a quiet
  // stream (a slow provider, a git clone) stops at once rather than at its next event.
  const abortRef = useRef<AbortController | null>(null);
  // Set by Stop, so the turn's end reads as "stopped", not as a failure.
  const stoppedRef = useRef(false);
  // The transcript as of the last render, for the save on unmount.
  const messagesRef = useRef(messages);
  useEffect(() => { messagesRef.current = messages; }, [messages]);
  // The org's AI calls, read on open and after each turn, so "N left" is said
  // before a question is sent. A turn on the org's or a pasted key is not
  // charged, and an exhausted quota only blocks a turn on the platform's key.
  const { quota } = useAIQuota(busy);
  const keySource = aiKeySource(ai);
  const quotaBlocked = aiQuotaBlocked(quota?.summary, keySource);
  const scrollRef = useRef<HTMLDivElement>(null);
  // Set on unmount (panel close) so the in-flight stream loop stops iterating and
  // stops calling setState on a dead component; stopping iteration also aborts the
  // underlying SSE fetch (streamRequest's AbortController runs in its `finally`).
  const cancelledRef = useUnmountedRef();
  // What became of each proposal, for the AI usage report's acceptance rate
  // (feature `agent`): Apply → accepted, Dismiss → discarded, a newer proposal or
  // closing the panel with one pending → discarded. The hook tracks ONE draft, so
  // the message it belongs to is remembered here: applying an older proposal
  // after a newer one arrived is not credited to the newer one.
  const draftOutcome = useAiDraftOutcome();
  const pendingDraftIndex = useRef<number | null>(null);

  // Persisted when the panel settles, NOT on every token: `patchLast` fires once
  // per streamed chunk, and serializing the transcript that often would burn the
  // main thread during the one moment the user is watching it render.
  useEffect(() => {
    if (busy) return;
    if (epochRef.current !== getTranscriptEpoch()) return;
    saveTranscript(persistable(messages));
  }, [messages, busy]);

  // Closing the panel mid-turn: the settle-time save above never ran (the turn
  // was still busy), so save what is on screen now — a partial answer kept and
  // marked stopped — and abort the stream. Skipped after a session boundary.
  useEffect(() => () => {
    abortRef.current?.abort();
    if (epochRef.current !== getTranscriptEpoch()) return;
    saveTranscript(persistable(messagesRef.current.map(settleStopped)));
  }, []);

  // Which surface this drawer is: the agent, or help topics (see useAskAvailability).
  // Re-read at Ask's next window edge while the drawer is open (and on request).
  const { availability, refresh: refreshAvailability } = useAskAvailability(askAgentEnabled);
  // `available === false` EXPLICITLY, not `!available`. A payload that does not
  // carry the field (a proxy's generic envelope) would otherwise read as
  // unavailable and replace the assistant with a help page — failing CLOSED,
  // which is the opposite of what the probe promises everywhere else.
  const blocked = availability?.available === false ? availability : null;
  // A reason this panel does not know (a newer server) is neither: fail safe.
  const traits = blocked ? REASONS[blocked.reason] as { temporary: boolean; rescuable: boolean } | undefined : undefined;
  const providerRescuable = traits?.rescuable ?? false;
  const temporary = traits?.temporary ?? false;
  // A complete BYOK choice (an org-saved key, or one the reader typed — plus a
  // region for Amazon Bedrock) is what gets a turn past an unavailable Platform model.
  const ownProviderReady = ai.ready && ai.currentSource !== 'platform';
  const unavailable = blocked !== null && !(providerRescuable && ownProviderReady);
  // Nothing is sent until provider, model and key are complete.
  const sendBlocked = quotaBlocked || unavailable || !ai.ready;

  useEffect(() => {
    // Optional-chain the method: jsdom (and some older browsers) don't implement
    // Element.scrollTo — guard so streaming updates never throw in that environment.
    // `auto` (not `smooth`) avoids janky animation on every streamed token.
    scrollRef.current?.scrollTo?.({ top: scrollRef.current.scrollHeight, behavior: 'auto' });
  }, [messages]);

  const send = useCallback(async (raw: string) => {
    const query = raw.trim();
    // `isReadOnly` too: the turn is a POST that a read-only session is refused,
    // and the example prompts reach here without going through the composer.
    if (!query || busy || sendBlocked || isReadOnly) return;
    setError(null);
    setInput('');
    stoppedRef.current = false;
    const controller = new AbortController();
    abortRef.current = controller;

    // History = completed turns so far (exclude the new question).
    const history: AskTurn[] = messages
      .filter((m) => !m.pending)
      .map((m) => ({ role: m.role, content: m.content }));

    // Where this turn's assistant message will sit (after the question).
    const assistantIndex = messages.length + 1;
    setMessages((prev) => [
      ...prev,
      { role: 'user', content: query },
      { role: 'assistant', content: '', pending: true },
    ]);
    setBusy(true);

    /** Update the last (assistant) message. */
    const patchLast = (patch: Partial<ChatMessage>) =>
      setMessages((prev) => {
        const next = [...prev];
        const last = next[next.length - 1];
        if (last && last.role === 'assistant') next[next.length - 1] = { ...last, ...patch };
        return next;
      });

    try {
      let text = '';
      for await (const ev of api.askAgentStream(query, {
        history,
        // The choice is complete (`sendBlocked` covers `!ai.ready`): the Platform
        // model, or a BYOK provider with its org-saved key or the reader's own
        // (plus its region for Amazon Bedrock). Never a provider nobody picked.
        provider: ai.selectedProvider,
        model: ai.selectedModel,
        ...ai.credentials,
        ...(repoToken.trim() ? { repoToken: repoToken.trim() } : {}),
        signal: controller.signal,
      })) {
        // Panel closed or Stop pressed — stop iterating (aborts the fetch).
        if (cancelledRef.current || stoppedRef.current) break;
        if (ev.type === 'sources') {
          patchLast({ sources: (ev.data as AskSource[]) ?? [] });
        } else if (ev.type === 'proposal') {
          patchLast({ proposal: ev.data as Proposal });
          draftOutcome.offered('agent', ev.data, ev.draftId);
          pendingDraftIndex.current = assistantIndex;
        } else if (ev.type === 'token') {
          text += String(ev.data ?? '');
          patchLast({ content: text });
        } else if (ev.type === 'done') {
          const done = (ev.data ?? {}) as { servedBy?: AIServedByInfo; usage?: AIUsageInfo; toolUsage?: AIUsageInfo; slotsCharged?: number; incomplete?: ChatMessage['incomplete'] };
          patchLast({ servedBy: done.servedBy, usage: done.usage, toolUsage: done.toolUsage, slotsCharged: done.slotsCharged, incomplete: done.incomplete });
        } else if (ev.type === 'error') {
          // Carries the code/status/Retry-After, so it reads like an HTTP failure would.
          throw streamEventError(ev, 'The assistant failed to respond.');
        }
      }
      if (cancelledRef.current) return;
      if (stoppedRef.current) settleLast();
      else patchLast({ pending: false, content: text || 'No answer was generated.' });
    } catch (e) {
      if (cancelledRef.current) return;
      // Stopped by the reader: the abort is not a failure. Keep what streamed.
      if (stoppedRef.current) {
        settleLast();
        return;
      }
      setError(formatAIError(e, 'The assistant failed to respond.'));
      // Ask closed since the drawer last asked: follow it (help topics, Send blocked).
      if (isAskScheduledOffError(e)) refreshAvailability();
      // Nothing streamed: take the question back out of the transcript and put
      // it in the box, so a retry is one keypress. A partially-streamed answer —
      // or a proposal drafted before the failure, which is reviewable and
      // appliable on its own — is kept (the error shows below) and the question
      // is offered again too.
      setMessages((prev) => {
        const next = [...prev];
        const last = next[next.length - 1];
        if (last?.pending && !last.content && !last.proposal) {
          next.pop();
          if (next[next.length - 1]?.role === 'user') next.pop();
        } else if (last?.pending) {
          next[next.length - 1] = { ...last, pending: false };
        }
        return next;
      });
      setInput((current) => current || query);
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      if (!cancelledRef.current) setBusy(false);
    }

    /** End the turn as stopped: the partial answer stays, marked. */
    function settleLast() {
      setMessages((prev) => {
        const last = prev[prev.length - 1];
        return last?.pending ? [...prev.slice(0, -1), settleStopped(last)] : prev;
      });
    }
  }, [busy, sendBlocked, isReadOnly, messages, ai.selectedProvider, ai.selectedModel, ai.credentials, repoToken, cancelledRef, draftOutcome, refreshAvailability]);

  /** Stop the turn in flight, keeping what has streamed so far. */
  const stop = useCallback(() => {
    stoppedRef.current = true;
    abortRef.current?.abort();
  }, []);

  const { commitAllowed, commitProposal, dismissProposal } = useProposalActions({
    messages, setMessages, can, isReadOnly, draftOutcome, pendingDraftIndex,
  });

  // Rating an answer. Fire-and-forget on purpose: the verdict is recorded
  // locally the moment it is clicked, and a telemetry call that fails is not
  // something to interrupt a reader with.
  // `sources` comes from the CALLER, not from inside the updater: a state
  // updater is not guaranteed to have run by the time the next statement
  // executes (and runs twice under StrictMode), so reading them out of it sent
  // an empty list. The render site already has the message in hand.
  const rate = useCallback((index: number, rating: 'up' | 'down', sources: string[]) => {
    setMessages((prev) => prev.map((m, i) => (i === index ? { ...m, rated: rating } : m)));
    void api.sendAskFeedback({ kind: 'answer', rating, sources }).catch(() => { /* telemetry only */ });
  }, []);

  // The optional reason after a thumbs-down: its own record (the vote above is
  // already counted), from an allowlist — never free text.
  const giveReason = useCallback((index: number, reason: AskFeedbackReason, sources: string[]) => {
    setMessages((prev) => prev.map((m, i) => (i === index ? { ...m, ratedReason: reason } : m)));
    void api.sendAskFeedback({ kind: 'answer-reason', reason, sources }).catch(() => { /* telemetry only */ });
  }, []);

  // "Use an AI provider": open the agent with the model settings open and NO
  // provider preselected — the reader chooses one, with its org key or their own.
  const chooseProvider = () => {
    setByoKey(true);
    if (orgProvider) ai.setSelectedProvider(orgProvider.id);
    else if (ai.currentSource === 'platform') ai.setSelectedProvider('');
  };
  // The first provider the org saved a key for (availability names them while
  // the Platform model is off): offered by name, preselected in one click.
  const orgProvider = blocked?.orgProviders
    ?.map((id) => ai.providers.find((p) => p.id === id))
    .find((p): p is NonNullable<typeof p> => p !== undefined);

  // Help topics replace the agent only when there is nothing to lose: an
  // EMPTY conversation with no turn in flight. The probe can answer after the
  // reader has started (or the transcript was restored); swapping then hid the
  // conversation they were reading. An org with AI off is help-only outright —
  // the server refuses every turn, the reader's own key included.
  // "Use an AI provider" counts only while the reason is one a provider gets
  // around: Ask outside its own window (or turned off) opens for no key. A turn
  // already streaming when Ask closes is left to finish (only Send is blocked).
  const helpOnly = !askAgentEnabled || ai.aiDisabled
    || (blocked !== null && messages.length === 0 && !busy && (!byoKey || !providerRescuable));
  const disabledByOrg = blocked?.reason === 'disabled' || ai.aiDisabled;

  // NOT gated on the probe finishing. ASK_AGENT_ENABLED=false is known synchronously
  // (it rides /config, already loaded by the time a drawer can be opened), so
  // that case never flashes. Holding the agent body back for the probe would
  // instead put a round-trip in front of EVERY open to spare a brief composer
  // flash in the one case where the model is scheduled off — and that swap
  // explains itself, because it arrives with the reason.
  if (helpOnly) {
    return (
      <SideDrawer
        title={(
          <span className="inline-flex items-center gap-2">
            <Sparkles className="w-4 h-4" style={{ color: 'var(--pb-brand)' }} />
            Ask
          </span>
        )}
        subtitle={disabledByOrg ? 'AI is turned off for this organization · help topics' : 'Help topics · read-only'}
        ariaLabel="Ask the platform assistant"
        onClose={onClose}
      >
        <div className="flex flex-col h-full min-h-0">
          <AskHelpTopics
            notice={blocked?.message}
            temporary={temporary}
            onUseProvider={providerRescuable && !ai.aiDisabled ? chooseProvider : undefined}
            orgProviderName={orgProvider?.name}
            onClose={onClose}
          />
        </div>
      </SideDrawer>
    );
  }

  const lastMessage = messages.at(-1);

  return (
    <SideDrawer
      title={(
        <span className="inline-flex items-center gap-2">
          <Sparkles className="w-4 h-4" style={{ color: 'var(--pb-brand)' }} />
          Ask
        </span>
      )}
      subtitle="Grounded in the platform docs · the assistant only reads and drafts"
      ariaLabel="Ask the platform assistant"
      onClose={onClose}
    >
      <div className="flex flex-col h-full min-h-0">
        {/* Screen-reader status. The transcript itself is NOT a live region: it
            streams token by token, and announcing every fragment would talk over
            the user continuously. This announces the state changes that matter —
            when the assistant starts, and the finished answer once it settles.
            A failure is NOT repeated here: the conversation's alert announces it. */}
        <p className="sr-only" role="status" aria-live="polite">
          {busy
            ? 'Assistant is responding…'
            : !error && lastMessage?.role === 'assistant'
              ? `Assistant replied: ${lastMessage.content}`
              : ''}
        </p>

        <AskConversation
          scrollRef={scrollRef}
          messages={messages}
          error={error}
          notice={blocked ? { message: blocked.message, temporary } : null}
          sendBlocked={sendBlocked}
          isReadOnly={isReadOnly}
          noProviderHint={!ai.loading && !ai.selectedProvider ? (ai.platformNotice ?? '') : null}
          commitAllowed={commitAllowed}
          onSend={send}
          onRate={rate}
          onReason={giveReason}
          onCommit={commitProposal}
          onDismiss={dismissProposal}
          onClose={onClose}
        />

        <AskModelSettings ai={ai} repoToken={repoToken} onRepoTokenChange={setRepoToken} busy={busy} defaultOpen={byoKey || (!ai.loading && !ai.selectedProvider)} />

        <AskComposer
          input={input}
          onInputChange={setInput}
          onSend={send}
          onStop={stop}
          onClear={() => { draftOutcome.discarded(); pendingDraftIndex.current = null; setMessages([]); setError(null); clearTranscript(); }}
          hasMessages={messages.length > 0}
          busy={busy}
          sendBlocked={sendBlocked}
          unavailable={unavailable}
          isReadOnly={isReadOnly}
          quota={quota}
          keySource={keySource}
          onClose={onClose}
        />
      </div>
    </SideDrawer>
  );
}
