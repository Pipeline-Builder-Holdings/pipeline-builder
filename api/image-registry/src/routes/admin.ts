// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { randomUUID } from 'crypto';
import {
  sendSuccess,
  sendBadRequest,
  sendError,
  ErrorCode,
  getParam,
  audited,
  requirePermission,
  requireAssurance,
  requireStepUp,
  gateWhen,
  requireSystemOrgPermission,
  createLogger,
  validateBody,
  errorMessage,
  withTimeout,
} from '@pipeline-builder/api-core';
import { withRoute } from '@pipeline-builder/api-server';
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { tunables } from '../config/tunables.js';
import { gcOutcome, listGcRuns, recordGcRun, type GcRunRecord } from '../services/gc-history.js';
import { protectedTagNames } from '../services/protected-tags.js';
import { DEFAULT_GC_MAX_AGE_DAYS, runRegistryGc, type GcResult } from '../services/registry-gc.js';
import { computeStorageUsage } from '../services/storage-usage.js';
import { canReadRepo } from './images/repo-access.js';

const logger = createLogger('admin-routes');

/**
 * Format a repo namespace prefix for the per-org rollup. Accepts either
 * `org-acme` or `org-acme/`; always normalizes to the trailing-slash form
 * so prefix matching is precise (e.g. `org-acme/` won't match `org-acme-2/`).
 */
function normalizePrefix(p: string): string {
  return p.endsWith('/') ? p : `${p}/`;
}

/**
 * Bound on each storage measurement a manual GC takes for its `bytesFreed`. The
 * measurement is a nicety on the run record: past this it is dropped (null),
 * never allowed to hold the GC up for long.
 */
const BYTES_MEASURE_TIMEOUT_MS = 30_000;

/** Runs the status view lists (the store keeps more, for lastRun/lastPreview). */
const STATUS_RUNS_LIMIT = 20;

/** Bound on the status route's history read. */
const HISTORY_READ_TIMEOUT_MS = 2_000;

/** The namespace's storage rollup in bytes, or null when it fails, is incomplete or is too slow. */
async function measureBytes(prefix: string, force: boolean): Promise<number | null> {
  try {
    const usage = await withTimeout(force ? computeStorageUsage(prefix, { force: true }) : computeStorageUsage(prefix), BYTES_MEASURE_TIMEOUT_MS, `storage rollup ${prefix}`);
    return usage.incomplete ? null : usage.bytes;
  } catch (err) {
    logger.warn('GC bytesFreed measurement failed', { prefix, error: errorMessage(err) });
    return null;
  }
}

const GcSchema = z.object({
  /** Repo namespace to GC. Must end with `/` or will be auto-appended. */
  prefix: z.string().min(1),
  /** Manifests older than this many days are pruned. */
  maxAgeDays: z.number().int().min(1).max(3650).optional(),
  /** When true, walk + log candidates without issuing DELETEs. */
  dryRun: z.boolean().optional(),
});

/**
 * Admin endpoints — storage rollup + manual GC, gated per-route at the two
 * different blast radii the registry permissions now distinguish:
 *
 *  - GET /api/admin/storage/:prefix — a READ (`registry:read`, system-org-only,
 *    so it takes the composed system-org + aal2 chain), narrowed further to the
 *    namespaces the caller may actually read;
 *  - POST /api/admin/gc — a PURGE (`registry:purge`, superadmin-only) with
 *    step-up, since it deletes manifests across a whole namespace at once.
 *
 * `requireAuth` runs at mount time (see src/app-routes.ts) so `req.user` is always
 * populated here.
 */
