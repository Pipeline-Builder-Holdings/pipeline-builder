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
  /**
   * How the agent's repo-analysis tool reads a repository that can't be read
   * anonymously — the org's stored GitHub token, a CodeConnections connection
   * (`connectionArn`), or not at all — and the runner / region that reads it. The
   * person's choice in the create dialog, never shown to the model. Never with `repoToken`.
   */
  repoRead?: 'stored_token' | 'connection' | 'skip';
  connectionArn?: string;
  runnerId?: string;
  region?: string;
  /** Aborts the stream (see `streamRequest`). */
  signal?: AbortSignal;
}

/**
 * Whether the assistant can answer right now, from `GET /ask-agent/availability`.
 *
 * The panel asks BEFORE offering the question box, so a deployment whose
 * Platform model cannot serve opens straight into help topics instead of
 * inviting a question that will fail.
 *
 * The server PREDICTS this from configuration (the Platform model's switch and
 * schedule window) rather than probing the model, so `available: true` means
 * "no reason to think it is off" — a turn can still fail, and that failure
 * carries its own explanation.
 */
export type AskAvailability =
  | { readonly available: true }
  | {
    readonly available: false;
    readonly reason: AskUnavailableReason;
    /** A ready sentence for the user, with times already stated in the schedule's timezone. */
    readonly message: string;
    /** When the Platform model's window reopens (ISO time). Present for `scheduled-off` only. */
    readonly resumesAt?: string;
    /** Set (to `true`) for `own-key-only` / `scheduled-off`: a turn must name a provider and key. */
    readonly requiresProvider?: true;
  };

/**
 * Why the assistant cannot answer:
 * - `own-key-only`  — the platform has no model of its own (disabled): a
 *   provider must be chosen, with the organization's or the user's own key;
 * - `scheduled-off` — the Platform model is outside its window and returns by
 *   itself (`resumesAt`); a provider can be chosen meanwhile;
 * - `disabled`      — the organization's administrators turned AI off
 *   (`AI_DISABLED`); it returns only when one turns it back on in Settings;
 * - `unreachable`   — comes only from a live probe (`probe: true`) that found
 *   the self-hosted Platform model not answering.
 */
type AskUnavailableReason =
  | 'own-key-only'
  | 'scheduled-off'
  | 'disabled'
  | 'unreachable';

/**
 * "Ask" agent client — read-only, grounded how-to over the platform docs. Talks to
 * the `ask-agent` service via nginx (`/api/ask-agent/*`).
 */
export function askApi(core: ApiCore) {
  return {
    /**
     * Whether the assistant can answer right now on the Platform model. Cheap and
     * side-effect free: the server reads CONFIGURATION only (switch and window)
     * and never opens a socket to the model, so this neither wakes nor probes it.
     *
     * `probe: true` additionally has the server make one short live request to
     * the self-hosted Platform model (cached server-side for a few seconds);
     * `provider` asks about that provider instead of the predicted default.
     */
    getAskAvailability: async (opts: { probe?: boolean; provider?: string } = {}) => {
      const params = new URLSearchParams();
      if (opts.probe) params.set('probe', 'true');
      if (opts.provider) params.set('provider', opts.provider);
      const qs = params.toString();
      return core.request<ApiResponse<AskAvailability>>(`/api/ask-agent/availability${qs ? `?${qs}` : ''}`);
    },

    /**
     * Record a reader's verdict on an answer, or a help search that found
     * nothing. Fire-and-forget: the caller must not block or surface a failure,
     * because telemetry failing is not the reader's problem.
     *
     * Carries no free text — the server has nowhere to put a question or a
     * search term, by design.
     */
    sendAskFeedback: async (body:
      | { kind: 'answer'; rating: 'up' | 'down'; sources?: string[] }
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
        ...(opts.repoRead ? { repoRead: opts.repoRead } : {}),
        ...(opts.connectionArn ? { connectionArn: opts.connectionArn } : {}),
        ...(opts.runnerId ? { runnerId: opts.runnerId } : {}),
        ...(opts.region ? { region: opts.region } : {}),
      }, { signal: opts.signal });
    },
  };
}
