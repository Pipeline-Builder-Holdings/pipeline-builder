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
 */

import { Readable } from 'node:stream';
import {
  getAvailableProviders, platformBedrockProfiles, platformBedrockSignedFetch,
  type PlatformBedrockCredential, type PlatformBedrockSignedFetch,
} from '@pipeline-builder/ai-core';
import {
  createLogger, envStr, ErrorCode, errorMessage, PLATFORM_BEDROCK_PROVIDER_ID, requireInternalService, sendError,
} from '@pipeline-builder/api-core';
import express, { Router, type Request, type Response } from 'express';

/** Where the proxy is mounted; `PLATFORM_MODEL_BEDROCK_PROXY_URL` ends in it. */
export const BEDROCK_PROXY_PREFIX = '/internal/bedrock';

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

export function createBedrockProxyRoutes(deps: BedrockProxyDeps = {}): Router {
  const router = Router();
  // One signer per region, built on first use: the SDK's credential chain caches
  // and refreshes the credential across calls.
  const signers = new Map<string, PlatformBedrockSignedFetch>();
  const signerFor = (region: string): PlatformBedrockSignedFetch => {
    let signer = signers.get(region);
    if (!signer) {
      signer = platformBedrockSignedFetch(region, { credentials: deps.credentials, fetch: deps.fetch });
      signers.set(region, signer);
    }
    return signer;
  };

  router.post(
    '/model/:modelId/:operation',
    requireInternalService({ callers: ['plugin', 'message'] }),
    express.raw({ type: () => true, limit: BEDROCK_PROXY_MAX_BODY_BYTES }),
    async (req: Request, res: Response) => {
      const modelId = String(req.params.modelId);
      const operation = String(req.params.operation);
      if (!OPERATIONS.has(operation)) return sendError(res, 404, 'Not found', ErrorCode.NOT_FOUND);
      if (!offered(modelId)) {
        return sendError(res, 403, `"${modelId}" is not a model this deployment's Platform model offers.`, ErrorCode.INSUFFICIENT_PERMISSIONS);
      }
      const region = envStr('AWS_REGION', envStr('AWS_DEFAULT_REGION', '')).trim();
      if (!region) return sendError(res, 503, 'The Bedrock proxy has no AWS region.', ErrorCode.SERVICE_UNAVAILABLE);

      const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const url = new URL(`https://bedrock-runtime.${region}.amazonaws.com/model/${encodeURIComponent(modelId)}/${operation}`);
      const accept = req.get('accept');
      const abort = new AbortController();
      res.on('close', () => { if (!res.writableFinished) abort.abort(); });
      let upstream: globalThis.Response;
      try {
        upstream = await signerFor(region)(url.toString(), {
          method: 'POST',
          headers: { 'content-type': req.get('content-type') ?? 'application/json', ...(accept ? { accept } : {}) },
          body,
          signal: abort.signal,
        });
      } catch (err) {
        // The caller left first: nothing to answer, and nothing went wrong upstream.
        if (abort.signal.aborted) return;
        // No credential loaded, or Bedrock unreachable: either way nothing was relayed.
        logger.warn('The Bedrock proxy could not reach Amazon Bedrock', { modelId, operation, error: errorMessage(err) });
        return sendError(res, 502, 'The Bedrock proxy could not reach Amazon Bedrock.', ErrorCode.SERVICE_UNAVAILABLE);
      }

      res.status(upstream.status);
      for (const name of PASSED_HEADERS) {
        const value = upstream.headers.get(name);
        if (value) res.setHeader(name, value);
      }
      // Never compressed or cached on the way back: the event stream is relayed as it arrives.
      res.setHeader('cache-control', 'no-store, no-transform');
      if (!upstream.body) return void res.end();
      const stream = Readable.fromWeb(upstream.body as import('node:stream/web').ReadableStream<Uint8Array>);
      stream.on('error', (err) => {
        // A caller that left aborts the upstream read; that is not a broken stream.
        if (!abort.signal.aborted) logger.warn('The Bedrock proxy stream broke', { modelId, operation, error: errorMessage(err) });
        res.destroy(err);
      });
      stream.pipe(res);
    },
  );

  return router;
}
