// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { sendSuccess, sendBadRequest, sendError, ErrorCode, audited, isSystemAdmin, isSystemOrgId, requirePermission, validateBody, actorId, recordAudit } from '@pipeline-builder/api-core';
import { withRoute } from '@pipeline-builder/api-server';
import { Router } from 'express';
import { z } from 'zod';
import { compliancePolicyService } from '../services/policy-service.js';

const CompliancePolicyCreateSchema = z.object({
  name: z.string().min(1).max(255),
  description: z.string().max(2000).optional(),
  version: z.string().max(50).default('1.0.0'),
  isTemplate: z.boolean().default(false),
  isActive: z.boolean().default(true),
  rules: z.array(z.string().min(1).max(255)).max(500).optional(),
});

export function createCreatePolicyRoutes(): Router {
  const router = Router();

  router.post('/', requirePermission('compliance:write'), audited('compliance.policy.create'), withRoute(async ({ req, res, ctx, orgId, userId }) => {
    const validation = validateBody(req, CompliancePolicyCreateSchema);
    if (!validation.ok) {
      return sendBadRequest(res, validation.error, ErrorCode.VALIDATION_ERROR);
    }

    const { rules: ruleNames, ...body } = validation.value;

    // Template policies are operator-curated content that ships to every org:
    // only a sysadmin may create one, and only IN the system org, where every
    // org's policy visibility looks for templates.
    if (body.isTemplate && (!isSystemAdmin(req) || !isSystemOrgId(orgId))) {
      return sendError(res, 403, 'Only sysadmins can create template policies, in the system org', ErrorCode.INSUFFICIENT_PERMISSIONS);
    }

    // Policy insert + rule linking are atomic (one transaction) — see createWithRules.
    const policy = await compliancePolicyService.createWithRules({
      ...body,
      orgId,
      createdBy: userId,
      updatedBy: userId,
    }, ruleNames, userId);

    ctx.log('COMPLETED', 'Created compliance policy', { id: policy.id, name: policy.name });

    // Best-effort attributed audit — the policy create succeeded. Safe scalar
    // metadata only (name/version/template flag), never linked rule bodies.
    recordAudit({
      action: 'compliance.policy.create',
      actorId: actorId({ userId }),
      orgId,
      targetType: 'policy',
      targetId: policy.id,
      details: { name: policy.name, version: policy.version, isTemplate: policy.isTemplate },
    });

    return sendSuccess(res, 201, { policy });
  }));

  return router;
}
