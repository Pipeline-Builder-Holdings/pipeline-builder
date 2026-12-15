// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Observability for the express-rate-limit limiters (the global per-IP limiter
 * in `createApp` and every {@link rateLimitByOrg} limiter).
 *
 * Without it a limiter's state is invisible: a 429 shows only as
 * `http_requests_total{status_code="429"}` with no limiter name, and a store
 * outage (the shared Redis at maxmemory, or failing over) lifts EVERY limiter
 * that fails open while express-rate-limit's default console logger prints one
 * unstructured line per request.
 *
 *  - `api_rate_limit_rejected_total{limiter}` — each 429, by limiter;
 *  - `api_rate_limit_store_errors_total{limiter}` — each request let through
 *    unlimited because the store errored (alerted by `ApiRateLimitStoreFailingOpen`);
 *  - one structured warning per limiter per minute instead of a console flood.
 */

import { createLogger, emitCounter } from '@pipeline-builder/api-core';
import type { Logger } from 'express-rate-limit';

const logger = createLogger('rate-limit');

/** At most one log line per limiter (and kind) in this window. */
const LOG_THROTTLE_MS = 60_000;

/** The message express-rate-limit logs when `passOnStoreError` lets a request through. */
const STORE_ERROR_MARKER = 'error from store';

const lastLogged = new Map<string, number>();

function throttledWarn(limiter: string, kind: string, message: string, fields: Record<string, unknown>): void {
  const key = `${limiter}\u0000${kind}`;
  const now = Date.now();
  const last = lastLogged.get(key);
  if (last !== undefined && now - last < LOG_THROTTLE_MS) return;
  lastLogged.set(key, now);
  logger.warn(message, { limiter, ...fields });
}

function describe(value: unknown): string {
  return value instanceof Error ? value.message : String(value);
}

/**
 * The `logger` option for a limiter named `limiter`: a store error on the
 * pass-on path is counted and warned (throttled); anything else the library
 * reports (configuration validation) is warned (throttled) too.
 */
export function rateLimitLogger(limiter: string): Logger {
  return {
    error: (...args: unknown[]): void => {
      const [first, second] = args;
      if (typeof second === 'string' && second.includes(STORE_ERROR_MARKER)) {
        emitCounter('api_rate_limit_store_errors_total', { limiter });
        throttledWarn(limiter, 'store', 'Rate-limit store error: requests pass UNLIMITED until it recovers', { error: describe(first) });
        return;
      }
      throttledWarn(limiter, 'other', 'Rate limiter reported an error', { error: describe(first) });
    },
    warn: (...args: unknown[]): void => {
      throttledWarn(limiter, 'warn', 'Rate limiter warning', { warning: describe(args[0]) });
    },
  };
}

/** Count one 429 from the limiter named `limiter`. */
export function countRateLimitRejection(limiter: string): void {
  emitCounter('api_rate_limit_rejected_total', { limiter });
}

/** Test seam: forget the per-limiter log throttle. */
export function __resetRateLimitTelemetryForTests(): void {
  lastLogged.clear();
}
