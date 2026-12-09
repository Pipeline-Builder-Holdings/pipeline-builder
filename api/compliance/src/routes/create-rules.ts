// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { sendSuccess, sendBadRequest, sendError, ErrorCode, audited, isSystemAdmin, isSystemOrgId, requirePermission, validateBody, actorId, recordAudit } from '@pipeline-builder/api-core';
import { withRoute } from '@pipeline-builder/api-server';
import { Router } from 'express';
import { ComplianceRuleCreateSchema } from './rule-schemas.js';
import { complianceRuleService } from '../services/compliance-rule-service.js';

export function createCreateRuleRoutes(): Router {
  const router = Router();

  router.post('/', requirePermission('compliance:write'), audited('compliance.rule.create'), withRoute(async ({ req, res, ctx, orgId, userId }) => {
    const validation = validateBody(req, ComplianceRuleCreateSchema);
    if (!validation.ok) {
      return sendBadRequest(res, validation.error, ErrorCode.VALIDATION_ERROR);
    }

    const body = validation.value;

    // Published rules are operator-curated content that ships to every org:
    // only a sysadmin may create one, and only IN the system org — the catalog,
    // rule visibility and subscription all read the library from there, so a
    // published rule in any other org is unlisted yet subscribable by id.
    if (body.scope === 'published' && (!isSystemAdmin(req) || !isSystemOrgId(orgId))) {
      return sendError(res, 403, 'Only sysadmins can create published rules, in the system org', ErrorCode.INSUFFICIENT_PERMISSIONS);
    }

    // A bad regex operator or an unknown `set:` tag raises a ValidationError,
    // which `withRoute` answers as a 400 — no try/catch here.
    const rule = await complianceRuleService.create({
      ...body,
      orgId,
      effectiveFrom: body.effectiveFrom ? new Date(body.effectiveFrom) : undefined,
      effectiveUntil: body.effectiveUntil ? new Date(body.effectiveUntil) : undefined,
      createdBy: userId,
      updatedBy: userId,
    }, userId, { parentOrgId: req.user?.parentOrganizationId });

    ctx.log('COMPLETED', 'Created compliance rule', { id: rule.id, name: rule.name });

    // Best-effort attributed audit — the rule create succeeded. Only safe
    // scalar metadata (name/target/scope); never the full rule definition,
    // which can carry sensitive match config.
    recordAudit({
      action: 'compliance.rule.create',
      actorId: actorId({ userId }),
      orgId,
      targetType: 'rule',
      targetId: rule.id,
      details: { name: rule.name, target: rule.target, scope: rule.scope },
    });

    return sendSuccess(res, 201, { rule });
  }));

  return router;
}
