// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import {
  AI_ROUTE_TIMEOUT_MS,
  ASK_HOWTO_PROMPT_VERSION,
  aiCallSettings,
  aiUsageAuditDetails,
  getAvailableProviders, planHowTo, platformDefault, platformModelWindow,
  resolveOrgModelSelection,
  streamHowTo,
  tokenUsage,
} from '@pipeline-builder/ai-core';
import type { AIUsageAuditDetails, AskSource, LanguageModelUsage, ResolvedModelSelection } from '@pipeline-builder/ai-core';
import {
  aiErrorCode,
  audited,
  clientAbortSignal,
  createLogger,
  errorMessage,
  fetchOrgAIAccess,
  handleAIError,
  initSSEStream,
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
import { extendRequestTimeout, rateLimitByOrg, withAiCallReservation, withRoute, type AiCallReservationOptions, type AiCallSlot, type AiSlotWaiver } from '@pipeline-builder/api-server';
import { CoreConstants } from '@pipeline-builder/pipeline-core';
import { Router, type Request, type Response } from 'express';

import { requireAskAccess } from '../authz.js';
import { config, SERVICE_NAME } from '../config.js';
import { AskBodySchema, AskFeedbackSchema, type AskFeedback, type AskFeedbackKind } from '../request-schema.js';
import { recordAi, recordAiTokens, recordAskFeedback, recordAskFeedbackReason, recordHelpSearchMiss, recordRetrieval, recordTtft, recordTurnIncomplete, type AiMetricLabels, type TurnIncomplete } from '../services/ai-metrics.js';
import { askQuestionRateLimit } from '../services/ask-rate-limit.js';
import { getDocsIndex } from '../services/docs-index.js';
import { askModelAvailability, assertAskOpen, failureOutcome } from '../services/model-window.js';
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
    /** A failed turn's bounded code (api-core `aiErrorCode`): why, never the provider's text. */
    errorCode?: string;
    /** The answer ended short: cut at the output cap. */
    incomplete?: HowToIncomplete;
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

/**
 * Whether the org's `aiCalls` for the period are spent, read with the caller's
 * own token. A PREDICTION only: anything but a confirmed, capped, exhausted
 * reading (unlimited, the quota service unreachable, a fail-open sentinel, an
 * error) is `false`, and the turn's own reservation still decides.
 */
async function aiCallsExhausted(quotaService: QuotaService, orgId: string, authHeader: string | undefined): Promise<boolean> {
  if (!authHeader) return false;
  try {
    const status = await quotaService.check(orgId, 'aiCalls', authHeader);
    return !status.failOpen && !status.unlimited && !status.allowed;
  } catch {
    return false;
  }
}

/** A how-to answer that ended short: cut at the output cap (it takes no agent steps). */
type HowToIncomplete = Extract<TurnIncomplete, 'length'>;

/** What a finished how-to answer carries to its sink. */
interface HowToAnswer {
  text: string;
  sources: AskSource[];
  selection: ResolvedModelSelection;
  usage?: LanguageModelUsage;
  incomplete?: HowToIncomplete;
}

/**
 * Where a how-to turn's answer goes: collected into one JSON body, or streamed
 * as SSE. The turn itself ({@link answerHowTo}) is the same either way.
 */
interface HowToSink {
  /** Open the answer (the SSE stream) and return the signal that cancels the model call. */
  open(): AbortSignal;
  /** The grounded sources, before the first token. */
  sources(sources: AskSource[]): void;
  /** One chunk of answer text. */
  token(text: string): void;
  /** Whether the reader has gone (nothing more is sent). */
  aborted(): boolean;
  /** The whole answer (never called once the reader has gone). */
  done(answer: HowToAnswer): void;
  /** After settlement: end the response. */
  close(): void;
}

/** The JSON sink: the text is collected and answered once. */
function jsonSink(res: Response): HowToSink {
  // Taken up front so a client that leaves while the model is resolved is seen.
  const clientGone = clientAbortSignal(res);
  return {
    open: () => clientGone,
    sources: () => {},
    token: () => {},
    aborted: () => clientGone.aborted,
    done: ({ text, sources, incomplete }) => { sendSuccess(res, 200, { text, sources, ...(incomplete ? { incomplete } : {}) }); },
    close: () => {},
  };
}

/** The SSE sink: sources up front, then tokens, then `done` with who answered and what it cost. */
function sseSink(req: Request, res: Response): HowToSink {
  let sse: ReturnType<typeof initSSEStream> | undefined;
  return {
    open: () => (sse = initSSEStream(req, res, CoreConstants.SSE_STREAM_TIMEOUT_MS)).signal,
    sources: (sources) => sse?.send({ type: 'sources', data: sources }),
    token: (text) => sse?.send({ type: 'token', data: text }),
    aborted: () => sse?.aborted() ?? false,
    // Who answered and what it cost — shown under the answer, never key material.
    done: ({ selection, usage, incomplete }) => sse?.done({
      type: 'done',
      data: { servedBy: servedByOf(selection), usage: tokenUsage(usage), ...(incomplete ? { incomplete } : {}) },
    }),
    close: () => { res.end(); },
  };
}

/**
 * One grounded how-to turn, answered to a JSON or an SSE {@link HowToSink}.
 *
 * The model is resolved BEFORE the reservation: it decides the charge (a BYOK
 * key reserves nothing, a weighted model reserves its weight), and a turn naming
 * no provider while the Platform model is unavailable is a 409 that reserves
 * nothing. Resolution also comes before the SSE stream opens, so every refusal
 * (an AI-off org, an unloadable org key, a missing provider, a closed window) is
 * an ordinary HTTP error rather than an SSE frame.
 */
function answerHowTo(quotaService: QuotaService, streamed: boolean) {
  const route = streamed ? 'howto-stream' : 'howto';
  return withRoute(async ({ req, res, ctx, orgId, userId }) => {
    const parsed = validateBody(req, AskBodySchema);
    if (!parsed.ok) return sendBadRequest(res, parsed.error);
    const { query, provider, model, apiKey, providerRegion, history } = parsed.value;
    const startedAt = Date.now();
    // The selection that served the turn — what the metrics, the audit row and
    // the failure explanation use.
    let served: ResolvedModelSelection | undefined;
    let usage: LanguageModelUsage | undefined;
    let aiSlot: AiCallSlot | undefined;
    const sink = streamed ? sseSink(req, res) : jsonSink(res);
    const reservation: AiCallReservationOptions = { quotaService, orgId, serviceName: SERVICE_NAME, res, logWarn: ctx.log.bind(null, 'WARN'), req, feature: 'ask' };
    await withAiCallReservation({
      ...reservation,
      resolve: async () => {
        // Outside Ask's own window (or with Ask switched off) no question is
        // taken: 503, nothing reserved.
        assertAskOpen();
        return (served = await resolveOrgModelSelection({ orgId, provider, model, apiKey, region: providerRegion }));
      },
    }, async (slot, selection) => {
      aiSlot = slot;
      ctx.log('INFO', 'Ask how-to requested', { streamed, queryLength: query.length, provider, model, waived: slot.waived });
      const index = await getDocsIndex();
      const plan = planHowTo({ query, index, history });
      recordRetrieval(route, plan.sources.length);
      const signal = sink.open();
      // The request is sent below: the slot is spent from here on.
      slot.markConsumed();
      const { sources, events } = streamHowTo({
        model: selection.model,
        query,
        index,
        plan,
        ...aiCallSettings({ selection, signal, maxOutputTokens: ASK_MAX_OUTPUT_TOKENS, temperature: ASK_TEMPERATURE }),
      });
      // Up front, so the UI can show them while tokens arrive.
      sink.sources(sources);
      let text = '';
      let finishReason: string | undefined;
      // A provider error throws out of `events` into the error handler below.
      for await (const event of events) {
        if (event.type === 'provider-responded') continue;
        if (event.type === 'usage') { usage = event.usage; finishReason = event.finishReason; continue; }
        if (sink.aborted()) break;
        if (!text) recordTtft(route, metricLabelsOf(selection), startedAt);
        text += event.text;
        sink.token(event.text);
      }

      const labels = metricLabelsOf(selection);
      if (!sink.aborted()) {
        // Cut at ASK_MAX_OUTPUT_TOKENS: answered, but not a whole answer — said
        // on the wire, on the audit row and in ask_turn_incomplete_total.
        const incomplete: HowToIncomplete | undefined = finishReason === 'length' ? 'length' : undefined;
        if (incomplete) recordTurnIncomplete(route, incomplete);
        ctx.log('COMPLETED', 'Ask how-to answered', { streamed, sources: sources.length, ...(incomplete ? { incomplete } : {}) });
        // A completed answer keeps the reserved slot (provider round-trip incurred).
        recordAi(route, labels, 'success', startedAt);
        auditAskQuery(userId, orgId, {
          queryLength: query.length,
          sources: sources.length,
          streamed,
          outcome: 'success',
          quota: askQuotaDetail(slot, true),
          ai: usageBlock(selection, usage, true),
          ...(incomplete ? { incomplete } : {}),
        });
        sink.done({ text, sources, selection, usage, incomplete });
      } else {
        // Nobody is left to answer. A no-op once the request was sent: the
        // slot stays spent (the provider billed what it processed).
        slot.refund();
        recordAi(route, labels, 'aborted', startedAt);
        auditAskQuery(userId, orgId, {
          queryLength: query.length,
          streamed,
          outcome: 'failure',
          quota: askQuotaDetail(slot, slot.isConsumed()),
          ai: usageBlock(selection, usage, slot.isConsumed()),
        });
      }
      recordAiTokens(route, { ...labels, tier: req.user?.tier }, tokenUsage(usage));
      slot.reportUsage(tokenUsage(usage));
      sink.close();
    }, (error) => {
      logger.error('Ask how-to failed', { streamed, requestId: ctx.requestId, error: errorMessage(error) });
      aiSlot?.refund();
      const kept = aiSlot?.isConsumed() ?? false;
      recordAi(route, metricLabelsOf(served), failureOutcome(error), startedAt, error);
      // Whatever the provider reported before failing (a how-to answer is ONE
      // step, so there is no per-step usage to sum — a call cut off mid-stream
      // reports none, and nothing is invented in its place).
      recordAiTokens(route, { ...metricLabelsOf(served), tier: req.user?.tier }, tokenUsage(usage));
      aiSlot?.reportUsage(tokenUsage(usage));
      auditAskQuery(userId, orgId, {
        queryLength: query.length,
        streamed,
        outcome: 'failure',
        quota: askQuotaDetail(aiSlot, kept),
        ai: usageBlock(served, usage, kept),
        errorCode: aiErrorCode(error),
      });
      handleAIError(res, error, 'Failed to answer the question', served?.keySource);
    });
  });
}

/**
 * What each kind of feedback records: its metric, and the audit detail it adds
 * (none for a help-search miss, which is counted only). The schema guarantees
 * `rating` for `answer` and `reason` for `answer-reason`.
 */
const FEEDBACK_RECORDERS = {
  'help-search-miss': () => {
    recordHelpSearchMiss();
    return undefined;
  },
  // The reason after a thumbs-down: the vote was already counted, so this
  // records the reason alone (an allowlisted value, never free text).
  'answer-reason': ({ reason }) => {
    recordAskFeedbackReason(reason!);
    return { reason: reason! };
  },
  'answer': ({ rating, sources }) => {
    recordAskFeedback(rating!, (sources?.length ?? 0) > 0);
    return { rating: rating! };
  },
} satisfies Record<AskFeedbackKind, (feedback: AskFeedback) => Record<string, string> | undefined>;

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
  // In precedence order: the deployment turned Ask off (ASK_AGENT_ENABLED=false)
  // → `disabled-by-deployment` (`requiresProvider: false`); the org switched AI
  // off → `disabled`; Ask outside its
  // own window → `ask-scheduled-off` (with `resumesAt`, `requiresProvider:
  // false`: the panel shows help topics and offers no provider). Then, since a
  // turn naming NO provider runs on the Platform model, its window
  // (`askModelAvailability`): disabled → `own-key-only`, outside its window →
  // `scheduled-off` (with `resumesAt`), both `requiresProvider: true` — the
  // panel offers "Use an AI provider". An org's saved keys never answer an unnamed turn,
  // so they do not make the assistant "available" here. An org whose
  // administrators switched AI off is told so (`reason: 'disabled'`).
  //
  // CONFIGURATION ONLY: a cheap, side-effect free read that never calls a model
  // and reserves no quota.
  //
  // Capped per USER (`ASK_AVAILABILITY_RATE_LIMIT_PER_MIN`, default 30),
  // because the panel asks it on every open. It draws neither from the per-org
  // Ask limit (questions only) nor from apiCalls (a QUOTA_EXEMPT_ROUTE).
  const availabilityPerUser = rateLimitByOrg({
    name: 'ask-availability',
    keyBy: 'user',
    max: config.rateLimits.availabilityPerMin,
    windowMs: 60_000,
    message: 'Too many Ask availability checks',
  });
  router.get('/availability', requireAskAccess, requireFeature('ai_generation'), availabilityPerUser, withRoute(async ({ req, res, orgId }) => {
    // The deployment's own switch outranks everything, the org's included: with
    // ASK_AGENT_ENABLED=false no question is taken here at all.
    if (!config.enabled) return sendSuccess(res, 200, askModelAvailability());
    let aiEnabled = true;
    let orgProviders: string[] = [];
    try {
      ({ aiEnabled, providers: orgProviders } = await fetchOrgAIAccess(orgId));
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
    const answer = askModelAvailability();
    // Nothing a provider or quota could change while Ask's own window is closed.
    if (!answer.available && !answer.requiresProvider) return sendSuccess(res, 200, answer);
    const exhausted = await aiCallsExhausted(quotaService, orgId, req.headers.authorization);
    return sendSuccess(res, 200, {
      ...answer,
      // What WOULD work while the Platform model is off: the org's saved-key
      // providers (ids only), so the panel can offer one in a click.
      ...(!answer.available && orgProviders.length ? { orgProviders } : {}),
      // A Platform-model question would 429: said up front instead of after it is asked.
      ...(exhausted ? { aiCallsExhausted: true } : {}),
    });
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
  // about the DOCS corpus, which help serves to everyone — a reader on an
  // ASK_AGENT_ENABLED=false deployment, or an org without the AI entitlement,
  // is exactly whose failed searches this is meant to count, and the gate would drop them
  // silently. Nothing is bypassed: an answer rating can only follow a turn that
  // was itself gated, and `requireAskAccess` still applies.
  //
  // No aiCalls reservation: nothing is generated and no provider is contacted.
  // It is still metered like every route under the `/ask-agent` mount
  // (app-routes): `apiCallsQuota` counts each 2xx as ONE apiCall and refuses it
  // once the org's apiCalls are spent. The per-org Ask limit does not apply: it
  // caps questions, and a rating is not one.
  // Answers with the ordinary success envelope rather than a bare 204 — the
  // browser client parses every 2xx as the envelope and treats an empty body as
  // a malformed response, so a 204 would make every rating throw in the caller.
  router.post('/feedback', requireAskAccess, audited('ask.feedback'), withRoute(async ({ req, res, orgId, userId }) => {
    const parsed = validateBody(req, AskFeedbackSchema);
    if (!parsed.ok) return sendBadRequest(res, parsed.error);
    const feedback = parsed.value;
    const audit = FEEDBACK_RECORDERS[feedback.kind](feedback);
    if (audit) {
      recordAudit({
        action: 'ask.feedback',
        actorId: actorId({ userId }),
        orgId,
        targetType: 'ask',
        outcome: 'success',
        // `sources` are doc filenames the answer cited — the actionable half.
        details: { ...audit, sources: feedback.sources ?? [] },
      });
    }
    return sendSuccess(res, 200, { recorded: true });
  }));

  // -- POST /ask-agent         grounded how-to answer (JSON) --------------------
  // -- POST /ask-agent/stream  the same answer as SSE ------------------------------
  // One turn path, two sinks: resolution, the slot, metrics, the audit row and
  // the failure answer are written once (a label change cannot drift between them).
  // The JSON answer sends nothing until the whole completion is ready: it runs
  // on the AI route deadline, not the server's 25s idle timeout (the stream
  // writes as it goes and keeps its own SSE deadline).
  router.post('/', requireAskAccess, askQuestionRateLimit(), requireFeature('ai_generation'), requireOrgAIEnabled, extendRequestTimeout(AI_ROUTE_TIMEOUT_MS), audited('ask.query'), answerHowTo(quotaService, false));
  router.post('/stream', requireAskAccess, askQuestionRateLimit(), requireFeature('ai_generation'), requireOrgAIEnabled, audited('ask.query'), answerHowTo(quotaService, true));

  return router;
}
