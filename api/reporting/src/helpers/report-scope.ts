// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { ErrorCode, parseReportInterval, sendBadRequest } from '@pipeline-builder/api-core';
import { securityBound } from '@pipeline-builder/pipeline-data';
import type { Request, Response } from 'express';
import { parseReportBucket, rollupIds } from './report-helpers.js';
import { cutRange, resolveOrgRetentionWindow, retentionOrgIdFor, type RetentionKind } from './retention-cap.js';

/** What a per-org report reads: its retention-bounded window and rollup org set. */
export interface ReportScope {
  range: { from: string; to: string };
  /** `[self, ...descendants]` for an authorized rollup; undefined = single-org. */
  orgIds: string[] | undefined;
  /**
   * The retention floor the range was cut against (epoch ms; `0` = unlimited), so
   * a route that also reads a comparison window can test it without re-reading
   * the settings row.
   */
  minFromMs: number;
}

/**
 * Resolve a per-org report's scope in one step: the `?from&to` window capped and
 * floored to the account root's `kind` retention (see {@link cutRange}) and the
 * `?includeDescendants` rollup set (see {@link rollupIds}). The two lookups are
 * independent, so they run concurrently.
 * A bad range comes back as `{ error }` for the route to 400.
 *
 * The platform-operator error/failure routes deliberately don't use this — they
 * keep the absolute range ceiling and no retention floor.
 */
export async function resolveReportScope(
  req: Request,
  orgId: string,
  kind: RetentionKind,
): Promise<ReportScope | { error: string }> {
  const [win, orgIds] = await Promise.all([
    resolveOrgRetentionWindow(orgId, kind, retentionOrgIdFor(req, orgId)),
    rollupIds(req, orgId),
  ]);
  const range = cutRange(req.query, win);
  if ('error' in range) return range;
  return { range, orgIds, minFromMs: win.minFromMs };
}

/**
 * The shared front half of a BUCKETED per-org read (the security, flow and
 * delivery reports): `?interval=`, `?tz=` / `?weekStart=` and the
 * {@link resolveReportScope} window + rollup, shaped as the scope and bucketing
 * pipeline-data's analytics reads take. Sends the 400 itself and resolves
 * `undefined` on bad input.
 */
export async function resolveBucketedQuery(req: Request, res: Response, orgId: string, kind: RetentionKind) {
  const interval = parseReportInterval(req.query);
  if (typeof interval === 'object') { sendBadRequest(res, interval.error, ErrorCode.VALIDATION_ERROR); return undefined; }
  const bucket = parseReportBucket(req.query);
  if ('error' in bucket) { sendBadRequest(res, bucket.error, ErrorCode.VALIDATION_ERROR); return undefined; }
  const scope = await resolveReportScope(req, orgId, kind);
  if ('error' in scope) { sendBadRequest(res, scope.error, ErrorCode.VALIDATION_ERROR); return undefined; }
  return {
    scope: { orgId, ...(scope.orgIds ? { orgIds: scope.orgIds } : {}), from: securityBound(scope.range.from, bucket.tz), to: securityBound(scope.range.to, bucket.tz) },
    bucket: { interval, tz: bucket.tz, weekStart: bucket.weekStart },
  };
}
