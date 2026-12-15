// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import {
  actorId,
  ANONYMOUS_ACTOR_ID,
  assertSafeUrl,
  audited,
  contractRoute,
  ErrorCode,
  getParam,
  isSystemAdmin,
  normalizeOrgId,
  parseReportTimezone,
  parseWeekStart,
  QUOTA_INTERNAL,
  recordAudit,
  requireAuth,
  requireInternalService,
  requirePermission,
  sendBadRequest,
  sendSuccess,
  SYSTEM_ORG_ID,
  userHasPermission,
  validateBody,
  validateQuery,
} from '@pipeline-builder/api-core';
import { withRoute } from '@pipeline-builder/api-server';
import { Router } from 'express';
import type { RequestHandler } from 'express';
import { config } from '../config.js';
import { resolveRootOrgId } from '../helpers/org-hierarchy.js';
import { periodDaysFor } from '../helpers/quota-helpers.js';
import { mintWebhookSecret } from '../helpers/webhook-secret.js';
import { authorizeOrg } from '../middleware/authorize-org.js';
import { QUOTA_NOTICE_THRESHOLDS, QuotaNoticeSettings, type QuotaNoticeSettingsDocument } from '../models/quota-notice.js';
import { invalidateAiControls } from '../services/ai-controls.js';
import { aiUsageReportToCsv, queryAiUsageReport } from '../services/ai-usage-report.js';
import { type QuotaService, quotaService as defaultQuotaService } from '../services/quota-service.js';
import { forgetNoticeSettings } from '../services/threshold-notifier.js';
import { queryUsage, usageToCsv } from '../services/usage-ledger.js';
import { AiUsageQuerySchema, NoticeSettingsSchema, QUOTA_INPUT_LIMITS, UsageQuerySchema } from '../validation/schemas.js';

const DAY_MS = 86_400_000;

/** Default window of the AI usage report. */
const AI_USAGE_DEFAULT_DAYS = 30;

/**
 * The `from`/`to` window of a usage read: explicit bounds, else `defaultDays`
 * back from `to` (default now). An error string when the window is empty or
 * spans more than `QUOTA_INPUT_LIMITS.usageMaxRangeDays`.
 */
function usageWindow(q: { from?: string; to?: string }, defaultDays: number): { from: Date; to: Date } | string {
  const to = q.to ? new Date(q.to) : new Date();
  const from = q.from ? new Date(q.from) : new Date(to.getTime() - defaultDays * DAY_MS);
  if (from >= to) return '`from` must be before `to`.';
  if (to.getTime() - from.getTime() > QUOTA_INPUT_LIMITS.usageMaxRangeDays * DAY_MS) return `The range may span at most ${QUOTA_INPUT_LIMITS.usageMaxRangeDays} days.`;
  return { from, to };
}

/**
 * The account's quota settings as both notice-settings routes answer them. One
 * builder so the read and the write report the same shape: the PUT used to
 * spell the object out a second time and had already lost
 * `noticesEnabledOnInstance`, and both hard-coded the thresholds the notifier
 * reads from `QUOTA_NOTICE_THRESHOLDS`.
 */
/** A webhook URL reduced to its scheme + host (unparsable → null). */
function webhookHostUrl(url: string): string | null {
  try {
    return `https://${new URL(url).host}/…`;
  } catch {
    return null;
  }
}

function noticeSettingsView(
  orgId: string,
  row: Partial<QuotaNoticeSettingsDocument> | null | undefined,
  { revealWebhookUrl = true }: { revealWebhookUrl?: boolean } = {},
) {
  const webhookUrl = row?.webhookUrl ?? null;
  return {
    orgId,
    enabled: row?.enabled ?? true,
    // Stored `null` means the account never said, which reads as ON — the
    // switch is an opt-OUT. `!== false` rather than `?? true` so a
    // stored `false` survives.
    offersEnabled: row?.offersEnabled !== false,
    // The URL can embed a token (the audit row never carries it), so a caller
    // who may not change it sees the host only.
    webhookUrl: webhookUrl && !revealWebhookUrl ? webhookHostUrl(webhookUrl) : webhookUrl,
    // Whether deliveries are signed. The secret itself is shown once (set /
    // rotate) and never read back.
    webhookSigned: !!webhookUrl && !!row?.webhookSecret,
    thresholds: [...QUOTA_NOTICE_THRESHOLDS],
    // Deploy-wide switch: when off, no account gets notices regardless.
    noticesEnabledOnInstance: config.quota.thresholdNoticesEnabled,
    // Optional AI controls (services/ai-controls.ts): null = off.
    aiCallsPerMemberPct: row?.aiCallsPerMemberPct ?? null,
    aiTokenBudget: row?.aiTokenBudget ?? null,
  };
}

