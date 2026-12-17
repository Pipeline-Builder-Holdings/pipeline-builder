// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { AI_ROUTE_TIMEOUT_MS, platformDefault, platformModelWindow } from '@pipeline-builder/ai-core';
import {
  audited,
  clientAbortSignal,
  createLogger,
  errorMessage,
  handleAIError,
  initSSEStream,
  issueAiDraftId,
  requireFeature,
  requireOrgAIEnabled,
  requirePermission,
  sendBadRequest,
  sendSuccess,
  validateBody,
  AIGeneratePluginBodySchema,
  AIOutputInvalidError,
} from '@pipeline-builder/api-core';
import type { QuotaService } from '@pipeline-builder/api-core';
import { extendRequestTimeout, withAiCallReservation, withRoute, rateLimitByOrg } from '@pipeline-builder/api-server';
import { CoreConstants } from '@pipeline-builder/pipeline-core';
import { Router, type Request, type Response } from 'express';

import { config } from '../config.js';
import { parentOrgIdOf } from '../helpers/plugin-helpers.js';
import { newGenerationRun, type GenerationModelRequest, type GenerationRun } from '../services/ai-generation-run.js';
import { AIEmptyOutputError, getAvailableProviders, generatePluginConfig, PLUGIN_PROMPT_VERSION, streamPluginConfig } from '../services/ai-plugin-generation-service.js';
import { findSimilarPlugins } from '../services/similar-plugin-lookup.js';

/**
 * What makes an unusable AI answer diagnosable in the log — provider, model,
 * finish reason, output length, failing schema paths and codes; never the
 * model's text, the prompt or a value.
 */
function outputDiagnostics(error: unknown): Record<string, unknown> {
  return error instanceof AIOutputInvalidError ? error.diagnostics : {};
}

const logger = createLogger('generate-plugin');

/**
 * Per-org burst cap on the expensive LLM generation routes
 * (env: `PLUGIN_GENERATE_RATE_LIMIT_PER_MIN`).
 *
 * ONE limiter instance, mounted on BOTH `/generate` and `/generate/stream`.
 * Two instances sharing the `plugin-generate` name agree only when a Redis
 * store backs them (they then address one namespaced bucket); with no Redis,
 * `createSharedRateLimitStore` returns undefined and each instance gets its own
 * in-memory store — two buckets, so twice the intended allowance. Sharing the
 * instance makes the ceiling identical with or without Redis, which is why this
 * is not a retune: against a configured Redis, behaviour is unchanged.
 *
 * To actually raise the ceiling, set the env var — never rely on the split.
 */
const generateRateLimit = rateLimitByOrg({
  name: 'plugin-generate',
  max: config.rateLimits.generatePerMin,
  windowMs: 60_000,
  message: 'Too many plugin generation requests, please slow down.',
});

/** The caller's tier, for the token metric's label. */
function tierOf(req: Request): string | undefined {
  return (req.user as { tier?: string } | undefined)?.tier;
}

/**
 * Create and register AI plugin generation routes.
 *
 * Every generation:
 *  - is refused outright for an org whose administrators switched AI off
 *    (`requireOrgAIEnabled`, mounted BEFORE the quota reservation so a disabled
 *    org is never charged);
 *  - runs on the model `resolveOrgModelSelection` picks — with no
 *    provider named, the Platform model (a 409 `AI_PROVIDER_REQUIRED` while it is
 *    disabled or outside its window); with one named, the caller's own key
 *    (`apiKey`, plus `providerRegion` for Amazon Bedrock), else the org's saved key;
 *  - resolves that model BEFORE reserving, then consumes its `aiCalls` slot via
 *    {@link withAiCallReservation} (a service-minted token — the quota
 *    `/increment` endpoint rejects user principals): the model's weight in units,
 *    or nothing for a BYOK key / impersonation session / weight-0 model. KEPT
 *    once the request is sent to the provider (an abort, timeout or provider
 *    error afterwards does not refund), refunded only on a failure before the send;
 *  - is bounded by the shared per-call policy (timeout + the client's disconnect,
 *    output cap, retries) and recorded as one `plugin.ai.generate` audit row.
 *
 * The `ai_generation` feature gate and the permission gate (`plugins:read` to
 * list providers, `plugins:write` to generate a draft) are attached to each
 * route here, not to the parent '/plugins' mount, so they can't leak onto
 * sibling `GET /plugins` reads. Auth + orgId is still applied at the mount in
 * app-routes.ts, which reads require anyway.
 *
 * Both generate routes first look up the closest existing catalog plugins
 * (`findSimilarPlugins`, fail-soft to `[]`), tell the model not to duplicate
 * them, and return them as `similarPlugins` (the `done` event's data on the
 * stream) so the UI can point the user at a plugin to reuse.
 *
 * Each generated draft also carries a single-use `draftId` (api-core
 * `issueAiDraftId`, feature `plugin-generate`, bound to the caller's org + user,
 * ~1 h, and to `PLUGIN_PROMPT_VERSION`, the `prompt_version` its outcome is
 * counted under) that the console sends back with the draft's outcome
 * (`POST /ask-agent/draft-outcome`).
 *
 * @returns Express Router with AI generation endpoints
 */
