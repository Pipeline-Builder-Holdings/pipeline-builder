// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import {
  checkVisibilityWriteAccess,
  createComplianceClient,
  ErrorCode,
  errorMessage,
  getQuotaServiceAuthHeader,
  githubOwnerProblem,
  githubTokenSecretName,
  githubTokenStoreCommand,
  requirePermission,
  sendBadRequest,
  sendEntityNotFound,
  sendSuccess,
  validateBody,
  PipelineCreateSchema,
  PipelineUpdateSchema,
  visibilityWriteRefusal,
} from '@pipeline-builder/api-core';
import type { PipelineCheckFinding, QuotaService } from '@pipeline-builder/api-core';
import { createAuthenticatedWithOrgRoute, withRoute } from '@pipeline-builder/api-server';
import { CoreConstants, describeDeployAttribution, describeOperationsMetadata, diffStructure, previewStructure } from '@pipeline-builder/pipeline-core';
import { Router, type Request, type Response } from 'express';
import { alignPipelineUpdateIdentity, buildPipelineUpdateData, pipelineSourceRefusal, pipelineUpdateIdentityRefusal, preparePipelineCreate, validatePipelineWrite } from '../helpers/pipeline-write.js';
import { electionRefusal } from '../helpers/remediation-settings.js';
import { pipelineService } from '../services/pipeline-service.js';

const complianceClient = createComplianceClient();

/** A save refusal from the plugin check (contract keys or the run policy), reported as the `contract` stage. */
const CONTRACT_CODES: ReadonlySet<string> = new Set([
  ErrorCode.TEMPLATE_CONTRACT_VIOLATION, ErrorCode.FAILURE_BEHAVIOR_NOT_ALLOWED, ErrorCode.SCAN_THRESHOLD_BELOW_FLOOR,
]);

/**
 * `POST /pipelines/validate` — run every create-time check and write NOTHING.
 *
 * This is what `pipeline-manager pipeline create --dry-run` calls, so a dry run
 * catches the things that actually reject a create: a compliance rule, a plugin
 * contract, a template error, an exhausted quota or a slot that is already taken.
 *
 * Reports ALL problems rather than stopping at the first, because the point is to
 * fix them in one pass. So the response is 200 with `valid: false` and a list —
 * not a 4xx per problem. A body that is not a JSON object is still a 400: there
 * is nothing to report on.
 *
 * Compliance runs through `dryRunPipeline` (no audit event, no notification) —
 * validating must not look like a create attempt in the audit trail. Unlike the
 * real create this is NOT fail-closed: a compliance outage becomes a warning, so
 * the other checks still report. The create itself remains fail-closed.
 *
 * UPDATE mode, `?id=<pipelineId>`: the body is an UPDATE (what `PUT
 * /pipelines/:id` takes) and the report is that update's own checks — the
 * write checks with the pipeline's id (templates, plugin references and
 * contracts, operations, toolchain pin, source), what PUT would refuse the
 * CALLER (`access`: a public pipeline without `pipelines:publish`, an Apply
 * election the org does not allow) and its identity (a project change, a
 * CodePipeline / stack name frozen once registered). No slot, quota
 * or compliance leg: an update takes no slot, spends no `pipelines` unit, and
 * its compliance re-check is the caller's own dry run (the Ask assistant runs
 * one against the merged document).
 */
