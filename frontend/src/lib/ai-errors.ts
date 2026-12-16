// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * How an AI failure reads to the user, wherever AI is offered (Ask, pipeline and
 * plugin generation, report summaries).
 *
 * The backend already answers with a sentence of its own (`handleAIError` never
 * forwards a provider's raw error body), so this only adds what a generic
 * `formatError` cannot: a busy provider's wait time ("retry in N s", from its
 * `Retry-After`), the org's AI switch being off, a member's share of the org's
 * AI calls or the org's token budget being used up, a model answer that was not
 * usable, and the Platform model being unavailable (choose a provider and key).
 * An org quota refusal is not handled here — `QuotaExceededError` raises the
 * global notice already.
 */

import { STREAM_TIMEOUT_CODE, STREAM_TRUNCATED_CODE, type StreamEvent } from '@/lib/api/client/stream';
import { ApiError, QuotaExceededError } from '@/lib/api/errors';
import { formatError } from '@/lib/constants';

/** The code every AI entry point answers when an org's administrators switched AI off. */
const AI_DISABLED_CODE = 'AI_DISABLED';

/** Shown in place of an AI control while the org's AI switch is off. */
export const AI_DISABLED_MESSAGE = 'AI features are turned off for this organization. An organization administrator can turn them back on in Settings → Organization → AI providers.';

/**
 * The code a 429 carries when the ORG still has AI calls but this MEMBER has
 * used their share of them (the org's per-member AI share setting). It is not
 * `QUOTA_EXCEEDED` — the org's quota is not exhausted, so the global "quota
 * reached · upgrade" notice would be wrong — and not a busy provider, so
 * "try again in a moment" would be wrong too.
 */
const AI_MEMBER_SHARE_CODE = 'AI_MEMBER_SHARE_EXCEEDED';

/** The code a 429 carries when the org's optional per-period AI TOKEN budget is spent. */
const AI_TOKEN_BUDGET_CODE = 'AI_TOKEN_BUDGET_EXCEEDED';

/**
 * The code a 502 carries when the model ANSWERED, but not with a usable result:
 * cut off at the output limit, not valid JSON, not the requested format, or a
 * prompt larger than its context window. The server's sentence names which and
 * what to do; this is the copy for one that arrives without it.
 */
const AI_OUTPUT_INVALID_CODE = 'AI_OUTPUT_INVALID';
const AI_OUTPUT_INVALID_MESSAGE = 'The AI model\'s answer was not a usable result. Choose a larger or more capable model and try again.';

/**
 * A request named no provider while the Platform model cannot serve (disabled,
 * or outside its window: `details.resumesAt`) — 409. There is no
 * default then, so the user must choose a provider and key.
 */
const AI_PROVIDER_REQUIRED_CODE = 'AI_PROVIDER_REQUIRED';

/** The Platform model was named outside its schedule window — 503, `details.resumesAt`. */
const PLATFORM_MODEL_SCHEDULED_OFF_CODE = 'PLATFORM_MODEL_SCHEDULED_OFF';

/**
 * Ask was used outside its own schedule window (`ASK_AGENT_SCHEDULE_*`) or the
 * Platform model's — Ask answers only with the Platform model — 503, `details.resumesAt`.
 */
const ASK_SCHEDULED_OFF_CODE = 'ASK_SCHEDULED_OFF';

/** Ask takes no question on this deployment (turned off, or no Platform model) — 503. */
const ASK_DISABLED_CODE = 'ASK_DISABLED';

/** "<What> is back <local time>.", from `details.resumesAt`; '' without one. */
function backAt(err: ApiError, what = 'The platform model'): string {
  const resumesAt = typeof err.details?.resumesAt === 'string' ? Date.parse(err.details.resumesAt) : NaN;
  return Number.isFinite(resumesAt) ? ` ${what} is back ${new Date(resumesAt).toLocaleString()}.` : '';
}

/**
 * True for a turn refused because Ask cannot answer right now — off on this
 * deployment, no Platform model, or outside Ask's or the Platform model's
 * window. The panel re-reads availability and turns to help topics.
 */
export function isAskUnavailableError(err: unknown): boolean {
  return err instanceof ApiError && (err.code === ASK_SCHEDULED_OFF_CODE || err.code === ASK_DISABLED_CODE);
}

/** True for a refusal because this member used up their share of the org's AI calls. */
export function isAIMemberShareError(err: unknown): boolean {
  return err instanceof ApiError && err.code === AI_MEMBER_SHARE_CODE;
}

/**
 * The sentence for a used-up member share. The quota service's details are
 * `{ quota: { limit, used, resetAt }, resetAt }` — `limit` is the MEMBER's
 * share, not the org's — and its own message prints the reset as a raw ISO
 * string, so the sentence is rebuilt here in the reader's locale.
 */
