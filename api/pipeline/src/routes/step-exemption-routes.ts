// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Scan-step exemptions — the break-glass for a failing security step
 * (api-core `types/step-exemptions.ts`):
 *
 *   GET    /pipelines/step-exemptions[?status=pending|active|all] pipelines:read (the approver queue)
 *   GET    /pipelines/:id/step-exemptions[?active=true]           pipelines:read
 *   POST   /pipelines/:id/step-exemptions                         pipelines:write, a person (not a machine credential)
 *   PUT    /pipelines/:id/step-exemptions/:exemptionId/review     compliance:write + step-up
 *   DELETE /pipelines/:id/step-exemptions/:exemptionId            pipelines:write
 *
 * A request names ONE step of the pipeline whose plugin is a security plugin,
 * a reason and at most STEP_EXEMPTION_MAX_DAYS days. A different person with
 * `compliance:write` approves it (the two-person rule). The requester may
 * approve their own only as the sole member of a single-seat account
 * (`soleMemberApprovalProblem`, platform's seat counts checked at approval time,
 * failing closed); that approval is recorded as `sole_member`, and is
 * re-checked at every active read (services/step-exemption-effects.ts).
 *
 * An exemption is bound to the plugin the step resolved to when it was filed
 * (name, version, image digest): approval re-validates that the step still
 * exists, is still a security step and still runs that plugin (409
 * STEP_EXEMPTION_STALE), and synth applies it only while that holds. Synth
 * reads `?active=true` and runs those steps as non-blocking until the expiry,
 * which the step's build itself enforces.
 */

import {
  actorId,
  audited,
  ErrorCode,
  getParam,
  isFailOnlyCategory,
  isHumanPrincipal,
  PluginFilterSchema,
  recordAudit,
  requireAssurance,
  requirePermission,
  requireStepUp,
  sendBadRequest,
  sendEntityNotFound,
  sendError,
  sendSuccess,
  soleMemberApprovalProblem,
  stepExemptionPluginMismatch,
  StepExemptionRequestSchema,
  StepExemptionReviewSchema,
  validateBody,
  type OrgApprovalContext,
  type StepExemptionView,
} from '@pipeline-builder/api-core';
import { createAuthenticatedWithOrgRoute, withRoute } from '@pipeline-builder/api-server';
import { collectPluginSteps, pluginLookupFilter } from '@pipeline-builder/pipeline-core';
import type { PipelineStepExemption } from '@pipeline-builder/pipeline-data';
import { Router, type RequestHandler } from 'express';
import { resolveContractPlugin, type ResolvedContractPlugin } from '../helpers/plugin-contract-check.js';
import { pipelineService } from '../services/pipeline-service.js';
import {
  activeStepExemptions, approvalContext, notifyDecided, notifyRequested, notifyRevoked, recheckSoleMemberApprovals, stepExemptionMetrics,
} from '../services/step-exemption-effects.js';
import { StepExemptionExistsError, stepExemptionStore, type OrgStepExemptionFilter } from '../services/step-exemption-store.js';

export { setApprovalContextFetchForTests } from '../services/step-exemption-effects.js';

const DAY_MS = 24 * 60 * 60 * 1000;

// -- helpers -----------------------------------------------------------------------

async function findOwnPipeline(id: string, orgId: string) {
  const pipeline = await pipelineService.findById(id, orgId);
  return pipeline && pipeline.orgId === orgId ? pipeline : null;
}

type OwnPipeline = NonNullable<Awaited<ReturnType<typeof findOwnPipeline>>>;

const pipelineLabel = (p: { id: string; pipelineName?: string | null; project?: string | null }) => p.pipelineName || p.project || p.id;

/**
 * The security step `stepKey` of `pipeline` and the plugin it resolves to now,
 * or why it can't be exempted: not a stage step of the pipeline, not
 * resolvable, or not a security plugin.
 */
async function resolveSecurityStep(
  pipeline: OwnPipeline, stepKey: string, orgId: string, parentOrgId: string | undefined,
): Promise<{ plugin: ResolvedContractPlugin } | { problem: string }> {
  const step = collectPluginSteps(pipeline.props).find((s) => s.path !== 'synth' && s.label === stepKey);
  if (!step) return { problem: `This pipeline has no step "${stepKey}".` };
  const filter = PluginFilterSchema.safeParse(pluginLookupFilter(step));
  const resolution = filter.success ? await resolveContractPlugin(filter.data as never, orgId, parentOrgId) : null;
  const plugin = resolution && 'plugin' in resolution ? resolution.plugin : null;
  if (!plugin || !isFailOnlyCategory(plugin.category)) {
    return { problem: `Step "${stepKey}" is not a security scan step, so it can't be exempted: only a security step always stops the pipeline.` };
  }
  return { plugin };
}

