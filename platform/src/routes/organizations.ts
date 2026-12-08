// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { requireSystemOrgPermission } from '@pipeline-builder/api-core';
import { Router } from 'express';
import { listAllOrganizations } from '../controllers/index.js';
import { requireAuth } from '../middleware/index.js';

const router: Router = Router();

/** GET /organizations — list every organization. Cross-tenant enumeration, so
 *  `orgs:read` is the guard (not `platform:read`: this route IS the org list,
 *  which that split separated from the deploy's own configuration). An operator
 *  view a deployment can staff with a Role, while the permission being
 *  system-org-only means an org admin still cannot hold it. */
router.get('/', requireAuth, ...requireSystemOrgPermission('orgs:read'), listAllOrganizations);

export default router;
