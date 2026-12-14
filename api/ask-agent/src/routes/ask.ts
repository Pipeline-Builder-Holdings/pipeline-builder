// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import {
  ASK_HOWTO_PROMPT_VERSION,
  aiCallSettings,
  aiUsageAuditDetails,
  getAvailableProviders, modelContextWindow, planHowTo, platformDefault, platformDefaultProblem,
  resolveModelSelection,
  resolveOrgModelSelection,
  runWithFailover,
  streamHowTo,
  tokenUsage,
} from '@pipeline-builder/ai-core';
import type { AIUsageAuditDetails, LanguageModelUsage, ResolvedModelSelection } from '@pipeline-builder/ai-core';
import {
  audited,
  clientAbortSignal,
  createLogger,
  errorMessage,
  fetchOrgAIAccess,
  initSSEStream,
  isKeylessProviderId,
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
import { recordAi, recordAiTokens, recordAskFeedback, recordFailover, recordHelpSearchMiss, recordRetrieval, recordTtft, type AiOutcome } from '../services/ai-metrics.js';
import { getDocsIndex } from '../services/docs-index.js';
import { probeSelfHostedModel } from '../services/model-probe.js';
import { askDefaultMisconfigured, askModelAvailability, askModelScheduleNotice, sendAskFailure } from '../services/model-window.js';
import { ASK_MAX_OUTPUT_TOKENS, ASK_TEMPERATURE } from '../services/model.js';
import { turnBilling, type TurnBilling } from '../services/turn-billing.js';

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

/** Who would answer a turn naming no provider: a provider id, or why the platform default cannot serve. */
interface PlatformTarget {
  provider?: string;
  /** Set when a configured default is refused (AI_DEFAULT_PROVIDER / AI_DEFAULT_MODEL): a tenant-safe sentence naming only the setting. */
  misconfigured?: string;
}

/** The predicted answerer for this org, or that AI is switched off for it. */
type Prediction = PlatformTarget & { aiEnabled: boolean };

/**
 * The provider a turn for this org would be answered by, for the availability
 * PREDICTION only: the org's first own (key-based) provider, else the platform
 * default. Reads the org's posture (cached), never its key — `/availability` is
 * asked on every panel open and must not cause a key read.
 */
async function predictedProvider(orgId: string): Promise<Prediction> {
  const access = await fetchOrgAIAccess(orgId);
  if (!access.aiEnabled) return { aiEnabled: false };
  const own = access.providers.find((p) => !isKeylessProviderId(p));
  return own ? { provider: own, aiEnabled: true } : { ...platformTarget(), aiEnabled: true };
}

/**
 * The platform default's provider; else, when a CONFIGURED default refuses to serve,
 * why (so the panel says "misconfigured", not "no provider is configured" — the
 * operator's fix is a different one); else nothing (no provider at all).
 */
function platformTarget(): PlatformTarget {
  try {
    return { provider: resolveModelSelection({}).provider };
  } catch {
    const problem = platformDefaultProblem();
    return problem ? { misconfigured: problem.message } : {};
  }
}

/** The client-facing "answered by" block for a turn's `done` event. */
export function servedByOf(served: ResolvedModelSelection): { provider: string; model: string; fallbackFrom?: string } {
  return { provider: served.provider, model: served.modelId, ...(served.fallbackFrom ? { fallbackFrom: served.fallbackFrom } : {}) };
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
  /**
   * The slots platform FAILOVER attempts reserved, in order — each a second AI
   * call on the next provider, billed at that model's weight. Absent when the
   * turn did not fail over.
   */
  failover?: AskFailoverSlotDetail[];
}

/** One failover attempt's slot, as {@link AskQuotaDetail.failover} records it. */
export interface AskFailoverSlotDetail {
  slot: AiQuotaSettlement;
  waived?: AiSlotWaiver;
  /** The model the attempt was sent to. */
  model?: string;
  amount: number;
  used?: number;
  limit?: number;
}

type DetailSlot = Pick<AiCallSlot, 'reservation' | 'waived' | 'amount'> & Partial<Pick<AiCallSlot, 'isConsumed' | 'attribution'>>;

function failoverDetail(slot: DetailSlot): AskFailoverSlotDetail {
  if (slot.waived) return { slot: 'waived', waived: slot.waived, ...(slot.attribution?.model ? { model: slot.attribution.model } : {}), amount: 0 };
  return {
    slot: slot.isConsumed?.() ? 'kept' : 'refunded',
    ...(slot.attribution?.model ? { model: slot.attribution.model } : {}),
    amount: slot.amount,
    used: slot.reservation.quota.used,
    limit: slot.reservation.quota.limit,
  };
}

/**
 * Build {@link AskQuotaDetail} from the call's slot (absent when the body never
 * ran) and any slots its failover attempts reserved.
 */
export function askQuotaDetail(slot: DetailSlot | undefined, kept: boolean, failoverSlots: readonly DetailSlot[] = []): AskQuotaDetail {
  const failover = failoverSlots.length ? { failover: failoverSlots.map(failoverDetail) } : {};
  if (slot?.waived) return { type: 'aiCalls', slot: 'waived', waived: slot.waived, amount: 0, ...failover };
  return {
    type: 'aiCalls',
    slot: kept ? 'kept' : 'refunded',
    ...(slot ? { amount: slot.amount, used: slot.reservation.quota.used, limit: slot.reservation.quota.limit } : {}),
    ...failover,
  };
}

/** `scheduled_off` when the self-hosted model's schedule explains the failure, else `error`. */
export function failureOutcome(error: unknown, provider: string | undefined): AiOutcome {
  return askModelScheduleNotice(provider, typeof error === 'string' ? error : errorMessage(error)) ? 'scheduled_off' : 'error';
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

  // -- GET /ask-agent/providers  list configured AI providers ----------------------
  router.get('/providers', requireAskAccess, requireFeature('ai_generation'), withRoute(async ({ res }) => {
    // `default`: the operator's AI_DEFAULT_PROVIDER, which a picker must follow (see platformDefault).
    return sendSuccess(res, 200, { providers: getAvailableProviders(), default: platformDefault() });
  }));

  // -- GET /ask-agent/availability  can the assistant answer right now? ------------
  //
  // Asked by the panel BEFORE the user types, so it can open straight into help
  // topics rather than inviting a question that is going to fail. Outside its
  // business-hours window `ask-model` has zero replicas, and without this the
  // only signal would be the failed turn itself.
  //
  // Without `?probe=true`, resolution is CONFIGURATION ONLY — `resolveModelSelection`
  // never opens a socket (see services/model-window.ts) — so this stays a cheap,
  // side-effect free read that never wakes the model. It therefore PREDICTS from
  // the configured schedule rather than observing the Deployment: a `true` here
  // is "no reason to think it is off", and a turn that still fails is explained
  // by `sendAskFailure`. Deliberately no quota reservation: no
  // provider is contacted and nothing is billed.
  //
  // Predicts what the routes below resolve when the caller names no provider:
  // the org's own provider when it configured one, else the registry's first.
  // An org whose administrators switched AI off is told so (`reason: 'disabled'`).
  //
  // `?probe=true` (opt-in; the three AI create forms use it) additionally makes ONE live
  // request to the self-hosted model server — see services/model-probe.ts — and
  // `?provider=<id>` lets a caller that sends an explicit provider ask about that
  // one instead of the predicted default.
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
    let predicted: Prediction;
    try {
      predicted = await predictedProvider(orgId);
    } catch {
      // Platform could not confirm the org's AI settings. This route only
      // PREDICTS: fall back to the platform default, and let a turn that is then
      // refused explain itself (503) — as the schedule prediction already does.
      predicted = { ...platformTarget(), aiEnabled: true };
    }
    if (!predicted.aiEnabled) {
      return sendSuccess(res, 200, {
        available: false,
        reason: 'disabled',
        message: 'AI features are turned off for this organization. The help topics below cover the same material.',
      });
    }
    // Only a configured provider id is honoured from the query string.
    const query = req.query ?? {};
    const requested = typeof query.provider === 'string' ? query.provider : undefined;
    const provider = requested && getAvailableProviders().some((p) => p.id === requested)
      ? requested
      : predicted.provider;

    // A configured default the server refuses (AI_DEFAULT_PROVIDER not available
    // here, AI_DEFAULT_MODEL not offered) is its own answer: an operator fixes a
    // setting, which "no provider is configured" would misdirect.
    if (!provider && predicted.misconfigured) return sendSuccess(res, 200, askDefaultMisconfigured(predicted.misconfigured));

    // No provider (no org key, no platform key, no OPENAI_COMPATIBLE_BASE_URL) is
    // a real "cannot answer", and unlike the schedule it does not come back on
    // its own — askModelAvailability reports it as not-configured.
    const availability = askModelAvailability(provider);

    // Cloud providers are never probed: their uptime is not this deployment's to
    // observe, and a probe would cost nothing useful.
    if (query.probe === 'true' && availability.available && provider === OPENAI_COMPATIBLE_PROVIDER_ID) {
      const { reachable } = await probeSelfHostedModel();
      if (!reachable) {
        return sendSuccess(res, 200, {
          available: false,
          reason: 'unreachable',
          message: 'The Ask assistant\'s self-hosted model is not responding. It may be switched off or still starting up — ask an operator to check it.',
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
    const { query, provider, model, apiKey, history } = parsed.value;
    const startedAt = Date.now();
    // The selection that ACTUALLY served the turn (after org-key selection and any
    // failover) — what the metrics, the audit row and the failure explanation use.
    let served: ResolvedModelSelection | undefined;
    let usage: LanguageModelUsage | undefined;
    let aiSlot: AiCallSlot | undefined;
    let billing: TurnBilling | undefined;
    // The provider RESPONDED: gates failover only (the slot is consumed at send).
    let providerResponded = false;
    const clientGone = clientAbortSignal(res);
    const reservation: AiCallReservationOptions = { quotaService, orgId, serviceName: 'ask-agent', res, logWarn: ctx.log.bind(null, 'WARN'), req, feature: 'ask' };
    // The model is resolved BEFORE the reservation: it decides the charge (a
    // BYOK key reserves nothing, a weighted model reserves its weight).
    await withAiCallReservation({
      ...reservation,
      resolve: () => resolveOrgModelSelection({ orgId, provider, model, apiKey }),
    }, async (slot, selection) => {
      aiSlot = slot;
      billing = turnBilling({ ...reservation, res: undefined }, slot, selection);
      const bill = billing;
      ctx.log('INFO', 'Ask how-to requested', { queryLength: query.length, provider, model, waived: slot.waived });
      const index = await getDocsIndex();
      served = selection;
      let retrievalRecorded = false;
      // A platform-key provider that fails retryably BEFORE responding is
      // retried on the next platform provider (its own slot); a BYO/org-key turn never is.
      const { value: result } = await runWithFailover(selection, async (sel) => {
        await bill.enter(sel);
        served = sel;
        // Fitted to the SERVING model's window before anything is sent, so a
        // question that cannot fit is a 400 with the slot refunded.
        const plan = planHowTo({ query, index, history, contextWindow: modelContextWindow(sel.provider), maxOutputTokens: ASK_MAX_OUTPUT_TOKENS });
        if (!retrievalRecorded) { recordRetrieval('howto', plan.sources.length); retrievalRecorded = true; }
        // The request is sent below: the slot is spent from here on.
        bill.slot.markConsumed();
        const { sources, events } = streamHowTo({
          model: sel.model,
          query,
          index,
          plan,
          ...aiCallSettings({ selection: sel, signal: clientGone, maxOutputTokens: ASK_MAX_OUTPUT_TOKENS, temperature: ASK_TEMPERATURE }),
        });
        let text = '';
        for await (const event of events) {
          if (event.type === 'provider-responded') {
            providerResponded = true;
          } else if (event.type === 'usage') {
            usage = event.usage;
          } else {
            if (!text) recordTtft('howto', { provider: sel.provider, model: sel.modelId }, startedAt);
            text += event.text;
          }
        }
        return { text, sources };
      }, {
        contacted: () => providerResponded || bill.quotaRefused,
        onFailover: (from, to) => {
          recordFailover('howto', from, to);
          ctx.log('WARN', 'Ask how-to failed over', { from, to });
        },
      });
      const labels = { provider: served.provider, model: served.modelId };
      const kept = bill.slot.isConsumed();
      recordAiTokens('howto', { provider: served.provider, keySource: served.keySource, tier: req.user?.tier }, tokenUsage(usage));
      bill.reportUsage(tokenUsage(usage));
      if (clientGone.aborted) {
        // Nobody is left to answer: no response, and the slot stays spent (the
        // request was sent — the provider billed what it processed).
        recordAi('howto', labels, 'aborted', startedAt);
        auditAskQuery(userId, orgId, {
          queryLength: query.length,
          streamed: false,
          outcome: 'failure',
          quota: askQuotaDetail(slot, slot.isConsumed(), bill.failoverSlots),
          ai: usageBlock(served, usage, kept),
        });
        return;
      }
      ctx.log('COMPLETED', 'Ask how-to answered', { sources: result.sources.length });
      recordAi('howto', labels, 'success', startedAt);
      auditAskQuery(userId, orgId, {
        queryLength: query.length,
        sources: result.sources.length,
        streamed: false,
        outcome: 'success',
        quota: askQuotaDetail(slot, true, bill.failoverSlots),
        ai: usageBlock(served, usage, true),
      });
      sendSuccess(res, 200, result);
    }, (error) => {
      logger.error('Ask how-to failed', { requestId: ctx.requestId, error: errorMessage(error) });
      billing?.refundUnsent();
      const kept = aiSlot?.isConsumed() ?? false;
      recordAi('howto', { provider: served?.provider, model: served?.modelId }, failureOutcome(error, served?.provider), startedAt);
      // A failed turn still paid for whatever the provider reported before it
      // failed — counted exactly as the stream route counts it.
      recordAiTokens('howto', { provider: served?.provider, keySource: served?.keySource, tier: req.user?.tier }, tokenUsage(usage));
      if (billing) billing.reportUsage(tokenUsage(usage));
      else aiSlot?.reportUsage(tokenUsage(usage));
      auditAskQuery(userId, orgId, {
        queryLength: query.length,
        streamed: false,
        outcome: 'failure',
        quota: askQuotaDetail(aiSlot, kept, billing?.failoverSlots),
        ai: usageBlock(served, usage, billing?.slot.isConsumed() ?? kept),
      });
      sendAskFailure(res, error, 'Failed to answer the question', served?.provider);
    });
  }));

  // -- POST /ask-agent/stream  grounded how-to answer as SSE -----------------------
  router.post('/stream', requireAskAccess, requireFeature('ai_generation'), requireOrgAIEnabled, audited('ask.query'), withRoute(async ({ req, res, ctx, orgId, userId }) => {
    const parsed = validateBody(req, AskBodySchema);
    if (!parsed.ok) return sendBadRequest(res, parsed.error);
    const { query, provider, model, apiKey, history } = parsed.value;
    const startedAt = Date.now();
    let served: ResolvedModelSelection | undefined;
    let usage: LanguageModelUsage | undefined;
    let aiSlot: AiCallSlot | undefined;
    let billing: TurnBilling | undefined;
    // The provider RESPONDED: gates failover only. The slot is consumed at SEND, so
    // a later failure, timeout or abort keeps it; a failure before the send refunds.
    let providerResponded = false;
    const reservation: AiCallReservationOptions = { quotaService, orgId, serviceName: 'ask-agent', res, logWarn: ctx.log.bind(null, 'WARN'), req, feature: 'ask' };
    // Resolved BEFORE the reservation (it decides the charge) and before the
    // stream opens, so an AI-off org, an unloadable org key or a missing
    // configuration is an ordinary HTTP error rather than an SSE frame.
    await withAiCallReservation({
      ...reservation,
      resolve: () => resolveOrgModelSelection({ orgId, provider, model, apiKey }),
    }, async (slot, selection) => {
      aiSlot = slot;
      billing = turnBilling({ ...reservation, res: undefined }, slot, selection);
      const bill = billing;
      ctx.log('INFO', 'Ask how-to stream requested', { queryLength: query.length, provider, model, waived: slot.waived });
      const index = await getDocsIndex();
      served = selection;
      // Fitted before the stream opens, so a question too long for the model's
      // window is an ordinary 400 rather than an SSE frame. Re-planned on a
      // failover to a provider with a different window.
      let plan = planHowTo({ query, index, history, contextWindow: modelContextWindow(selection.provider), maxOutputTokens: ASK_MAX_OUTPUT_TOKENS });
      recordRetrieval('howto-stream', plan.sources.length);

      const sse = initSSEStream(req, res, CoreConstants.SSE_STREAM_TIMEOUT_MS);
      let sourcesSent = false;
      let firstToken = true;
      await runWithFailover(selection, async (sel) => {
        await bill.enter(sel);
        served = sel;
        if (sel !== selection) plan = planHowTo({ query, index, history, contextWindow: modelContextWindow(sel.provider), maxOutputTokens: ASK_MAX_OUTPUT_TOKENS });
        // The request is sent below: the slot is spent from here on.
        bill.slot.markConsumed();
        const { sources, events } = streamHowTo({
          model: sel.model,
          query,
          index,
          plan,
          ...aiCallSettings({ selection: sel, signal: sse.signal, maxOutputTokens: ASK_MAX_OUTPUT_TOKENS, temperature: ASK_TEMPERATURE }),
        });
        // Emit the grounded sources up-front so the UI can show them while tokens
        // arrive — once: a failover retrieves the same sources for the same query.
        if (!sourcesSent) {
          sse.send({ type: 'sources', data: sources });
          sourcesSent = true;
        }
        // A provider error throws out of `events` into the error handler below.
        for await (const event of events) {
          if (event.type === 'provider-responded') {
            providerResponded = true;
            continue;
          }
          if (event.type === 'usage') { usage = event.usage; continue; }
          if (sse.aborted()) break;
          if (firstToken) { recordTtft('howto-stream', { provider: sel.provider, model: sel.modelId }, startedAt); firstToken = false; }
          sse.send({ type: 'token', data: event.text });
        }
        return sources.length;
      }, {
        contacted: () => providerResponded || bill.quotaRefused,
        onFailover: (from, to) => {
          recordFailover('howto-stream', from, to);
          ctx.log('WARN', 'Ask how-to stream failed over', { from, to });
        },
      });

      const labels = { provider: served.provider, model: served.modelId };
      if (!sse.aborted()) {
        // Who answered (after org-key selection and any failover) and what it
        // cost — shown under the answer, never key material.
        sse.done({ type: 'done', data: { servedBy: servedByOf(served), usage: tokenUsage(usage) } });
        // Completed stream keeps the reserved slot (provider round-trip incurred).
        recordAi('howto-stream', labels, 'success', startedAt);
        auditAskQuery(userId, orgId, {
          queryLength: query.length,
          streamed: true,
          outcome: 'success',
          quota: askQuotaDetail(slot, true, bill.failoverSlots),
          ai: usageBlock(served, usage, true),
        });
      } else {
        // A no-op once the request was sent: a sent call is never refunded.
        bill.refundUnsent();
        recordAi('howto-stream', labels, 'aborted', startedAt);
        auditAskQuery(userId, orgId, {
          queryLength: query.length,
          streamed: true,
          outcome: 'failure',
          quota: askQuotaDetail(slot, slot.isConsumed(), bill.failoverSlots),
          ai: usageBlock(served, usage, bill.slot.isConsumed()),
        });
      }
      recordAiTokens('howto-stream', { provider: served.provider, keySource: served.keySource, tier: req.user?.tier }, tokenUsage(usage));
      bill.reportUsage(tokenUsage(usage));
      res.end();
    }, (error) => {
      logger.error('Ask how-to stream failed', { requestId: ctx.requestId, error: errorMessage(error) });
      billing?.refundUnsent();
      const kept = aiSlot?.isConsumed() ?? false;
      recordAi('howto-stream', { provider: served?.provider, model: served?.modelId }, failureOutcome(error, served?.provider), startedAt);
      // Whatever the provider reported before failing (a how-to answer is ONE
      // step, so there is no per-step usage to sum — a call cut off mid-stream
      // reports none, and nothing is invented in its place).
      recordAiTokens('howto-stream', { provider: served?.provider, keySource: served?.keySource, tier: req.user?.tier }, tokenUsage(usage));
      if (billing) billing.reportUsage(tokenUsage(usage));
      else aiSlot?.reportUsage(tokenUsage(usage));
      auditAskQuery(userId, orgId, {
        queryLength: query.length,
        streamed: true,
        outcome: 'failure',
        quota: askQuotaDetail(aiSlot, kept, billing?.failoverSlots),
        ai: usageBlock(served, usage, billing?.slot.isConsumed() ?? kept),
      });
      sendAskFailure(res, error, 'Failed to answer the question', served?.provider);
    });
  }));

  return router;
}
