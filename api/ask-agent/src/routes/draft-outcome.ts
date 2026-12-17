// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { createHash } from 'node:crypto';
import { createLogger, ErrorCode, errorMessage, getAiDraftStore, getServiceAuthHeader, InternalHttpClient, requireFeature, requireOrgAIEnabled, sendBadRequest, sendError, sendSuccess, validateBody, type AiDraftRedeemVerdict } from '@pipeline-builder/api-core';
import { incCounter, rateLimitByOrg, withRoute } from '@pipeline-builder/api-server';
import { Config } from '@pipeline-builder/pipeline-core';
import { Router } from 'express';

import { requireAskAccess } from '../authz.js';
import { config, SERVICE_NAME } from '../config.js';
import { AskDraftOutcomeSchema } from '../request-schema.js';

const logger = createLogger('ask-draft-outcome');

/** The answer to a draft id the store would not redeem. */
const REDEEM_REFUSALS = {
  used: { status: 409, message: 'This draft\'s outcome was already recorded', code: ErrorCode.CONFLICT },
  unavailable: { status: 503, message: 'Draft outcomes cannot be verified right now', code: ErrorCode.SERVICE_UNAVAILABLE },
  invalid: { status: 400, message: 'Unknown or expired draft id', code: ErrorCode.VALIDATION_ERROR },
} as const satisfies Record<Exclude<AiDraftRedeemVerdict, 'ok'>, { status: number; message: string; code: ErrorCode }>;

/**
 * The outcome's dedup key for quota: a one-way hash of the single-use draft id.
 * Every attempt to record one draft's outcome names the same key, so a forward
 * that timed out here but landed in quota, then sent again, is counted once.
 * The hash is not the id: nothing quota holds can redeem it, and it names no
 * person.
 */
function outcomeIdOf(draftId: string): string {
  return createHash('sha256').update(`ai-draft-outcome:${draftId}`).digest('hex');
}

/**
 * Count one draft outcome in the quota service (`POST /quotas/:orgId/increment`
 * with `draftOutcome` — the same internal route the AI usage reports ride, so no
 * new internal route or mesh rule). Sent on ASK-AGENT'S OWN service identity:
 * that route admits only named internal services, never a user token. The body
 * is exactly the org's feature and outcome, plus the outcome's dedup key — no
 * user id, no prompt, no content. Never throws: a failed write is logged and
 * counted, and answers false.
 */
async function forwardDraftOutcome(orgId: string, feature: string, outcome: string, outcomeId: string): Promise<boolean> {
  const { quotaHost, quotaPort } = Config.get('server').services;
  const http = new InternalHttpClient({ host: quotaHost, port: quotaPort, timeout: config.http.draftOutcomeTimeoutMs });
  try {
    const res = await http.post(
      `/quotas/${encodeURIComponent(orgId)}/increment`,
      { quotaType: 'aiCalls', draftOutcome: { feature, outcome, outcomeId } },
      {
        headers: { 'Authorization': getServiceAuthHeader({ serviceName: SERVICE_NAME, orgId, role: 'member' }), 'x-org-id': orgId },
        maxRetries: 0,
        maxRateLimitRetries: 0,
      },
    );
    if (res && res.statusCode === 200) return true;
    logger.warn('Draft outcome not recorded', { orgId, statusCode: res?.statusCode });
    incCounter('ai_draft_outcome_forward_failures_total', { reason: 'non-ok' });
  } catch (err) {
    logger.warn('Draft outcome not recorded', { orgId, error: errorMessage(err) });
    incCounter('ai_draft_outcome_forward_failures_total', { reason: 'exception' });
  }
  return false;
}

