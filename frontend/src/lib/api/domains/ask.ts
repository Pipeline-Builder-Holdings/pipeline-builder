// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { ApiCore } from '../core';
import type { AIProvidersResponseData } from '@/lib/ai-constants';
import type { ApiResponse } from '@/types';
import type { AiDraftFeature, AiDraftOutcome } from '@pipeline-builder/api-core/ai-catalog';
import { boundAskHistory } from '@/lib/ask-history';

/**
 * A documentation source the "Ask" answer was grounded in — one per retrieved
 * CHUNK, so one doc can arrive several times (the panel shows one row per `doc`).
 */
export interface AskSource {
  /** The chunk id, e.g. `authentication.md#setting-up-sso`. */
  id: string;
  /** The file, relative to `docs/`, e.g. `authentication.md` or `plugins/README.md`. */
  doc: string;
  title?: string;
  /**
   * The docs-site path with the chunk's anchor and no extension, e.g.
   * `docs/authentication#setting-up-sso`; a folder README ends in `/` before
   * the anchor (`docs/plugins/#catalog`, `docs/#intro`).
   */
  url: string;
}

/** A prior conversation turn sent back for multi-turn context (client-held in v1). */
export interface AskTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface AskStreamOptions {
  provider?: string;
  model?: string;
  apiKey?: string;
  /** The AWS region of a BYOK Amazon Bedrock `apiKey` (required with one; never otherwise). */
  providerRegion?: string;
  history?: AskTurn[];
  /** Private-repo token for the agent's repo-analysis tool (never shown to the model). */
  repoToken?: string;
  /** Aborts the stream (see `streamRequest`). */
  signal?: AbortSignal;
}

/**
 * Why a reader marked an answer "not helpful" — an allowlist (the server's
 * `AskFeedbackSchema` takes these values only), so no free text is sent.
 * `unanswered` = "Didn't answer".
 */
export type AskFeedbackReason = 'wrong' | 'outdated' | 'unanswered';

/**
 * Whether the assistant can answer right now, from `GET /ask-agent/availability`.
 *
 * The panel asks BEFORE offering the question box, so a deployment whose
 * Platform model cannot serve opens straight into help topics instead of
 * inviting a question that will fail.
 *
 * The server PREDICTS this from configuration (the org's AI switch, Ask's own
 * schedule window and the Platform model's) rather than probing the model, so
 * `available: true` means "no reason to think it is off" — a turn can still
 * fail, and that failure carries its own explanation.
 */
export type AskAvailability =
  | {
    readonly available: true;
    /** When Ask's own window closes (ISO). Present only while a scheduled window is open. */
    readonly closesAt?: string;
    /** The org's `aiCalls` are spent: a Platform-model question would be refused (429). */
    readonly aiCallsExhausted?: boolean;
  }
  | {
    readonly available: false;
    readonly reason: AskUnavailableReason;
    /** A ready sentence for the user, with times already stated in the schedule's timezone. */
    readonly message: string;
    /** When the window that closed reopens (ISO): Ask's for `ask-scheduled-off`, the Platform model's for `scheduled-off`. */
    readonly resumesAt?: string;
    /** True for `own-key-only` / `scheduled-off` (a turn must name a provider and key); false for `ask-scheduled-off` and `disabled-by-deployment`. */
    readonly requiresProvider?: boolean;
    /** Provider ids the organization has saved a key for, present only while a provider would help. */
    readonly orgProviders?: readonly string[];
    /** The org's `aiCalls` are spent: a Platform-model question would be refused (429). */
    readonly aiCallsExhausted?: boolean;
  };