/** The wire shape of one exemption (the reason is the org's own text; it stays in the org). */
function view(row: PipelineStepExemption, now: Date): StepExemptionView {
  const live = row.status === 'approved' && row.expiresAt.getTime() > now.getTime();
  const lapsed = (row.status === 'approved' || row.status === 'pending') && row.expiresAt.getTime() <= now.getTime();
  return {
    id: row.id,
    pipelineId: row.pipelineId,
    stepKey: row.stepKey,
    plugin: row.plugin,
    pluginName: row.pluginName,
    pluginVersion: row.pluginVersion,
    pluginDigest: row.pluginDigest,
    reason: row.reason,
    status: lapsed ? 'expired' : row.status,
    active: live,
    expiresAt: row.expiresAt.toISOString(),
    requestedBy: row.requestedBy,
    requestedAt: row.requestedAt.toISOString(),
    decidedBy: row.decidedBy,
    decidedAt: row.decidedAt?.toISOString() ?? null,
    approval: row.approval,
    rejectionReason: row.rejectionReason,
    revokedBy: row.revokedBy,
    revokedAt: row.revokedAt?.toISOString() ?? null,
  };
}

/** Audit details: what is exempted and until when — never the reason text. */
function auditDetails(row: PipelineStepExemption, extra: Record<string, unknown> = {}) {
  return {
    pipelineId: row.pipelineId,
    stepKey: row.stepKey,
    plugin: row.plugin,
    pluginVersion: row.pluginVersion,
    pluginDigest: row.pluginDigest,
    expiresAt: row.expiresAt.toISOString(),
    requester: row.requestedBy,
    ...extra,
  };
}

// -- routes ------------------------------------------------------------------------

const ORG_FILTERS: readonly OrgStepExemptionFilter[] = ['pending', 'active', 'all'];

