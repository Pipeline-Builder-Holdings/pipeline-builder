// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

// Middleware
export * from './middleware-factory.js';
export * from './context-middleware.js';
export {
  QUOTA_CHECK_CACHE_TTL_MS,
  QUOTA_CHECK_DENIED_CACHE_MS,
  checkQuota,
  clearQuotaCheckCache,
  deferredCheckQuota,
} from './check-quota.js';
export * from './meter-quota.js';
export * from './rate-limit-by-org.js';
export { createSharedRateLimitStore } from './rate-limit-store.js';
export * from './require-org-id.js';
export * from './tenant-context.js';
export * from './write-pin.js';
export * from './get-context.js';

// App factory
export * from './app-factory.js';

// The METRICS_SCRAPE_TOKEN gate on /metrics (createApp, and platform's own app)
export { requireMetricsScrapeToken } from './metrics-scrape-gate.js';

// Health-check helpers
export * from './health-checks.js';

// MongoDB connection helper (dependency-injected mongoose)
export * from './mongo-connect.js';

// Quota helpers
export {
  withQuotaReservation,
  type QuotaReservationOptions,
  type QuotaReservationOutcome,
  type QuotaSlot,
  type QuotaSlotReservation,
} from './quota-reservation.js';
export * from './ai-call-reservation.js';
// One AI generation's settle (metrics, usage ledger, audit row), shared by pipeline and plugin.
export * from './ai-generation-run.js';
export * from './ai-request-metrics.js';

// Idempotency — only the store accessor is public; the middleware, the store
// factories and the store setter are wired by `createApp`/`middleware-factory`
// inside this package and have no external caller.
export { getIdempotencyStore, idempotencyMiddleware, isIdempotentReplay, type IdempotencyMiddlewareOptions, type IdempotencyStore } from './idempotency-middleware.js';

// Observability. `shutdownTracing` is called by this package's own
// `graceful-shutdown.js`, and the metrics middleware/handler are mounted by `createApp`.
export { withSpan, currentTraceId } from './tracing.js';
export { registerSecretRotationGauge, incCounter, observe, recordAiRequest, recordAiRequestTokens, setGauge, resetGauge, createMetricHelpers, type MetricHelpers } from './metrics.js';

// Server utilities
export * from './server.js';
// The shared graceful-shutdown routine (startServer uses it; platform's own
// entrypoint installs it directly).
export * from './graceful-shutdown.js';

// Readiness state + guard middleware. `DEFAULT_READINESS_BYPASS` is the guard's
// own default — callers pass their own list or take the default implicitly.
export { isReady, setReady, readinessGuard, withReadinessState, type DependencyCheck } from './readiness.js';

// Route wrapper
export * from './route-wrapper.js';

// The shared body of each owning service's org-purge cascade leg.
export * from './org-data-purge-route.js';

// Request/Response types. `createRequestContext` is the factory
// `attachRequestContext` calls; it is not part of the public surface.
export type { RequestLogger, RequestContext } from './request-types.js';
