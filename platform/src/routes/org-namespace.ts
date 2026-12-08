// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Sysadmin route for the per-org k8s namespace render endpoint.
 *
 * Mounted at `/admin/orgs/:orgId/k8s-namespace.yaml`. The render-only
 * design means the platform never holds cluster-write credentials —
 * operators pipe the response to `kubectl apply -f -`.
 */

import { requireSystemOrgPermission, requireStepUp } from '@pipeline-builder/api-core';
import { Router } from 'express';
import { renderOrgNamespace } from '../controllers/org-namespace.js';
import { requireAuth } from '../middleware/index.js';

const router: Router = Router({ mergeParams: true });

// YAML pins service-account tokens / namespace labels — sensitive enough
// to warrant step-up. Operators run this rarely (one-time per-org
// provisioning), so the prompt cost is acceptable.
// `requireSystemOrgPermission('platform:read')` is the gate: a system-org-only
// permission (superadmins hold it implicitly) plus the aal2 session it demands.
// The controller re-checks the same permission (`requirePlatformPermission`).
router.get('/', requireAuth, ...requireSystemOrgPermission('platform:read'), requireStepUp, renderOrgNamespace);

export default router;
