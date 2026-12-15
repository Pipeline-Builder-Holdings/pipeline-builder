// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import {
  ASK_HOWTO_PROMPT_VERSION,
  aiCallSettings,
  aiUsageAuditDetails,
  getAvailableProviders, modelContextWindow, planHowTo, platformDefault, platformModelWindow,
  resolveOrgModelSelection,
  streamHowTo,
  tokenUsage,
} from '@pipeline-builder/ai-core';
import type { AIUsageAuditDetails, LanguageModelUsage, ResolvedModelSelection } from '@pipeline-builder/ai-core';
import {
  audited,
  clientAbortSignal,
  createLogger,
  errorMessage,
  AI_PROVIDER_CATALOG,
  fetchOrgAIAccess,
  initSSEStream,
  isPlatformProviderId,
  OPENAI_COMPATIBLE_PROVIDER_ID,
  requireFeature,
  requireOrgAIEnabled,
  sendBadRequest,
  sendSuccess,
  actorId,
  recordAudit,
  validateBody,
  type AiQuotaSettlement,
  type QuotaService,
} from '@pipeline-builder/api-core';
import { rateLimitByOrg, withAiCallReservation, withRoute, type AiCallReservationOptions, type AiCallSlot, type AiSlotWaiver } from '@pipeline-builder/api-server';
import { CoreConstants } from '@pipeline-builder/pipeline-core';
import { Router } from 'express';

import { requireAskAccess } from '../authz.js';
import { config } from '../config.js';
import { AskBodySchema, AskFeedbackSchema } from '../request-schema.js';
import { recordAi, recordAiTokens, recordAskFeedback, recordHelpSearchMiss, recordRetrieval, recordTtft, type AiMetricLabels, type AiOutcome } from '../services/ai-metrics.js';
import { getDocsIndex } from '../services/docs-index.js';
import { probeSelfHostedModel } from '../services/model-probe.js';
import { askModelAvailability, isScheduledOff, sendAskFailure } from '../services/model-window.js';
import { ASK_MAX_OUTPUT_TOKENS, ASK_TEMPERATURE } from '../services/model.js';

const logger = createLogger('ask-agent');

/**
 * Fire-and-forget audit of a read-only how-to turn — SAFE METADATA ONLY (query length,
 * source count, streamed flag, outcome, and the shared AI usage block: the provider
 * and model that ANSWERED, whose key paid, tokens in/out, the prompt version and how
 * the `aiCalls` slot settled), never the raw query text.
 */
function auditAskQuery(
  userId: string,
  orgId: string,
  details: {
    queryLength: number;
    sources?: number;
    streamed: boolean;
    outcome: 'success' | 'failure';
    quota: AskQuotaDetail;
    /** Absent when the turn failed before a provider was chosen. */
    ai?: AIUsageAuditDetails;
  },
): void {
  recordAudit({
    action: 'ask.query',
    actorId: actorId({ userId }),
    orgId,
    targetType: 'ask',
    outcome: details.outcome,
    details,
  });
}

/** The client-facing "answered by" block for a turn's `done` event. */
export function servedByOf(served: ResolvedModelSelection): { provider: string; model: string } {
  return { provider: served.provider, model: served.modelId };
}

/** The metric labels of the selection that served a turn (all `unresolved` before one was chosen). */
export function metricLabelsOf(served: ResolvedModelSelection | undefined): AiMetricLabels {
  return { provider: served?.provider, model: served?.modelId, keySource: served?.keySource };
}

/** What a how-to turn records about the call that answered it. */
function usageBlock(served: ResolvedModelSelection | undefined, usage: LanguageModelUsage | undefined, kept: boolean): AIUsageAuditDetails | undefined {
  return served ? aiUsageAuditDetails(served, { usage, quotaSlot: kept ? 'kept' : 'refunded', promptVersion: ASK_HOWTO_PROMPT_VERSION }) : undefined;
}

/**
 * The `aiCalls` slot a turn reserved, as the audit trail records it. `slot` is how
 * it SETTLED — `kept` once the request was sent to the provider (the cost was
 * incurred), else `refunded` — and `used`/`limit` are the reservation's view of the period, so a
 * quota dispute can be answered from the trail rather than from the counter's
 * current value. Exported for the agent route, which records the same shape.
 */
export interface AskQuotaDetail {
  type: 'aiCalls';
  /** `waived`: no unit was reserved (BYOK key, impersonation, weight-0 model) — see `waived`. */
  slot: AiQuotaSettlement;
  /** Why no unit was reserved (api-server `AiSlotWaiver`). */
  waived?: AiSlotWaiver;
  /** Units the call reserved (its model weight). */
  amount?: number;
  used?: number;
  limit?: number;
}