export function createValidatePipelineRoutes(quotaService: QuotaService): Router {
  const router: Router = Router();

  router.post('/validate',
    ...createAuthenticatedWithOrgRoute(),
    // Same permission as create: this reports whether YOUR create would land,
    // and it evaluates the org's compliance rules against a submitted config.
    requirePermission('pipelines:write'),
    withRoute(async ({ req, res, ctx, orgId, userId }) => {
      const problems: PipelineCheckFinding[] = [];
      const warnings: PipelineCheckFinding[] = [];

      // A body that is not a JSON OBJECT is a client bug, not a config problem —
      // there is nothing to report on, so it is a 400 rather than a 200 report.
      if (typeof req.body !== 'object' || req.body === null || Array.isArray(req.body)) {
        return sendBadRequest(res, 'Request body must be a pipeline configuration object', ErrorCode.VALIDATION_ERROR);
      }
      const updateId = typeof req.query.id === 'string' && req.query.id ? req.query.id : undefined;
      if (updateId) return validateUpdate(req, res, orgId, userId, updateId);

      const validation = validateBody(req, PipelineCreateSchema);
      if (!validation.ok) {
        // Schema failure ends the report: every later check reads fields this
        // one just rejected. Still 200 — the caller asked "is this valid?" and
        // this is the answer.
        return sendSuccess(res, 200, {
          valid: false,
          problems: [{ stage: 'schema', message: validation.error }],
          warnings: [],
        }, 'Pipeline configuration is not valid');
      }
      const body = validation.value;

      // The create's identity checks (organization, project / name limits, slot
      // collision, a registered upsert's freeze), reported rather than refused.
      const prepared = await preparePipelineCreate(req, body, orgId, { upsert: req.query.upsert === 'true' });
      if ('rejection' in prepared) {
        return sendSuccess(res, 200, {
          valid: false,
          problems: [{ stage: 'name', message: prepared.rejection.message, details: { code: prepared.rejection.code, ...prepared.rejection.details } }],
          warnings: [],
        }, 'Pipeline configuration is not valid');
      }
      const { project, organization, pipelineName, visibility, props } = prepared;

      // The source — reported NEXT to the other problems (the create refuses it
      // after them), so a draft missing its connection still shows its contract
      // and compliance findings in the same pass.
      const sourceRefusal = pipelineSourceRefusal(body.props);
      if (sourceRefusal) {
        problems.push({ stage: 'source', message: sourceRefusal.message, details: { code: sourceRefusal.code, ...sourceRefusal.details } });
      } else {
        const github = githubSourceWithoutToken(body.props);
        if (github) {
          const prefix = CoreConstants.SECRETS_PATH_PREFIX;
          const orgDefault = githubTokenSecretName(orgId, undefined, prefix);
          const perOwner = github.owner
            ? ` A token for ${github.owner} only (e.g. a fine-grained one) goes in "${githubTokenSecretName(orgId, github.owner, prefix)}" `
              + `(\`${githubTokenStoreCommand(github.owner)}\`), which the deploy prefers when it exists.`
            : '';
          warnings.push({
            stage: 'source',
            message: 'This GitHub source has no token, so the deployed pipeline reads the org\'s GitHub token from the Secrets Manager secret '
              + `"${orgDefault}" in the deploy account, and the deploy checks it is there first. `
              + `Store it with \`${githubTokenStoreCommand()}\`, or use a codestar (AWS CodeConnections) source instead.${perOwner}`,
          });
        }
      }

      // Templates + plugin contracts — the same helper the create path runs.
      // Operations metadata: every error and warning, reported next to the rest.
      const operations = describeOperationsMetadata(body.props as Parameters<typeof describeOperationsMetadata>[0]);
      for (const e of operations.errors) {
        problems.push({ stage: 'operations', message: e.message, details: { code: ErrorCode.PIPELINE_OPERATIONS_INVALID, key: e.key } });
      }
      for (const w of operations.warnings) warnings.push({ stage: 'operations', message: w.message, details: { key: w.key } });

      const check = await validatePipelineWrite(body, orgId, req.user?.parentOrganizationId, undefined, undefined, { checkSource: false, checkOperations: false });
      const { rejection } = check;
      if (rejection) {
        problems.push({
          stage: CONTRACT_CODES.has(rejection.code) ? 'contract' : 'template',
          message: rejection.message,
          ...(rejection.details ? { details: rejection.details } : {}),
        });
      } else {
        // A reference that resolves to nothing: the save allows it (a draft may
        // name a plugin it is about to create), but the synth would fail on it at
        // deploy (PLUGIN_RESOLUTION_FAILED) — so the Check reports it as a problem.
        for (const u of check.unresolvedPlugins) {
          problems.push({
            stage: 'plugin',
            message: `${u.step} (${u.plugin}${u.version ? `@${u.version}` : ''}): no plugin by that name${u.version ? ' and version' : ''} is available to this organization `
              + '(not in the org or its parent, and no installed listing), so the deploy would fail resolving it. Create or install it, or change the step.',
            details: { code: 'PLUGIN_RESOLUTION_FAILED', ...u },
          });
        }
        // The plugin warnings the create would carry, as `plugin`-stage warnings.
        for (const w of check.pluginWarnings) {
          warnings.push({ stage: 'plugin', message: `${w.stepKey} (${w.plugin}): ${w.message}`, details: { ...w } });
        }
      }

      // Compliance, as a pre-flight (no audit, no notification).
      try {
        const verdict = await complianceClient.dryRunPipeline(orgId, {
          project, organization, pipelineName, props, visibility,
        }, getQuotaServiceAuthHeader(orgId));
        for (const v of verdict.violations) {
          problems.push({ stage: 'compliance', message: v.message });
        }
      } catch (err) {
        // Not fail-closed: a validate is a preview, and refusing to report the
        // other checks because compliance is down makes --dry-run useless during
        // an outage. The create it previews is still fail-closed. The cause can
        // name the compliance service's internal address: logged, never answered.
        ctx.log('WARN', 'Compliance dry-run failed during validate', { error: errorMessage(err) });
        warnings.push({
          stage: 'compliance',
          message: 'Compliance rules could not be evaluated (the compliance service is unavailable). The create itself will be refused while it is.',
        });
      }

      // Quota — read-only `check`, never a reserve: a dry run must not consume a
      // slot. `failOpen` marks the sentinel returned when the service is
      // unreachable, which is a warning rather than a pass.
      let quota: Record<string, unknown> | undefined;
      const q = await quotaService.check(orgId, 'pipelines', getQuotaServiceAuthHeader(orgId), ctx.requestId);
      if (q.failOpen) {
        warnings.push({ stage: 'quota', message: 'Pipeline quota could not be read; the create may still be refused for quota.' });
      } else {
        quota = { used: q.used, limit: q.limit, remaining: q.remaining, unlimited: q.unlimited, resetAt: q.resetAt };
        if (!q.allowed) {
          problems.push({ stage: 'quota', message: `Pipeline quota exhausted (${q.used}/${q.limit}); resets ${q.resetAt}.` });
        }
      }

      // Is the slot free? A create into a taken slot is a 409 unless
      // `?upsert=true`, which is the single most useful thing a dry run can
      // report — it is invisible in the request body the old --dry-run printed.
      const existing = await pipelineService.findOneBySlot(project, organization, orgId);
      const slot = existing
        ? { taken: true, pipelineId: existing.id, pipelineName: existing.pipelineName, deleted: existing.deletedAt !== null }
        : { taken: false };

      // What this config will actually build — stages, plugin versions, deploys and
      // how the IAM role is obtained. A reviewer reads this instead of raw props.
      const preview = previewStructure(body.props);
      // When the slot is taken, the interesting question is not "what would this
      // build" but "what would it CHANGE", so diff against the stored config.
      let diff: ReturnType<typeof diffStructure> | undefined;
      if (existing) {
        const current = await pipelineService.findById(existing.id, orgId, req.user?.parentOrganizationId);
        if (current?.props) {
          diff = diffStructure(previewStructure(current.props as Parameters<typeof previewStructure>[0]), preview);
        }
      }
      // Said to a person (the console's Check shows it; the CLI prints its own
      // `--upsert` hint off `slot`), so no query-string instructions here.
      if (existing) {
        warnings.push({
          stage: 'name',
          message: existing.deletedAt !== null
            ? `A deleted pipeline holds the project "${project}". Restore or purge it, or use a different project name.`
            : req.query.upsert === 'true'
              ? `A pipeline for the project "${project}" already exists (${existing.pipelineName}): this create overwrites it.`
              : `A pipeline for the project "${project}" already exists (${existing.pipelineName}). Creating this one is refused: open that pipeline to change it, or use a different project name.`,
          details: { code: ErrorCode.PIPELINE_ALREADY_EXISTS, pipelineId: existing.id, deleted: existing.deletedAt !== null },
        });
      }

      // What DORA deploy signal this config produces, derived without synthesizing.
      const attribution = describeDeployAttribution(body.props);
      for (const w of attribution.warnings) {
        warnings.push({ stage: 'schema', message: w.message });
      }

      const valid = problems.length === 0;
      ctx.log('COMPLETED', 'Pipeline configuration validated', {
        project, organization, valid, problems: problems.length, warnings: warnings.length,
      });

      return sendSuccess(res, 200, {
        valid,
        problems,
        warnings,
        normalized: { project, organization, pipelineName, visibility },
        slot,
        preview,
        ...(diff ? { diff } : {}),
        deploys: attribution.deploys,
        ...(attribution.deploysTag !== undefined ? { deploysTag: attribution.deploysTag } : {}),
        ...(quota ? { quota } : {}),
      }, valid ? 'Pipeline configuration is valid' : 'Pipeline configuration is not valid');
    }),
  );

  return router;
}

