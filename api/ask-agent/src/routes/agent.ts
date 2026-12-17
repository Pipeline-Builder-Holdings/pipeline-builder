// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { randomUUID } from 'node:crypto';

import {
  AI_MAX_OUTPUT_TOKENS,
  aiCallSettings,
  aiCallSignal,
  aiUsageAuditDetails,
  cachedSystemPrompt,
  normalizeHistory,
  stepCountIs,
  streamText,
  tokenUsage,
} from '@pipeline-builder/ai-core';
import type { AITokenUsage, AskTurn, LanguageModelUsage, ResolvedModelSelection } from '@pipeline-builder/ai-core';
import {
  aiErrorCode,
  ASK_PROPOSAL_PERMISSION,
  askTool,
  audited,
  clientAbortSignal,
  createLogger,
  errorMessage,
  handleAIError,
  hasPermission,
  initSSEStream,
  issueAiDraftId,
  requireFeature,
  sendBadRequest,
  actorId,
  recordAudit,
  validateBody,
} from '@pipeline-builder/api-core';
import type { AskProposalKind, QuotaService } from '@pipeline-builder/api-core';
import {
  reserveAiCallSlot, withAiCallReservation, withRoute, incCounter, withSpan,
  type AiCallReservationOptions, type AiCallSlot,
} from '@pipeline-builder/api-server';
import { CoreConstants } from '@pipeline-builder/pipeline-core';
import { Router } from 'express';

import { requireAskAccess } from '../authz.js';
import { SERVICE_NAME } from '../config.js';
import { AskAgentBodySchema } from '../request-schema.js';
import { askQuotaDetail, deniedCode, failureLogFields, metricLabelsOf, servedByOf, type AskQuotaDetail } from './ask.js';
import { AGENT_PROMPT_VERSION, AGENT_SYSTEM } from '../services/agent-prompt.js';
import { buildAgentTools, hiddenTools } from '../services/agent-tools.js';
import { addTokens, NO_TOKENS, recordAi, recordAiTokens, recordRetrieval, recordToolCall, recordTtft, recordTurnIncomplete, toolResultOutcome, type ReadCacheService, type TurnIncomplete } from '../services/ai-metrics.js';
import { askQuestionRateLimit } from '../services/ask-rate-limit.js';
import { buildCallerProfile, callerProfileBlock, readServiceSwitches } from '../services/caller-profile.js';
import { getDocsIndex } from '../services/docs-index.js';
import { DownstreamError } from '../services/downstream-error.js';
import { billingClient, complianceClient, GENERATION_TIMEOUT_MS, opsCenterClient, pipelineClient, platformClient, pluginClient, quotaClient, readInstanceEmailStatus, reportingClient } from '../services/internal-http.js';
import { failureOutcome, resolveAskModel } from '../services/model-window.js';
import { ASK_MAX_AGENT_STEPS, ASK_MAX_OUTPUT_TOKENS, ASK_MAX_TURN_GENERATIONS, ASK_TEMPERATURE } from '../services/model.js';
import { proposalTokenFor } from '../services/proposal-token.js';
import type { AgentToolDeps, DelegatedSettlement } from '../services/tool-deps.js';
import { cachedClient, TurnReadCache } from '../services/turn-read-cache.js';

const logger = createLogger('ask-agent');

/**
 * A proposal's kind as the turn's audit row records it: one of api-core's
 * proposal kinds (the table the panel and the appliability check read), else
 * `unknown` — never a string a tool result carried, so the label set is bounded.
 */
export function proposalKindLabel(kind: unknown): AskProposalKind | 'unknown' {
  return typeof kind === 'string' && Object.hasOwn(ASK_PROPOSAL_PERMISSION, kind) ? kind as AskProposalKind : 'unknown';
}

/**
 * The agent turn's own deadline: a multi-step turn (several model steps plus
 * tool calls) routinely outlives one AI call's `AI_REQUEST_TIMEOUT_MS`, so it is
 * bounded by the SSE stream instead, 10s short of it — the turn ends (and says
 * so) before the stream is cut from under it. Every forwarded tool call and
 * in-process generation shares the deadline.
 */
const AGENT_TURN_TIMEOUT_MS = CoreConstants.SSE_STREAM_TIMEOUT_MS - 10_000;

