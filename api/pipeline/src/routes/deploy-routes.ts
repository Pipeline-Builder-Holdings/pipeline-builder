// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Deploying a never-deployed pipeline through a pipeline runner.
 *
 * - GET  /pipelines/deploy-targets?project=…[&pipelineName=…]   pipelines:write — the same for a pipeline NOT CREATED YET (the create form's "Deploy with"), by the name it will get.
 * - GET  /pipelines/:pipelineId/deploy-targets                 pipelines:write — every eligible runner, deployable or not (with its reason), the one used when none is named, and the caller's last-used one.
 * - GET  /pipelines/source-options?gitUrl=…[&runnerId=…&region=…&fresh=true]   pipelines:write — the Source connection picker for a pipeline NOT CREATED YET: the connections (and GitHub token secret) a runner's account offers the repository, or why it can't list (SourceOptionsDto).
 * - GET  /pipelines/:pipelineId/source-options?gitUrl=…[&runnerId=…&region=…&fresh=true]   pipelines:write — the same for an existing pipeline (default: a runner in its source connection's account and region, else the runner and region it last deployed with). fresh=true skips the cached listing.
 * - POST /pipelines/:pipelineId/deploys                        pipelines:write + MFA-grade + step-up — queue the deploy (202 QueuedDeployDto); DEPLOY_REQUESTS_PER_HOUR per org (fail closed).
 * - GET  /pipelines/:pipelineId/deploys/latest                 pipelines:read — the pipeline's most recent deploy (404 when it has none).
 * - GET  /pipelines/:pipelineId/deploys/:requestId             pipelines:read — one deploy's progress (DeployRequestDto).
 * - POST /pipelines/:pipelineId/deploys/:requestId/cancel      pipelines:write — cancel it.
 *
 * Self-guarded per route (mounted with the runner routes, before the read
 * router's `/:id`). The deploy re-runs the pipeline's compliance check (fail
 * closed), re-resolves its plugin steps (a step that no longer resolves or may
 * not be used refuses the deploy before a runner job is spent), and resolves
 * its managed toolchain release (the cdk-synth image the runner's job runs,
 * pinned by digest). No pipelines quota is spent: the
 * pipeline already exists. Never an AWS account id, a grant or a URL in any
 * answer, log line or audit entry — except the source options, whose
 * connections are chosen BY their ARN in that account (runners/source-options.ts).
 */

import { actorId, audited, ErrorCode, getParam, recordAudit, requireAssurance, requirePermission, requireStepUp, sendBadRequest, sendError, sendSuccess, toolchainReleasePin, userHasPermission } from '@pipeline-builder/api-core';
import { pipelineNameError, projectNameError } from '@pipeline-builder/api-core/pipeline-naming';
import { AWS_REGION_PATTERN, type DeployTargetsDto, type NewPipelineDeployTargetsDto } from '@pipeline-builder/api-core/pipeline-runners';
import type { SourceOptionsDto } from '@pipeline-builder/api-core/pipeline-source';
import { createAuthenticatedWithOrgRoute, withRoute } from '@pipeline-builder/api-server';
import { deployedPipelineNames } from '@pipeline-builder/pipeline-core';
import { ManagedToolchainError, resolveManagedToolchain } from '@pipeline-builder/pipeline-data';
import { Router, type Request, type RequestHandler, type Response } from 'express';
import { z } from 'zod';
import { requireRunnersAvailable, sendRunnerError } from './runner-routes.js';
import { pipelineOrganizationOf } from '../helpers/pipeline-organization.js';
import { checkPipelineUpdateCompliance } from '../helpers/pipeline-update-compliance.js';
import { checkPipelinePlugins } from '../helpers/plugin-save-check.js';
import { startDeploy, deployTargets, newPipelineDeployTargets, type DeployPipelineFacts } from '../runners/deploy-routing.js';
import { cancelDeploy, deployDto, readDeploy } from '../runners/deploys.js';
import { runnerDeps } from '../runners/deps.js';
import { RunnerRouteError } from '../runners/routing.js';
import { listSourceOptions } from '../runners/source-options.js';
import { extractPluginNames } from '../services/auto-plugin-service.js';
import { pipelineRegistryService } from '../services/pipeline-registry-service.js';
import { pipelineService } from '../services/pipeline-service.js';
import { findPlaceholderPluginNames } from '../services/plugin-lookup-service.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const NewTargetsQuery = z.object({
  project: z.string().trim().min(1, 'project is required').max(200),
  pipelineName: z.string().trim().min(1).max(200).optional(),
});

const SourceOptionsQuery = z.object({
  gitUrl: z.string().trim().min(1, 'gitUrl is required').max(2048),
  runnerId: z.string().regex(UUID, 'runnerId must be a runner id').optional(),
  region: z.string().regex(AWS_REGION_PATTERN, 'region must be an AWS region name').optional(),
  /** `true`: skip the cached listing (a connection's handshake just finished); the read counts against the listing's rate limit. */
  fresh: z.enum(['true', 'false'], { message: 'fresh must be true or false' }).transform((v) => v === 'true').optional(),
});

const StartSchema = z.object({
  runnerId: z.string().regex(UUID, 'runnerId must be a runner id').optional(),
  region: z.string().regex(AWS_REGION_PATTERN, 'region must be an AWS region name').optional(),
}).strict();

/** The caller's parent org (a team's), as the runner choice reads it: `{ parentOrgId }`, or nothing for a root org. */
const parentOf = (req: Request): { parentOrgId?: string } => (req.user?.parentOrganizationId ? { parentOrgId: req.user.parentOrganizationId } : {});

/** The caller's OWN pipeline (a public / parent pipeline is never deployed by another org), or null. */
async function ownPipeline(req: Request, orgId: string) {
  const id = (getParam(req.params, 'pipelineId') ?? '').toLowerCase();
  if (!UUID.test(id)) return null;
  const row = await pipelineService.findById(id, orgId);
  return row && row.orgId.toLowerCase() === orgId.toLowerCase() ? row : null;
}

type PipelineRow = NonNullable<Awaited<ReturnType<typeof ownPipeline>>>;

/** The pipeline's `synth.source` (the deploy pre-check and the runner choice read it). */
const sourceOf = (row: PipelineRow): unknown => ((row.props ?? {}) as { synth?: { source?: unknown } }).synth?.source;

/** The names a deploy records (pipeline-core's single naming source), or null when they can't be derived. */
function namesOf(row: PipelineRow): { pipelineName: string; stackName: string } | null {
  try {
    return deployedPipelineNames({
      pipelineName: row.pipelineName, project: row.project, organization: row.organization, props: (row.props ?? {}) as unknown as Record<string, unknown>,
    });
  } catch {
    return null;
  }
}

/**
 * The 202's warnings: each step that runs an auto-created PLACEHOLDER plugin,
 * which fails its step by design until the plugin is implemented. Never refuses.
 */
async function placeholderWarnings(props: unknown, orgId: string): Promise<string[]> {
  const names = extractPluginNames((props ?? {}) as Record<string, unknown>);
  const placeholders = [...await findPlaceholderPluginNames(names, orgId)].sort();
  return placeholders.map((name) => `Plugin "${name}" is an auto-created placeholder: its steps fail until you implement it (deploy a real version of "${name}").`);
}

export function createDeployRoutes(): Router {
  const router = Router();
  const base = createAuthenticatedWithOrgRoute();
  const stepUp = [requireAssurance({ minAssurance: 2 }) as RequestHandler, requireStepUp as RequestHandler];
  const notFound = (res: Response) => sendError(res, 404, 'Pipeline not found.', ErrorCode.NOT_FOUND);

  // Literal path: registered before `/:pipelineId/…` (and the read router's `/:id`).
  router.get('/deploy-targets', ...base, requirePermission('pipelines:write'), withRoute(async ({ req, res, orgId, userId }) => {
    const q = NewTargetsQuery.safeParse(req.query ?? {});
    if (!q.success) return sendBadRequest(res, q.error.issues[0]?.message ?? 'Invalid query', ErrorCode.VALIDATION_ERROR);
    const organization = await pipelineOrganizationOf(orgId);
    const invalid = projectNameError(q.data.project, organization) ?? (q.data.pipelineName ? pipelineNameError(q.data.pipelineName) : null);
    if (invalid) return sendBadRequest(res, invalid, ErrorCode.PIPELINE_NAME_INVALID);
    const { pipelineName } = deployedPipelineNames({ pipelineName: q.data.pipelineName ?? '', project: q.data.project, organization, props: {} });
    const dto: NewPipelineDeployTargetsDto = await newPipelineDeployTargets(runnerDeps(), {
      orgId, ...parentOf(req), pipelineName,
    }, userId, { canManageRunners: userHasPermission(req, 'org_settings:write'), organization });
    res.setHeader('Cache-Control', 'no-store');
    return sendSuccess(res, 200, dto);
  }));

  router.get('/source-options', ...base, requirePermission('pipelines:write'), withRoute(async ({ req, res, orgId, userId }) => {
    const q = SourceOptionsQuery.safeParse(req.query ?? {});
    if (!q.success) return sendBadRequest(res, q.error.issues[0]?.message ?? 'Invalid query', ErrorCode.VALIDATION_ERROR);
    try {
      const dto: SourceOptionsDto = await listSourceOptions(runnerDeps(), {
        orgId, ...parentOf(req), userId, ...q.data,
      });
      res.setHeader('Cache-Control', 'no-store');
      return sendSuccess(res, 200, dto);
    } catch (err) {
      if (sendRunnerError(res, err)) return;
      throw err;
    }
  }));

  router.get('/:pipelineId/source-options', ...base, requirePermission('pipelines:write'), withRoute(async ({ req, res, orgId, userId }) => {
    const row = await ownPipeline(req, orgId);
    if (!row) return notFound(res);
    const q = SourceOptionsQuery.safeParse(req.query ?? {});
    if (!q.success) return sendBadRequest(res, q.error.issues[0]?.message ?? 'Invalid query', ErrorCode.VALIDATION_ERROR);
    try {
      const dto: SourceOptionsDto = await listSourceOptions(runnerDeps(), {
        orgId, ...parentOf(req), userId, pipelineId: row.id, source: sourceOf(row), ...q.data,
      });
      res.setHeader('Cache-Control', 'no-store');
      return sendSuccess(res, 200, dto);
    } catch (err) {
      if (sendRunnerError(res, err)) return;
      throw err;
    }
  }));

  router.get('/:pipelineId/deploy-targets', ...base, requirePermission('pipelines:write'), withRoute(async ({ req, res, orgId, userId }) => {
    const row = await ownPipeline(req, orgId);
    if (!row) return notFound(res);
    const names = namesOf(row);
    if (!names) return sendBadRequest(res, 'The pipeline\'s deployed names can\'t be derived (project and organization are required).', ErrorCode.VALIDATION_ERROR);
    const registered = (await pipelineRegistryService.deploymentOf(row.id)) !== null;
    const dto: DeployTargetsDto = await deployTargets(runnerDeps(), {
      pipelineId: row.id, orgId, ...parentOf(req), ...names, registered, source: sourceOf(row),
    }, userId, { canManageRunners: userHasPermission(req, 'org_settings:write'), organization: row.organization });
    return sendSuccess(res, 200, dto);
  }));

  router.post('/:pipelineId/deploys', ...base, requirePermission('pipelines:write'), requireRunnersAvailable, ...stepUp, audited('pipeline.deploy.request'),
    withRoute(async ({ req, res, ctx, orgId, userId }) => {
      const body = StartSchema.safeParse(req.body ?? {});
      if (!body.success) return sendBadRequest(res, body.error.issues[0]?.message ?? 'Invalid body', ErrorCode.VALIDATION_ERROR);
      const row = await ownPipeline(req, orgId);
      if (!row) return notFound(res);
      const names = namesOf(row);
      if (!names) return sendBadRequest(res, 'The pipeline\'s deployed names can\'t be derived (project and organization are required).', ErrorCode.VALIDATION_ERROR);
      const audit = (outcome: 'success' | 'failure', details: Record<string, unknown>) => recordAudit({
        action: 'pipeline.deploy.request',
        actorId: actorId({ userId }),
        orgId,
        targetType: 'pipeline',
        targetId: row.id,
        ...(outcome === 'failure' ? { outcome } : {}),
        details: { pipelineId: row.id, ...details },
      });

      // The deploy puts the pipeline into an account: re-check compliance as it is now (fail closed).
      const verdict = await checkPipelineUpdateCompliance(orgId, row as unknown as { id: string; pipelineName?: string | null }, {});
      if (verdict.status === 'blocked') {
        audit('failure', { reason: ErrorCode.COMPLIANCE_VIOLATION });
        return sendError(res, 403, 'Deploy blocked by compliance rules', ErrorCode.COMPLIANCE_VIOLATION, { violations: verdict.violations });
      }
      if (verdict.status === 'unavailable') {
        ctx.log('ERROR', 'Compliance service unavailable — deploy rejected', { error: verdict.error });
        audit('failure', { reason: ErrorCode.COMPLIANCE_SERVICE_UNAVAILABLE });
        return sendError(res, 503, 'Compliance service unavailable — deploy rejected', ErrorCode.COMPLIANCE_SERVICE_UNAVAILABLE);
      }

      // The plugins as they resolve NOW: a save allows an unresolved reference
      // (a draft), and a version may have been withdrawn since. Refused here, a
      // deploy never spends an hourly deploy slot and a runner job to fail at synth.
      const plugins = await checkPipelinePlugins(row.props, orgId, parentOf(req).parentOrgId, row.id);
      if (plugins.refusals.length > 0 || plugins.unresolved.length > 0) {
        audit('failure', { reason: ErrorCode.PIPELINE_PLUGINS_UNRESOLVED, unresolved: plugins.unresolved.length, refused: plugins.refusals.length });
        return sendError(res, 409, 'The pipeline uses plugins that don\'t resolve for your organization, or that it may not use — fix those steps, then deploy again.',
          ErrorCode.PIPELINE_PLUGINS_UNRESOLVED, {
            unresolved: plugins.unresolved.map((u) => ({ step: u.step, plugin: u.plugin, version: u.version })),
            refusals: plugins.refusals.map((r) => ({ step: r.step, plugin: r.plugin, version: r.version, missing: r.missing })),
          });
      }
      const warnings = await placeholderWarnings(row.props, orgId);

      let toolchain: DeployPipelineFacts['toolchain'];
      try {
        const pin = toolchainReleasePin(row.props);
        const resolved = await resolveManagedToolchain({ orgId }, pin ? { releasePin: pin } : {});
        toolchain = { releaseVersion: resolved.releaseVersion, imageDigest: resolved.synth.imageDigest ?? null, deployJobProtocol: resolved.deployJobProtocol };
      } catch (err) {
        if (err instanceof ManagedToolchainError) return sendError(res, err.statusCode, err.message, err.code, err.details);
        throw err;
      }
      const registered = (await pipelineRegistryService.deploymentOf(row.id)) !== null;
      try {
        const queued = await startDeploy(runnerDeps(), {
          pipelineId: row.id,
          orgId,
          ...parentOf(req),
          ...names,
          registered,
          toolchain,
          source: sourceOf(row),
        }, body.data, userId);
        const { runnerId, ...dto } = queued;
        ctx.log('COMPLETED', 'Deploy queued', { pipelineId: row.id, requestId: dto.requestId, reused: dto.reused });
        if (!dto.reused) audit('success', { requestId: dto.requestId, runnerId, region: dto.region, toolchainRelease: toolchain.releaseVersion });
        return sendSuccess(res, 202, { ...dto, ...(warnings.length > 0 ? { warnings } : {}) });
      } catch (err) {
        if (err instanceof RunnerRouteError) audit('failure', { reason: err.code, ...(err.details?.reason ? { detail: err.details.reason } : {}) });
        if (sendRunnerError(res, err)) return;
        throw err;
      }
    }));

  router.get('/:pipelineId/deploys/latest', ...base, requirePermission('pipelines:read'), withRoute(async ({ req, res, orgId }) => {
    const pipelineId = (getParam(req.params, 'pipelineId') ?? '').toLowerCase();
    if (!UUID.test(pipelineId)) return sendError(res, 404, 'No deploy yet.', ErrorCode.NOT_FOUND);
    const dto = await readDeploy(runnerDeps(), orgId, pipelineId, 'latest');
    if (!dto) return sendError(res, 404, 'No deploy yet.', ErrorCode.NOT_FOUND);
    res.setHeader('Cache-Control', 'no-store');
    return sendSuccess(res, 200, dto);
  }));

  router.get('/:pipelineId/deploys/:requestId', ...base, requirePermission('pipelines:read'), withRoute(async ({ req, res, orgId }) => {
    const pipelineId = (getParam(req.params, 'pipelineId') ?? '').toLowerCase();
    const requestId = getParam(req.params, 'requestId') ?? '';
    const dto = UUID.test(pipelineId) ? await readDeploy(runnerDeps(), orgId, pipelineId, requestId) : null;
    if (!dto) return sendError(res, 404, 'Deploy not found.', ErrorCode.NOT_FOUND);
    res.setHeader('Cache-Control', 'no-store');
    return sendSuccess(res, 200, dto);
  }));

  router.post('/:pipelineId/deploys/:requestId/cancel', ...base, requirePermission('pipelines:write'), audited('pipeline.deploy.cancel'),
    withRoute(async ({ req, res, ctx, orgId, userId }) => {
      const pipelineId = (getParam(req.params, 'pipelineId') ?? '').toLowerCase();
      const requestId = getParam(req.params, 'requestId') ?? '';
      const deps = runnerDeps();
      try {
        const pair = await cancelDeploy(deps, orgId, pipelineId, requestId, userId);
        const runner = pair.request.runnerId ? await deps.store.getRunner(pair.request.runnerId) : null;
        ctx.log('COMPLETED', 'Deploy cancel requested', { requestId, status: pair.request.status });
        recordAudit({
          action: 'pipeline.deploy.cancel',
          actorId: actorId({ userId }),
          orgId,
          targetType: 'pipeline',
          targetId: pair.request.pipelineId,
          details: { pipelineId: pair.request.pipelineId, requestId, runnerId: pair.request.runnerId, status: pair.request.status, stage: pair.deploy.stage },
        });
        return sendSuccess(res, 200, deployDto(pair.request, pair.deploy, runner));
      } catch (err) {
        if (sendRunnerError(res, err)) return;
        throw err;
      }
    }));

  return router;
}
