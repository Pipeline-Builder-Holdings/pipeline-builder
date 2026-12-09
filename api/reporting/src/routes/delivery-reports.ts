// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The Delivery reports: run latency and runner reliability, and the deployment
 * calendar and change volume.
 *
 * Mounted at `/reports/delivery` behind `reports:read` (at the mount).
 *  - `GET /runners` is FREE: run requests by outcome, time to acceptance, top
 *    failure codes and per-runner reliability. Bounded by EVENT retention.
 *    Lists the org's ancestors' runners shared with teams even when idle (the
 *    chain comes from platform's `/organization/:id/parent`; a failed lookup
 *    omits them, never fails the read).
 *  - `GET /calendar` adds `advanced_reporting` (the DORA entitlement, tagged on
 *    the route like `/reports/execution/dora`): deployments per local day per
 *    environment, commits per deploy, production deploys. Bounded by DORA
 *    retention (it reads `dora_deployments`, which outlives raw events).
 *
 * Both are org-scoped and rollup-aware (`?includeDescendants=true` for
 * `reports:rollup` holders) and bucket/count days in `?tz=` (and `?weekStart=`
 * for the runner series). Neither returns a runner's function URL, key material
 * or any per-person field.
 */

import { sendSuccess, requireFeature } from '@pipeline-builder/api-core';
import { withRoute } from '@pipeline-builder/api-server';
import { getDeploymentCalendar, getRunnerReliability } from '@pipeline-builder/pipeline-data';
import { Router } from 'express';
import { resolveOrgAncestors } from '../helpers/report-helpers.js';
import { resolveBucketedQuery } from '../helpers/report-scope.js';

export function createDeliveryReportRoutes(): Router {
  const router = Router();

  router.get('/runners', withRoute(async ({ req, res, orgId }) => {
    const q = await resolveBucketedQuery(req, res, orgId, 'event');
    if (!q) return;
    // Runners a parent shares with teams are listed even when idle. The JWT's
    // parent claim is the ACTIVE org's, so it is only a shortcut when that org
    // is the one being reported on. Fail-soft: no chain → no idle shared rows.
    const knownParent = req.user?.organizationId === orgId ? req.user?.parentOrganizationId : undefined;
    const sharedByOrgIds = await resolveOrgAncestors(orgId, knownParent);
    sendSuccess(res, 200, { runners: await getRunnerReliability(q.scope, q.bucket, { sharedByOrgIds }) });
  }));

  router.get('/calendar', requireFeature('advanced_reporting'), withRoute(async ({ req, res, orgId }) => {
    const q = await resolveBucketedQuery(req, res, orgId, 'dora');
    if (!q) return;
    sendSuccess(res, 200, { calendar: await getDeploymentCalendar(q.scope, { tz: q.bucket.tz }) });
  }));

  return router;
}
