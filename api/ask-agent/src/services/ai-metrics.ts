// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { AITokenUsage } from '@pipeline-builder/ai-core';
import { aiRequestCode, incCounter, observe, recordAiRequest, recordAiRequestTokens } from '@pipeline-builder/api-server';

import type { AskFeedbackRating, AskFeedbackReason } from '../request-schema.js';

/**
 * Who served a turn, as the metrics label it. `provider`/`model` are the RESOLVED
 * ones — never the request's `undefined`/'default', which would hide which
 * provider is browning out. Both are bounded by the catalog (plus the deployment's
 * Platform model), so the cardinality is the catalog's size. `'unresolved'` marks
 * a turn that failed before any provider was chosen (AI off, no provider named
 * while the Platform model is unavailable).
 */
export interface AiMetricLabels {
  provider?: string;
  model?: string;
  /** Whose key served it (`platform` | `org` | `request`) — the `key_source` label. */
  keySource?: string;
}

/**
 * How a turn ended. Besides `success`, `error` and `aborted`, the deliberate
 * settings and limits a turn can run into, each kept apart from `error` so an
 * error-ratio alert does not page every evening:
 *  - `ask_disabled`: the deployment turned Ask off (`ASK_AGENT_ENABLED=false`),
 *    503 `ASK_DISABLED` before anything was resolved;
 *  - `ask_no_platform_model`: the deployment has no Platform model, the only one
 *    Ask answers with (the same 503 `ASK_DISABLED`);
 *  - `ai_disabled`: the org's administrators switched AI off (403 `AI_DISABLED`);
 *  - `ask_scheduled_off`: outside Ask's own window (`ASK_AGENT_SCHEDULE_*`) or the
 *    Platform model's, 503 `ASK_SCHEDULED_OFF` before anything was resolved;
 *  - `scheduled_off`: the Platform model's window closed at a delegated generator
 *    (503 `PLATFORM_MODEL_SCHEDULED_OFF`);
 *  - `quota_denied`: the turn's `aiCalls` reservation was refused (429, or 503
 *    when quota could not be reached) — the model was resolved, nothing was sent.
 */
export type AiOutcome =
  | 'success' | 'error' | 'aborted' | 'scheduled_off' | 'ask_scheduled_off' | 'ask_disabled' | 'ask_no_platform_model' | 'ai_disabled' | 'quota_denied';

/**
 * Emit AI request metrics for one turn, so on-call can see provider brownouts and
 * spend: api-server's `recordAiRequest`, the shape pipeline and plugin generations
 * emit too. `key_source` lets the operator alerts watch the Platform model only (a
 * tenant's bad key must never page anyone); `code` is `none` unless the turn
 * failed, else the bounded code of `error` (`RATE_LIMIT_EXCEEDED`, `TIMEOUT`,
 * `AI_OUTPUT_INVALID`, …; `unknown` without one).
 */
export function recordAi(route: string, served: AiMetricLabels, outcome: AiOutcome, startedAt: number, error?: unknown): void {
  recordAiRequest(route, served, outcome, startedAt, aiRequestCode(outcome !== 'success' && outcome !== 'aborted', error));
}

/**
 * Token accounting for one call (api-server `recordAiRequestTokens`). Labelled by
 * the org's TIER and whose key paid, not by org id: an org label would be a series
 * per tenant, while tier × key source answers the capacity question ("what is the
 * free tier costing us on platform keys?"). Per-ORG token totals live on the
 * call's audit row instead, where they can be queried per tenant without a
 * Prometheus series each.
 */
export function recordAiTokens(
  route: string,
  served: AiMetricLabels & { tier?: string },
  tokens: AITokenUsage,
): void {
  recordAiRequestTokens(route, served, tokens);
}

/** `a + b`, field by field. */
export function addTokens(a: AITokenUsage, b: AITokenUsage): AITokenUsage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cachedInputTokens: a.cachedInputTokens + b.cachedInputTokens,
  };
}

/** No tokens. */
export const NO_TOKENS: AITokenUsage = Object.freeze({ inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 });

/**
 * A reader's verdict on an answer.
 *
 * Low-cardinality on purpose: rating and whether the answer cited anything. The
 * WHICH — the docs involved — goes to the audit trail, where it can be queried
 * per organization; a Prometheus label per doc would multiply the series by the
 * size of the corpus.
 */
export function recordAskFeedback(rating: AskFeedbackRating, grounded: boolean): void {
  incCounter('ask_feedback_total', { rating, grounded: String(grounded) });
}

/**
 * The reason a reader gave after a thumbs-down (`ask_feedback_reason_total`):
 * one bounded label from the request schema's ASK_FEEDBACK_REASONS allowlist. The docs
 * involved go to the audit trail, like the vote's.
 */
export function recordAskFeedbackReason(reason: AskFeedbackReason): void {
  incCounter('ask_feedback_reason_total', { reason });
}

/**
 * A help search that returned nothing.
 *
 * A COUNT only. The query text is what would make this directly actionable, and
 * it is user-entered text this service deliberately never records (see
 * `remote-audit-actions.ts`). The rate is still the signal worth having: a rise
 * means the corpus has drifted from what people are asking, and the audit trail
 * of rated answers says where to look.
 */
export function recordHelpSearchMiss(): void {
  incCounter('help_search_miss_total', {});
}

/**
 * How many doc chunks one retrieval grounded a turn in (`ask_retrieval_hits`),
 * and a separate count of retrievals that found NOTHING
 * (`ask_retrieval_empty_total`) — the answer then had no documentation to stand
 * on, which is the corpus gap worth alerting on.
 */
export function recordRetrieval(route: string, hits: number): void {
  observe('ask_retrieval_hits', { route }, hits);
  if (hits === 0) incCounter('ask_retrieval_empty_total', { route });
}

/** How one agent tool call ended: a result, a result that declined (`error` set), or a thrown error. */
export type ToolCallOutcome = 'ok' | 'declined' | 'error';

/**
 * One agent tool call settled (`ask_tool_calls_total{tool,outcome}`), and how
 * long it ran (`ask_tool_duration_seconds{tool,outcome}`) when its start was seen.
 */
export function recordToolCall(tool: string, outcome: ToolCallOutcome, startedAt?: number): void {
  incCounter('ask_tool_calls_total', { tool, outcome });
  if (startedAt !== undefined) observe('ask_tool_duration_seconds', { tool, outcome }, (Date.now() - startedAt) / 1000);
}

/** Why a turn ended without a whole answer: cut at the output cap, or out of agent steps while still calling tools. */
export type TurnIncomplete = 'length' | 'step-limit';

/** A turn that ended short (`ask_turn_incomplete_total{route,reason}`). */
export function recordTurnIncomplete(route: string, reason: TurnIncomplete): void {
  incCounter('ask_turn_incomplete_total', { route, reason });
}

/** Seconds from the turn's start to the first answer token (`ai_ttft_seconds`) — what the reader waits on. */
export function recordTtft(route: string, served: AiMetricLabels, startedAt: number): void {
  observe('ai_ttft_seconds', { route, provider: served.provider ?? 'unresolved', model: served.model ?? 'unresolved' }, (Date.now() - startedAt) / 1000);
}
