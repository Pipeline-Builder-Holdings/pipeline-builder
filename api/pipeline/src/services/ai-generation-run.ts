// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { aiUsageAuditDetails, resolveOrgModelSelection } from '@pipeline-builder/ai-core';
import type { AITokenUsage, ResolvedModelSelection } from '@pipeline-builder/ai-core';
import { actorId, recordAudit } from '@pipeline-builder/api-core';
import { incCounter, observe, type AiCallSlot } from '@pipeline-builder/api-server';

import { PIPELINE_PROMPT_VERSION } from './ai-generation-service.js';

/** Which generation route a run belongs to — the `route` label on metrics and audit rows. */
export type GenerationRoute = 'generate' | 'generate-stream' | 'from-url' | 'from-url-stream';

/** What the caller asked for (the validated request body's model fields). */
export interface GenerationModelRequest {
  provider?: string;
  model?: string;
  /** The caller's own bring-your-own key for `provider` — beats the org's saved one. */
  apiKey?: string;
  /** Amazon Bedrock only: the region the key is called in (else the org's saved region). */
  providerRegion?: string;
}

export interface GenerationRunInit {
  route: GenerationRoute;
  orgId: string;
  userId: string;
  /** The caller's tier — the token metric's `tier` label (never an org id). */
  tier?: string;
  /** Length of the user's prompt / repo-derived prompt — recorded, never the text. */
  promptLength: number;
}

/**
 * One AI pipeline generation, start to settle: resolves the model for the org
 * (no provider → the Platform model, or a 409 while it is unavailable;
 * a named provider → the caller's key, else the org's saved key — honouring the
 * org's AI switch), runs the call once, marks the `aiCalls` slot consumed the
 * moment the request is SENT to the provider, and on settle emits the metrics and
 * the `pipeline.ai.generate` audit row.
 *
 * The metrics and the audit row name the provider and model that served and whose
 * key paid (`key_source`). The audit row carries SAFE METADATA ONLY: never the
 * prompt, the output or a key.
 */
export class GenerationRun {
  /** The selection that served (or was serving) the call; undefined before resolution. */
  served?: ResolvedModelSelection;
  /**
   * True once a request was SENT to the provider — the slot is consumed from then
   * on: an abort, a timeout or an error after the send never refunds it, because
   * the provider bills the tokens it already processed. Only a failure BEFORE the
   * send (model resolution, a reservation, repository analysis) refunds.
   */
  sent = false;
  private slot?: AiCallSlot;
  private readonly startedAt = Date.now();

  constructor(private readonly init: GenerationRunInit) {}

  /**
   * Resolve the org's model for this request — the FIRST step, before any
   * reservation: whose key serves the call decides whether (and how much) it is
   * charged (api-server `withAiCallReservation`). Pass as its `resolve`.
   */
  async resolve(request: GenerationModelRequest): Promise<ResolvedModelSelection> {
    const selection = await resolveOrgModelSelection({
      orgId: this.init.orgId,
      provider: request.provider,
      model: request.model,
      apiKey: request.apiKey,
      region: request.providerRegion,
    });
    this.served = selection;
    return selection;
  }

  /** Attach the reserved (or waived) `aiCalls` slot (the first thing a guarded body does). */
  bind(slot: AiCallSlot): this {
    this.slot = slot;
    return this;
  }

  /** The request goes to the provider: the slot is paid for from here on. */
  private markSent(): void {
    this.sent = true;
    this.slot?.markConsumed();
  }

  /**
   * Run `attempt` once on the model {@link resolve} picked. There is no failover:
   * the Platform model is one backend, and a customer's key is never re-run on
   * anyone else's.
   *
   * Marks the slot consumed BEFORE the attempt starts: `attempt` is what sends the
   * request, so everything after this point is spent provider capacity.
   */
  async run<T>(request: GenerationModelRequest, attempt: (selection: ResolvedModelSelection) => Promise<T>): Promise<T> {
    const selection = this.served ?? await this.resolve(request);
    this.markSent();
    return attempt(selection);
  }

  /** Settle a generation that produced a config. */
  succeed(usage: AITokenUsage, extra: Record<string, unknown> = {}): void {
    this.settle('success', usage, extra);
  }

