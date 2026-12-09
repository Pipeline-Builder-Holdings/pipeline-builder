// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The advanced security reports: vulnerability exposure / time to fix, and the
 * compliance trend.
 *
 * Mounted at `/reports/security` behind `reports:read` (at the mount); each route
 * adds `advanced_reporting`, the same pairing as `/reports/execution/dora`. Both
 * are org-scoped and rollup-aware (`?includeDescendants=true` for `reports:rollup`
 * holders), bounded by the org's event retention, and bucketed by `?interval=`,
 * `?tz=` and `?weekStart=` exactly as the stakeholder sections bucket them. Each
 * calls the SAME pipeline-data function its stakeholder section calls, so the
 * dashboard and the report agree.
 */

import { sendSuccess, requireFeature } from '@pipeline-builder/api-core';
import { withRoute } from '@pipeline-builder/api-server';
import { getComplianceTrend, getVulnerabilityExposure } from '@pipeline-builder/pipeline-data';
import { Router } from 'express';
import { resolveBucketedQuery } from '../helpers/report-scope.js';

export function createSecurityReportRoutes(): Router {
  const router = Router();

  router.get('/vulnerabilities', requireFeature('advanced_reporting'), withRoute(async ({ req, res, orgId }) => {
    const q = await resolveBucketedQuery(req, res, orgId, 'event');
    if (!q) return;
    sendSuccess(res, 200, { vulnerabilities: await getVulnerabilityExposure(q.scope, q.bucket) });
  }));

  router.get('/compliance-trend', requireFeature('advanced_reporting'), withRoute(async ({ req, res, orgId }) => {
    const q = await resolveBucketedQuery(req, res, orgId, 'event');
    if (!q) return;
    sendSuccess(res, 200, { compliance: await getComplianceTrend(q.scope, q.bucket) });
  }));

  return router;
}