/**
 * The turn's messages: the normalized history, then the question —
 * marked as a cache point (Bedrock `cachePoint`, Anthropic `cacheControl`), so
 * every later step of the tool loop re-reads the system prompt, tool
 * definitions and conversation from the provider's cache instead of paying for
 * them again.
 */
function turnMessages(history: AskTurn[], query: string) {
  return [
    ...history.map((m) => ({ role: m.role, content: m.content })),
    {
      role: 'user' as const,
      content: query,
      providerOptions: { bedrock: { cachePoint: { type: 'default' as const } }, anthropic: { cacheControl: { type: 'ephemeral' as const } } },
    },
  ];
}

/**
 * The tool-calling "Ask" agent. Streams the model's reasoning and any tool
 * proposals over SSE. Every tool acts as the calling user via their forwarded bearer
 * token, and `propose_pipeline` only DRAFTS — the create is a separate confirmed
 * action in the UI. Reuses `ai_generation` gating.
 *
 * Model: the Platform model only — never an organization's saved key or one the
 * user types; while it (or Ask) is unavailable the turn is a 503 and the panel
 * offers help topics.
 *
 * Quota: the turn's model is resolved FIRST, then ONE `aiCalls` slot is reserved
 * for the agent's own reasoning (`withAiCallReservation` — the model's weight in
 * units, or nothing for an impersonation session / weight-0 model; kept once the
 * provider has responded, refunded on an abort/error before it did). The
 * delegated generators — `propose_pipeline`/`propose_pipeline_from_repo`/
 * `propose_plugin`/`propose_plugin_from_repo` → the pipeline/plugin
 * `/generate` routes — each reserve their OWN slot (they are separate model
 * invocations), so a turn that drafts a pipeline/plugin draws more than one;
 * `propose_plugin_from_repo` reads its
 * repository analysis from the AI-free `/pipelines/analyze/from-url`, so it
 * draws exactly one beyond the turn. `propose_template` generates in-process
 * and settles its own slot per invocation (see `chargeAiCall`): kept once its
 * request was sent, refunded otherwise, its tokens on this turn's audit row.
 * Every model call is capped at ASK_MAX_OUTPUT_TOKENS, and one turn may START at
 * most ASK_MAX_TURN_GENERATIONS charged generations (`generations`): the step
 * bound alone does not cap them, because one step can call several tools.
 *
 * SSE events:
 *   { type: 'token', data: string }             — assistant text delta
 *   { type: 'tool-call', data: { toolName } }    — a tool started (UI can show a spinner)
 *   { type: 'proposal', data: {...}, draftId?, proposalToken? }  — a reviewable draft (propose_* tools), with the
 *     single-use id its outcome is reported under (POST /ask-agent/draft-outcome) and
 *     the signed token its Apply sends as X-PB-Proposal-Token (see proposal-token.ts);
 *     a declined draft carries neither, and a draft whose id could not be issued
 *     carries the token alone
 *   { type: 'done', data: { servedBy?, usage, toolUsage, slotsCharged } } then [DONE]
 *     `usage` is the agent's own tokens, `toolUsage` the in-process tool
 *     generations', and `slotsCharged` the aiCalls units this turn drew as far
 *     as ask can see (its own slot, kept tool slots, and one turn-weight per
 *     delegated generation whose peer kept its slot: one that answered, one
 *     whose answer was unusable, one cut off after it was sent).
 *
 * @param quotaService - Shared quota service
 * @returns Express Router with the agent endpoint
 */
