// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { config } from '../../config';
import { ApiError, StepUpRequiredError } from '../errors';
import { API_URL, isAccessTokenRefusal, isMfaErrorCode, isStepUpErrorCode, parseRetryAfterSeconds } from '../util';
import { RequestClient, identityChangedError, sameIdentity, stripTags } from './request';
import { CLIENT_TYPE, CLIENT_TYPE_HEADER } from './shared';

/** SSE event received from AI streaming endpoints. */
export interface StreamEvent {
  type: 'partial' | 'done' | 'error' | 'analyzing' | 'analyzed' | 'checking-plugins'
    // From-URL generation: the plugins the config references but the org lacks,
    // PROPOSED for the user to confirm — nothing is created by the stream.
    | 'missing-plugins'
    // A read through a CodeConnections connection: the runner's clone (`data.state`).
    | 'inspecting'
    // "Ask" agent stream: grounded sources, answer tokens, tool activity, and
    // reviewable drafts (proposals) from the tool-calling agent.
    | 'sources' | 'token' | 'tool-call' | 'proposal'
    // A tool the agent called THREW (`data.toolName`); the turn goes on.
    | 'tool-error';
  data?: unknown;
  message?: string;
  /** On an `error` event: the error code (`AI_DISABLED`, `RATE_LIMIT_EXCEEDED`, …). */
  code?: string;
  /** On an `error` event: the HTTP status the failure maps to (429, 503, 504, …). */
  status?: number;
  /** On an `error` event: the provider's own `Retry-After`, in seconds, when it sent one. */
  retryAfterSeconds?: number;
  /** On an `error` event: what the failure carries beside its code (e.g. REPOSITORY_NOT_ACCESSIBLE's `storedToken`). */
  details?: unknown;
  /** On an agent `proposal` event: the single-use id the draft's outcome is reported under. */
  draftId?: string;
  /** On an agent `proposal` event: the signed token every commit of the draft sends back (never in `data`). */
  proposalToken?: string;
}

/** The code of the error a stream that went quiet ends with (see {@link StreamingClient.streamRequest}). */
export const STREAM_TIMEOUT_CODE = 'STREAM_TIMEOUT';
/** The code of the error a stream that ended without its `[DONE]` frame ends with. */
export const STREAM_TRUNCATED_CODE = 'STREAM_TRUNCATED';

/** The streaming layer of the api client: Server-Sent Events from a POST endpoint. */
export class StreamingClient extends RequestClient {
  /**
   * Stream SSE events from a POST endpoint.
   * Yields parsed StreamEvent objects as they arrive.
   *
   * `opts.signal` aborts the request from outside. A consumer that stops
   * iterating (`break`, `.return()`) aborts it too, but a generator acts on
   * `.return()` only at its next event — so a consumer that must stop a stream
   * that may be quiet for a long while (a git clone, a slow provider) passes a
   * signal.
   *
   * Two timers bound a stream nobody stopped, so a stall upstream (nginx, the
   * ask-agent's Bedrock proxy, the provider) cannot leave the UI pending
   * forever: the wait for the response headers (`apiRequestTimeoutMs`) and each
   * wait for the next chunk (`streamIdleTimeoutMs`). Either one aborts the
   * request and throws `ApiError(504, STREAM_TIMEOUT)`.
   *
   * A stream that ENDS without its `data: [DONE]` frame (or an `error` event,
   * which is terminal too) was cut off — a gateway timeout, a pod restart — and
   * throws `ApiError(502, STREAM_TRUNCATED)` rather than returning as if it had
   * finished, so a half-written answer is never shown as complete.
   */
  async *streamRequest(
    endpoint: string,
    body: Record<string, unknown>,
    opts: { signal?: AbortSignal } = {},
    _refreshed = false,
  ): AsyncGenerator<StreamEvent> {
    await this.ensureFreshToken();

    // Tie the fetch to an AbortController so that when the consumer stops —
    // its signal aborts, or it stops iterating (component unmount, route
    // change, an upstream `break`) — the request is aborted. Without this the
    // SSE connection (and the server-side work behind it, e.g. a repoToken-
    // authenticated git clone) keeps running after the UI has moved on.
    const controller = new AbortController();
    const { signal } = opts;
    const abortFromCaller = () => controller.abort();
    if (signal?.aborted) controller.abort();
    else signal?.addEventListener('abort', abortFromCaller, { once: true });
    try {
      yield* this.consumeStream(endpoint, body, opts, _refreshed, controller);
    } finally {
      signal?.removeEventListener('abort', abortFromCaller);
      controller.abort();
    }
  }