  /**
   * Settle a generation that did not: a failure, or a client that left before the
   * final output (`aborted`). The slot outcome is read from {@link sent}.
   */
  fail(extra: { aborted?: boolean; analysisFailed?: boolean; error?: unknown; usage?: AITokenUsage } = {}): void {
    const { error, usage, ...rest } = extra;
    const errorCode = error !== undefined ? errorCodeOf(error) : undefined;
    // The Platform model outside its window is a closed shop, not a fault.
    this.settle(errorCode === 'PLATFORM_MODEL_SCHEDULED_OFF' ? 'scheduled_off' : 'failure', usage, {
      ...rest,
      ...(errorCode !== undefined ? { errorCode } : {}),
    });
  }

  private settle(outcome: 'success' | 'failure' | 'scheduled_off', usage: AITokenUsage | undefined, extra: Record<string, unknown>): void {
    const kept = outcome === 'success' || this.sent;
    const served = this.served;
    const provider = served?.provider ?? 'unresolved';
    const model = served?.modelId ?? 'unresolved';
    const metricOutcome = extra.aborted ? 'aborted' : outcome === 'failure' ? 'error' : outcome;
    // `key_source` lets the operator alerts watch the Platform model only: a
    // tenant's bad key must never page anyone.
    incCounter('ai_requests_total', { route: this.init.route, provider, model, outcome: metricOutcome, key_source: served?.keySource ?? 'unresolved' });
    if (outcome === 'success') {
      observe('ai_generation_duration_seconds', { route: this.init.route, provider, model }, (Date.now() - this.startedAt) / 1000);
    }
    // The usage ledger's token columns (and, for a waived slot, its only row).
    this.slot?.reportUsage(usage);
    if (served && usage) {
      const base = { route: this.init.route, provider, key_source: served.keySource, tier: this.init.tier ?? 'unknown' };
      incCounter('ai_tokens_total', { ...base, kind: 'input' }, usage.inputTokens);
      incCounter('ai_tokens_total', { ...base, kind: 'output' }, usage.outputTokens);
      if (usage.cachedInputTokens > 0) incCounter('ai_tokens_total', { ...base, kind: 'cached_input' }, usage.cachedInputTokens);
    }

    recordAudit({
      action: 'pipeline.ai.generate',
      actorId: actorId({ userId: this.init.userId }),
      orgId: this.init.orgId,
      targetType: 'pipeline',
      outcome: outcome === 'success' ? 'success' : 'failure',
      details: {
        route: this.init.route,
        promptLength: this.init.promptLength,
        ...extra,
        quota: this.slot?.waived
          // No unit reserved: a BYOK key, an impersonation session or a weight-0 model.
          ? { type: 'aiCalls', slot: 'waived', waived: this.slot.waived, amount: 0 }
          : {
            type: 'aiCalls',
            slot: kept ? 'kept' : 'refunded',
            ...(this.slot ? { amount: this.slot.amount, used: this.slot.reservation.quota.used, limit: this.slot.reservation.quota.limit } : {}),
          },
        // Absent when the run failed before a provider was chosen (AI off, nothing configured).
        ...(served ? {
          ai: aiUsageAuditDetails(served, { usage, quotaSlot: kept ? 'kept' : 'refunded', promptVersion: PIPELINE_PROMPT_VERSION }),
        } : {}),
      },
    });
  }
}

/**
 * A stable code for the audit row — an AppError's `code`, a provider's HTTP status, else the error's name.
 * The ai-sdk's `AI_RetryError` (its retries spent) carries no status: its `lastError`, the provider's
 * own answer, is read instead, as `handleAIError` does.
 */
function errorCodeOf(error: unknown): string {
  const retried = error as { name?: unknown; lastError?: unknown } | null;
  const cause = retried?.name === 'AI_RetryError' && retried.lastError != null && retried.lastError !== error ? retried.lastError : error;
  const e = cause as { code?: unknown; statusCode?: unknown; name?: unknown } | null;
  if (typeof e?.code === 'string') return e.code;
  if (typeof e?.statusCode === 'number') return `provider_${e.statusCode}`;
  return typeof e?.name === 'string' ? e.name : 'Error';
}
