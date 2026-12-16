// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { aiErrorCode } from '@pipeline-builder/api-core';

/**
 * Who served an AI call, as the metrics label it: the RESOLVED provider and model
 * (bounded by the catalog plus the deployment's Platform model) and whose key paid
 * (`platform` | `org` | `request`). Each is `unresolved` for a call that failed
 * before a provider was chosen.
 */
export interface AiRequestLabels {
  provider?: string;
  model?: string;
  keySource?: string;
}

/** Token counts, as every AI call reports them (ai-core `AITokenUsage`). */
export interface AiRequestTokens {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
}

/**
 * The `code` label of a settled call: `none` for one that did not fail (a success,
 * or a client that left), `unknown` for a failure with no error to read, else
 * api-core {@link aiErrorCode} (an `ErrorCode`, or `TIMEOUT`). Bounded: never a
 * message, never a provider's free text.
 */
export function aiRequestCode(failed: boolean, error?: unknown): string {
  if (!failed) return 'none';
  return error === undefined ? 'unknown' : aiErrorCode(error);
}

/** Where the AI request metrics are written (api-server's own `incCounter` / `observe` by default). */
export interface AiRequestMetricSink {
  incCounter: (name: string, labels: Record<string, string>, value?: number) => void;
  observe: (name: string, labels: Record<string, string>, value: number) => void;
}

/** The AI request emitters, over a sink. */
export interface AiRequestMetrics {
  /**
   * `ai_requests_total{route,provider,model,outcome,key_source,code}` for one AI
   * call, and `ai_generation_duration_seconds` for a success — THE shape every
   * generating service emits (ask-agent's turns, pipeline and plugin's
   * `AiGenerationRun`), so a label change is made once. `key_source` lets the
   * operator alerts watch the Platform model only (a tenant's bad key must never
   * page anyone); `code` tells a throttle from a timeout from an unusable answer
   * ({@link aiRequestCode}).
   */
  recordAiRequest(route: string, served: AiRequestLabels, outcome: string, startedAt: number, code: string): void;
  /**
   * `ai_tokens_total{route,provider,key_source,tier,kind}` for one call. Labelled by
   * the org's TIER, never its id (per-org totals live on the audit rows);
   * `cached_input` only when there was some.
   */
  recordAiRequestTokens(route: string, served: AiRequestLabels & { tier?: string }, tokens: AiRequestTokens): void;
}

/** The AI request emitters over `sink` (a test passes its own spies). */
export function createAiRequestMetrics(sink: AiRequestMetricSink): AiRequestMetrics {
  return {
    recordAiRequest(route, served, outcome, startedAt, code) {
      const provider = served.provider ?? 'unresolved';
      const model = served.model ?? 'unresolved';
      sink.incCounter('ai_requests_total', { route, provider, model, outcome, key_source: served.keySource ?? 'unresolved', code });
      if (outcome === 'success') {
        sink.observe('ai_generation_duration_seconds', { route, provider, model }, (Date.now() - startedAt) / 1000);
      }
    },
    recordAiRequestTokens(route, served, tokens) {
      const base = { route, provider: served.provider ?? 'unresolved', key_source: served.keySource ?? 'unknown', tier: served.tier ?? 'unknown' };
      sink.incCounter('ai_tokens_total', { ...base, kind: 'input' }, tokens.inputTokens);
      sink.incCounter('ai_tokens_total', { ...base, kind: 'output' }, tokens.outputTokens);
      if (tokens.cachedInputTokens > 0) sink.incCounter('ai_tokens_total', { ...base, kind: 'cached_input' }, tokens.cachedInputTokens);
    },
  };
}
