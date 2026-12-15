// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { actorId, recordAudit, type RemoteAuditAction } from '@pipeline-builder/api-core';

import type { AiCallSelection, AiCallSlot } from './ai-call-reservation.js';
import { aiRequestCode, type AiRequestMetrics } from './ai-request-metrics.js';

/** Token usage as ai-core reports it (`AITokenUsage`). */
export interface AiGenerationUsage {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
}

/** What the caller asked for (the validated request body's model fields). */
export interface AiGenerationModelRequest {
  provider?: string;
  model?: string;
  /** The caller's own bring-your-own key for `provider` — beats the org's saved one. */
  apiKey?: string;
  /** Amazon Bedrock only: the region the key is called in (else the org's saved region). */
  providerRegion?: string;
}

/** One run's request facts: its route label, who asked, and the prompt's LENGTH (never its text). */
export interface AiGenerationRunInit<Route extends string> {
  route: Route;
  orgId: string;
  userId: string;
  /** The caller's tier — the token metric's `tier` label (never an org id). */
  tier?: string;
  /** Length of the user's prompt / repo-derived prompt — recorded, never the text. */
  promptLength: number;
}

/**
 * What differs between the services that generate: the audit action and target,
 * the prompt version, and the two ai-core functions a run calls (injected, so
 * api-server needs no ai-core dependency).
 */
export interface AiGenerationRunOptions<S extends AiCallSelection> {
  /** The audit row's action, e.g. `pipeline.ai.generate`. */
  action: RemoteAuditAction;
  /** The audit row's target type, e.g. `pipeline`. */
  targetType: string;
  /** The generation prompt's version, recorded on every row. */
  promptVersion: string;
  /** ai-core `resolveOrgModelSelection`. */
  resolveSelection: (selection: { orgId: string; provider?: string; model?: string; apiKey?: string; region?: string }) => Promise<S>;
  /** ai-core `aiUsageAuditDetails`. */
  auditDetails: (served: S, extra: { usage?: AiGenerationUsage; quotaSlot: 'kept' | 'refunded'; promptVersion: string }) => unknown;
  /**
   * Where the request and token metrics go (`createAiRequestMetrics` over the
   * service's own `incCounter`/`observe`). Required, so this module never loads
   * the metrics registry itself.
   */
  metrics: AiRequestMetrics;
}

/**
 * How long a failed or aborted run waits for the provider's usage report before
 * it settles without it. The streams' usage promises never reject, but a call
 * cut off mid-flight may never report.
 */
export const AI_GENERATION_USAGE_WAIT_MS = 2_000;

/**
 * One AI generation, start to settle: resolves the model for the org
 * (no provider → the Platform model, or a 409 while it is unavailable;
 * a named provider → the caller's key, else the org's saved key — honouring the
 * org's AI switch), runs the call once, marks the `aiCalls` slot consumed the
 * moment the request is SENT to the provider, and on settle emits the metrics,
 * the usage ledger report and the audit row ({@link AiGenerationRunOptions.action}).
 *
 * The metrics and the audit row name the provider and model that served and whose
 * key paid (`key_source`). The audit row carries SAFE METADATA ONLY: never the
 * prompt, the output or a key.
 *
 * Usage is reported on EVERY settle, failures and aborts included: an attempt
 * hands its provider usage promise to {@link trackUsage}, and {@link fail} waits
 * (bounded) for it — a call cut off at the output cap spent its whole budget.
 */
export class AiGenerationRun<Route extends string, S extends AiCallSelection = AiCallSelection> {
  /** The selection that served (or was serving) the call; undefined before resolution. */
  served?: S;
  /**
   * True once a request was SENT to the provider — the slot is consumed from then
   * on: an abort, a timeout or an error after the send never refunds it, because
   * the provider bills the tokens it already processed. Only a failure BEFORE the
   * send (model resolution, a reservation, repository analysis) refunds.
   */
  sent = false;
  private slot?: AiCallSlot;
  private tracked?: PromiseLike<AiGenerationUsage>;
  private settled = false;
  private readonly startedAt = Date.now();