type DetailSlot = Pick<AiCallSlot, 'reservation' | 'waived' | 'amount'>;

/** Build {@link AskQuotaDetail} from the call's slot (absent when the body never ran). */
export function askQuotaDetail(slot: DetailSlot | undefined, kept: boolean): AskQuotaDetail {
  if (slot?.waived) return { type: 'aiCalls', slot: 'waived', waived: slot.waived, amount: 0 };
  return {
    type: 'aiCalls',
    slot: kept ? 'kept' : 'refunded',
    ...(slot ? { amount: slot.amount, used: slot.reservation.quota.used, limit: slot.reservation.quota.limit } : {}),
  };
}

/** `scheduled_off` when the Platform model's window explains the failure, else `error`. */
export function failureOutcome(error: unknown, provider: string | undefined): AiOutcome {
  return isScheduledOff(error, provider) ? 'scheduled_off' : 'error';
}


/**
 * Read-only "Ask" agent routes: grounded how-to answers over the docs corpus.
 *
 * Gated with `requireFeature('ai_generation')` (the same entitlement as
 * pipeline/plugin AI). Each turn resolves its model FIRST, then reserves its
 * `aiCalls` slot (`withAiCallReservation`, via a service-minted auth header — the
 * quota `/increment` endpoint rejects user principals): the model's weight in
 * units, or NOTHING for a BYOK key / impersonation session / weight-0 model. The
 * slot is CONSUMED the moment the request is sent to the provider (the provider
 * bills what it processed — even if the client then aborts, the call times out or
 * the provider errors) and REFUNDED only on a failure before the send; the turn's
 * tokens are reported to the usage ledger either way. No writes — nothing is mutated here.
 *
 * @param quotaService - Shared quota service
 * @returns Express Router with the ask endpoints
 */
