// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { Request, Response } from 'express';
import { AppError } from '../errors/app-errors.js';
import { ErrorCode } from '../types/error-codes.js';
import type { AiKeySource } from '../types/wire-vocabulary.js';
import { envInt } from '../utils/env.js';
import { createLogger } from '../utils/logger.js';
import { errorMessage, sendError } from '../utils/response.js';

const logger = createLogger('ai-error');

/** The answer to an AI misconfiguration that is not one of our AppErrors. */
const AI_CONFIG_MESSAGE = 'AI is not configured correctly for this request (a provider, its API key or its endpoint is missing or was rejected). '
  + 'Check the AI settings, or the service log for the reason.';
/** The answer to a model the chosen provider does not offer. */
const AI_MODEL_UNAVAILABLE_MESSAGE = 'The requested model is not available for the selected AI provider. Choose another model.';

/**
 * Set the four standard SSE response headers (does NOT flush — the caller flushes
 * after any additional per-endpoint setup like `res.setTimeout`). The single
 * source of truth for the `text/event-stream` + no-cache + keep-alive +
 * `X-Accel-Buffering: no` (disable nginx buffering) block.
 */
export function writeSseHeaders(res: Response): void {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
}

/** The slice of an Express/Node response needed to observe a client disconnect. */
interface ClosableResponse {
  on(event: 'close', listener: () => void): unknown;
  readonly writableFinished: boolean;
}

/**
 * An AbortSignal that fires when the client disconnects before the response
 * finished — cancels a provider call (avoids wasted spend) and tells the route
 * to stop writing.
 *
 * Disconnect is detected on the RESPONSE: `res` emits 'close' when the
 * underlying connection goes away, and `writableFinished` tells an early close
 * (client gone) from the normal close after `res.end()`. The request's own
 * 'close' is not a disconnect signal — on current Node it fires once the request
 * BODY has been consumed (express.json() does that before the handler runs), so
 * a disconnect would never be observed.
 */
export function clientAbortSignal(res: ClosableResponse): AbortSignal {
  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableFinished) controller.abort();
  });
  return controller.signal;
}

/** An open SSE response. */
export interface SseStream {
  /** Aborted when the client disconnects before the stream finished. */
  readonly signal: AbortSignal;
  /** True once the client has disconnected. */
  aborted(): boolean;
  /** Write one `data:` frame carrying `event` as JSON. A no-op after a disconnect. */
  send(event: unknown): void;
  /** Write the terminal `data: [DONE]` frame (preceded by `event`, when given).
   *  A no-op after a disconnect. The caller still ends the response. */
  done(event?: unknown): void;
}

/**
 * How often an idle stream writes an SSE comment (`: keepalive`), so neither the
 * server's idle socket timeout nor an intermediary's idle limit cuts a stream
 * that is only waiting (a runner's clone, a slow model's first token). The same
 * `SSE_KEEPALIVE_MS` setting the build-log SSE manager reads.
 */
export function sseKeepaliveMs(): number {
  return envInt('SSE_KEEPALIVE_MS', 25_000, { min: 1_000, max: 55_000 });
}

/**
 * Set SSE response headers, flush, and return the stream's writer plus its
 * client-disconnect signal (see {@link clientAbortSignal}). Until the stream
 * ends, an `: keepalive` comment is written every `keepaliveMs` (default
 * {@link sseKeepaliveMs}), which also resets the `timeoutMs` idle timeout.
 */
export function initSSEStream(_req: Request, res: Response, timeoutMs: number, options: { keepaliveMs?: number } = {}): SseStream {
  writeSseHeaders(res);
  res.setTimeout(timeoutMs);
  res.flushHeaders();
  const signal = clientAbortSignal(res);
  const keepalive = setInterval(() => {
    if (signal.aborted || res.writableEnded) {
      clearInterval(keepalive);
      return;
    }
    res.write(': keepalive\n\n');
  }, options.keepaliveMs ?? sseKeepaliveMs());
  keepalive.unref?.();
  // Ends with the stream: done(), or the first tick after a disconnect or an end.
  const stop = (): void => clearInterval(keepalive);
  const send = (event: unknown): void => {
    if (signal.aborted) return;
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  };
  return {
    signal,
    aborted: () => signal.aborted,
    send,
    done: (event?: unknown): void => {
      stop();
      if (signal.aborted) return;
      if (event !== undefined) send(event);
      res.write('data: [DONE]\n\n');
    },
  };
}

/** How an AI failure is answered: an HTTP status, a code, and a message WE wrote. */
export interface AIErrorResponse {
  status: number;
  code: ErrorCode;
  /** Safe to show: never raw provider response text. */
  message: string;
  /** Seconds, from the provider's own `Retry-After` when it sent one. */
  retryAfterSeconds?: number;
  /** An AppError's structured details (e.g. `resumesAt` of AI_PROVIDER_REQUIRED). Ours, safe to send. */
  details?: Record<string, unknown>;
}

