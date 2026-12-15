// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { incCounter, observe } from '@pipeline-builder/api-server';

/**
 * Who served a turn, as the metrics label it. `provider`/`model` are the RESOLVED
 * ones — never the request's `undefined`/'default', which hid which provider was
 * actually browning out. Both are bounded by the catalog (plus the deployment's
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
 * How a turn ended. `scheduled_off`: the Platform model is outside its window,
 * refused with 503 `PLATFORM_MODEL_SCHEDULED_OFF`. `ask_scheduled_off`: Ask is
 * outside its own window (`ASK_AGENT_SCHEDULE_*`), refused with 503
 * `ASK_SCHEDULED_OFF` before anything was resolved. Both are deliberate
 * settings, kept apart from `error` so an error-ratio alert does not page every
 * evening.
 */
export type AiOutcome = 'success' | 'error' | 'aborted' | 'scheduled_off' | 'ask_scheduled_off';

/**
 * Emit AI request metrics for one turn, so on-call can see provider brownouts and
 * spend. `key_source` lets the operator alerts watch the Platform model only: a
 * tenant's bad key must never page anyone.
 */
export function recordAi(route: string, served: AiMetricLabels, outcome: AiOutcome, startedAt: number): void {
  const provider = served.provider ?? 'unresolved';
  const model = served.model ?? 'unresolved';
  incCounter('ai_requests_total', { route, provider, model, outcome, key_source: served.keySource ?? 'unresolved' });
  if (outcome === 'success') {
    observe('ai_generation_duration_seconds', { route, provider, model }, (Date.now() - startedAt) / 1000);
  }
}

/**
 * Token accounting for one call. Labelled by the org's TIER and whose key paid,
 * not by org id: an org label would be a series per tenant, while tier × key source
 * answers the capacity question ("what is the free tier costing us on platform
 * keys?"). Per-ORG token totals live on the call's audit row instead, where they
 * can be queried per tenant without a Prometheus series each.
 */
export function recordAiTokens(
  route: string,
  served: AiMetricLabels & { tier?: string },
  tokens: { inputTokens: number; outputTokens: number; cachedInputTokens: number },
): void {
  const base = { route, provider: served.provider ?? 'unresolved', key_source: served.keySource ?? 'unknown', tier: served.tier ?? 'unknown' };
  incCounter('ai_tokens_total', { ...base, kind: 'input' }, tokens.inputTokens);
  incCounter('ai_tokens_total', { ...base, kind: 'output' }, tokens.outputTokens);
  if (tokens.cachedInputTokens > 0) incCounter('ai_tokens_total', { ...base, kind: 'cached_input' }, tokens.cachedInputTokens);
}

/** Token counts, as every AI call in this service reports them. */
export interface TurnTokens { inputTokens: number; outputTokens: number; cachedInputTokens: number }

/** `a + b`, field by field. */
export function addTokens(a: TurnTokens, b: TurnTokens): TurnTokens {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cachedInputTokens: a.cachedInputTokens + b.cachedInputTokens,
  };
}

/** No tokens. */
export const NO_TOKENS: TurnTokens = Object.freeze({ inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 });

/**
 * A reader's verdict on an answer.
 *
 * Low-cardinality on purpose: rating and whether the answer cited anything. The
 * WHICH — the docs involved — goes to the audit trail, where it can be queried
 * per organization; a Prometheus label per doc would multiply the series by the
 * size of the corpus.
 */
export function recordAskFeedback(rating: 'up' | 'down', grounded: boolean): void {
  incCounter('ask_feedback_total', { rating, grounded: String(grounded) });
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

/** Seconds from the turn's start to the first answer token (`ai_ttft_seconds`) — what the reader waits on. */
export function recordTtft(route: string, served: AiMetricLabels, startedAt: number): void {
  observe('ai_ttft_seconds', { route, provider: served.provider ?? 'unresolved', model: served.model ?? 'unresolved' }, (Date.now() - startedAt) / 1000);
}
