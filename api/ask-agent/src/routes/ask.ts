// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import {
  AI_ROUTE_TIMEOUT_MS,
  ASK_HOWTO_PROMPT_VERSION,
  aiCallSettings,
  aiUsageAuditDetails,
  planHowTo,
  streamHowTo,
  tokenUsage,
} from '@pipeline-builder/ai-core';
import type { AIUsageAuditDetails, AskSource, LanguageModelUsage, ResolvedModelSelection } from '@pipeline-builder/ai-core';
import {
  aiErrorCode,
  audited,
  clientAbortSignal,
  createLogger,
  handleAIError,
  initSSEStream,
  requireFeature,
  sendBadRequest,
  sendSuccess,
  actorId,
  recordAudit,
  validateBody,
  ErrorCode,
  type AiQuotaSettlement,
  type QuotaService,
} from '@pipeline-builder/api-core';
import { extendRequestTimeout, rateLimitByOrg, withAiCallReservation, withRoute, type AiCallReservationOptions, type AiCallSlot, type AiSlotWaiver } from '@pipeline-builder/api-server';
import { CoreConstants } from '@pipeline-builder/pipeline-core';
import { Router, type Request, type Response } from 'express';

import { requireAskAccess } from '../authz.js';
import { config, SERVICE_NAME } from '../config.js';
import { AskFeedbackSchema, AskHowToBodySchema, type AskFeedback, type AskFeedbackKind } from '../request-schema.js';
import { AGENT_PROMPT_VERSION } from '../services/agent-prompt.js';
import { recordAi, recordAiTokens, recordAskFeedback, recordAskFeedbackReason, recordHelpSearchMiss, recordRetrieval, recordTtft, recordTurnIncomplete, type AiMetricLabels, type TurnIncomplete } from '../services/ai-metrics.js';
import { askQuestionRateLimit } from '../services/ask-rate-limit.js';
import { getDocsIndex } from '../services/docs-index.js';
import { askModelAvailability, failureOutcome, resolveAskModel } from '../services/model-window.js';
import { ASK_MAX_OUTPUT_TOKENS, ASK_TEMPERATURE } from '../services/model.js';
import { searchScope } from '../services/tools/knowledge.js';

const logger = createLogger('ask-agent');

/**
 * Ratings and help-search misses one user may report a minute. A reader rates
 * an answer once and searches a few times; this leaves room for that and
 * nothing a script could use to skew the feedback metrics.
 */
const FEEDBACK_PER_USER_PER_MIN = 30;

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
  /** `waived`: no unit was reserved (impersonation, weight-0 model) — see `waived`. */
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
 * How a failed turn is logged: its bounded code and the error's class, never its
 * message — an AI SDK `RetryError`'s message carries the provider's own text
 * ("Last error: …"), which can echo the prompt, and this service never records
 * the question. Exported for the agent route.
 */
export function failureLogFields(error: unknown): { code: string; errorClass: string } {
  return { code: aiErrorCode(error), errorClass: error instanceof Error ? error.constructor.name : typeof error };
}

/**
 * The `aiCalls` reservation refused the turn (it answered 429 — or 503 when
 * quota could not be reached — itself): the code its audit row and metric carry.
 * Exported for the agent route.
 */