export function createGeneratePluginRoutes(quotaService: QuotaService): Router {
  const router: Router = Router();
  const reservation = (req: Request, orgId: string, res: Response, logWarn: (message: string, data?: unknown) => void, run: GenerationRun, request: GenerationModelRequest) =>
    ({ quotaService, orgId, serviceName: 'plugin', res, logWarn, req, feature: 'plugin-generate' as const, resolve: () => run.resolve(request) });

  // -- GET /providers the Platform model, its default and its window ---------
  // `default` is null while the Platform model is disabled or outside its window
  // (a picker then starts empty, never on an org key); `window` carries the reason and the
  // instants a picker times its edges by, without asking ask-agent.
  router.get('/providers', requireFeature('ai_generation'), requirePermission('plugins:read'), withRoute(async ({ res }) => {
    const providers = getAvailableProviders();
    return sendSuccess(res, 200, { providers, default: platformDefault(), window: platformModelWindow() });
  }));

  // -- POST /generate generate plugin config from natural language ----------
  // The JSON route answers once the whole model call is done, so it gets the AI
  // route deadline instead of the server's 25s default (see AI_ROUTE_TIMEOUT_MS).
  router.post('/generate', requireFeature('ai_generation'), requirePermission('plugins:write'), requireOrgAIEnabled, generateRateLimit, extendRequestTimeout(AI_ROUTE_TIMEOUT_MS), audited('plugin.ai.generate'), withRoute(async ({ req, res, ctx, orgId, userId }) => {
    const validation = validateBody(req, AIGeneratePluginBodySchema);
    if (!validation.ok) {
      return sendBadRequest(res, validation.error);
    }
    const { prompt, provider, model, apiKey, providerRegion } = validation.value;
    const run = newGenerationRun({ route: 'generate', orgId, userId, tier: tierOf(req), promptLength: prompt.length });
    const signal = clientAbortSignal(res);

    const modelRequest: GenerationModelRequest = { provider, model, apiKey, providerRegion };
    await withAiCallReservation(reservation(req, orgId, res, ctx.log.bind(null, 'WARN'), run, modelRequest), async (slot) => {
      run.bind(slot);
      ctx.log('INFO', 'AI plugin generation requested', { promptLength: prompt.length, provider, model });

      const similarPlugins = await findSimilarPlugins(prompt, orgId, parentOrgIdOf(req));
      const result = await run.run(modelRequest, (selection) =>
        generatePluginConfig({ prompt: prompt.trim(), orgId, similarPlugins }, { selection, signal, onUsage: run.trackUsage }));

      run.succeed(result.usage, { dockerfileViolations: result.dockerfileViolations.length });
      ctx.log('COMPLETED', 'AI plugin generation completed', { servedBy: result.servedBy, tokens: result.usage.totalTokens });

      // The single-use id the console reports this draft's outcome under
      // (POST /ask-agent/draft-outcome); the draft is served without one if it
      // could not be issued.
      const draftId = await issueAiDraftId({ orgId, userId, feature: 'plugin-generate', promptVersion: PLUGIN_PROMPT_VERSION });
      // The catalog Dockerfile rules the draft breaks (empty when compliant):
      // returned, never accepted silently.
      sendSuccess(res, 200, {
        config: result.config,
        dockerfile: result.dockerfile,
        dockerfileViolations: result.dockerfileViolations,
        similarPlugins,
        usage: result.usage,
        servedBy: result.servedBy,
        promptVersion: result.promptVersion,
        ...(draftId ? { draftId } : {}),
      });
    }, (error) => {
      void run.fail({ error });
      logger.error('AI plugin generation failed', { requestId: ctx.requestId, error: errorMessage(error), ...outputDiagnostics(error) });
      handleAIError(res, error, 'Failed to generate plugin configuration', run.served?.keySource);
    });
  }));

  // -- POST /generate/stream stream plugin config as SSE events -------------
  router.post('/generate/stream', requireFeature('ai_generation'), requirePermission('plugins:write'), requireOrgAIEnabled, generateRateLimit, audited('plugin.ai.generate'), withRoute(async ({ req, res, ctx, orgId, userId }) => {
    const validation = validateBody(req, AIGeneratePluginBodySchema);
    if (!validation.ok) {
      return sendBadRequest(res, validation.error);
    }
    const { prompt, provider, model, apiKey, providerRegion } = validation.value;
    const run = newGenerationRun({ route: 'generate-stream', orgId, userId, tier: tierOf(req), promptLength: prompt.length });

    const modelRequest: GenerationModelRequest = { provider, model, apiKey, providerRegion };
    await withAiCallReservation(reservation(req, orgId, res, ctx.log.bind(null, 'WARN'), run, modelRequest), async (slot) => {
      run.bind(slot);
      ctx.log('INFO', 'AI plugin streaming generation requested', { promptLength: prompt.length, provider, model });

      const sse = initSSEStream(req, res, CoreConstants.SSE_STREAM_TIMEOUT_MS);
      const similarPlugins = await findSimilarPlugins(prompt, orgId, parentOrgIdOf(req));

      const outcome = await run.run(modelRequest, async (selection) => {
        const result = streamPluginConfig({ prompt: prompt.trim(), orgId, similarPlugins }, { selection, signal: sse.signal, onUsage: run.trackUsage });
        for await (const partialObject of result.partialOutputStream) {
          if (sse.aborted()) break;
          try {
            sse.send({ type: 'partial', data: partialObject });
          } catch (serializeError) {
            logger.warn('Failed to serialize partial object', { requestId: ctx.requestId, error: errorMessage(serializeError) });
          }
        }
        if (sse.aborted()) return { completed: false as const };
        const final = await result.final;
        // The provider answered with nothing usable: a failure, exactly as the JSON
        // route answers it — the stream ends in an error event, never a bare [DONE].
        // The slot stays kept (it was consumed when the request was sent).
        if (!final) throw new AIEmptyOutputError();
        const usage = await result.usage;
        const draftId = await issueAiDraftId({ orgId, userId, feature: 'plugin-generate', promptVersion: PLUGIN_PROMPT_VERSION });
        sse.send({
          type: 'done',
          data: { ...final, similarPlugins, usage, servedBy: result.servedBy, promptVersion: result.promptVersion, ...(draftId ? { draftId } : {}) },
        });
        return { completed: true as const, usage, dockerfileViolations: final.dockerfileViolations.length };
      });

      // The slot needs no handling here: it was marked consumed when the request
      // was sent, so a completed stream keeps it, and so does an abort after the send.
      if (outcome.completed) {
        // The same audit field the JSON route records.
        run.succeed(outcome.usage, { dockerfileViolations: outcome.dockerfileViolations });
        sse.done();
      } else {
        // The client left before the final output: refund — a no-op once the
        // request was sent (GenerationRun marked the slot consumed).
        slot.refund();
        void run.fail({ aborted: true });
      }
      res.end();
    }, (error) => {
      void run.fail({ error });
      logger.error('AI plugin streaming generation failed', { requestId: ctx.requestId, error: errorMessage(error), ...outputDiagnostics(error) });
      handleAIError(res, error, 'Failed to stream plugin configuration', run.served?.keySource);
    });
  }));

  return router;
}