  /** {@link streamRequest}'s body: the request on `controller`, then its events. */
  private async *consumeStream(
    endpoint: string,
    body: Record<string, unknown>,
    opts: { signal?: AbortSignal },
    _refreshed: boolean,
    controller: AbortController,
  ): AsyncGenerator<StreamEvent> {
    // The credential this attempt goes out with (see the refresh branch below).
    const sentToken = this.accessToken;
    // The two stall timers. Each aborts `controller`; `timedOut` tells that
    // abort apart from the caller's own, which must surface as itself.
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => { timedOut = true; controller.abort(STREAM_TIMEOUT_CODE); }, ms);
    };
    const disarm = () => { clearTimeout(timer); timer = undefined; };
    const timeoutError = () => new ApiError('The assistant stopped responding', 504, STREAM_TIMEOUT_CODE);

    arm(config.apiRequestTimeoutMs);
    let response: Response;
    try {
      response = await fetch(`${API_URL}${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', [CLIENT_TYPE_HEADER]: CLIENT_TYPE, ...this.authHeaders() },
        body: JSON.stringify(body),
        credentials: 'same-origin',
        signal: controller.signal,
      });
    } catch (err) {
      if (timedOut) throw timeoutError();
      throw err;
    } finally {
      disarm();
    }

    if (!response.ok || !response.body) {
      arm(config.apiRequestTimeoutMs); // a refusal's body can stall like its headers
      const data = await response.json().catch(() => ({ message: 'Stream failed' })).finally(disarm);
      // Step-up rejection: a refresh won't help — re-prompt (mirrors request()).
      if (response.status === 401 && isStepUpErrorCode(data.code)) {
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('step-up-required', {
            detail: { code: data.code, message: data.message, endpoint },
          }));
        }
        throw new StepUpRequiredError(data.message || 'Step-up confirmation required', String(data.code), data.details);
      }
      // MFA refusal on a stream: same reasoning as request() — a refresh cannot
      // raise assurance, so surface it as itself rather than bouncing the person
      // through a re-auth that would fail the same way.
      if (response.status === 401 && isMfaErrorCode(data.code)) {
        throw this.mfaRequired(data, endpoint);
      }
      // A 401 about the access token: refresh once and retry the stream
      // (mirrors request()). Any other 401 surfaces as itself.
      const tokenRefused = response.status === 401 && isAccessTokenRefusal(data.code);
      if (tokenRefused && this.canRefresh() && !endpoint.includes('/auth/refresh') && !_refreshed) {
        const refreshed = await this.refreshAccessToken();
        // A refresh that came back for another org or person (a sibling tab
        // moved the shared session) must not re-run the stream there.
        if (refreshed && !sameIdentity(sentToken, this.accessToken)) throw identityChangedError();
        if (refreshed) {
          yield* this.streamRequest(endpoint, body, opts, true);
          return;
        }
        this.throwIfRefreshUnavailable();
      }
      // An expired impersonation token cannot be refreshed: end the session so
      // the app routes back to the operator's own (mirrors send()).
      if (tokenRefused && this.isImpersonating()) {
        this.notifySessionExpired();
      }
      // Every service checks apiCalls now, the streaming generators included, so a
      // refused stream raises the same global notice a refused request does.
      if (response.status === 429 && data.code === 'QUOTA_EXCEEDED') {
        throw this.quotaExceeded(stripTags(data.message) || 'Quota exceeded', data.details);
      }
      // `details` kept: a member's used-up AI share carries its used/limit/resetAt there.
      const streamError = new ApiError(stripTags(data.message) || 'Stream failed', response.status, data.code, data.details);
      // A busy AI provider answers 429/503 with its own Retry-After — kept so the
      // UI can say "retry in N s" rather than a bare failure.
      if (response.status === 429 || response.status === 503) {
        streamError.retryAfter = parseRetryAfterSeconds(response.headers.get('Retry-After'));
      }
      throw streamError;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    // An `error` event is terminal: the server ends the stream after it without
    // `[DONE]`, and the consumer handles it — that is not a truncation.
    let sawTerminal = false;

    try {
      while (true) {
        // Armed only around the read, so the timer measures the SERVER's
        // silence, never a consumer that takes its time between events.
        arm(config.streamIdleTimeoutMs);
        let chunk: ReadableStreamReadResult<Uint8Array>;
        try {
          chunk = await reader.read();
        } catch (err) {
          if (timedOut) throw timeoutError();
          throw err;
        } finally {
          disarm();
        }
        const { done, value } = chunk;
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          if (line.startsWith('data: ')) {
            const data = line.slice(6).trim();
            if (data === '[DONE]') return;
            let event: StreamEvent;
            try {
              event = JSON.parse(data) as StreamEvent;
            } catch { continue; /* skip malformed SSE data */ }
            if (event.type === 'error') sawTerminal = true;
            yield event;
          }
        }
      }
      // The body ended without `[DONE]`. Unless the consumer stopped it (an
      // abort) or the server already ended it with an `error` event, the
      // connection was cut mid-answer, and what streamed is incomplete.
      if (!sawTerminal && !controller.signal.aborted) {
        throw new ApiError('The response was cut off before it finished', 502, STREAM_TRUNCATED_CODE);
      }
    } finally {
      disarm();
      // Abort first so an early-exit (break/unmount) actually cancels the
      // request; releasing a lock on an aborted stream can throw, so guard it.
      controller.abort();
      try { reader.releaseLock(); } catch { /* already released by abort */ }
    }
  }
}