function memberShareMessage(err: ApiError): string {
  const d = err.details ?? {};
  const q = (d.quota && typeof d.quota === 'object' ? d.quota : {}) as Record<string, unknown>;
  const used = typeof q.used === 'number' ? q.used : undefined;
  const limit = typeof q.limit === 'number' ? q.limit : undefined;
  const resetAt = typeof d.resetAt === 'string' ? d.resetAt : typeof q.resetAt === 'string' ? q.resetAt : undefined;
  const resetMs = resetAt ? Date.parse(resetAt) : NaN;
  const counts = used !== undefined && limit !== undefined ? ` (${used.toLocaleString()} of ${limit.toLocaleString()})` : '';
  const reset = Number.isFinite(resetMs) ? ` It resets ${new Date(resetMs).toLocaleString()}.` : '';
  return `You've used your share of your organization's AI calls for this period${counts}.${reset} `
    + 'A billing contact can change the per-member share on the Quotas page, or you can use your own provider key.';
}

/** True for an error that says the org switched AI off. */
export function isAIDisabledError(err: unknown): boolean {
  return err instanceof ApiError && err.code === AI_DISABLED_CODE;
}

/**
 * The error an SSE `error` event describes, as an {@link ApiError} — so a failure
 * that arrives mid-stream reads exactly like one that arrived as an HTTP status.
 */
export function streamEventError(event: StreamEvent, fallback = 'The AI request failed'): ApiError {
  const details = event.details && typeof event.details === 'object' ? event.details as Record<string, unknown> : undefined;
  const error = new ApiError(event.message || fallback, event.status ?? 500, event.code, details);
  if (typeof event.retryAfterSeconds === 'number') error.retryAfter = event.retryAfterSeconds;
  return error;
}

/**
 * The sentence to show for an AI failure: the disabled-org message; a member's
 * used-up AI share or the org's spent token budget, each with what to do; for a 429/503
 * that is NOT a quota refusal (a busy provider, or the per-org burst limiter) the
 * server's sentence with the wait it asked for ("… Retry in 12 s."); else the
 * server's own message (or `fallback`).
 */
export function formatAIError(err: unknown, fallback: string): string {
  if (isAIDisabledError(err)) return AI_DISABLED_MESSAGE;
  // The client gave up on a stream that went quiet, or the connection was cut
  // before the answer finished: the request itself may well work a second time.
  if (err instanceof ApiError && err.code === STREAM_TIMEOUT_CODE) return 'The assistant stopped responding. Try again.';
  if (err instanceof ApiError && err.code === STREAM_TRUNCATED_CODE) return 'The answer was cut off before it finished. Try again.';
  if (isAIMemberShareError(err)) return memberShareMessage(err as ApiError);
  if (err instanceof ApiError && err.code === AI_OUTPUT_INVALID_CODE) return err.message || AI_OUTPUT_INVALID_MESSAGE;
  if (err instanceof ApiError && err.code === AI_PROVIDER_REQUIRED_CODE) {
    return err.message || `Choose an AI provider and key.${backAt(err)}`;
  }
  // Not a busy provider: "try again in a moment" would be wrong until the window
  // reopens, and a BYOK provider works meanwhile.
  // Ask itself is off: no provider or key opens it, and retrying will not help
  // until the window reopens — so neither is suggested.
  if (err instanceof ApiError && err.code === ASK_SCHEDULED_OFF_CODE) {
    const base = err.message || `Ask is off right now.${backAt(err, 'Ask')}`;
    return /[.!?]$/.test(base) ? base : `${base}.`;
  }
  // Ask takes no question on this deployment: nothing the reader can do but
  // read the help topics, so neither a retry nor a provider is suggested.
  if (err instanceof ApiError && err.code === ASK_DISABLED_CODE) {
    return err.message || 'The assistant is turned off on this deployment. The help topics cover the same material.';
  }
  if (err instanceof ApiError && err.code === PLATFORM_MODEL_SCHEDULED_OFF_CODE) {
    const base = err.message || `The platform model is off right now.${backAt(err)}`;
    return `${/[.!?]$/.test(base) ? base : `${base}.`} Choose an AI provider and key to continue now.`;
  }
  // The server's sentence already says what was spent and who can raise it;
  // it must just not fall into the busy-provider branch below ("try again in a
  // moment" — it will not work again until the period resets).
  if (err instanceof ApiError && err.code === AI_TOKEN_BUDGET_CODE) {
    return err.message || 'Your organization has used its AI token budget for this period.';
  }
  if (err instanceof ApiError && !(err instanceof QuotaExceededError) && (err.statusCode === 429 || err.statusCode === 503)) {
    const base = (err.message || 'The AI provider is busy.').replace(/\s*Try again shortly\.?$/, '');
    const punctuated = /[.!?]$/.test(base) ? base : `${base}.`;
    return typeof err.retryAfter === 'number' && err.retryAfter > 0
      ? `${punctuated} Retry in ${err.retryAfter} s.`
      : `${punctuated} Try again in a moment.`;
  }
  return formatError(err, fallback);
}