export function createAdminRoutes(): Router {
  const router = Router();
  /** The GC gate: superadmin-only `registry:purge` on an MFA-grade session. */
  const purge: RequestHandler[] = [
    requirePermission('registry:purge') as RequestHandler,
    requireAssurance({ minAssurance: 2 }) as RequestHandler,
  ];

  // GET /api/admin/storage/:prefix — per-namespace storage rollup.
  // Cached for 60s (see storage-usage.ts).
  router.get('/storage/:prefix', ...(requireSystemOrgPermission('registry:read') as RequestHandler[]), withRoute(async ({ req, res, ctx }) => {
    const raw = getParam(req.params, 'prefix');
    if (!raw) return sendBadRequest(res, 'prefix is required', ErrorCode.MISSING_REQUIRED_FIELD);
    const prefix = normalizePrefix(raw);
    // The same per-repo ownership filter the listing applies, for the same
    // reason: `registry:read` is held by Roles now, not just the flag, and a
    // byte total for `org-acme/` is a cross-tenant fact. `canReadRepo` keys off
    // the namespace, so a sentinel repo name under the prefix answers for the
    // whole namespace.
    if (!canReadRepo(req.user, `${prefix}_`)) {
      return sendError(res, 403, `Forbidden: namespace "${prefix}" is outside your organization.`, ErrorCode.ORG_MISMATCH, { reason: 'repo-not-owned', prefix, access: 'read' });
    }
    const force = req.query.force === 'true';

    const usage = await computeStorageUsage(prefix, { force });
    ctx.log('COMPLETED', 'Computed storage rollup', { prefix, bytes: usage.bytes });
    return sendSuccess(res, 200, usage);
  }));

  // GET /api/admin/gc/status — the GC configuration and its recent runs (manual
  // and scheduled). A READ, but gated exactly like POST /gc: the history names
  // every tenant namespace that was pruned and who pruned it. Not audited.
  router.get('/gc/status', ...purge, withRoute(async ({ res, ctx }) => {
    let stored: GcRunRecord[];
    try {
      stored = await withTimeout(listGcRuns(), HISTORY_READ_TIMEOUT_MS, 'GC run history read');
    } catch (err) {
      logger.warn('GC run history unreadable', { error: errorMessage(err) });
      return sendError(res, 503, 'GC run history is unavailable', ErrorCode.SERVICE_UNAVAILABLE);
    }
    res.setHeader('Cache-Control', 'no-store');
    ctx.log('COMPLETED', 'Read GC status', { runs: stored.length });
    return sendSuccess(res, 200, {
      scheduler: {
        enabled: tunables.gc.enabled,
        intervalHours: tunables.gc.intervalHours,
        maxAgeDays: tunables.gc.maxAgeDays,
      },
      protectedTags: [...protectedTagNames()].sort(),
      lastRun: stored.find((r) => !r.dryRun) ?? null,
      // A dry run's candidates are the images past retention when it ran.
      lastPreview: stored.find((r) => r.dryRun) ?? null,
      runs: stored.slice(0, STATUS_RUNS_LIMIT),
    });
  }));

  /** Step-up for a real GC run (recorded on the route table as conditional); a body
   *  with `dryRun: true` passes straight through. */
  const stepUpUnlessDryRun = gateWhen(
    'it runs a real sweep, not a dry run',
    (req) => (req.body as { dryRun?: unknown } | undefined)?.dryRun !== true,
    requireStepUp,
  ) as RequestHandler;

  // POST /api/admin/gc — prune old manifests under a repo namespace.
  // Body: { prefix: 'org-acme/', maxAgeDays: 30, dryRun: false }
  //
  // A REAL run deletes manifests with no undo, so it also takes a step-up (the
  // re-verify compliance's purge demands): an aal2 session of any age is not proof
  // a person is there now. A dry run changes nothing and stays a single click.
  router.post('/gc', ...purge, stepUpUnlessDryRun, audited('registry.gc'), withRoute(async ({ req, res, ctx }) => {
    const validation = validateBody(req, GcSchema);
    if (!validation.ok) return sendBadRequest(res, validation.error, ErrorCode.VALIDATION_ERROR);
    const { prefix, maxAgeDays, dryRun } = validation.value;

    const ns = normalizePrefix(prefix);
    const effectiveMaxAgeDays = maxAgeDays ?? DEFAULT_GC_MAX_AGE_DAYS;
    const isDryRun = dryRun === true;
    const startedAt = new Date().toISOString();
    // GC removes REFERENCES, so the storage rollup drops as soon as it returns
    // (disk blobs go later, at the registry's own blob-gc). A cached "before"
    // reading is fine; the "after" one is forced. Dry runs change nothing.
    const bytesBefore = isDryRun ? null : await measureBytes(ns, false);

    let result: GcResult;
    const record = (over: Partial<GcRunRecord>): Promise<void> => recordGcRun({
      id: randomUUID(),
      trigger: 'manual',
      prefix: ns,
      dryRun: isDryRun,
      maxAgeDays: effectiveMaxAgeDays,
      startedAt,
      finishedAt: new Date().toISOString(),
      by: { id: req.user?.sub ?? 'unknown', ...(req.user?.email && { email: req.user.email }) },
      reposScanned: 0,
      candidates: 0,
      manifestsDeleted: 0,
      companionsDeleted: 0,
      bytesFreed: null,
      outcome: 'failed',
      ...over,
    });
    try {
      result = await runRegistryGc({
        prefix: ns,
        maxAgeDays: effectiveMaxAgeDays,
        ...(dryRun !== undefined && { dryRun }),
        // Attribute the manual GC to the calling sysadmin; the scheduler path
        // leaves these unset so runRegistryGc falls back to actorId 'system'.
        ...(req.user?.sub && { actorId: req.user.sub }),
        ...(req.user?.email && { actorEmail: req.user.email }),
        ...(req.user?.organizationId && { actorOrgId: req.user.organizationId }),
      });
    } catch (err) {
      await record({ outcome: 'failed', error: errorMessage(err) });
      throw err;
    }

    let bytesFreed: number | null = null;
    if (!isDryRun && bytesBefore !== null) {
      if (result.deleted === 0 && result.companionsDeleted === 0) {
        bytesFreed = 0;
      } else {
        const bytesAfter = await measureBytes(ns, true);
        // A push landing during the run can grow the rollup: that is not a negative free.
        bytesFreed = bytesAfter === null ? null : Math.max(0, bytesBefore - bytesAfter);
      }
    }
    await record({
      reposScanned: result.reposScanned,
      candidates: result.candidates,
      manifestsDeleted: result.deleted,
      companionsDeleted: result.companionsDeleted,
      bytesFreed,
      outcome: gcOutcome(result),
    });

    logger.info('Registry GC run', {
      prefix: ns,
      maxAgeDays: effectiveMaxAgeDays,
      dryRun,
      reposScanned: result.reposScanned,
      candidates: result.candidates,
      deleted: result.deleted,
    });
    ctx.log('COMPLETED', 'Registry GC run', {
      prefix, deleted: result.deleted, candidates: result.candidates,
    });
    return sendSuccess(res, 200, result);
  }));

  return router;
}