  constructor(private readonly init: AiGenerationRunInit<Route>, private readonly options: AiGenerationRunOptions<S>) {}

  /**
   * Resolve the org's model for this request — the FIRST step, before any
   * reservation: whose key serves the call decides whether (and how much) it is
   * charged (`withAiCallReservation`). Pass as its `resolve`.
   */
  async resolve(request: AiGenerationModelRequest): Promise<S> {
    const selection = await this.options.resolveSelection({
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

  /**
   * The provider's usage for this run's call, once it settles. An attempt calls
   * this right after it starts the provider call, so a failure or an abort still
   * settles with the tokens spent.
   */
  readonly trackUsage = (usage: PromiseLike<AiGenerationUsage>): void => {
    this.tracked = usage;
  };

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
  async run<T>(request: AiGenerationModelRequest, attempt: (selection: S) => Promise<T>): Promise<T> {
    const selection = this.served ?? await this.resolve(request);
    this.markSent();
    return attempt(selection);
  }

  /** Settle a generation that produced a result. */
  succeed(usage: AiGenerationUsage, extra: Record<string, unknown> = {}): void {
    this.settle('success', usage, extra);
  }

  /**
   * Settle a generation that did not: a failure, or a client that left before the
   * final output (`aborted`). The slot outcome is read from {@link sent}. The
   * usage is the one given, else the tracked provider usage (waited for at most
   * {@link AI_GENERATION_USAGE_WAIT_MS}). Never rejects.
   */
  async fail(extra: { aborted?: boolean; analysisFailed?: boolean; error?: unknown; usage?: AiGenerationUsage } & Record<string, unknown> = {}): Promise<void> {
    const { error, usage, ...rest } = extra;
    const errorCode = error !== undefined ? errorCodeOf(error) : undefined;
    const spent = usage ?? await this.trackedUsage();
    // The Platform model outside its window is a closed shop, not a fault.
    this.settle(errorCode === 'PLATFORM_MODEL_SCHEDULED_OFF' ? 'scheduled_off' : 'failure', spent, {
      ...rest,
      ...(errorCode !== undefined ? { errorCode } : {}),
    }, aiRequestCode(!rest.aborted, error));
  }

  /** The tracked usage, or undefined when there is none or it doesn't arrive in time. */
  private async trackedUsage(): Promise<AiGenerationUsage | undefined> {
    if (!this.tracked) return undefined;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), AI_GENERATION_USAGE_WAIT_MS);
      timer.unref?.();
    });
    try {
      return await Promise.race([Promise.resolve(this.tracked).catch(() => undefined), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  private settle(outcome: 'success' | 'failure' | 'scheduled_off', usage: AiGenerationUsage | undefined, extra: Record<string, unknown>, code = 'none'): void {
    // One settle per run: the metrics, the ledger and the audit row are written once.
    if (this.settled) return;
    this.settled = true;
    const kept = outcome === 'success' || this.sent;
    const served = this.served;
    const labels = { provider: served?.provider, model: served?.modelId, keySource: served?.keySource };
    const metricOutcome = extra.aborted ? 'aborted' : outcome === 'failure' ? 'error' : outcome;
    this.options.metrics.recordAiRequest(this.init.route, labels, metricOutcome, this.startedAt, code);
    // The usage ledger's token columns (and, for a waived slot, its only row).
    this.slot?.reportUsage(usage);
    if (served && usage) this.options.metrics.recordAiRequestTokens(this.init.route, { ...labels, tier: this.init.tier }, usage);

    recordAudit({
      action: this.options.action,
      actorId: actorId({ userId: this.init.userId }),
      orgId: this.init.orgId,
      targetType: this.options.targetType,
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
          ai: this.options.auditDetails(served, { ...(usage ? { usage } : {}), quotaSlot: kept ? 'kept' : 'refunded', promptVersion: this.options.promptVersion }),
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
