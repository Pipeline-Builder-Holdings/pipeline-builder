// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import {
  AppError,
  sendSuccess,
  sendBadRequest,
  ErrorCode,
  createLogger,
  isSystemAdmin,
  requirePermissionOrService,
  requireServicePrincipal,
  validateBody,
} from '@pipeline-builder/api-core';
import { incCounter, observe, withRoute } from '@pipeline-builder/api-server';
import { type RuleTarget } from '@pipeline-builder/pipeline-data';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { attributesSchema } from '../helpers/attributes-schema.js';
import { logComplianceCheck } from '../helpers/compliance-check-log.js';
import { notifyComplianceBlock, notifyComplianceWarnings } from '../helpers/compliance-notifier.js';
import { evaluateEntity } from '../helpers/evaluate-entity.js';
import { resolveParentOrgId } from '../helpers/org-hierarchy-client.js';
import { complianceExemptionService } from '../services/compliance-exemption-service.js';
import { complianceRuleService } from '../services/compliance-rule-service.js';

const logger = createLogger('compliance-validate');

/**
 * Attributes the caller cannot know yet — rules reading them are skipped (not
 * passed) and the caller evaluates them in a later check. SERVICE principals
 * only: the route 400s a user token that sends it. The plugin service
 * defers the image facts (`signed`, `scanned`, `vuln*`, `runAsRoot`,
 * `packages`) at upload and re-validates with the real values after the build
 * worker has pushed, signed and scanned the image.
 */
const deferredFieldsSchema = z.array(z.string().min(1).max(64)).max(32);

const ValidateSchema = z.object({
  attributes: attributesSchema,
  entityId: z.string().uuid().optional(),
  entityName: z.string().max(255).optional(),
  action: z.string().max(50).optional(),
  deferredFields: deferredFieldsSchema.optional(),
});

const DryRunSchema = z.object({
  attributes: attributesSchema,
});

/**
 * Core validation logic shared by both plugin and pipeline endpoints, metered.
 *
 * `compliance_validate_total{target,result}` counts ENFORCEMENT checks only
 * (dry-runs are previews, and counting them would let a busy rule editor move
 * the block rate): `result` is `passed` | `warned` | `blocked` | `skipped`
 * (sysadmin) | `error`. The duration histogram covers live and dry-run alike —
 * both are a caller waiting on rule evaluation.
 */
async function validateEntity(
  orgId: string,
  userId: string,
  target: RuleTarget,
  action: string,
  entityId: string | undefined,
  entityName: string | undefined,
  attributes: Record<string, unknown>,
  isDryRun: boolean,
  isSuperAdmin: boolean,
  parentOrgId?: string,
  deferredFields: readonly string[] = [],
): ReturnType<typeof runValidation> {
  const startedAt = Date.now();
  let result: string = 'error';
  try {
    const out = await runValidation(orgId, userId, target, action, entityId, entityName, attributes, isDryRun, isSuperAdmin, parentOrgId, deferredFields);
    result = isSuperAdmin ? 'skipped' : out.blocked ? 'blocked' : out.warnings.length > 0 ? 'warned' : 'passed';
    return out;
  } finally {
    if (!isDryRun) incCounter('compliance_validate_total', { target, result });
    observe('compliance_validate_duration_seconds', { target }, (Date.now() - startedAt) / 1000);
  }
}

async function runValidation(
  orgId: string,
  userId: string,
  target: RuleTarget,
  action: string,
  entityId: string | undefined,
  entityName: string | undefined,
  attributes: Record<string, unknown>,
  isDryRun: boolean,
  isSuperAdmin: boolean,
  parentOrgId?: string,
  deferredFields: readonly string[] = [],
) {
  // Sysadmins are exempt from compliance rules — they manage the rules
  // and the operator-curated content the rules apply against; running
  // their own checks against their own content would be circular.
  if (isSuperAdmin) {
    logger.debug('Skipping compliance for sysadmin', { orgId, target, action });
    return {
      passed: true,
      violations: [],
      warnings: [],
      blocked: false,
      rulesEvaluated: 0,
      rulesSkipped: 0,
      exemptionsApplied: [],
    };
  }

  // Note: the 'system' org is inert for enforcement — findActiveByOrgAndTarget
  // returns no rules for it (it's the home of the template/published library
  // and the bootstrap catalog, not a tenant), so evaluation below is a no-op.
  const rules = await complianceRuleService.findActiveByOrgAndTarget(orgId, target, parentOrgId);
  const exemptions = entityId
    ? await complianceExemptionService.getActiveExemptionsForEntity(orgId, entityId)
    : [];
  // A pipeline's step facts (`stepFacts.*` — scanner present, approval before
  // production, KEV versions) are resolved here, never taken from the caller,
  // and only when a rule reads them. A plugin payload is live: the plugin
  // service sends its image facts itself.
  const evaluated = await evaluateEntity({ target, rules, attributes, orgId, parentOrgId, exemptions, deferredFields });
  const { result } = evaluated;

  // A fact compliance derives itself (a pipeline's `stepFacts`) that it could
  // not resolve leaves the rules reading it SKIPPED. Only the caller's own
  // `deferredFields` are re-checked later; nobody re-evaluates these, so passing
  // here would let every entity saved during the outage through those rules.
  // That is compliance being unavailable — a 503, which the caller treats as
  // such (fail closed unless its operator opted into a bypass).
  const unresolved = evaluated.deferredFields.filter((f) => !deferredFields.includes(f));
  if (unresolved.length > 0) {
    throw new AppError(503, ErrorCode.SERVICE_UNAVAILABLE, `Compliance could not resolve ${unresolved.join(', ')}; retry`);
  }

  // Write audit log (skip for dry-runs). Log failures but don't block.
  if (!isDryRun) {
    // Stays async (the caller is waiting on the verdict, not the log), but a
    // lost check-log row is a hole in the compliance audit trail, so it is
    // COUNTED, not just logged — `compliance_audit_write_failures_total` is
    // what an alert keys on.
    logComplianceCheck(orgId, userId, target, action, entityId, entityName, result)
      .catch((err) => {
        incCounter('compliance_audit_write_failures_total', { kind: 'check_log' });
        logger.error('Compliance check-log write failed — audit row lost', { orgId, target, error: String(err) });
      });
  }

  // Notify on block (skip for dry-runs). Log failures but don't block.
  if (result.blocked && !isDryRun) {
    notifyComplianceBlock(orgId, target, entityName ?? 'unknown', result.violations)
      .catch((err) => logger.warn('Compliance notification failed', { error: String(err) }));
  } else if (!isDryRun && result.warnings.length > 0) {
    // Non-blocking warnings: opt-in per org (notifyOnWarning). Only when not
    // blocked — a block notification already carries the actionable signal.
    notifyComplianceWarnings(orgId, target, entityName ?? 'unknown', result.warnings)
      .catch((err) => logger.warn('Compliance warning notification failed', { error: String(err) }));
  }

  return result;
}