/**
 * Why the assistant cannot answer:
 * - `own-key-only`  — the platform has no model of its own (disabled): a
 *   provider must be chosen, with the organization's or the user's own key;
 * - `scheduled-off` — the Platform model is outside its window and returns by
 *   itself (`resumesAt`); a provider can be chosen meanwhile;
 * - `disabled`      — the organization's administrators turned AI off
 *   (`AI_DISABLED`); it returns only when one turns it back on in Settings;
 * - `ask-scheduled-off` — Ask itself is outside its own window
 *   (`ASK_AGENT_SCHEDULE_*`); no provider or key opens it, and it returns by itself
 *   (`resumesAt`). Help topics stay available.
 * - `disabled-by-deployment` — the deployment turned Ask off
 *   (`ASK_AGENT_ENABLED=false` on ask-agent); outranks every other reason, and no
 *   provider or key opens it. Help topics stay available.
 */
type AskUnavailableReason =
  | 'disabled-by-deployment'
  | 'ask-scheduled-off'
  | 'own-key-only'
  | 'scheduled-off'
  | 'disabled';

/**
 * "Ask" agent client — read-only, grounded how-to over the platform docs. Talks to
 * the `ask-agent` service via nginx (`/api/ask-agent/*`).
 */
export function askApi(core: ApiCore) {
  return {
    /**
     * Whether the assistant can answer right now. Cheap and side-effect free:
     * the server reads CONFIGURATION only (the AI switch, Ask's window and the
     * Platform model's).
     */
    getAskAvailability: async () =>
      core.request<ApiResponse<AskAvailability>>('/api/ask-agent/availability'),

    /**
     * Record a reader's verdict on an answer, the optional reason given after
     * a thumbs-down (`answer-reason`, a separate record so the vote is counted
     * once), or a help search that found nothing. Fire-and-forget: the caller must not block or surface a failure,
     * because telemetry failing is not the reader's problem.
     *
     * Carries no free text — the server has nowhere to put a question or a
     * search term, by design.
     */
    sendAskFeedback: async (body:
      | { kind: 'answer'; rating: 'up' | 'down'; sources?: string[] }
      | { kind: 'answer-reason'; reason: AskFeedbackReason; sources?: string[] }
      | { kind: 'help-search-miss' }) => {
      return core.request<ApiResponse<{ recorded: boolean }>>('/api/ask-agent/feedback', { method: 'POST', body: JSON.stringify(body) });
    },

    /**
     * Record what the user did with one AI-generated draft (accepted, edited
     * then accepted, or discarded) for the AI usage report's acceptance rate.
     * Carries the feature, the outcome and the single-use `draftId` the
     * generator issued with the draft — no draft, no prompt. Fire-and-forget
     * like the feedback above: the caller never blocks on it.
     */
    recordAiDraftOutcome: async (feature: AiDraftFeature, outcome: AiDraftOutcome, draftId: string) => {
      return core.request<ApiResponse<{ recorded: boolean }>>('/api/ask-agent/draft-outcome', { method: 'POST', body: JSON.stringify({ feature, outcome, draftId }) });
    },

    /** List the AI providers (and their models) configured on the ask-agent service. */
    getAskProviders: async () => {
      return core.request<ApiResponse<AIProvidersResponseData>>('/api/ask-agent/providers');
    },

    /**
     * Stream a tool-calling agent turn — the assistant can answer how-to questions
     * AND draft resources (pipelines). Yields `token`, `sources`, `tool-call`, and
     * `proposal` events (a proposal is a DRAFT the user confirms; nothing is created
     * until the user commits it via the normal create API).
     */
    askAgentStream: async function* (query: string, opts: AskStreamOptions = {}) {
      yield* core.streamRequest('/api/ask-agent/agent/stream', {
        query,
        ...(opts.provider ? { provider: opts.provider } : {}),
        ...(opts.model ? { model: opts.model } : {}),
        ...(opts.apiKey ? { apiKey: opts.apiKey } : {}),
        ...(opts.providerRegion ? { providerRegion: opts.providerRegion } : {}),
        ...(opts.history ? { history: boundAskHistory(opts.history) } : {}),
        ...(opts.repoToken ? { repoToken: opts.repoToken } : {}),
      }, { signal: opts.signal });
    },
  };
}
