// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Scan-step exemptions — the break-glass for a failing security step
 * (api-core `types/step-exemptions.ts`):
 *
 *   GET    /pipelines/:id/step-exemptions[?active=true]           pipelines:read
 *   POST   /pipelines/:id/step-exemptions                         pipelines:write
 *   PUT    /pipelines/:id/step-exemptions/:exemptionId/review     compliance:write + step-up
 *   DELETE /pipelines/:id/step-exemptions/:exemptionId            pipelines:write
 *
 * A request names ONE step of the pipeline whose plugin is a security plugin,
 * a reason and at most STEP_EXEMPTION_MAX_DAYS days. A different person with
 * `compliance:write` approves it (the two-person rule). The requester may
 * approve their own only as the sole member of a single-seat account
 * (`soleMemberApprovalProblem`, platform's seat counts checked at approval time,
 * failing closed); that approval is recorded as `sole_member`. Synth reads
 * `?active=true` and runs those steps as non-blocking, saying so.
 */

import {
  actorId,
  audited,
  ErrorCode,
  getParam,
  getServiceAuthHeader,
  InternalHttpClient,
  isFailOnlyCategory,
  PLATFORM_INTERNAL,
  PluginFilterSchema,
  callInternal,
  recordAudit,
  requireAssurance,
  requirePermission,
  requireStepUp,
  sendBadRequest,
  sendEntityNotFound,
  sendError,
  sendSuccess,
  serviceEndpoint,
  serviceIdentity,
  soleMemberApprovalProblem,
  StepExemptionRequestSchema,
  StepExemptionReviewSchema,
  SYSTEM_ORG_ID,
  validateBody,
  type ActiveStepExemption,
  type OrgApprovalContext,
} from '@pipeline-builder/api-core';
import { createAuthenticatedWithOrgRoute, withRoute } from '@pipeline-builder/api-server';
import { collectPluginSteps, pluginLookupFilter } from '@pipeline-builder/pipeline-core';
import type { PipelineStepExemption } from '@pipeline-builder/pipeline-data';
import { Router, type RequestHandler } from 'express';
import { resolveContractPlugin } from '../helpers/plugin-contract-check.js';
import { pipelineService } from '../services/pipeline-service.js';
import { StepExemptionExistsError, stepExemptionStore } from '../services/step-exemption-store.js';

const DAY_MS = 24 * 60 * 60 * 1000;

// -- platform's seat counts (the sole-member rule) ---------------------------------

export type ApprovalContextFetch = (orgId: string) => Promise<OrgApprovalContext>;

/** platform's `GET /internal/approvals/:orgId/context`. Throws when it can't answer (the caller fails closed). */
const fetchApprovalContext: ApprovalContextFetch = async (orgId) => {
  const client = new InternalHttpClient(serviceEndpoint('platform'));
  const res = await callInternal(client, PLATFORM_INTERNAL.orgApprovalContext, {
    params: { orgId },
    options: { headers: { Authorization: getServiceAuthHeader({ serviceName: serviceIdentity(), orgId: SYSTEM_ORG_ID, role: 'member' }) } },
  });
  if (res.ok) return res.data;
  throw new Error(`approval context lookup failed (${res.reason === 'status' ? `HTTP ${res.status}` : res.reason})`);
};

let approvalContext: ApprovalContextFetch = fetchApprovalContext;

export function setApprovalContextFetchForTests(fetch: ApprovalContextFetch | null): void {
  approvalContext = fetch ?? fetchApprovalContext;
}

// -- helpers -----------------------------------------------------------------------

async function findOwnPipeline(id: string, orgId: string) {
  const pipeline = await pipelineService.findById(id, orgId);
  return pipeline && pipeline.orgId === orgId ? pipeline : null;
}