/** The update mode of `POST /pipelines/validate` (see {@link createValidatePipelineRoutes}). */
async function validateUpdate(req: Request, res: Response, orgId: string, userId: string, id: string): Promise<void> {
  const validation = validateBody(req, PipelineUpdateSchema);
  if (!validation.ok) {
    return sendSuccess(res, 200, { valid: false, problems: [{ stage: 'schema', message: validation.error }], warnings: [] }, 'Pipeline update is not valid');
  }
  const body = validation.value;
  const existing = await pipelineService.findById(id, orgId);
  if (!existing) return sendEntityNotFound(res, 'Pipeline');

  const problems: PipelineCheckFinding[] = [];
  const warnings: PipelineCheckFinding[] = [];
  // What PUT refuses the caller before it writes: the visibility ladder (a
  // private pipeline the caller did not author is already hidden by findById),
  // and an election change the org does not allow.
  const access = checkVisibilityWriteAccess(req, existing, userId, 'pipelines:publish');
  if (access !== 'ok') {
    const refusal = visibilityWriteRefusal(access, 'pipelines:publish');
    problems.push({ stage: 'access', message: refusal.message, details: { code: refusal.code, ...refusal.details } });
  }
  if (body.remediationUpgrades !== undefined && body.remediationUpgrades !== (existing.remediationUpgrades ?? 'inherit')) {
    const refusal = await electionRefusal(body.remediationUpgrades, orgId, req.user?.parentOrganizationId);
    if (refusal) problems.push({ stage: 'access', message: refusal, details: { code: ErrorCode.PIPELINE_REMEDIATION_APPLY_NOT_ALLOWED } });
  }
  const check = await validatePipelineWrite(body, orgId, req.user?.parentOrganizationId, id);
  if (check.rejection) {
    problems.push({
      stage: CONTRACT_CODES.has(check.rejection.code) ? 'contract' : 'template',
      message: check.rejection.message,
      details: { code: check.rejection.code, ...check.rejection.details },
    });
  } else {
    for (const u of check.unresolvedPlugins) {
      problems.push({
        stage: 'plugin',
        message: `${u.step} (${u.plugin}${u.version ? `@${u.version}` : ''}): no plugin by that name${u.version ? ' and version' : ''} is available to this organization, so the deploy would fail resolving it.`,
        details: { code: 'PLUGIN_RESOLUTION_FAILED', ...u },
      });
    }
    for (const w of check.pluginWarnings) {
      warnings.push({ stage: 'plugin', message: `${w.stepKey} (${w.plugin}): ${w.message}`, details: { ...w } });
    }
  }
  // The identity, as the update would see it (the aligned column write).
  const aligned = alignPipelineUpdateIdentity(buildPipelineUpdateData(req, body), existing);
  const identity = await pipelineUpdateIdentityRefusal(existing, aligned.data, orgId);
  if (identity) problems.push({ stage: 'name', message: identity.message, details: { code: identity.code, ...identity.details } });

  const valid = problems.length === 0;
  return sendSuccess(res, 200, { valid, problems, warnings }, valid ? 'Pipeline update is valid' : 'Pipeline update is not valid');
}

/**
 * A `github` source with no `token` (the synth then reads the owner's
 * `pipeline-builder/<orgId>/github-token/<owner>`, else the org default), with
 * its owner when it is a valid GitHub owner; null for any other source.
 */
function githubSourceWithoutToken(props: unknown): { owner?: string } | null {
  const source = (props as { synth?: { source?: { type?: unknown; options?: { token?: unknown; repo?: unknown } } } } | null)?.synth?.source;
  if (source?.type !== 'github' || source.options?.token) return null;
  const owner = typeof source.options?.repo === 'string' ? source.options.repo.split('/')[0] : undefined;
  return owner && !githubOwnerProblem(owner) ? { owner: owner.toLowerCase() } : {};
}