/**
 * `POST /ask-agent/draft-outcome` — what the user did with one AI-generated
 * draft: `accepted`, `edited_accepted` or `discarded`, for one draft-producing
 * feature (`agent` | `pipeline-generate` | `plugin-generate`). Called by the
 * dashboard's AI generation tabs when a draft is created as-is, created after
 * edits, or closed / replaced unused. It feeds the acceptance rate of the AI
 * assistant usage report (`GET /quotas/:orgId/ai-usage`).
 *
 * Same gates as every Ask route (`requireAskAccess` + `ai_generation` +
 * `requireOrgAIEnabled`, as on `/agent/stream`: an outcome only follows a
 * generation those gates admitted, and an org that turned AI off reports none). NOT audited, on
 * purpose: an audit row carries its actor, and this signal must never be
 * attributable to a person — it is counted per org and feature, nothing else.
 * The operator metric `ai_draft_outcomes_total{feature,outcome,kind,prompt_version}`
 * adds the draft's Ask proposal kind and the prompt version that drafted it,
 * both bound server-side when the id was issued (never sent by the client).
 * The quota count and the tenant usage report stay per org and feature.
 *
 * Each outcome names the `draftId` the generator issued with the draft
 * (pipeline / plugin generate, or an agent proposal): single use, ~1 h, bound
 * to the org, the user and the producing feature (api-core `AiDraftStore`). A
 * reused id is refused with 409, an unknown / forged / expired id or one issued
 * to another user, org or feature with 400, and a draft store that cannot
 * answer with 503 — so an outcome is only ever counted for a real draft, once.
 *
 * A quota write that fails (quota slow past ASK_DRAFT_OUTCOME_TIMEOUT_MS, down,
 * or refusing) RELEASES the redemption and answers 503 `SERVICE_UNAVAILABLE`:
 * the same draft id can be sent again, so a quota blip never drops outcomes for
 * good and skews the acceptance rate. Quota dedups on the outcome id (a hash of
 * the draft id), so an attempt that timed out here but landed there counts once.
 *
 * Mounted OUTSIDE the per-org Ask rate limit and the `apiCalls` quota
 * (app-routes.ts): reporting what became of a draft is not an Ask, and must
 * neither use up the org's Ask allowance nor be refused because it ran out.
 * Still capped per USER (`ASK_DRAFT_OUTCOME_RATE_LIMIT_PER_MIN`, default 20).
 * The limiter's key and the draft id never leave this service; the forwarded
 * count stays anonymous.
 */
export function createDraftOutcomeRoutes(): Router {
  const router: Router = Router();
  const perUser = rateLimitByOrg({
    name: 'ask-draft-outcome',
    keyBy: 'user',
    max: config.rateLimits.draftOutcomePerMin,
    windowMs: 60_000,
    message: 'Too many draft outcomes',
  });

  router.post('/draft-outcome', requireAskAccess, requireFeature('ai_generation'), requireOrgAIEnabled, perUser, withRoute(async ({ req, res, ctx, orgId, userId }) => {
    const parsed = validateBody(req, AskDraftOutcomeSchema);
    if (!parsed.ok) return sendBadRequest(res, parsed.error);
    const { feature, outcome, draftId } = parsed.value;
    const redeemed = await getAiDraftStore().redeem(draftId, { orgId, userId, feature });
    if (redeemed.verdict !== 'ok') {
      ctx.log('WARN', 'Draft outcome refused', { feature, verdict: redeemed.verdict });
      const refusal = REDEEM_REFUSALS[redeemed.verdict];
      return sendError(res, refusal.status, refusal.message, refusal.code);
    }
    if (!(await forwardDraftOutcome(orgId, feature, outcome, outcomeIdOf(draftId)))) {
      await getAiDraftStore().release(draftId, { orgId, userId, feature });
      ctx.log('WARN', 'Draft outcome not recorded; the draft id was given back', { feature, outcome });
      res.setHeader('Retry-After', '5');
      return sendError(res, 503, 'The draft outcome could not be recorded right now; send it again', ErrorCode.SERVICE_UNAVAILABLE);
    }
    // The draft's kind and prompt version come from the REDEEMED record (bound
    // by the generator at issue, bounded by the store), never from the body:
    // an operator metric only, not forwarded to quota and naming nobody.
    const { kind, promptVersion } = redeemed.labels;
    incCounter('ai_draft_outcomes_total', { feature, outcome, kind: kind ?? 'none', prompt_version: promptVersion ?? 'none' });
    ctx.log('COMPLETED', 'Draft outcome', { feature, outcome });
    return sendSuccess(res, 200, { recorded: true });
  }));

  return router;
}