export function createStepExemptionRoutes(now: () => Date = () => new Date()): Router {
  const router = Router();
  const stepUp = [requireAssurance({ minAssurance: 2 }) as RequestHandler, requireStepUp as RequestHandler];

  // The approver queue: the org's exemptions across its pipelines. Declared
  // BEFORE the `/:id` routes, and this router mounts before the pipeline reads,
  // so `step-exemptions` is never taken for a pipeline id.
  router.get('/step-exemptions', ...createAuthenticatedWithOrgRoute(), requirePermission('pipelines:read'),
    withRoute(async ({ req, res, orgId }) => {
      const raw = typeof req.query.status === 'string' ? req.query.status : 'all';
      if (!(ORG_FILTERS as readonly string[]).includes(raw)) {
        return sendBadRequest(res, `status must be one of ${ORG_FILTERS.join(', ')}.`, ErrorCode.VALIDATION_ERROR);
      }
      const at = now();
      const rows = await stepExemptionStore().listOrg(orgId, raw as OrgStepExemptionFilter, at);
      return sendSuccess(res, 200, {
        exemptions: rows.map((r) => ({ ...view(r, at), pipelineName: r.pipelineName, project: r.project })),
      });
    }));

  router.get('/:id/step-exemptions', ...createAuthenticatedWithOrgRoute(), requirePermission('pipelines:read'),
    withRoute(async ({ req, res, orgId }) => {
      const id = getParam(req.params, 'id');
      if (!id) return sendBadRequest(res, 'Pipeline id is required.', ErrorCode.MISSING_REQUIRED_FIELD);
      const pipeline = await findOwnPipeline(id, orgId);
      if (!pipeline) return sendEntityNotFound(res, 'Pipeline');
      const at = now();
      if (req.query.active === 'true') {
        return sendSuccess(res, 200, { exemptions: await activeStepExemptions(orgId, pipeline.id, at, pipelineLabel(pipeline)) });
      }
      const rows = await stepExemptionStore().list(orgId, pipeline.id);
      // A sole-member approval the account has outgrown is revoked here too, so
      // the list says what synth will do. (An unreadable account keeps it listed.)
      const live = rows.filter((r) => r.status === 'approved' && r.expiresAt > at);
      if (live.some((r) => r.approval === 'sole_member')) {
        await recheckSoleMemberApprovals(orgId, live, at, pipelineLabel(pipeline));
        const fresh = await stepExemptionStore().list(orgId, pipeline.id);
        return sendSuccess(res, 200, { exemptions: fresh.map((r) => view(r, at)) });
      }
      return sendSuccess(res, 200, { exemptions: rows.map((r) => view(r, at)) });
    }));

  router.post('/:id/step-exemptions', ...createAuthenticatedWithOrgRoute(), requirePermission('pipelines:write'),
    audited('pipeline.step_exemption.request'),
    withRoute(async ({ req, res, ctx, orgId, userId }) => {
      // A PERSON asks. A service account's or access key's request would let the
      // human holding that key approve "someone else's" request — one person
      // satisfying the two-person rule.
      if (!isHumanPrincipal(req.user)) {
        return sendError(res, 403,
          'A scan-step exemption must be requested by a person signed in to the dashboard or CLI, not with a service account or access key.',
          ErrorCode.STEP_EXEMPTION_HUMAN_REQUIRED);
      }
      const id = getParam(req.params, 'id');
      if (!id) return sendBadRequest(res, 'Pipeline id is required.', ErrorCode.MISSING_REQUIRED_FIELD);
      const validation = validateBody(req, StepExemptionRequestSchema);
      if (!validation.ok) return sendBadRequest(res, validation.error, ErrorCode.VALIDATION_ERROR);
      const body = validation.value;

      const pipeline = await findOwnPipeline(id, orgId);
      if (!pipeline) return sendEntityNotFound(res, 'Pipeline');

      // The step must be one of the pipeline's stage steps, and its plugin a
      // security plugin: no other step can fail the pipeline unconditionally.
      const resolved = await resolveSecurityStep(pipeline, body.stepKey, orgId, req.user?.parentOrganizationId);
      if ('problem' in resolved) return sendError(res, 400, resolved.problem, ErrorCode.STEP_EXEMPTION_NOT_ALLOWED);
      const { plugin } = resolved;

      const at = now();
      let row: PipelineStepExemption;
      try {
        row = await stepExemptionStore().create({
          orgId,
          pipelineId: pipeline.id,
          stepKey: body.stepKey,
          plugin: plugin.publisher ? `${plugin.publisher}/${plugin.name}` : plugin.name,
          pluginName: plugin.name,
          pluginVersion: plugin.version,
          pluginDigest: plugin.imageDigest ?? null,
          reason: body.reason,
          expiresAt: new Date(at.getTime() + body.days * DAY_MS),
          requestedBy: userId,
        }, at);
      } catch (err) {
        if (err instanceof StepExemptionExistsError) return sendError(res, 409, err.message, ErrorCode.STEP_EXEMPTION_EXISTS);
        throw err;
      }

      ctx.log('COMPLETED', 'Step exemption requested', { pipelineId: pipeline.id, stepKey: row.stepKey });
      recordAudit({
        action: 'pipeline.step_exemption.request',
        actorId: actorId({ userId }),
        orgId,
        targetType: 'pipeline_step_exemption',
        targetId: row.id,
        details: auditDetails(row),
      });
      stepExemptionMetrics.requested();
      notifyRequested(row, pipelineLabel(pipeline));
      return sendSuccess(res, 201, { exemption: view(row, at) });
    }));

  router.put('/:id/step-exemptions/:exemptionId/review', ...createAuthenticatedWithOrgRoute(), requirePermission('compliance:write'),
    ...stepUp, audited('pipeline.step_exemption.approve', 'pipeline.step_exemption.reject'),
    withRoute(async ({ req, res, ctx, orgId, userId }) => {
      const id = getParam(req.params, 'id');
      const exemptionId = getParam(req.params, 'exemptionId');
      if (!id || !exemptionId) return sendBadRequest(res, 'Pipeline and exemption ids are required.', ErrorCode.MISSING_REQUIRED_FIELD);
      const validation = validateBody(req, StepExemptionReviewSchema);
      if (!validation.ok) return sendBadRequest(res, validation.error, ErrorCode.VALIDATION_ERROR);
      const { decision, rejectionReason } = validation.value;

      const pipeline = await findOwnPipeline(id, orgId);
      if (!pipeline) return sendEntityNotFound(res, 'Pipeline');
      const existing = await stepExemptionStore().get(orgId, pipeline.id, exemptionId);
      if (!existing) return sendEntityNotFound(res, 'Step exemption');

      // What was requested must still be what would be exempted: the step still
      // in the pipeline, still a security step, still the same plugin, version
      // and image. A rejection needs none of that.
      if (decision === 'approved') {
        const resolved = await resolveSecurityStep(pipeline, existing.stepKey, orgId, req.user?.parentOrganizationId);
        const stale = 'problem' in resolved ? resolved.problem : stepExemptionPluginMismatch(existing, resolved.plugin);
        if (stale) {
          return sendError(res, 409,
            `This request no longer matches the pipeline (${stale.replace(/\.$/, '')}). Withdraw it and request a new one for the step as it is now.`,
            ErrorCode.STEP_EXEMPTION_STALE);
        }
      }

      // The two-person rule. The one exception is the sole member of a
      // single-seat account, where no second approver can exist.
      let approval: 'two_person' | 'sole_member' = 'two_person';
      let seats: OrgApprovalContext | undefined;
      if (decision === 'approved' && existing.requestedBy === userId) {
        let problem: string | null;
        try {
          seats = await approvalContext(orgId);
          problem = soleMemberApprovalProblem(seats, req.user?.isAdmin === true);
        } catch (err) {
          ctx.log('WARN', 'Approval context unavailable; refusing self-approval', { error: String(err) });
          problem = 'A second person must approve: the account\'s membership could not be confirmed right now.';
        }
        if (problem) {
          recordAudit({
            action: 'pipeline.step_exemption.approve',
            actorId: actorId({ userId }),
            orgId,
            targetType: 'pipeline_step_exemption',
            targetId: existing.id,
            outcome: 'failure',
            details: auditDetails(existing, { refusal: ErrorCode.STEP_EXEMPTION_SELF_APPROVE, ...(seats ? { seats } : {}) }),
          });
          return sendError(res, 403, problem, ErrorCode.STEP_EXEMPTION_SELF_APPROVE);
        }
        approval = 'sole_member';
      }

      const at = now();
      const updated = await stepExemptionStore().decide(orgId, pipeline.id, existing.id, {
        status: decision,
        decidedBy: userId,
        ...(decision === 'approved' ? { approval } : { rejectionReason: rejectionReason ?? null }),
      }, at);
      if (!updated) {
        return sendError(res, 409, 'This exemption is no longer pending: it was decided, revoked, or its time ran out.', ErrorCode.STEP_EXEMPTION_NOT_PENDING);
      }

      ctx.log('COMPLETED', `Step exemption ${decision}`, { pipelineId: pipeline.id, stepKey: updated.stepKey, approval });
      recordAudit({
        action: decision === 'approved' ? 'pipeline.step_exemption.approve' : 'pipeline.step_exemption.reject',
        actorId: actorId({ userId }),
        orgId,
        targetType: 'pipeline_step_exemption',
        targetId: updated.id,
        details: auditDetails(updated, decision === 'approved' ? { approval, ...(seats ? { seats } : {}) } : {}),
      });
      if (decision === 'approved') stepExemptionMetrics.approved(approval);
      else stepExemptionMetrics.rejected();
      notifyDecided(updated, pipelineLabel(pipeline));
      return sendSuccess(res, 200, { exemption: view(updated, at) });
    }));

  router.delete('/:id/step-exemptions/:exemptionId', ...createAuthenticatedWithOrgRoute(), requirePermission('pipelines:write'),
    audited('pipeline.step_exemption.revoke'),
    withRoute(async ({ req, res, ctx, orgId, userId }) => {
      const id = getParam(req.params, 'id');
      const exemptionId = getParam(req.params, 'exemptionId');
      if (!id || !exemptionId) return sendBadRequest(res, 'Pipeline and exemption ids are required.', ErrorCode.MISSING_REQUIRED_FIELD);
      const pipeline = await findOwnPipeline(id, orgId);
      if (!pipeline) return sendEntityNotFound(res, 'Pipeline');
      const at = now();
      const updated = await stepExemptionStore().revoke(orgId, pipeline.id, exemptionId, userId, at);
      if (!updated) return sendEntityNotFound(res, 'Pending or approved step exemption');
      ctx.log('COMPLETED', 'Step exemption revoked', { pipelineId: pipeline.id, stepKey: updated.stepKey });
      recordAudit({
        action: 'pipeline.step_exemption.revoke',
        actorId: actorId({ userId }),
        orgId,
        targetType: 'pipeline_step_exemption',
        targetId: updated.id,
        details: auditDetails(updated),
      });
      stepExemptionMetrics.revoked('user');
      notifyRevoked(updated, pipelineLabel(pipeline), 'revoked by another member');
      return sendSuccess(res, 200, { exemption: view(updated, at) });
    }));

  return router;
}
