// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Sysadmin (fleet) routes for per-org IdP configuration, mounted under
 * `/admin/org-idp`. The configs they write are what the per-org SSO sign-in
 * routes (`routes/sso.ts`) consume; an org's own admins manage the same record
 * through `/organization/:id/idp`.
 */

import { audited, requireAssurance, requirePermission, requireStepUp, STRONG_STEP_UP_METHODS } from '@pipeline-builder/api-core';
import { Router } from 'express';
import {
  deleteOrgIdpConfig,
  getOrgIdpConfig,
  listOrgIdpConfigs,
  patchOrgIdpConfig,
  putOrgIdpConfig,
} from '../controllers/org-idp.js';
import { requireAuth, requireSystemAdmin } from '../middleware/index.js';

const router: Router = Router();

// Superadmin-only fleet surface: `requireSystemAdmin` refuses everyone else at the
// route (and the controllers repeat the check), so the route table says what the
// handlers enforce. `requirePermission('org_idp:write')` names the IdP capability
// the frontend gates the screens on; superadmins pass it via `hasPermission`.
router.get('/', requireAuth, requireSystemAdmin, requirePermission('org_idp:write'), listOrgIdpConfigs);
router.get('/:orgId', requireAuth, requireSystemAdmin, requirePermission('org_idp:write'), getOrgIdpConfig);
// Mutations persist the org's IdP `clientSecret` — gate on step-up so a stolen
// session can't write SSO credentials (mirrors org-kms-config), and on assurance
// so the session is MFA-grade. Repointing an org's IdP is a way to become
// any of its users, so the step-up must be earned by a SECOND FACTOR.
router.put('/:orgId', requireAuth, requireSystemAdmin, requirePermission('org_idp:write'), requireAssurance({ minAssurance: 2 }), requireStepUp({ methods: STRONG_STEP_UP_METHODS }), audited('admin.org-idp.upsert'), putOrgIdpConfig);
router.patch('/:orgId', requireAuth, requireSystemAdmin, requirePermission('org_idp:write'), requireAssurance({ minAssurance: 2 }), requireStepUp({ methods: STRONG_STEP_UP_METHODS }), audited('admin.org-idp.upsert'), patchOrgIdpConfig);
router.delete('/:orgId', requireAuth, requireSystemAdmin, requirePermission('org_idp:write'), requireAssurance({ minAssurance: 2 }), requireStepUp({ methods: STRONG_STEP_UP_METHODS }), audited('admin.org-idp.delete'), deleteOrgIdpConfig);

export default router;