export function createAgentRoutes(quotaService: QuotaService): Router {
  const router: Router = Router();

  // The org's question bucket is drawn only once the entitlement is confirmed;
  // the org's AI switch is read in the turn (`resolveAskModel`), in the
  // availability probe's precedence, and its refusal audited and metered.
  router.post('/agent/stream', requireAskAccess, requireFeature('ai_generation'), askQuestionRateLimit(), audited('ask.agent.turn'), withRoute(async ({ req, res, ctx, orgId, userId }) => {
    const parsed = validateBody(req, AskAgentBodySchema);
    if (!parsed.ok) return sendBadRequest(res, parsed.error);
    // The agent's tools act as the calling user — forward THEIR bearer token.
    const userAuth = req.headers.authorization;
    if (!userAuth) {
      return sendBadRequest(res, 'Missing Authorization header');
    }
    const { query, history, repoToken, context } = parsed.value;

    // The turn's slot is consumed when the request is SENT (just before
    // `streamText`): an abort, a timeout or a provider error after the send keeps
    // it, because the provider bills what it processed; only a failure before the
    // send is refunded.

    // Audit trail (safe metadata only — never the raw query text): what tools the
    // agent used, which drafts it proposed, and the outcome. Declared out here so the
    // catch/abort paths can audit a failed turn too.
    const toolsCalled: string[] = [];
    const proposalKinds: string[] = [];
    // Proposals a tool DECLINED (`error` set): no draft reached the user.
    const declinedKinds: string[] = [];
    // The draft id each emitted proposal's token names (the issued one, or a
    // fresh one when the store could not issue): a commit's audit row records it
    // as `proposalId`, so this list joins the write to the turn that drafted it.
    // Ids only, never the draft or its token.
    const draftIds: string[] = [];
    // Field names a propose tool refused because they were off its allowlist
    // (the injection signal). On the audit event because a turn that produced them is
    // the one worth reconstructing later.
    const refusedFields: string[] = [];
    // Tools that THREW (a peer 500, a transport timeout): the tool and a bounded
    // code, never the message. Answers "why did the draft never appear".
    const toolErrors: { tool: string; code: string }[] = [];
    // When each tool call started (by toolCallId), for ask_tool_duration_seconds.
    const toolStarts = new Map<string, number>();
    // The last step's finishReason and how many steps ran: a turn cut at the
    // output cap, or out of steps while still calling tools, is not a whole answer.
    let lastFinishReason: string | undefined;
    let steps = 0;
    const incomplete = (): TurnIncomplete | undefined => {
      if (lastFinishReason === 'length') return 'length';
      if (lastFinishReason === 'tool-calls' && steps >= ASK_MAX_AGENT_STEPS) return 'step-limit';
      return undefined;
    };
    // AI observability, so on-call can see a provider brownout or a token-spend
    // runaway — labelled with the provider, model and key source that served the
    // turn, set once resolved.
    const startedAt = Date.now();
    let served: ResolvedModelSelection | undefined;
    let usage: LanguageModelUsage | undefined;
    // Summed from each step's `finish-step` as the turn runs. The stream's own
    // `finish` total arrives only when the WHOLE turn completes, so an aborted or
    // failed multi-step turn — the costliest case — would otherwise record zero.
    let stepTokens: AITokenUsage = NO_TOKENS;
    const turnTokens = (): AITokenUsage => (usage ? tokenUsage(usage) : stepTokens);
    let aiSlot: AiCallSlot | undefined;
    // The turn's generation budget (ASK_MAX_TURN_GENERATIONS) and what it drew,
    // for the `done` event.
    let generationsClaimed = 0;
    // Delegated generations whose PEER kept its aiCalls slot, and how each settled.
    const delegatedGenerations: { tool: string; settled: DelegatedSettlement }[] = [];
    let toolSlotsKept = 0;
    // In-process tool generations (propose_template): each settles its own slot,
    // and its tokens belong on this turn's audit row too.
    const toolGenerations: { tool: string; slot: AskQuotaDetail['slot']; tokens: AITokenUsage; promptVersion?: string }[] = [];
    // `slotKept`: how the turn's aiCalls slot settled — see askQuotaDetail.
    const auditTurn = (outcome: 'success' | 'failure', slotKept: boolean, extra: Record<string, unknown> = {}) =>
      recordAudit({
        action: 'ask.agent.turn',
        actorId: actorId({ userId }),
        orgId,
        targetType: 'ask',
        outcome,
        details: {
          queryLength: query.length,
          quota: askQuotaDetail(aiSlot, slotKept),
          // The shared AI usage block: who answered, whose key paid, tokens, prompt
          // version. Absent when the turn failed before a provider was chosen.
          ...(served ? { ai: aiUsageAuditDetails(served, { usage: turnTokens(), quotaSlot: slotKept ? 'kept' : 'refunded', promptVersion: AGENT_PROMPT_VERSION }) } : {}),
          toolsCalled: Array.from(new Set(toolsCalled)),
          proposals: proposalKinds,
          ...(declinedKinds.length ? { declinedProposals: declinedKinds } : {}),
          ...(draftIds.length ? { draftIds } : {}),
          ...(delegatedGenerations.length ? { delegatedGenerations } : {}),
          ...(toolGenerations.length ? { toolGenerations } : {}),
          ...(refusedFields.length ? { refusedFields: Array.from(new Set(refusedFields)) } : {}),
          ...(toolErrors.length ? { toolErrors } : {}),
          ...extra,
        },
      });

    const logWarn = ctx.log.bind(null, 'WARN');
    const reservation: AiCallReservationOptions = { quotaService, orgId, serviceName: SERVICE_NAME, res, logWarn, req, feature: 'agent' };
    // The Platform model, and nothing else (`resolveAskModel`), refused in the
    // availability probe's precedence before anything is reserved: Ask off or
    // no Platform model (503 ASK_DISABLED), the org's AI switch (403
    // AI_DISABLED), outside Ask's window or the Platform model's (503
    // ASK_SCHEDULED_OFF). Resolved FIRST because it decides the charge.
    const result = await withAiCallReservation({
      ...reservation,
      resolve: async () => (served = await resolveAskModel(orgId)),
    }, async (slot, selection) => {
      aiSlot = slot;
      ctx.log('INFO', 'Ask agent turn requested', { queryLength: query.length, model: selection.modelId, waived: slot.waived });
      // Each forwarded call also carries ask-agent's signed on-behalf marker for THIS
      // verified caller, so the peers don't bill the turn's tool calls as
      // separate apiCalls (api-core `onBehalfHeaders`).
      const onBehalf = req.user?.sub && req.user.organizationId
        ? { sub: req.user.sub, organizationId: req.user.organizationId }
        : undefined;
      // The client-disconnect signal combined with the turn's own deadline
      // (AGENT_TURN_TIMEOUT_MS): in-process generations AND every forwarded
      // call stop with the turn, so closing the panel — or the turn running out
      // of time — cancels a delegated generation instead of leaving it to run
      // (and keep its slot) unseen.
      const turnSignal = aiCallSignal(clientAbortSignal(res), AGENT_TURN_TIMEOUT_MS);
      const conversation = normalizeHistory(history);
      // The docs index and the instance's service switches (platform's public
      // `/config`, reused for a minute) in parallel: neither waits on the other.
      // The switches' client is NOT bound to this turn's signal: the read is shared
      // by every turn that starts while it runs, so this caller leaving must not cut
      // it for another (it has its own short timeout).
      const [index, switches] = await Promise.all([getDocsIndex(), readServiceSwitches(platformClient(userAuth, onBehalf))]);
      // Who is asking, from the VERIFIED token — decides which tools are
      // offered, and is told to the model as DATA (callerProfileBlock).
      const profile = buildCallerProfile(req.user, switches);
      // Every forwarded client of the turn rides the caller's token and the turn's
      // signal, and shares ONE read cache (built per turn, below the tools): a GET
      // two tools make reaches the peer once.
      const readCache = new TurnReadCache();
      const forwarded = (make: typeof pipelineClient, service: ReadCacheService) => cachedClient(make(userAuth, onBehalf, turnSignal), service, readCache);
      const deps: AgentToolDeps = {
        // Advisory only — see `withAppliability`. Read from the VERIFIED token,
        // never from anything the model can reach, and `isSuperAdmin` counts
        // because a superadmin holds every permission implicitly.
        holdsPermission: (permission) => hasPermission(req.user?.permissions, permission, req.user?.isSuperAdmin),
        index,
        pipeline: forwarded(pipelineClient, 'pipeline'),
        plugin: forwarded(pluginClient, 'plugin'),
        platform: forwarded(platformClient, 'platform'),
        opsCenter: forwarded(opsCenterClient, 'ops-center'),
        compliance: forwarded(complianceClient, 'compliance'),
        reporting: forwarded(reportingClient, 'reporting'),
        quota: forwarded(quotaClient, 'quota'),
        billing: forwarded(billingClient, 'billing'),
        profile,
        // The ONE read that does not ride the caller's token: platform's
        // internal email-status route answers with a single instance-wide
        // boolean, so ask-agent's own service identity asks for it (see
        // readInstanceEmailStatus).
        emailStatus: readInstanceEmailStatus,
        selection: () => selection,
        abortSignal: turnSignal,
        // The private-repo token, out-of-band — never in the model's context.
        // Delegated generators are asked for the turn's Platform model by name
        // (`selection`), so they never fall back to an org key either.
        defaults: { repoToken },
        // The authenticated org, for tool inputs that name it — so a draft never
        // carries a model-chosen org. Tenancy is enforced downstream by the
        // caller's forwarded token, not by this value.
        orgId,
        // Compared with a row's owner to say "you" (list_reports); never shown.
        userId,
        // An in-process generating tool pays its OWN aiCalls slot (the turn's slot
        // covers the agent's reasoning only), on the turn's CURRENT model — waived
        // exactly when the turn's is. The handle settles by the same rule as every
        // slot: kept once the tool's request was sent, refunded otherwise.
        chargeAiCall: async (toolName, promptVersion) => {
          const toolReservation: AiCallReservationOptions = { quotaService, orgId, serviceName: SERVICE_NAME, logWarn, req, feature: `agent-tool:${toolName}` };
          const reserved = await reserveAiCallSlot(toolReservation, selection);
          if (reserved.status === 'denied') return null;
          const toolSlot = reserved.slot;
          if (!toolSlot.waived) incCounter('ai_tool_generation_charged_total', { tool: toolName });
          let contacted = false;
          let settled = false;
          return {
            markConsumed: () => {
              if (!contacted) toolSlotsKept += toolSlot.amount;
              contacted = true;
              toolSlot.markConsumed();
            },
            settle: (toolUsage) => {
              if (settled) return;
              settled = true;
              // A no-op once the request was sent (QuotaSlot.refund).
              toolSlot.refund();
              const tokens = toolUsage ?? NO_TOKENS;
              toolSlot.reportUsage(tokens);
              toolGenerations.push({
                tool: toolName,
                slot: toolSlot.waived ? 'waived' : contacted ? 'kept' : 'refunded',
                tokens,
                ...(promptVersion ? { promptVersion } : {}),
              });
              recordAiTokens(`agent-tool:${toolName}`, { ...metricLabelsOf(selection), tier: req.user?.tier }, tokens);
            },
          };
        },
        generations: {
          claim: (toolName) => {
            if (generationsClaimed >= ASK_MAX_TURN_GENERATIONS) {
              incCounter('ask_turn_generation_budget_refused_total', { tool: toolName });
              ctx.log('WARN', 'Ask agent turn hit its generation budget', { tool: toolName, limit: ASK_MAX_TURN_GENERATIONS });
              return false;
            }
            generationsClaimed++;
            return true;
          },
          delegated: (toolName, settled) => { delegatedGenerations.push({ tool: toolName, settled }); },
        },
        maxOutputTokens: ASK_MAX_OUTPUT_TOKENS,
        // A template draft carries a whole pipeline `props`: pipeline's cap, not an answer's.
        templateMaxOutputTokens: AI_MAX_OUTPUT_TOKENS,
        // A generation the turn's deadline would abort is declined before it is paid for.
        turnDeadline: startedAt + AGENT_TURN_TIMEOUT_MS,
        // Never more than half the turn: an operator who raises AI_REQUEST_TIMEOUT_MS
        // past the turn's own length must not turn every draft into a decline.
        generationTimeoutMs: Math.min(GENERATION_TIMEOUT_MS, Math.floor(AGENT_TURN_TIMEOUT_MS / 2)),
        onRetrieval: (hits) => recordRetrieval('agent', hits),
        // A proposal naming a field outside the tool's allowlist is the
        // injection signal — a prompt-injected message asking
        // for a setting the agent may not touch. Counted (so an operator can
        // alert on it) and logged with the field names, never silently dropped.
        onRefusedFields: (toolName, fields) => {
          incCounter('ask_proposal_refused_fields_total', { tool: toolName }, fields.length);
          refusedFields.push(...fields);
          ctx.log('WARN', 'Ask agent proposal named fields outside the allowlist', { tool: toolName, fields });
        },
      };
      const tools = buildAgentTools(deps);
      // The per-turn DATA (profile, the tools this caller is not offered, the
      // page the question came from) as its OWN system message after the static
      // prompt, so the cached prefix (tool definitions, then the static prompt)
      // is shared by every caller offered the same tools.
      const profileBlock = callerProfileBlock(profile, { hidden: hiddenTools(deps), context });
      const sse = initSSEStream(req, res, CoreConstants.SSE_STREAM_TIMEOUT_MS);
      // Abort the model loop when the client disconnects (avoids wasted spend).
      const abortSignal = sse.signal;
      let firstToken = true;
      // Custom span around the model's tool-calling loop — the AI path is the
      // thing an operator actually debugs (slow/hung generation, provider stalls),
      // and auto-instrumentation gives it no detail. `span` records tool usage.
      await withSpan('ask.agent.turn', async (span) => {
        span.addEvent('model-attempt', { provider: selection.provider, model: selection.modelId });
        // The turn's deadline rides the call's combined signal; its reason
        // tells a timeout (`TimeoutError`) from a client that left.
        const settings = aiCallSettings({ selection, signal: turnSignal, timeoutMs: AGENT_TURN_TIMEOUT_MS, maxOutputTokens: ASK_MAX_OUTPUT_TOKENS, temperature: ASK_TEMPERATURE });
        const callSignal = settings.abortSignal;
        // The request is sent by `streamText`: the slot is spent from here on.
        slot.markConsumed();
        const stream = streamText({
          model: selection.model,
          // Static instructions, marked cacheable — with the tool definitions
          // ahead of them, the largest per-turn prefix this service sends.
          // The caller profile follows as its own (uncached) system message.
          system: [cachedSystemPrompt(AGENT_SYSTEM), { role: 'system', content: profileBlock }],
          messages: turnMessages(conversation, query),
          tools,
          stopWhen: stepCountIs(ASK_MAX_AGENT_STEPS),
          // Per-step output cap: with the step bound this caps what the
          // turn's OWN aiCalls slot can cost. The generating tools draw their
          // own slots on top, capped separately by `generations` above.
          ...settings,
        });

        for await (const part of stream.fullStream) {
          if (part.type === 'finish-step') {
            stepTokens = addTokens(stepTokens, tokenUsage(part.usage));
            lastFinishReason = part.finishReason;
            steps++;
          }
          if (part.type === 'finish') usage = part.totalUsage;
          if (part.type === 'abort') {
            // ai@7 reports an aborted call as a closing `abort` part, not an
            // error. A TIMEOUT is a failure (504) — never a truncated answer
            // reported as success; a client abort just ends the turn.
            const reason: unknown = callSignal.reason;
            if ((reason as { name?: unknown } | undefined)?.name === 'TimeoutError') throw reason;
            break;
          }
          if (abortSignal.aborted) break;
          switch (part.type) {
            case 'text-delta':
              if (firstToken) { recordTtft('agent', metricLabelsOf(selection), startedAt); firstToken = false; }
              sse.send({ type: 'token', data: part.text });
              break;
            case 'tool-call':
              toolsCalled.push(part.toolName);
              toolStarts.set(part.toolCallId, Date.now());
              span.addEvent('tool-call', { toolName: part.toolName });
              sse.send({ type: 'tool-call', data: { toolName: part.toolName } });
              break;
            case 'tool-error': {
              // The tool THREW: the SDK hands the model the error and the turn
              // goes on, so without this nothing would close the panel's
              // tool-call spinner or say which tool is failing.
              // Every tool's failure is wrapped (agent-tools' withSafeFailures) with
              // the original as `cause`; the turn's own end passes through bare.
              const thrown = part.error instanceof Error && part.error.cause !== undefined ? part.error.cause : part.error;
              const code = thrown instanceof DownstreamError && thrown.code ? thrown.code : 'unknown';
              toolErrors.push({ tool: part.toolName, code });
              recordToolCall(part.toolName, 'error', toolStarts.get(part.toolCallId));
              span.addEvent('tool-error', { toolName: part.toolName, code });
              sse.send({ type: 'tool-error', data: { toolName: part.toolName } });
              break;
            }
            case 'tool-result': {
              // `unavailable` (with its bounded kind) when the read — or one of
              // its legs — came back as a structured Unavailable (rule R2).
              const settled = toolResultOutcome(part.output);
              recordToolCall(part.toolName, settled.outcome, toolStarts.get(part.toolCallId), settled.kind);
              // Surface doc citations (a tool api-core ASK_TOOLS marks
              // `emitsSources`: one `sources` event per call, in the panel's
              // AskSource shape, merged there by chunk id) and reviewable drafts
              // (role `propose`) to the UI; a read feeds the model only.
              const spec = askTool(part.toolName);
              if (spec?.emitsSources) {
                const sources = (part.output as { sources?: unknown })?.sources;
                if (sources) sse.send({ type: 'sources', data: sources });
              } else if (spec?.role === 'propose') {
                const output = part.output as { kind?: string; error?: unknown } | undefined;
                const kind = proposalKindLabel(output?.kind);
                (output?.error === undefined ? proposalKinds : declinedKinds).push(kind);
                // Every propose_* tool returns a reviewable draft (or a declined one).
                // Its single-use draft id rides the EVENT, not the tool output, so
                // the model never sees it; the console sends it back with the
                // draft's outcome (POST /ask-agent/draft-outcome). A DECLINED
                // proposal (`error` set) is no draft, so it gets no id: nothing
                // could be accepted or discarded, and an id would let an outcome
                // be counted for a draft that never existed. The id is bound to the
                // draft's kind and this prompt's version, so its outcome is counted
                // under both (`ai_draft_outcomes_total`) without the client naming them.
                if (output?.error !== undefined) {
                  sse.send({ type: 'proposal', data: part.output });
                  break;
                }
                const draftId = await issueAiDraftId({ orgId, userId, feature: 'agent', ...(kind === 'unknown' ? {} : { kind }), promptVersion: AGENT_PROMPT_VERSION });
                // The signed proposal token rides the same event, for the same
                // reason: the browser sends it back on Apply (X-PB-Proposal-Token)
                // and the route verifies it before recording `proposedBy`. When the
                // draft store could not issue an id, the draft is still real and
                // appliable: the token names a fresh id instead, which joins the
                // write's audit row to this turn's but is never sent as `draftId`
                // (no outcome can be reported for it).
                const joinId = draftId ?? randomUUID();
                const proposalToken = proposalTokenFor(part.output, { orgId, userId, draftId: joinId });
                draftIds.push(joinId);
                sse.send({ type: 'proposal', data: part.output, ...(draftId ? { draftId } : {}), ...(proposalToken ? { proposalToken } : {}) });
              }
              break;
            }
            case 'error':
              // Rethrow the ORIGINAL error: its provider status decides the
              // answer the client gets (handleAIError).
              throw part.error instanceof Error ? part.error : new Error(errorMessage(part.error));
            default:
              break;
          }
        }
      }, { 'pb.provider': selection.provider });

      if (!abortSignal.aborted) {
        // Who answered and what the turn cost, for the panel's footer — never key material.
        const toolUsage = toolGenerations.reduce<AITokenUsage>((sum, g) => addTokens(sum, g.tokens), NO_TOKENS);
        // The turn's own slot, and one turn-model weight per delegated
        // generation whose peer kept its slot.
        const ownWeight = slot.waived ? 0 : slot.amount;
        const short = incomplete();
        sse.done({
          type: 'done',
          data: {
            ...(served ? { servedBy: servedByOf(served) } : {}),
            usage: turnTokens(),
            toolUsage,
            slotsCharged: ownWeight + toolSlotsKept + delegatedGenerations.length * ownWeight,
            ...(short ? { incomplete: short } : {}),
          },
        });
        if (short) recordTurnIncomplete('agent', short);
        recordAi('agent', metricLabelsOf(selection), 'success', startedAt);
        auditTurn('success', true, short ? { incomplete: short } : {});
      } else {
        // A no-op once the request was sent: an abort after the send still cost
        // us the call (QuotaSlot.refund never gives that back).
        slot.refund();
        recordAi('agent', metricLabelsOf(selection), 'aborted', startedAt);
        auditTurn('failure', slot.isConsumed()); // client aborted mid-turn
      }
      // Token accounting: the stream's own 'finish' total, or — on an abort —
      // the sum of the steps that completed.
      recordAiTokens('agent', { ...metricLabelsOf(selection), tier: req.user?.tier }, turnTokens());
      slot.reportUsage(turnTokens());
      res.end();
    }, (error) => {
      logger.error('Ask agent turn failed', { requestId: ctx.requestId, ...failureLogFields(error) });
      aiSlot?.refund();
      // A failed turn still paid for the steps that completed before it failed.
      recordAiTokens('agent', { ...metricLabelsOf(served), tier: req.user?.tier }, turnTokens());
      aiSlot?.reportUsage(turnTokens());
      recordAi('agent', metricLabelsOf(served), failureOutcome(error), startedAt, error);
      // Why it failed, bounded (api-core `aiErrorCode`), never the provider's text.
      auditTurn('failure', aiSlot?.isConsumed() ?? false, { errorCode: aiErrorCode(error) });
      handleAIError(res, error, 'The assistant failed to respond', served?.keySource);
    });
    if (result.status === 'denied') {
      // The reservation answered 429/503 itself; the turn is still one row and
      // one metric sample, like every other refusal.
      const code = deniedCode(result);
      recordAi('agent', metricLabelsOf(served), 'quota_denied', startedAt, { code });
      auditTurn('failure', false, { errorCode: code });
    }
  }));

  return router;
}