export function deniedCode({ reservation }: { reservation: { unavailable?: boolean; code?: string } }): string {
  // The same code the client was answered with (api-core sendQuotaReserveDenied).
  if (reservation.code) return reservation.code;
  return reservation.unavailable ? ErrorCode.SERVICE_UNAVAILABLE : ErrorCode.QUOTA_EXCEEDED;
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
 * The model — the Platform model, the only one Ask answers with — is resolved
 * BEFORE the reservation: it decides the charge (the model's weight), and a
 * turn while Ask or the Platform model is unavailable is a 503 that reserves
 * nothing. Resolution also comes before the SSE stream opens, so every refusal
 * (Ask off, a closed window, no Platform model, an AI-off org) is an ordinary
 * HTTP error rather than an SSE frame.
 */
function answerHowTo(quotaService: QuotaService, streamed: boolean) {
  const route = streamed ? 'howto-stream' : 'howto';
  return withRoute(async ({ req, res, ctx, orgId, userId }) => {
    const parsed = validateBody(req, AskHowToBodySchema);
    if (!parsed.ok) return sendBadRequest(res, parsed.error);
    const { query, history } = parsed.value;
    const startedAt = Date.now();
    // The selection that served the turn — what the metrics, the audit row and
    // the failure explanation use.
    let served: ResolvedModelSelection | undefined;
    let usage: LanguageModelUsage | undefined;
    let aiSlot: AiCallSlot | undefined;
    const sink = streamed ? sseSink(req, res) : jsonSink(res);
    const reservation: AiCallReservationOptions = { quotaService, orgId, serviceName: SERVICE_NAME, res, logWarn: ctx.log.bind(null, 'WARN'), req, feature: 'ask' };
    const result = await withAiCallReservation({
      ...reservation,
      // Refused in the availability probe's precedence (Ask off or no Platform
      // model, the org's AI switch, the windows), nothing reserved. Otherwise
      // the Platform model, never an org key.
      resolve: async () => (served = await resolveAskModel(orgId)),
    }, async (slot, selection) => {
      aiSlot = slot;
      ctx.log('INFO', 'Ask how-to requested', { streamed, queryLength: query.length, model: selection.modelId, waived: slot.waived });
      const index = await getDocsIndex();
      // Operator-only docs ground a superadmin's answer only.
      const plan = planHowTo({ query, index, history, ...searchScope({ isSuperAdmin: req.user?.isSuperAdmin === true }) });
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
      logger.error('Ask how-to failed', { streamed, requestId: ctx.requestId, ...failureLogFields(error) });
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
    if (result.status === 'denied') {
      // The reservation answered 429/503 itself; the turn is still one row
      // and one metric sample, like every other refusal.
      const code = deniedCode(result);
      recordAi(route, metricLabelsOf(served), 'quota_denied', startedAt, { code });
      auditAskQuery(userId, orgId, {
        queryLength: query.length,
        streamed,
        outcome: 'failure',
        quota: askQuotaDetail(undefined, false),
        ai: usageBlock(served, undefined, false),
        errorCode: code,
      });
    }
  });
}

/**
 * What each kind of feedback records: its metric, and the audit detail it adds
 * (none for a help-search miss, which is counted only). The schema guarantees
 * `rating` for `answer` and `reason` for `answer-reason`.
 *
 * A rated answer is stamped with `AGENT_PROMPT_VERSION`, server-side: the panel
 * rates only agent turns (`/agent/stream`; the how-to routes' answers are never
 * rated), and the client sends no version, so a rating cannot claim one. A
 * rating given during a rollout is attributed to the version serving now.
 */
const FEEDBACK_RECORDERS = {
  'help-search-miss': () => {
    recordHelpSearchMiss();
    return undefined;
  },
  // The reason after a thumbs-down: the vote was already counted, so this
  // records the reason alone (an allowlisted value, never free text).
  'answer-reason': ({ reason }) => {
    recordAskFeedbackReason(reason!, AGENT_PROMPT_VERSION);
    return { reason: reason!, promptVersion: AGENT_PROMPT_VERSION };
  },
  'answer': ({ rating, sources }) => {
    recordAskFeedback(rating!, (sources?.length ?? 0) > 0, AGENT_PROMPT_VERSION);
    return { rating: rating!, promptVersion: AGENT_PROMPT_VERSION };
  },
} satisfies Record<AskFeedbackKind, (feedback: AskFeedback) => Record<string, string> | undefined>;

/**
 * Read-only "Ask" agent routes: grounded how-to answers over the docs corpus.
 *
 * Gated with `requireFeature('ai_generation')` (the same entitlement as
 * pipeline/plugin AI). Each turn resolves its model — the Platform model, never
 * an organization's saved key or one the user types — FIRST, then reserves its
 * `aiCalls` slot (`withAiCallReservation`, via a service-minted auth header — the
 * quota `/increment` endpoint rejects user principals): the model's weight in
 * units, or NOTHING for an impersonation session / weight-0 model. The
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

  // -- GET /ask-agent/availability  can the assistant answer right now? ------------
  //
  // Asked by the panel BEFORE the user types, so it can open straight into help
  // topics rather than inviting a question that is going to fail.
  //
  // In the question routes' own precedence (`askModelAvailability`): the
  // deployment (ASK_AGENT_ENABLED=false → `disabled-by-deployment`, no Platform
  // model → `platform-model-disabled`); the org switched AI off → `disabled`;
  // then Ask's window joined with the Platform model's → `ask-scheduled-off` or
  // `scheduled-off`, with `resumesAt` the first instant both are open. Open, it
  // says `closesAt`: the earlier of the two closes. In every case the panel
  // shows help topics only — an org's saved keys never answer Ask, so they
  // never make it "available".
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
  router.get('/availability', requireAskAccess, requireFeature('ai_generation'), availabilityPerUser, withRoute(async ({ res, orgId }) => {
    // Configuration only: no quota read (the panel's own quota read says
    // whether a question would 429).
    return sendSuccess(res, 200, await askModelAvailability(orgId));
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
  // silently. A rating is not tied to a turn (the client holds the transcript),
  // so it is capped per USER (`ask-feedback`, FEEDBACK_PER_USER_PER_MIN) on top
  // of apiCalls: one member cannot flood the audit trail or skew
  // `ask_feedback_total`. `requireAskAccess` still applies.
  //
  // No aiCalls reservation: nothing is generated and no provider is contacted.
  // It is still metered like every route under the `/ask-agent` mount
  // (app-routes): `apiCallsQuota` counts each 2xx as ONE apiCall and refuses it
  // once the org's apiCalls are spent. The per-org Ask limit does not apply: it
  // caps questions, and a rating is not one.
  // Answers with the ordinary success envelope rather than a bare 204 — the
  // browser client parses every 2xx as the envelope and treats an empty body as
  // a malformed response, so a 204 would make every rating throw in the caller.
  const feedbackPerUser = rateLimitByOrg({
    name: 'ask-feedback',
    keyBy: 'user',
    max: FEEDBACK_PER_USER_PER_MIN,
    windowMs: 60_000,
    message: 'Too many Ask feedback reports',
  });
  router.post('/feedback', requireAskAccess, feedbackPerUser, audited('ask.feedback'), withRoute(async ({ req, res, orgId, userId }) => {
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
  // The org's question bucket is drawn only once the entitlement is confirmed,
  // so a request refused for it spends nothing. The org's AI switch is read in
  // the turn (`resolveAskModel`), in the availability probe's precedence, and
  // a refusal there is audited and metered like every other.
  router.post('/', requireAskAccess, requireFeature('ai_generation'), askQuestionRateLimit(), extendRequestTimeout(AI_ROUTE_TIMEOUT_MS), audited('ask.query'), answerHowTo(quotaService, false));
  router.post('/stream', requireAskAccess, requireFeature('ai_generation'), askQuestionRateLimit(), audited('ask.query'), answerHowTo(quotaService, true));

  return router;
}