/**
 * Usage attribution + notice routes, all `/:orgId/<literal>`.
 *
 * Mounted BEFORE the read router (see app-routes.ts): its `/:orgId/:quotaType`
 * pattern would otherwise claim `GET /:orgId/usage` and answer "invalid quota
 * type".
 */
export function createUsageRoutes(svc: QuotaService = defaultQuotaService): Router {
  const router: Router = Router();

  // POST /quotas/internal/:orgId/offers-opt-out — an offer email's one-click
  // unsubscribe (RFC 8058). Billing verifies the emailed token and calls this;
  // the write is the same `offersEnabled: false` the settings card's PUT below
  // makes, on the account ROOT, and audited as the same consent change (with
  // `via: email-unsubscribe`, since no person signed in to make it).
  // Registered first so no `/:orgId/...` route can claim the path.
  router.post(
    contractRoute(QUOTA_INTERNAL.offersOptOut, '/quotas'),
    requireAuth as RequestHandler,
    requireInternalService({ callers: QUOTA_INTERNAL.offersOptOut.callers }) as RequestHandler,
    audited('quota.notice_settings.update'),
    withRoute(async ({ req, res, ctx }) => {
      const orgId = normalizeOrgId(getParam(req.params, 'orgId'));
      if (!orgId) return sendBadRequest(res, 'orgId is required', ErrorCode.MISSING_REQUIRED_FIELD);
      const rootOrgId = await resolveRootOrgId(orgId);
      await QuotaNoticeSettings.findOneAndUpdate(
        { orgId: rootOrgId },
        { $set: { offersEnabled: false, updatedAt: new Date(), updatedBy: ANONYMOUS_ACTOR_ID } },
        { upsert: true, returnDocument: 'after' },
      ).lean();
      forgetNoticeSettings(rootOrgId);
      recordAudit({
        action: 'quota.notice_settings.update',
        actorId: ANONYMOUS_ACTOR_ID,
        orgId: rootOrgId,
        affectedOrgId: rootOrgId,
        details: { offersEnabled: false, via: 'email-unsubscribe' },
      });
      ctx.log('COMPLETED', 'Offers switched off from an email unsubscribe', { orgId: rootOrgId });
      return sendSuccess(res, 200, { offersEnabled: false });
    }, { requireOrgId: false }),
  );

  // GET /quotas/:orgId/usage — "what used this quota".
  //
  // Groups the usage ledger by principal | route | pipeline | day | feature |
  // model (AI calls: product surface; model × key source) over a time
  // range (default: the requested type's period length back from now — a
  // month for `cpuCredits`, the global window otherwise), optionally for
  // one quota type; `format=csv` downloads the same rows. Scope follows
  // pooling: a pool root (or a flat org) sees its whole account, a team sees
  // only its own events (see `queryUsage`). Tenancy via `authorizeOrg()`.
  router.get(
    '/:orgId/usage',
    requireAuth as RequestHandler,
    authorizeOrg() as RequestHandler,
    requirePermission('quotas:read') as RequestHandler,
    withRoute(async ({ req, res, ctx }) => {
      const orgId = getParam(req.params, 'orgId')!;
      const parsed = validateQuery(req, UsageQuerySchema);
      if (!parsed.ok) return sendBadRequest(res, parsed.error, ErrorCode.VALIDATION_ERROR);
      const q = parsed.value;

      // The TYPE's period: `cpuCredits` is monthly, so the global three-day
      // default showed a tenth of its period and read as "barely used".
      const window = usageWindow(q, q.type ? periodDaysFor(q.type) : config.quota.resetDays);
      if (typeof window === 'string') return sendBadRequest(res, window, ErrorCode.VALIDATION_ERROR);
      const { from, to } = window;

      const groups = await queryUsage({ orgId, quotaType: q.type, from, to, groupBy: q.groupBy });
      ctx.log('COMPLETED', 'Read quota usage breakdown', { orgId, groupBy: q.groupBy, type: q.type, groups: groups.length });

      if (q.format === 'csv') {
        const name = `quota-usage-${q.type ?? 'all'}-by-${q.groupBy}-${from.toISOString().slice(0, 10)}.csv`;
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
        // Sent raw, not through sendSuccess: the caller asked for a file.
        res.status(200).send(usageToCsv(q.groupBy, groups));
        return undefined;
      }
      return sendSuccess(res, 200, {
        orgId,
        type: q.type ?? null,
        groupBy: q.groupBy,
        from: from.toISOString(),
        to: to.toISOString(),
        retentionDays: config.quota.usageEventRetentionDays,
        groups,
      });
    }),
  );

  // GET /quotas/:orgId/ai-usage — the AI ASSISTANT USAGE REPORT.
  //
  // AI calls / units / tokens per time bucket, caller TYPE, feature and (for a
  // rollup) team, plus the acceptance rate of AI-generated drafts per bucket
  // and feature (services/ai-usage-report.ts). Free: the same `quotas:read`
  // that guards "What used this". Never per person — no response carries a user
  // id, name or email. `?includeDescendants=true` rolls up over the account's
  // teams for a `reports:rollup` holder only (the reporting rule, `rollupIds`);
  // anyone else silently gets their own org. `tz` / `weekStart` bucket in the
  // viewer's calendar, validated by the same api-core parsers the dashboards use.
  router.get(
    '/:orgId/ai-usage',
    requireAuth as RequestHandler,
    authorizeOrg() as RequestHandler,
    requirePermission('quotas:read') as RequestHandler,
    withRoute(async ({ req, res, ctx }) => {
      const orgId = getParam(req.params, 'orgId')!;
      const parsed = validateQuery(req, AiUsageQuerySchema);
      if (!parsed.ok) return sendBadRequest(res, parsed.error, ErrorCode.VALIDATION_ERROR);
      const q = parsed.value;
      const tz = parseReportTimezone(q);
      if (typeof tz !== 'string') return sendBadRequest(res, tz.error, ErrorCode.VALIDATION_ERROR);
      const weekStart = parseWeekStart(q);
      if (typeof weekStart !== 'string') return sendBadRequest(res, weekStart.error, ErrorCode.VALIDATION_ERROR);

      const window = usageWindow(q, AI_USAGE_DEFAULT_DAYS);
      if (typeof window === 'string') return sendBadRequest(res, window, ErrorCode.VALIDATION_ERROR);
      const { from, to } = window;
      const rollup = q.includeDescendants === 'true' && userHasPermission(req, 'reports:rollup');

      const report = await queryAiUsageReport({ orgId, rollup, from, to, interval: q.interval, tz, weekStart });
      ctx.log('COMPLETED', 'Read AI usage report', { orgId, rollup, interval: q.interval });

      if (q.format === 'csv') {
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="ai-usage-${orgId.replace(/[^A-Za-z0-9_-]/g, '')}-${from.toISOString().slice(0, 10)}.csv"`);
        res.status(200).send(aiUsageReportToCsv(report));
        return undefined;
      }
      return sendSuccess(res, 200, { report });
    }),
  );

  // GET /quotas/:orgId/own-usage — the org's OWN numbers, no pooling.
  //
  // Internal (billing's per-team usage breakdown). `GET /quotas/:orgId`
  // reports the POOL for every member of a pool, so reading it per team showed
  // the account total on every row. Service-only: a team's own limits are -1 by
  // design, and showing them to a person would read as "unlimited".
  router.get(
    '/:orgId/own-usage',
    requireAuth as RequestHandler,
    authorizeOrg() as RequestHandler,
    requireInternalService({ callers: ['billing'] }) as RequestHandler,
    withRoute(async ({ req, res, ctx }) => {
      const orgId = getParam(req.params, 'orgId')!;
      const quota = await svc.findOwnByOrgId(orgId);
      ctx.log('COMPLETED', 'Retrieved own (unpooled) org quotas', { orgId });
      return sendSuccess(res, 200, { quota });
    }),
  );

  // GET /quotas/:orgId/notice-settings — the account's quota settings: the
  // threshold notices and the optional AI controls (a team reads its root's:
  // both are per account).
  router.get(
    '/:orgId/notice-settings',
    requireAuth as RequestHandler,
    authorizeOrg() as RequestHandler,
    requirePermission('quotas:read') as RequestHandler,
    withRoute(async ({ req, res }) => {
      const orgId = getParam(req.params, 'orgId')!;
      const rootOrgId = await resolveRootOrgId(orgId);
      const row = await QuotaNoticeSettings.findOne({ orgId: rootOrgId }).lean();
      // The full webhook URL only for a caller who could change it: the PUT is
      // `billing:manage` on the ROOT, same-org or system admin. `billing:manage`
      // alone is a grant in the caller's OWN active org, so a team member or an
      // `orgs:read` operator holding it sees the host, like a `quotas:read` member.
      const couldWrite = userHasPermission(req, 'billing:manage')
        && (isSystemAdmin(req) || normalizeOrgId(req.user?.organizationId) === rootOrgId);
      return sendSuccess(res, 200, {
        settings: noticeSettingsView(rootOrgId, row, { revealWebhookUrl: couldWrite }),
      });
    }),
  );

  // PUT /quotas/:orgId/notice-settings — opt out of / back into the 80% and
  // 100% notices, opt out of / back into expansion OFFERS on the same channel
  // (`offersEnabled`: default on, and ANDed with `enabled` at send time, so
  // silencing notices silences offers too), set the `quota.threshold` webhook,
  // and set or clear (`null`) the optional AI controls: `aiCallsPerMemberPct` (per-member share of the
  // account's aiCalls) and `aiTokenBudget` (per-period platform-key tokens).
  // Billing contacts (`billing:manage`) own it, on the account ROOT only — a
  // team admin must not silence the whole account's warnings or re-carve its
  // AI budget.
  router.put(
    '/:orgId/notice-settings',
    requireAuth as RequestHandler,
    authorizeOrg({ mutates: true }) as RequestHandler,
    requirePermission('billing:manage') as RequestHandler,
    audited('quota.notice_settings.update'),
    withRoute(async ({ req, res, ctx, userId }) => {
      const orgId = getParam(req.params, 'orgId')!;
      const validation = validateBody(req, NoticeSettingsSchema);
      if (!validation.ok) return sendBadRequest(res, validation.error, ErrorCode.VALIDATION_ERROR);
      const body = validation.value;

      if ((await resolveRootOrgId(orgId)) !== orgId) {
        return sendBadRequest(res, 'Quota notices are set on the root organization (the account), not on a team.', ErrorCode.VALIDATION_ERROR);
      }
      // A webhook is signed from its first delivery: setting one on an account
      // with no secret mints it, and this response is the only time it is shown.
      // Clearing the webhook clears its secret.
      let signing: { secret: string; stored: string } | null = null;
      if (body.webhookUrl) {
        try {
          await assertSafeUrl(body.webhookUrl);
        } catch {
          return sendBadRequest(res, 'webhookUrl must resolve to a public address.', ErrorCode.VALIDATION_ERROR);
        }
        const current = await QuotaNoticeSettings.findOne({ orgId }).lean();
        if (!current?.webhookSecret) signing = await mintWebhookSecret(orgId);
      }

      const row = await QuotaNoticeSettings.findOneAndUpdate(
        { orgId },
        {
          $set: {
            ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
            ...(body.offersEnabled !== undefined ? { offersEnabled: body.offersEnabled } : {}),
            ...(body.webhookUrl !== undefined ? { webhookUrl: body.webhookUrl } : {}),
            ...(body.webhookUrl === null ? { webhookSecret: null } : {}),
            ...(signing ? { webhookSecret: signing.stored } : {}),
            ...(body.aiCallsPerMemberPct !== undefined ? { aiCallsPerMemberPct: body.aiCallsPerMemberPct } : {}),
            ...(body.aiTokenBudget !== undefined ? { aiTokenBudget: body.aiTokenBudget } : {}),
            updatedAt: new Date(),
            updatedBy: userId,
          },
        },
        { upsert: true, returnDocument: 'after' },
      ).lean();
      invalidateAiControls(orgId);
      forgetNoticeSettings(orgId);
      ctx.log('COMPLETED', 'Updated quota notice settings', { orgId });

      // A tenant's billing contact acts on its own account; a system admin
      // (admitted cross-tenant by `authorizeOrg`) acts FROM the system org — the
      // same attribution the limit update records, so the trail does not read as
      // the tenant changing its own webhook, consent or AI budget.
      const crossTenant = normalizeOrgId(req.user?.organizationId) !== normalizeOrgId(orgId);
      recordAudit({
        action: 'quota.notice_settings.update',
        actorId: actorId({ userId }),
        orgId: crossTenant ? SYSTEM_ORG_ID : orgId,
        affectedOrgId: orgId,
        details: {
          ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
          // Recorded because it is a CONSENT change: "when did this account turn
          // offers off" has to be answerable from the trail, not inferred from
          // the absence of offers afterwards.
          ...(body.offersEnabled !== undefined ? { offersEnabled: body.offersEnabled } : {}),
          // Whether a webhook is configured — never the URL (it can embed a token).
          ...(body.webhookUrl !== undefined ? { webhookConfigured: body.webhookUrl !== null } : {}),
          ...(body.aiCallsPerMemberPct !== undefined ? { aiCallsPerMemberPct: body.aiCallsPerMemberPct } : {}),
          ...(body.aiTokenBudget !== undefined ? { aiTokenBudget: body.aiTokenBudget } : {}),
        },
      });

      return sendSuccess(res, 200, {
        settings: noticeSettingsView(orgId, row),
        ...(signing ? { webhookSigningSecret: signing.secret } : {}),
      }, 'Notice settings updated');
    }),
  );

  // POST /quotas/:orgId/notice-webhook-secret — rotate: replace the
  // `quota.threshold` webhook's signing secret. Same owner and root-only rule as
  // the PUT. The new secret is in this response ONLY; the old one stops verifying.
  router.post(
    '/:orgId/notice-webhook-secret',
    requireAuth as RequestHandler,
    authorizeOrg({ mutates: true }) as RequestHandler,
    requirePermission('billing:manage') as RequestHandler,
    audited('quota.notice_settings.update'),
    withRoute(async ({ req, res, ctx, userId }) => {
      const orgId = getParam(req.params, 'orgId')!;
      if ((await resolveRootOrgId(orgId)) !== orgId) {
        return sendBadRequest(res, 'Quota notices are set on the root organization (the account), not on a team.', ErrorCode.VALIDATION_ERROR);
      }
      const current = await QuotaNoticeSettings.findOne({ orgId }).lean();
      if (!current?.webhookUrl) {
        return sendBadRequest(res, 'No webhook is configured, so there is no signing secret to rotate.', ErrorCode.VALIDATION_ERROR);
      }
      const signing = await mintWebhookSecret(orgId);
      const row = await QuotaNoticeSettings.findOneAndUpdate(
        { orgId },
        { $set: { webhookSecret: signing.stored, updatedAt: new Date(), updatedBy: userId } },
        { returnDocument: 'after' },
      ).lean();
      forgetNoticeSettings(orgId);
      ctx.log('COMPLETED', 'Rotated the quota webhook signing secret', { orgId });

      const crossTenant = normalizeOrgId(req.user?.organizationId) !== normalizeOrgId(orgId);
      recordAudit({
        action: 'quota.notice_settings.update',
        actorId: actorId({ userId }),
        orgId: crossTenant ? SYSTEM_ORG_ID : orgId,
        affectedOrgId: orgId,
        // Never the secret.
        details: { webhookSecretRotated: true },
      });
      return sendSuccess(res, 200, { settings: noticeSettingsView(orgId, row), webhookSigningSecret: signing.secret });
    }),
  );

  return router;
}