export function createAskRoutes(quotaService: QuotaService): Router {
  const router: Router = Router();

  // -- GET /ask-agent/providers  the Platform model, its default and window ------
  // `default` is null while the Platform model is disabled or outside its window
  // (the picker then starts empty: an org key is never picked implicitly); `window` carries the reason and the
  // instants the picker times its edges by.
  router.get('/providers', requireAskAccess, requireFeature('ai_generation'), withRoute(async ({ res }) => {
    return sendSuccess(res, 200, { providers: getAvailableProviders(), default: platformDefault(), window: platformModelWindow() });
  }));

  // -- GET /ask-agent/availability  can the assistant answer right now? ------------
  //
  // Asked by the panel BEFORE the user types, so it can open straight into help
  // topics rather than inviting a question that is going to fail.
  //
  // A turn naming NO provider runs on the Platform model, so the answer is its
  // window (`askModelAvailability`): disabled → `own-key-only`, outside its window
  // → `scheduled-off` (with `resumesAt`), both `requiresProvider: true` — the panel
  // offers "Use an AI provider". An org's saved keys never answer an unnamed turn,
  // so they do not make the assistant "available" here. An org whose
  // administrators switched AI off is told so (`reason: 'disabled'`).
  //
  // CONFIGURATION ONLY without `?probe=true`: a cheap, side-effect free read that
  // never wakes the model and reserves no quota. `?provider=<id>` asks about a
  // provider the caller will name: a BYOK provider is the caller's own key, so it
  // is available; the Platform model's id is its window. `?probe=true` (opt-in;
  // the three AI create forms use it) additionally makes ONE live request to a
  // self-hosted Platform model — see services/model-probe.ts.
  //
  // Capped per USER (`ASK_AVAILABILITY_RATE_LIMIT_PER_MIN`, default 30) on top
  // of the per-org Ask limit at the mount: the probe reaches the model server,
  // so this route gets a bound of its own (the probe's cache bounds it too).
  const availabilityPerUser = rateLimitByOrg({
    name: 'ask-availability',
    keyBy: 'user',
    max: config.rateLimits.availabilityPerMin,
    windowMs: 60_000,
    message: 'Too many Ask availability checks',
  });
  router.get('/availability', requireAskAccess, requireFeature('ai_generation'), availabilityPerUser, withRoute(async ({ req, res, orgId }) => {
    let aiEnabled = true;
    try {
      aiEnabled = (await fetchOrgAIAccess(orgId)).aiEnabled;
    } catch {
      // Platform could not confirm the org's AI settings. This route only
      // PREDICTS: a turn that is then refused explains itself.
    }
    if (!aiEnabled) {
      return sendSuccess(res, 200, {
        available: false,
        reason: 'disabled',
        message: 'AI features are turned off for this organization. The help topics below cover the same material.',
      });
    }
    const query = req.query ?? {};
    const requested = typeof query.provider === 'string' ? query.provider : undefined;
    // A BYOK provider the caller names runs on their (or their org's) key: the
    // Platform model's window has nothing to do with it.
    if (requested && !isPlatformProviderId(requested) && Object.hasOwn(AI_PROVIDER_CATALOG, requested)) {
      return sendSuccess(res, 200, { available: true });
    }

    const availability = askModelAvailability();
    // Cloud providers are never probed: their uptime is not this deployment's to
    // observe. Only a self-hosted Platform model is.
    if (query.probe === 'true' && availability.available && platformDefault()?.provider === OPENAI_COMPATIBLE_PROVIDER_ID) {
      const { reachable } = await probeSelfHostedModel();
      if (!reachable) {
        return sendSuccess(res, 200, {
          available: false,
          reason: 'unreachable',
          message: 'The platform model is not responding. It may be switched off or still starting up — ask an operator to check it.',
        });
      }
    }
    return sendSuccess(res, 200, availability);
  }));

  // -- POST /ask-agent/feedback  was that answer any good? -------------------------
  //
  // The one thing a turn cannot tell you about itself. `ask.query` already
  // records that a question was asked and that it succeeded, but "succeeded"
  // only means the provider streamed something — a confident wrong answer is
  // indistinguishable from a right one, and nothing anywhere said which docs the
  // assistant answers badly from. Rated answers carry the DOC IDS they cited, so
  // the trail points at the file to fix.
  //
  // Also takes `help-search-miss`: a help search that found nothing, counted
  // only. It shares this route rather than getting its own because it is the
  // same question — "where is the corpus failing readers" — and a route per
  // telemetry shape is how services grow a dozen of them.
  //
  // NO free text reaches this endpoint; the schema has nowhere to put it. The
  // audit convention here is safe metadata only, and a question or a search term
  // is the user's words.
  //
  // NOT gated on `ai_generation`, unlike every route around it. Feedback is
  // about the DOCS corpus, which help serves to everyone — a reader on a
  // help-topics deployment, or an org without the AI entitlement, is exactly
  // whose failed searches this is meant to count, and the gate would drop them
  // silently. Nothing is bypassed: an answer rating can only follow a turn that
  // was itself gated, and `requireAskAccess` still applies.
  //
  // No aiCalls reservation: nothing is generated and no provider is contacted.
  // It is still metered like every route under the `/ask-agent` mount
  // (app-routes): `apiCallsQuota` counts each 2xx as ONE apiCall and refuses it
  // once the org's apiCalls are spent, and the per-org Ask rate limit applies.
  // Answers with the ordinary success envelope rather than a bare 204 — the
  // browser client parses every 2xx as the envelope and treats an empty body as
  // a malformed response, so a 204 would make every rating throw in the caller.
  router.post('/feedback', requireAskAccess, audited('ask.feedback'), withRoute(async ({ req, res, orgId, userId }) => {
    const parsed = validateBody(req, AskFeedbackSchema);
    if (!parsed.ok) return sendBadRequest(res, parsed.error);
    const { kind, rating, sources } = parsed.value;

    if (kind === 'help-search-miss') {
      recordHelpSearchMiss();
    } else {
      recordAskFeedback(rating!, (sources?.length ?? 0) > 0);
      recordAudit({
        action: 'ask.feedback',
        actorId: actorId({ userId }),
        orgId,
        targetType: 'ask',
        outcome: 'success',
        // `sources` are doc filenames the answer cited — the actionable half.
        details: { rating: rating!, sources: sources ?? [] },
      });
    }
    return sendSuccess(res, 200, { recorded: true });
  }));

  // -- POST /ask-agent  grounded how-to answer (non-streaming) ---------------------
  router.post('/', requireAskAccess, requireFeature('ai_generation'), requireOrgAIEnabled, audited('ask.query'), withRoute(async ({ req, res, ctx, orgId, userId }) => {
    const parsed = validateBody(req, AskBodySchema);
    if (!parsed.ok) return sendBadRequest(res, parsed.error);
    const { query, provider, model, apiKey, providerRegion, history } = parsed.value;
    const startedAt = Date.now();
    // The selection that served the turn — what the metrics, the audit row and
    // the failure explanation use.
    let served: ResolvedModelSelection | undefined;
    let usage: LanguageModelUsage | undefined;
    let aiSlot: AiCallSlot | undefined;
    const clientGone = clientAbortSignal(res);
    const reservation: AiCallReservationOptions = { quotaService, orgId, serviceName: 'ask-agent', res, logWarn: ctx.log.bind(null, 'WARN'), req, feature: 'ask' };
    // The model is resolved BEFORE the reservation: it decides the charge (a
    // BYOK key reserves nothing, a weighted model reserves its weight), and a
    // turn naming no provider while the Platform model is unavailable is a 409
    // that reserves nothing.
    await withAiCallReservation({
      ...reservation,
      resolve: async () => (served = await resolveOrgModelSelection({ orgId, provider, model, apiKey, region: providerRegion })),
    }, async (slot, selection) => {
      aiSlot = slot;
      ctx.log('INFO', 'Ask how-to requested', { queryLength: query.length, provider, model, waived: slot.waived });
      const index = await getDocsIndex();
      // Fitted to the model's window before anything is sent, so a question that
      // cannot fit is a 400 with the slot refunded.
      const plan = planHowTo({ query, index, history, contextWindow: modelContextWindow(selection.provider), maxOutputTokens: ASK_MAX_OUTPUT_TOKENS });
      recordRetrieval('howto', plan.sources.length);
      // The request is sent below: the slot is spent from here on.
      slot.markConsumed();
      const { sources, events } = streamHowTo({
        model: selection.model,
        query,
        index,
        plan,
        ...aiCallSettings({ selection, signal: clientGone, maxOutputTokens: ASK_MAX_OUTPUT_TOKENS, temperature: ASK_TEMPERATURE }),
      });
      let text = '';
      for await (const event of events) {
        if (event.type === 'provider-responded') continue;
        if (event.type === 'usage') {
          usage = event.usage;
        } else {
          if (!text) recordTtft('howto', { provider: selection.provider, model: selection.modelId }, startedAt);
          text += event.text;
        }
      }
      const labels = metricLabelsOf(selection);
      recordAiTokens('howto', { ...labels, tier: req.user?.tier }, tokenUsage(usage));
      slot.reportUsage(tokenUsage(usage));
      if (clientGone.aborted) {
        // Nobody is left to answer: no response, and the slot stays spent (the
        // request was sent — the provider billed what it processed).
        recordAi('howto', labels, 'aborted', startedAt);
        auditAskQuery(userId, orgId, {
          queryLength: query.length,
          streamed: false,
          outcome: 'failure',
          quota: askQuotaDetail(slot, slot.isConsumed()),
          ai: usageBlock(selection, usage, slot.isConsumed()),
        });
        return;
      }
      ctx.log('COMPLETED', 'Ask how-to answered', { sources: sources.length });
      recordAi('howto', labels, 'success', startedAt);
      auditAskQuery(userId, orgId, {
        queryLength: query.length,
        sources: sources.length,
        streamed: false,
        outcome: 'success',
        quota: askQuotaDetail(slot, true),
        ai: usageBlock(selection, usage, true),
      });
      sendSuccess(res, 200, { text, sources });
    }, (error) => {
      logger.error('Ask how-to failed', { requestId: ctx.requestId, error: errorMessage(error) });
      aiSlot?.refund();
      const kept = aiSlot?.isConsumed() ?? false;
      recordAi('howto', metricLabelsOf(served), failureOutcome(error, served?.provider), startedAt);
      // A failed turn still paid for whatever the provider reported before it
      // failed — counted exactly as the stream route counts it.
      recordAiTokens('howto', { ...metricLabelsOf(served), tier: req.user?.tier }, tokenUsage(usage));
      aiSlot?.reportUsage(tokenUsage(usage));
      auditAskQuery(userId, orgId, {
        queryLength: query.length,
        streamed: false,
        outcome: 'failure',
        quota: askQuotaDetail(aiSlot, kept),
        ai: usageBlock(served, usage, kept),
      });
      sendAskFailure(res, error, 'Failed to answer the question', served);
    });
  }));

  // -- POST /ask-agent/stream  grounded how-to answer as SSE -----------------------
  router.post('/stream', requireAskAccess, requireFeature('ai_generation'), requireOrgAIEnabled, audited('ask.query'), withRoute(async ({ req, res, ctx, orgId, userId }) => {
    const parsed = validateBody(req, AskBodySchema);
    if (!parsed.ok) return sendBadRequest(res, parsed.error);
    const { query, provider, model, apiKey, providerRegion, history } = parsed.value;
    const startedAt = Date.now();
    let served: ResolvedModelSelection | undefined;
    let usage: LanguageModelUsage | undefined;
    let aiSlot: AiCallSlot | undefined;
    const reservation: AiCallReservationOptions = { quotaService, orgId, serviceName: 'ask-agent', res, logWarn: ctx.log.bind(null, 'WARN'), req, feature: 'ask' };
    // Resolved BEFORE the reservation (it decides the charge) and before the
    // stream opens, so an AI-off org, an unloadable org key, a missing provider
    // (409) or the Platform model outside its window (503) is an ordinary HTTP
    // error rather than an SSE frame.
    await withAiCallReservation({
      ...reservation,
      resolve: async () => (served = await resolveOrgModelSelection({ orgId, provider, model, apiKey, region: providerRegion })),
    }, async (slot, selection) => {
      aiSlot = slot;
      ctx.log('INFO', 'Ask how-to stream requested', { queryLength: query.length, provider, model, waived: slot.waived });
      const index = await getDocsIndex();
      // Fitted before the stream opens, so a question too long for the model's
      // window is an ordinary 400 rather than an SSE frame.
      const plan = planHowTo({ query, index, history, contextWindow: modelContextWindow(selection.provider), maxOutputTokens: ASK_MAX_OUTPUT_TOKENS });
      recordRetrieval('howto-stream', plan.sources.length);

      const sse = initSSEStream(req, res, CoreConstants.SSE_STREAM_TIMEOUT_MS);
      let firstToken = true;
      // The request is sent below: the slot is spent from here on.
      slot.markConsumed();
      const { sources, events } = streamHowTo({
        model: selection.model,
        query,
        index,
        plan,
        ...aiCallSettings({ selection, signal: sse.signal, maxOutputTokens: ASK_MAX_OUTPUT_TOKENS, temperature: ASK_TEMPERATURE }),
      });
      // Emit the grounded sources up-front so the UI can show them while tokens arrive.
      sse.send({ type: 'sources', data: sources });
      // A provider error throws out of `events` into the error handler below.
      for await (const event of events) {
        if (event.type === 'provider-responded') continue;
        if (event.type === 'usage') { usage = event.usage; continue; }
        if (sse.aborted()) break;
        if (firstToken) { recordTtft('howto-stream', { provider: selection.provider, model: selection.modelId }, startedAt); firstToken = false; }
        sse.send({ type: 'token', data: event.text });
      }

      const labels = metricLabelsOf(selection);
      if (!sse.aborted()) {
        // Who answered and what it cost — shown under the answer, never key material.
        sse.done({ type: 'done', data: { servedBy: servedByOf(selection), usage: tokenUsage(usage) } });
        // Completed stream keeps the reserved slot (provider round-trip incurred).
        recordAi('howto-stream', labels, 'success', startedAt);
        auditAskQuery(userId, orgId, {
          queryLength: query.length,
          streamed: true,
          outcome: 'success',
          quota: askQuotaDetail(slot, true),
          ai: usageBlock(selection, usage, true),
        });
      } else {
        // A no-op once the request was sent: a sent call is never refunded.
        slot.refund();
        recordAi('howto-stream', labels, 'aborted', startedAt);
        auditAskQuery(userId, orgId, {
          queryLength: query.length,
          streamed: true,
          outcome: 'failure',
          quota: askQuotaDetail(slot, slot.isConsumed()),
          ai: usageBlock(selection, usage, slot.isConsumed()),
        });
      }
      recordAiTokens('howto-stream', { ...labels, tier: req.user?.tier }, tokenUsage(usage));
      slot.reportUsage(tokenUsage(usage));
      res.end();
    }, (error) => {
      logger.error('Ask how-to stream failed', { requestId: ctx.requestId, error: errorMessage(error) });
      aiSlot?.refund();
      const kept = aiSlot?.isConsumed() ?? false;
      recordAi('howto-stream', metricLabelsOf(served), failureOutcome(error, served?.provider), startedAt);
      // Whatever the provider reported before failing (a how-to answer is ONE
      // step, so there is no per-step usage to sum — a call cut off mid-stream
      // reports none, and nothing is invented in its place).
      recordAiTokens('howto-stream', { ...metricLabelsOf(served), tier: req.user?.tier }, tokenUsage(usage));
      aiSlot?.reportUsage(tokenUsage(usage));
      auditAskQuery(userId, orgId, {
        queryLength: query.length,
        streamed: true,
        outcome: 'failure',
        quota: askQuotaDetail(aiSlot, kept),
        ai: usageBlock(served, usage, kept),
      });
      sendAskFailure(res, error, 'Failed to answer the question', served);
    });
  }));

  return router;
}
