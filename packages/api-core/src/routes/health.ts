// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { Router, type Request, type Response } from 'express';
import type { HealthCheckResponse } from '../types/common.js';
import { sendSuccess, sendError } from '../utils/response.js';

const startTime = Date.now();

/**
 * Longest a probe waits for `checkDependencies`, so a hung check — an
 * exhausted pool, a half-open socket — answers instead of hanging: /health
 * stays 200 (`check: 'unknown'`), /ready answers 503.
 *
 * Two budgets, each below the shortest timeout the deploys give that probe:
 *  - /health (liveness AND the 3 s startup probe): 2 s. Its answer is 200
 *    either way, so cutting the wait short costs nothing.
 *  - /ready (readiness probes: 5 s at the shortest): 4.5 s. It must outlast the
 *    built-in probes' own budgets (`HEALTH_POSTGRES_TIMEOUT_MS`, 3 s by
 *    default; redis 2 s): bounded at 2 s, a database answering in 2.5 s — which
 *    its probe calls connected — made every pod not-ready at once.
 */
const LIVENESS_CHECK_TIMEOUT_MS = 2_000;
const READINESS_CHECK_TIMEOUT_MS = 4_500;

const TIMED_OUT = Symbol('dependency-check-timed-out');

/** `checkDependencies()`, or {@link TIMED_OUT} once the budget is spent. */
async function boundedCheck(
  check: NonNullable<HealthCheckOptions['checkDependencies']>,
  timeoutMs: number,
): Promise<Record<string, 'connected' | 'disconnected' | 'unknown'> | typeof TIMED_OUT> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), timeoutMs);
    timer.unref?.();
  });
  try {
    return await Promise.race([check(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Options for health check endpoint.
 */
export interface HealthCheckOptions {
  /** Service name */
  serviceName: string;
  /** Service version (optional) */
  version?: string;
  /** Custom health check function for dependencies */
  checkDependencies?: () => Promise<Record<string, 'connected' | 'disconnected' | 'unknown'>>;
}

/**
 * Build a HealthCheckResponse + collect dependency status.
 * Shared between /health (liveness) and /ready (readiness).
 */
async function buildHealthResponse(options: HealthCheckOptions, timeoutMs: number): Promise<{
  response: HealthCheckResponse;
  hasDisconnected: boolean;
}> {
  const { serviceName, version, checkDependencies } = options;
  const response: HealthCheckResponse = {
    status: 'healthy',
    service: serviceName,
    timestamp: new Date().toISOString(),
    uptime: Math.floor((Date.now() - startTime) / 1000),
  };
  if (version) response.version = version;

  if (!checkDependencies) {
    return { response, hasDisconnected: false };
  }

  try {
    const result = await boundedCheck(checkDependencies, timeoutMs);
    if (result === TIMED_OUT) {
      // Unknown, and therefore not ready: liveness still answers 200 (the
      // process responded), readiness 503 (nothing proved the deps are up).
      response.dependencies = { check: 'unknown' };
      return { response, hasDisconnected: true };
    }
    response.dependencies = result;
    const hasDisconnected = Object.values(response.dependencies).some(
      (status) => status === 'disconnected',
    );
    return { response, hasDisconnected };
  } catch {
    response.dependencies = { check: 'disconnected' };
    return { response, hasDisconnected: true };
  }
}

/**
 * Liveness handler — returns 200 as long as the process is alive enough to
 * respond. Dependency status is reported in the body as informational, but a
 * disconnected dependency does NOT fail the probe (use /ready for that).
 *
 * Use as the Kubernetes / ECS LIVENESS probe — it should only fail when the
 * process is genuinely stuck and needs to be restarted.
 */
export function createHealthCheck(options: HealthCheckOptions) {
  return async (_req: Request, res: Response): Promise<void> => {
    const { response } = await buildHealthResponse(options, LIVENESS_CHECK_TIMEOUT_MS);
    sendSuccess(res, 200, response);
  };
}

/**
 * Readiness handler — returns 503 if any dependency is `disconnected` (or
 * the dependency check itself threw). Returns 200 only when the service is
 * fully ready to serve traffic.
 *
 * Use as the Kubernetes / ECS READINESS probe — when this fails, the
 * orchestrator stops routing traffic to this pod but does NOT restart it.
 */
export function createReadinessCheck(options: HealthCheckOptions) {
  return async (_req: Request, res: Response): Promise<void> => {
    const { response, hasDisconnected } = await buildHealthResponse(options, READINESS_CHECK_TIMEOUT_MS);
    if (hasDisconnected) {
      response.status = 'unhealthy';
      sendError(res, 503, 'Service not ready', undefined, response);
      return;
    }
    sendSuccess(res, 200, response);
  };
}

/**
 * Create a health/readiness router exposing:
 * - GET /health — liveness (always 200 unless process is dead)
 * - GET /ready  — readiness (503 if dependencies are disconnected)
 *
 * @example
 * ```typescript
 * app.use(createHealthRouter({ serviceName: 'plugin' }));
 * ```
 */
export function createHealthRouter(options: HealthCheckOptions): Router {
  const router = Router();
  router.get('/health', createHealthCheck(options));
  router.get('/ready', createReadinessCheck(options));
  return router;
}