/** A 401/403 on the deployment's own credentials (the Platform model): an operator problem, not the tenant's. */
const PLATFORM_ACCESS_MESSAGE = 'The platform model\'s access is not configured; an operator must check its Bedrock grant.';

/** The fields of an ai-sdk `APICallError` this classifier reads (duck-typed: api-core does not depend on `ai`). */
interface ProviderCallError {
  statusCode?: unknown;
  responseHeaders?: Record<string, string | undefined>;
}

/**
 * The ai-sdk's `AI_RetryError` — thrown once its own retries (`AI_MAX_RETRIES`) are
 * spent — carries no `statusCode`; the provider's response is on `lastError`. Its
 * MESSAGE embeds that provider error's text verbatim ("Last error: …").
 */
interface SdkRetryError {
  name: 'AI_RetryError';
  lastError: unknown;
}

/** True for an `AI_RetryError` with a `lastError` to unwrap (never itself). */
function isSdkRetryError(error: unknown): error is SdkRetryError {
  const e = error as { name?: unknown; lastError?: unknown } | null;
  return typeof e === 'object' && e !== null && e.name === 'AI_RetryError'
    && e.lastError !== undefined && e.lastError !== null && e.lastError !== error;
}

/** `Retry-After` as seconds — either form the header allows (delta-seconds or an HTTP date). */
function retryAfterSeconds(headers: Record<string, string | undefined> | undefined): number | undefined {
  const raw = headers?.['retry-after'] ?? headers?.['Retry-After'];
  if (!raw) return undefined;
  const asNumber = Number(raw);
  if (Number.isFinite(asNumber) && asNumber >= 0) return Math.ceil(asNumber);
  const at = Date.parse(raw);
  return Number.isNaN(at) ? undefined : Math.max(0, Math.ceil((at - Date.now()) / 1000));
}

/** True for an abort that came from a TIMEOUT signal rather than a client disconnect. */
function isTimeout(error: unknown): boolean {
  const e = error as { name?: unknown; cause?: { name?: unknown } } | null;
  return e?.name === 'TimeoutError' || e?.cause?.name === 'TimeoutError';
}

/**
 * Classify an AI failure into the response a caller sends.
 *
 * Provider failures are matched on the provider's HTTP STATUS (`APICallError.statusCode`),
 * never on message text, and answered with a sentence of ours: a provider's error body
 * can carry account ids, request ids, quota details or an echo of the prompt, and none
 * of it belongs in a response or an SSE frame. The full error still goes to the
 * caller's log line.
 *
 *  - 429 → 429 (with the provider's `Retry-After`): the provider is rate limiting.
 *  - 529 / 5xx → 503 (with `Retry-After`): the provider is overloaded or down.
 *  - 401 / 403 → 502: the provider refused the credential — on an org or request key
 *    "check your key"; on the Platform model (`keySource: 'platform'`) the
 *    operator's grant, which no tenant can fix.
 *  - a timeout signal → 504.
 *  - an {@link AppError} (AIDisabledError, AIConfigurationError, …) → its own status and
 *    message: those messages are OURS (the provider registry's configuration errors
 *    are AIConfigurationErrors naming env vars, never values).
 *  - anything else — a plain Error or string, whose text may be a provider's and
 *    can carry a key ("Incorrect API key provided: sk-…") — is matched only to pick
 *    its CLASS and answered with that class's FIXED sentence: a configuration
 *    failure → 500, an unavailable model → 400, otherwise `fallbackMessage`. Its
 *    raw text is logged server-side (see {@link handleAIError}), never sent.
 */
