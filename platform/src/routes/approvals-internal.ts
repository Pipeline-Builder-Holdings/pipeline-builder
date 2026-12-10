// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Internal approval facts (pipeline only): `GET /internal/approvals/:orgId/context`,
 * the seat and team counts behind the sole-member approval rule for scan-step
 * exemptions. See controllers/approvals-internal.ts.
 */

import { PLATFORM_INTERNAL, contractRoute } from '@pipeline-builder/api-core';
import { Router } from 'express';
import { getOrgApprovalContextInternal } from '../controllers/approvals-internal.js';
import { internalServiceOnly } from '../middleware/index.js';

export const APPROVALS_INTERNAL_MOUNT = '/internal/approvals';

const { orgApprovalContext: CONTRACT } = PLATFORM_INTERNAL;

const router: Router = Router();

router.get(
  contractRoute(CONTRACT, APPROVALS_INTERNAL_MOUNT),
  ...internalServiceOnly(CONTRACT.callers),
  getOrgApprovalContextInternal,
);

export default router;