/** The wire shape of one exemption (the reason is the org's own text; it stays in the org). */
function view(row: PipelineStepExemption, now: Date) {
  const live = row.status === 'approved' && row.expiresAt.getTime() > now.getTime();
  const lapsed = (row.status === 'approved' || row.status === 'pending') && row.expiresAt.getTime() <= now.getTime();
  return {
    id: row.id,
    pipelineId: row.pipelineId,
    stepKey: row.stepKey,
    plugin: row.plugin,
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

function activeView(row: PipelineStepExemption): ActiveStepExemption {
  return {
    id: row.id,
    stepKey: row.stepKey,
    plugin: row.plugin,
    expiresAt: row.expiresAt.toISOString(),
    requestedBy: row.requestedBy,
    approvedBy: row.decidedBy ?? '',
    approval: row.approval ?? 'two_person',
  };
}

/** Audit details: what is exempted and until when — never the reason text. */
function auditDetails(row: PipelineStepExemption, extra: Record<string, unknown> = {}) {
  return {
    pipelineId: row.pipelineId,
    stepKey: row.stepKey,
    plugin: row.plugin,
    expiresAt: row.expiresAt.toISOString(),
    requester: row.requestedBy,
    ...extra,
  };
}

// -- routes ------------------------------------------------------------------------

export function createStepExemptionRoutes(now: () => Date = () => new Date()): Router {
  const router = Router();
  const stepUp = [requireAssurance({ minAssurance: 2 }) as RequestHandler, requireStepUp as RequestHandler];

  router.get('/:id/step-exemptions', ...createAuthenticatedWithOrgRoute(), requirePermission('pipelines:read'),
    withRoute(async ({ req, res, orgId }) => {
      const id = getParam(req.params, 'id');
      if (!id) return sendBadRequest(res, 'Pipeline id is required.', ErrorCode.MISSING_REQUIRED_FIELD);
      const pipeline = await findOwnPipeline(id, orgId);
      if (!pipeline) return sendEntityNotFound(res, 'Pipeline');
      const at = now();
      if (req.query.active === 'true') {
        const rows = await stepExemptionStore().active(orgId, pipeline.id, at);
        return sendSuccess(res, 200, { exemptions: rows.map(activeView) });
      }
      const rows = await stepExemptionStore().list(orgId, pipeline.id);
      return sendSuccess(res, 200, { exemptions: rows.map((r) => view(r, at)) });
    }));

  router.post('/:id/step-exemptions', ...createAuthenticatedWithOrgRoute(), requirePermission('pipelines:write'),
    audited('pipeline.step_exemption.request'),
    withRoute(async ({ req, res, ctx, orgId, userId }) => {
      const id = getParam(req.params, 'id');
      if (!id) return sendBadRequest(res, 'Pipeline id is required.', ErrorCode.MISSING_REQUIRED_FIELD);
      const validation = validateBody(req, StepExemptionRequestSchema);
      if (!validation.ok) return sendBadRequest(res, validation.error, ErrorCode.VALIDATION_ERROR);
      const body = validation.value;

      const pipeline = await findOwnPipeline(id, orgId);
      if (!pipeline) return sendEntityNotFound(res, 'Pipeline');

      // The step must be one of the pipeline's stage steps, and its plugin a
      // security plugin: no other step can fail the pipeline unconditionally.
      const step = collectPluginSteps(pipeline.props).find((s) => s.path !== 'synth' && s.label === body.stepKey);
      if (!step) {
        return sendError(res, 400, `This pipeline has no step "${body.stepKey}".`, ErrorCode.STEP_EXEMPTION_NOT_ALLOWED);
      }
      const filter = PluginFilterSchema.safeParse(pluginLookupFilter(step));
      const resolution = filter.success
        ? await resolveContractPlugin(filter.data as never, orgId, req.user?.parentOrganizationId)
        : null;
      const plugin = resolution && 'plugin' in resolution ? resolution.plugin : null;
      if (!plugin || !isFailOnlyCategory(plugin.category)) {
        return sendError(res, 400,
          `Step "${body.stepKey}" is not a security scan step, so it can't be exempted: only a security step always stops the pipeline.`,
          ErrorCode.STEP_EXEMPTION_NOT_ALLOWED);
      }

      const at = now();
      let row: PipelineStepExemption;
      try {
        row = await stepExemptionStore().create({
          orgId,
          pipelineId: pipeline.id,
          stepKey: step.label,
          plugin: plugin.publisher ? `${plugin.publisher}/${plugin.name}` : plugin.name,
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
      return sendSuccess(res, 200, { exemption: view(updated, at) });
    }));

  return router;
}