function classifyAIError(error: unknown, fallbackMessage: string, keySource: AiKeySource | undefined): AIErrorResponse {
  if (error instanceof AppError) {
    return { status: error.statusCode, code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) };
  }
  const providerStatus = typeof (error as ProviderCallError | null)?.statusCode === 'number'
    ? (error as ProviderCallError).statusCode as number
    : undefined;
  if (providerStatus !== undefined) {
    const retryAfter = retryAfterSeconds((error as ProviderCallError).responseHeaders);
    const withRetry = retryAfter !== undefined ? { retryAfterSeconds: retryAfter } : {};
    if (providerStatus === 429) {
      return { status: 429, code: ErrorCode.RATE_LIMIT_EXCEEDED, message: 'The AI provider is rate limiting requests. Try again shortly.', ...withRetry };
    }
    if (providerStatus === 529 || providerStatus >= 500) {
      return { status: 503, code: ErrorCode.SERVICE_UNAVAILABLE, message: 'The AI provider is temporarily unavailable. Try again shortly.', ...withRetry };
    }
    if (providerStatus === 401 || providerStatus === 403) {
      if (keySource === 'platform') return { status: 502, code: ErrorCode.INTERNAL_ERROR, message: PLATFORM_ACCESS_MESSAGE };
      return { status: 502, code: ErrorCode.INTERNAL_ERROR, message: 'The AI provider rejected the API key used for this request. Check the key in Settings, or the one you supplied.' };
    }
    // A 4xx that is not 401/403/429: the provider understood us and refused.
    // The BODY never surfaces — it carries org ids, request ids and the prompt
    // (see the leak assertions in handle-ai-error.test.ts) — but the STATUS is
    // a bare number and is the only thing that makes this refusal diagnosable.
    // Without it, a provider that refuses a field the Ask AGENT always sends
    // (its `tools`) fails the whole feature with a message that names nothing.
    return {
      status: 502,
      code: ErrorCode.INTERNAL_ERROR,
      message: `${fallbackMessage} — the AI provider refused the request (HTTP ${providerStatus}). Check the service log for the reason.`,
    };
  }
  if (isTimeout(error)) {
    return { status: 504, code: ErrorCode.SERVICE_UNAVAILABLE, message: 'The AI provider did not respond in time. Try again, or ask for something smaller.' };
  }

  const message = typeof error === 'string' ? error : errorMessage(error);
  if (message.includes('not configured') || message.includes('API key')) {
    return { status: 500, code: ErrorCode.INTERNAL_ERROR, message: AI_CONFIG_MESSAGE };
  }
  if (message.includes('not available for provider')) {
    return { status: 400, code: ErrorCode.VALIDATION_ERROR, message: AI_MODEL_UNAVAILABLE_MESSAGE };
  }
  return { status: 500, code: ErrorCode.INTERNAL_ERROR, message: fallbackMessage };
}

/** {@link aiErrorCode}'s answer: an `ErrorCode`, or `TIMEOUT` for a call that ran out of time. */
export type AiErrorCodeLabel = ErrorCode | 'TIMEOUT';

/**
 * The bounded code a failed AI call is metered (`ai_requests_total{code}`) and
 * audited (`errorCode`) under: the `code` {@link handleAIError} answers with
 * (a RetryError unwrapped to its last attempt), except a timeout, which is
 * `TIMEOUT` — on the wire it shares `SERVICE_UNAVAILABLE` with a provider 5xx,
 * and telling the two apart is the point of the label. Never a message.
 */
export function aiErrorCode(error: unknown): AiErrorCodeLabel {
  const cause = isSdkRetryError(error) ? error.lastError : error;
  const answer = classifyAIError(cause, '', undefined);
  return answer.status === 504 ? 'TIMEOUT' : answer.code;
}

/**
 * Answer an AI generation failure: an HTTP error before the stream started, or an
 * SSE `error` event (then end) once it has. Takes the ERROR, not its message — the
 * provider status is what decides the answer (see {@link classifyAIError}). A string
 * is still accepted; like any non-AppError, only its class reaches the client and its
 * text goes to the log.
 *
 * @param keySource - Whose credential served the call (`ResolvedModelSelection.keySource`),
 *   or undefined when the failure came before a model was resolved. Required so every
 *   route states it: a 401/403 on the Platform model is the operator's to fix.
 */
export function handleAIError(res: Response, error: unknown, fallbackMessage: string, keySource: AiKeySource | undefined): void {
  // After the SDK's own retries the provider's error is the RetryError's last
  // attempt: classify THAT, so a 429 / 5xx / 401 keeps its answer and Retry-After.
  const retried = isSdkRetryError(error);
  const cause = retried ? error.lastError : error;
  const answer = classifyAIError(cause, fallbackMessage, keySource);
  // The client gets a sentence of ours; the raw failure (which may be a
  // provider's text) is kept here so it stays diagnosable — except a
  // RetryError's, whose message repeats the provider's text (which can name a
  // key): for it only the error class and the provider status are logged.
  if (!(cause instanceof AppError)) {
    const providerStatus = (cause as ProviderCallError | null)?.statusCode;
    logger.warn('AI request failed', {
      status: answer.status,
      code: answer.code,
      ...(retried
        ? {
          errorClass: 'AI_RetryError',
          lastErrorClass: (cause as { name?: unknown } | null)?.name,
          ...(typeof providerStatus === 'number' ? { providerStatus } : {}),
        }
        : { error: typeof error === 'string' ? error : errorMessage(error) }),
    });
  }
  if (!res.headersSent) {
    if (answer.retryAfterSeconds !== undefined) res.setHeader('Retry-After', String(answer.retryAfterSeconds));
    return sendError(res, answer.status, answer.message, answer.code, answer.details);
  }
  res.write(`data: ${JSON.stringify({
    type: 'error',
    message: answer.message,
    code: answer.code,
    status: answer.status,
    ...(answer.details ? { details: answer.details } : {}),
    ...(answer.retryAfterSeconds !== undefined ? { retryAfterSeconds: answer.retryAfterSeconds } : {}),
  })}\n\n`);
  res.end();
}
