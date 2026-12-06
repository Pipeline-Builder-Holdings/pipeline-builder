// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { sendSuccess, sendEntityNotFound, audited, requirePermission, actorId, recordAudit } from '@pipeline-builder/api-core';
import { withRoute } from '@pipeline-builder/api-server';
import { Router } from 'express';
import { uuidParam } from '../helpers/uuid-param.js';
import { compliancePolicyService } from '../services/policy-service.js';

export function createDeletePolicyRoutes(): Router {
  const router = Router();

  router.delete('/:id', requirePermission('compliance:write'), audited('compliance.policy.delete'), withRoute(async ({ req, res, ctx, orgId, userId }) => {
    const id = uuidParam(req, res, 'id');
    if (!id) return;

    const deleted = await compliancePolicyService.delete(id, orgId, userId);
    if (!deleted) return sendEntityNotFound(res, 'Policy');

    ctx.log('COMPLETED', 'Deleted compliance policy', { id, name: deleted.name });

    // Best-effort attributed audit — the policy delete succeeded.
    recordAudit({
      action: 'compliance.policy.delete',
      actorId: actorId({ userId }),
      orgId,
      targetType: 'policy',
      targetId: id,
      details: { name: deleted.name },
    });

    return sendSuccess(res, 200, undefined, 'Policy deleted');
  }));

  return router;
}
