// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The internal Bedrock proxy: the Platform model on Amazon Bedrock for the two
 * services that have no AWS role of their own.
 *
 *  - **plugin on aws/ec2**: it shares a network namespace with buildkitd, which
 *    runs tenant `RUN` steps, so it never gets the instance metadata service.
 *  - **message, on every target**: its offers-sentiment read runs on the
 *    Platform model, and message is given no Bedrock grant; its calls come
 *    here instead.
 *
 * Their ai-core is pointed here (`PLATFORM_MODEL_BEDROCK_PROXY_URL`, set by the
 * deploy), with the SDK's own paths under this prefix, and each authenticates
 * with its own short-lived service token.
 *
 *  - Only plugin and message are admitted (`requireInternalService`); the mesh is
 *    L4 only, so this gate is the whole path-level control.
 *  - Only `POST /model/{profile}/converse` and `/converse-stream`, and only for a
 *    profile ask-agent's own Platform model offers (`platformBedrockProfiles()`,
 *    while ask-agent serves `platform-bedrock` itself). No other Bedrock path.
 *  - The body is read raw (the global JSON parser skips this prefix), capped at
 *    {@link BEDROCK_PROXY_MAX_BODY_BYTES}, and forwarded byte for byte.
 *  - The caller's `Authorization` never leaves: the request to
 *    `bedrock-runtime.<AWS_REGION>` is built fresh and SigV4-signed by ai-core's
 *    `platformBedrockSignedFetch` (the AWS SDK's signer, and its default
 *    credential chain for ask-agent's own identity).
 *  - The response (JSON, or the binary `application/vnd.amazon.eventstream`)
 *    streams back unchanged, with Bedrock's status.
 *  - At most `BEDROCK_PROXY_MAX_IN_FLIGHT_PER_CALLER` calls per caller in
 *    flight (429 past it), and the Bedrock call is cancelled whenever the
 *    response closes before the relay completed (caller gone, or the route
 *    deadline answered 503).
 */

import { Readable } from 'node:stream';
import {
  AI_ROUTE_TIMEOUT_MS, getAvailableProviders, platformBedrockProfiles, platformBedrockRegion, platformBedrockSignedFetch,
  platformModelScheduledOff,
  type PlatformBedrockCredential, type PlatformBedrockSignedFetch,
} from '@pipeline-builder/ai-core';
import {
  createLogger, ErrorCode, errorMessage, PLATFORM_BEDROCK_PROVIDER_ID, requireInternalService, sendError, serviceNameOf,
} from '@pipeline-builder/api-core';
import { extendRequestTimeout, incCounter, observe } from '@pipeline-builder/api-server';
import express, { Router, type NextFunction, type Request, type Response } from 'express';

import { config } from '../config.js';
import { holdInflight } from '../services/inflight.js';

/**
 * Largest request body forwarded. A Converse request carries the whole prompt;
 * 2 MiB is well above the largest a plugin generation sends (its prompt is
 * bounded by the model's context window) and bounds what one call can push
 * through ask-agent.
 */
export const BEDROCK_PROXY_MAX_BODY_BYTES = 2 * 1024 * 1024;

/** The Bedrock operations the proxy serves; every other path is 404. */
const OPERATIONS: ReadonlySet<string> = new Set(['converse', 'converse-stream']);

/** Response headers passed back from Bedrock. */
const PASSED_HEADERS = ['content-type', 'x-amzn-requestid', 'x-amzn-errortype'] as const;

export interface BedrockProxyDeps {
  /** ask-agent's AWS credential (default: the AWS SDK's default chain). */
  readonly credentials?: () => Promise<PlatformBedrockCredential>;
  /** Sends the signed request (default: `globalThis.fetch`). */
  readonly fetch?: typeof fetch;
}

const logger = createLogger('ask-agent:bedrock-proxy');

/** Whether ask-agent's own Platform model offers `modelId` on Bedrock. */
function offered(modelId: string): boolean {
  if (!getAvailableProviders().some((p) => p.id === PLATFORM_BEDROCK_PROVIDER_ID)) return false;
  return platformBedrockProfiles().includes(modelId);
}

/** `2xx` … `5xx` for an upstream status. */
function statusClass(status: number): string {
  return `${Math.floor(status / 100)}xx`;
}

export function createBedrockProxyRoutes(deps: BedrockProxyDeps = {}): Router {
  const router = Router();
  // ONE signer, built on first use: the Platform model has one region, and the
  // SDK's credential chain caches and refreshes the credential across calls.
  let signer: PlatformBedrockSignedFetch | undefined;
  const sign = (): PlatformBedrockSignedFetch =>
    (signer ??= platformBedrockSignedFetch(platformBedrockRegion(), { credentials: deps.credentials, fetch: deps.fetch }));
  // Calls in flight per VERIFIED caller (the per-caller cap below).
  const inFlight = new Map<string, number>();

  router.post(
    '/model/:modelId/:operation',
    requireInternalService({ callers: ['plugin', 'message'] }),
    (req: Request, res: Response, next: NextFunction) => {
      if (!OPERATIONS.has(String(req.params.operation))) return sendError(res, 404, 'Not found', ErrorCode.NOT_FOUND);
      // PER-CALLER CAP, before the body is read: the callers enforce their own
      // limits (message's hourly sentiment cap, plugin's quota), but a looping
      // or compromised caller must not drive unbounded Bedrock spend, or buffer
      // enough 2 MiB bodies to OOM the pod that also serves Ask. 429 with
      // Retry-After: 1, which the callers' AI SDK retries.
      const caller = serviceNameOf(req.user) ?? 'unknown';
      const held = inFlight.get(caller) ?? 0;
      if (held >= config.bedrockProxy.maxInFlightPerCaller) {
        incCounter('bedrock_proxy_requests_total', { caller, operation: String(req.params.operation), status_class: 'capped' });
        logger.warn('Bedrock proxy caller over its in-flight cap', { caller, inFlight: held, requestId: req.get('x-request-id') });
        res.setHeader('Retry-After', '1');
        return sendError(res, 429, 'Too many Bedrock calls in flight for this caller', ErrorCode.RATE_LIMIT_EXCEEDED);
      }
      inFlight.set(caller, held + 1);
      res.once('close', () => {
        const left = (inFlight.get(caller) ?? 1) - 1;
        if (left > 0) inFlight.set(caller, left);
        else inFlight.delete(caller);
      });
      holdInflight('bedrock-proxy', res);
      next();
    },
    // A non-streaming `converse` sends nothing until the whole completion is
    // ready: it runs on the caller's AI budget (AI_REQUEST_TIMEOUT_MS), not the
    // server-wide 25 s, which would answer 503 while Bedrock keeps working (and
    // the caller's SDK retries it, paying again).
    extendRequestTimeout(AI_ROUTE_TIMEOUT_MS),
    express.raw({ type: () => true, limit: BEDROCK_PROXY_MAX_BODY_BYTES }),
    async (req: Request, res: Response) => {
      const modelId = String(req.params.modelId);
      // One of OPERATIONS (checked above), and the VERIFIED caller
      // (requireInternalService admitted only two): the label set is bounded.
      const operation = String(req.params.operation);
      const caller = serviceNameOf(req.user) ?? 'unknown';
      const startedAt = Date.now();
      const requestId = req.get('x-request-id');
      // `status_class`, ONCE per call, when it ends: the upstream's `2xx`…`5xx`
      // once its body was relayed in full, else what stopped it: `refused` (a
      // profile this deployment does not offer: the caller's AI_BEDROCK_PROFILES
      // drifted from ask-agent's), `scheduled_off`, `unreachable`, `stream_error`
      // (Bedrock's body broke after its status was sent) or `aborted` (the caller
      // left, or the route deadline answered it first). `capped` is counted by
      // the cap above. The duration runs to the end of the relay, not to
      // Bedrock's headers, so a stream is timed whole.
      let settled = false;
      const settle = (cls: string): void => {
        if (settled) return;
        settled = true;
        incCounter('bedrock_proxy_requests_total', { caller, operation, status_class: cls });
        observe('bedrock_proxy_duration_seconds', { caller, operation }, (Date.now() - startedAt) / 1000);
      };
      if (!offered(modelId)) {
        settle('refused');
        logger.warn('Refused a proxied Bedrock call for a profile this deployment does not offer', { caller, modelId, operation, requestId });
        return sendError(res, 403, `"${modelId}" is not a model this deployment's Platform model offers.`, ErrorCode.INSUFFICIENT_PERMISSIONS);
      }
      // Defense in depth: each caller enforces the Platform model's window
      // itself, but one deployed without PLATFORM_MODEL_SCHEDULE_* must not be
      // relayed outside it. (`offered` already requires a registered
      // platform-bedrock, which requires a region.)
      const off = platformModelScheduledOff();
      if (off) {
        settle('scheduled_off');
        return sendError(res, 503, off.sentence, ErrorCode.PLATFORM_MODEL_SCHEDULED_OFF, { resumesAt: off.resumesAt });
      }

      const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const url = new URL(`https://bedrock-runtime.${platformBedrockRegion()}.amazonaws.com/model/${encodeURIComponent(modelId)}/${operation}`);
      const accept = req.get('accept');
      // Cancel Bedrock whenever the response closes before the relay itself
      // completed: the caller left, or the route deadline answered it 503 (which
      // FINISHES `res`, so `writableFinished` cannot tell the two apart). Either
      // way nobody will read the rest, and Bedrock would bill it.
      const abort = new AbortController();
      let relayed = false;
      res.once('close', () => {
        if (!relayed) abort.abort();
        if (!settled) settle('aborted');
      });
      let upstream: globalThis.Response;
      try {
        upstream = await sign()(url.toString(), {
          method: 'POST',
          headers: { 'content-type': req.get('content-type') ?? 'application/json', ...(accept ? { accept } : {}) },
          body,
          // Bounded by the route's own budget even if the response never closes.
          signal: AbortSignal.any([abort.signal, AbortSignal.timeout(AI_ROUTE_TIMEOUT_MS)]),
        });
      } catch (err) {
        // The caller left, or was already answered by the deadline: nothing to
        // answer, and nothing went wrong upstream (settled on close).
        if (abort.signal.aborted || res.headersSent) return;
        // No credential loaded, or Bedrock unreachable: either way nothing was relayed.
        settle('unreachable');
        logger.warn('The Bedrock proxy could not reach Amazon Bedrock', { caller, modelId, operation, requestId, error: errorMessage(err) });
        return sendError(res, 502, 'The Bedrock proxy could not reach Amazon Bedrock.', ErrorCode.SERVICE_UNAVAILABLE);
      }
      if (res.headersSent) {
        // The deadline answered first (the close above aborted it): drop the body.
        void upstream.body?.cancel().catch(() => undefined);
        return;
      }

      const cls = statusClass(upstream.status);
      // Bedrock's own request id beside the caller's, so a proxied call (and a
      // refusal, a throttle) joins the turn or draft that caused it.
      if (upstream.status >= 400) {
        logger.warn('Amazon Bedrock refused a proxied call', {
          caller, modelId, operation, status: upstream.status, requestId, amznRequestId: upstream.headers.get('x-amzn-requestid'),
        });
      } else {
        logger.debug('Relayed a Bedrock call', { caller, operation, status: upstream.status, requestId, amznRequestId: upstream.headers.get('x-amzn-requestid') });
      }
      res.status(upstream.status);
      for (const name of PASSED_HEADERS) {
        const value = upstream.headers.get(name);
        if (value) res.setHeader(name, value);
      }
      // Never compressed or cached on the way back: the event stream is relayed as it arrives.
      res.setHeader('cache-control', 'no-store, no-transform');
      if (!upstream.body) {
        relayed = true;
        settle(cls);
        return void res.end();
      }
      const stream = Readable.fromWeb(upstream.body as import('node:stream/web').ReadableStream<Uint8Array>);
      stream.once('end', () => { relayed = true; });
      res.once('finish', () => settle(cls));
      stream.on('error', (err) => {
        // A caller that left aborts the upstream read; that is not a broken stream.
        if (!abort.signal.aborted) {
          settle('stream_error');
          logger.warn('The Bedrock proxy stream broke', { caller, modelId, operation, requestId, error: errorMessage(err) });
        }
        res.destroy(err);
      });
      stream.pipe(res);
    },
  );

  return router;
}