/**
 * Resolve the caller org's direct parent for parent-`propagateToChildren`
 * enforcement. Prefers the JWT claim (`parentOrganizationId`) when present — the
 * fast, no-network path for interactive member tokens. A SERVICE-token caller
 * (e.g. api/pipeline / api/plugin forwarding an upload check) carries NO such
 * claim, yet the team it acts for may still inherit a parent's blocking rules;
 * so when the claim is absent we resolve the parent over the org hierarchy from
 * the request `orgId`. `resolveParentOrgId` returns undefined for a genuine root
 * org and THROWS on a lookup failure (fail-closed) — the throw propagates so the
 * validate call errors rather than stamping a false-pass that skipped inherited
 * rules.
 */
async function resolveParentForValidate(req: Request, orgId: string): Promise<string | undefined> {
  const jwtParent = req.user?.parentOrganizationId;
  if (jwtParent) return jwtParent;
  // Sysadmins are exempt from enforcement (validateEntity returns early), so
  // there is nothing to inherit — skip the network lookup and its throw path.
  if (isSystemAdmin(req)) return undefined;
  return resolveParentOrgId(orgId);
}

/**
 * The DRY-RUN leg reads the org's rule set and persists nothing, so a USER
 * token needs `compliance:read` (the member bundle has it; the UI's dry-run
 * buttons and the Ask agent run on the caller's token), and a SERVICE principal
 * passes without it.
 */
const requireDryRunAccess = requirePermissionOrService('compliance:read');

export function createValidateRoutes(): Router {
  const router = Router();

  // Shared handler for both plugin and pipeline validation (live + dry-run)
  function registerValidateRoute(target: RuleTarget, defaultAction: string) {
    // POST /validate/{target} — blocking check with audit + notifications.
    // SERVICE-ONLY: it writes a compliance_check_log row and notifies the org's
    // channels with the caller's entityId / entityName, and `deferredFields`
    // switches off every rule reading them. Its only callers are api/plugin and
    // api/pipeline (minted service tokens, while creating or updating the
    // entity); a user token could otherwise forge check-log entries, spam the
    // org's channels and skip any rule it liked.
    router.post(`/${target}`, requireServicePrincipal, withRoute(async ({ req, res, ctx, orgId, userId }) => {
      const validation = validateBody(req, ValidateSchema);
      if (!validation.ok) return sendBadRequest(res, validation.error, ErrorCode.VALIDATION_ERROR);
      const { attributes, entityId, entityName, action, deferredFields } = validation.value;

      const parentOrgId = await resolveParentForValidate(req, orgId);
      const result = await validateEntity(
        orgId, userId, target, action || defaultAction, entityId, entityName,
        attributes, false, isSystemAdmin(req), parentOrgId, deferredFields,
      );
      ctx.log('COMPLETED', `${target} compliance check`, {
        blocked: result.blocked,
        violations: result.violations.length,
        warnings: result.warnings.length,
        ...(deferredFields?.length ? { deferredFields } : {}),
      });
      return sendSuccess(res, 200, result);
    }));

    // POST /validate/{target}/dry-run — no audit, no notifications
    router.post(`/${target}/dry-run`, requireDryRunAccess, withRoute(async ({ req, res, ctx, orgId, userId }) => {
      const validation = validateBody(req, DryRunSchema);
      if (!validation.ok) return sendBadRequest(res, validation.error, ErrorCode.VALIDATION_ERROR);

      const parentOrgId = await resolveParentForValidate(req, orgId);
      const result = await validateEntity(
        orgId, userId, target, 'dry-run', undefined, undefined, validation.value.attributes, true, isSystemAdmin(req), parentOrgId,
      );
      ctx.log('COMPLETED', `${target} compliance dry-run`, { blocked: result.blocked, violations: result.violations.length });
      return sendSuccess(res, 200, result);
    }));
  }

  registerValidateRoute('plugin', 'upload');
  registerValidateRoute('pipeline', 'create');

  return router;
}
