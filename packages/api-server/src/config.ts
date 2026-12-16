// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * api-server's configuration, in one typed object.
 *
 * Two read timings, kept as they were before this object existed:
 *  - plain fields are read ONCE, when this module is first evaluated (the
 *    quota-check cache TTLs and the readiness cadence were module constants);
 *  - getters are read on EVERY access, because their callers read them per
 *    construction / per connect / per write (`SSEManager`'s constructor,
 *    `connectMongo`, the write pin), and tests set `process.env` in between.
 *
 * Read env only through api-core's `envInt`/`envBool`/`envStr` so every knob is
 * picked up by the docs-drift test.
 */

import { envFloat, envInt, MAX_TIMER_MS, envStr, readConfigTree, sseKeepaliveMs } from '@pipeline-builder/api-core';

export interface ApiServerConfig {
  /** Per-pod quota-check cache (`checkQuota`). */
  readonly quotaCheck: {
    /** TTL of a cached ALLOWED check, ms; `0` disables the cache (`QUOTA_CHECK_CACHE_TTL_MS`). */
    readonly cacheTtlMs: number;
    /** Longest a DENIED check is reused, ms (`QUOTA_CHECK_DENIED_CACHE_MS`). */
    readonly deniedCacheMs: number;
    /** Most cached (org, quota type) readings per pod (`QUOTA_CHECK_CACHE_MAX_ENTRIES`). */
    readonly cacheMaxEntries: number;
  };
  /** Dependency supervisor in `startServer`. */
  readonly readiness: {
    /** How often a connected service re-probes its datastore, ms (`READINESS_MONITOR_INTERVAL_MS`). */
    readonly monitorIntervalMs: number;
    /** First retry delay while a dependency is down / initialising, ms (`READINESS_RETRY_BASE_MS`). */
    readonly retryBaseMs: number;
    /** Cap on that retry backoff, ms (`READINESS_RETRY_MAX_MS`). */
    readonly retryMaxMs: number;
  };
  /** `createApp` / `startServer` lifecycle. */
  readonly server: {
    /**
     * This service's short name (`SERVICE_NAME`): its SSE relay channel, rate-limit
     * namespace and default `/health` identity. Read per access.
     */
    readonly serviceName: string;
    /** Grace period for in-flight requests on shutdown before a forced exit, ms (`SHUTDOWN_TIMEOUT_MS`). */
    readonly shutdownTimeoutMs: number;
    /**
     * How long any request may run before it is answered 503, ms (`REQUEST_TIMEOUT_MS`).
     * Keep it below the gateway's proxy read timeout, or the gateway answers first.
     */
    readonly requestTimeoutMs: number;
  };
  /** `/metrics` exposition. */
  readonly metrics: {
    /** Bearer token the scraper must present; `''` leaves `/metrics` ungated (`METRICS_SCRAPE_TOKEN`). Secret. */
    readonly scrapeToken: string;
    /** Sample rate 0–1 of the per-org request counter; `0` = off (`HTTP_METRICS_ORG_SAMPLE_RATE`). */
    readonly orgSampleRate: number;
  };
  /** `SSEManager` defaults (an explicit constructor option wins). Read per construction. */
  readonly sse: {
    /** `SSE_MAX_CLIENTS_PER_REQUEST`. */
    readonly maxClientsPerRequest: number;
    /** `SSE_MAX_TOTAL_CLIENTS`. */
    readonly maxTotalClients: number;
    /** `SSE_MAX_CLIENTS_PER_ORG`. */
    readonly maxClientsPerOrg: number;
    /** Idle client timeout, ms (`SSE_CLIENT_TIMEOUT_MS`). */
    readonly clientTimeoutMs: number;
    /** Stale-client sweep interval, ms (`SSE_CLEANUP_INTERVAL_MS`). */
    readonly cleanupIntervalMs: number;
    /** Keepalive comment interval, ms (`SSE_KEEPALIVE_MS`): under every gateway read/idle timeout. */
    readonly keepaliveMs: number;
    /** First retry delay of the Redis relay's start-up SUBSCRIBE, ms (`SSE_SUBSCRIBE_RETRY_MIN_MS`). */
    readonly subscribeRetryMinMs: number;
    /** Cap on that retry backoff, ms (`SSE_SUBSCRIBE_RETRY_MAX_MS`). */
    readonly subscribeRetryMaxMs: number;
    /**
     * How long a build-log stream stays bound to the org that opened it, ms
     * (`SSE_STREAM_OWNER_TTL_MS`); must cover the longest build plus its slot wait.
     */
    readonly streamOwnerTtlMs: number;
  };
  /** `/ready` dependency probes (`postgresHealthCheck` / `redisHealthCheck`). */
  readonly health: {
    /** Postgres `testConnection` budget, ms (`HEALTH_POSTGRES_TIMEOUT_MS`). */
    readonly postgresTimeoutMs: number;
    /** Redis `PING` budget, ms (`HEALTH_REDIS_TIMEOUT_MS`). */
    readonly redisTimeoutMs: number;
  };
  /** Mongoose connection pool (`connectMongo`). Read per connect. */
  readonly mongo: {
    /** `MONGO_MAX_POOL`. */
    readonly maxPoolSize: number;
    /** `MONGO_MIN_POOL`. */
    readonly minPoolSize: number;
    /** Server selection timeout, ms (`MONGO_SERVER_SELECTION_MS`). */
    readonly serverSelectionTimeoutMs: number;
  };
  /** Idempotency-Key replay cache (`idempotencyMiddleware`). Read per response. */
  readonly idempotency: {
    /**
     * Largest encoded response body cached for replay, bytes (`IDEMPOTENCY_MAX_BODY_BYTES`).
     * A bigger one is stored as status + `Location` only and replayed with
     * `Idempotency-Replayed: body-omitted` — the dedupe holds without the bytes.
     */
    readonly maxBodyBytes: number;
  };
  /** Read-replica routing. Read per write. */
  readonly readReplica: {
    /** How long a write keeps its org on the primary, s (`DB_READ_WRITE_PIN_TTL_SECONDS`). */
    readonly writePinTtlSeconds: number;
  };
}

export const apiServerConfig: ApiServerConfig = {
  quotaCheck: {
    cacheTtlMs: envInt('QUOTA_CHECK_CACHE_TTL_MS', 5000, { min: 0, max: MAX_TIMER_MS }),
    deniedCacheMs: envInt('QUOTA_CHECK_DENIED_CACHE_MS', 60000, { min: 0, max: MAX_TIMER_MS }),
    cacheMaxEntries: envInt('QUOTA_CHECK_CACHE_MAX_ENTRIES', 10_000, { min: 1 }),
  },
  readiness: {
    monitorIntervalMs: envInt('READINESS_MONITOR_INTERVAL_MS', 15_000, { min: 1, max: MAX_TIMER_MS }),
    retryBaseMs: envInt('READINESS_RETRY_BASE_MS', 1000, { min: 1, max: MAX_TIMER_MS }),
    retryMaxMs: envInt('READINESS_RETRY_MAX_MS', 10_000, { min: 1, max: MAX_TIMER_MS }),
  },
  server: {
    get serviceName() { return envStr('SERVICE_NAME', 'api'); },
    shutdownTimeoutMs: envInt('SHUTDOWN_TIMEOUT_MS', 15_000, { min: 1, max: MAX_TIMER_MS }),
    requestTimeoutMs: envInt('REQUEST_TIMEOUT_MS', 25_000, { min: 1, max: MAX_TIMER_MS }),
  },
  metrics: {
    get scrapeToken() { return envStr('METRICS_SCRAPE_TOKEN', ''); },
    orgSampleRate: envFloat('HTTP_METRICS_ORG_SAMPLE_RATE', 0, { min: 0, max: 1 }),
  },
  sse: {
    get maxClientsPerRequest() { return envInt('SSE_MAX_CLIENTS_PER_REQUEST', 10, { min: 1 }); },
    get maxTotalClients() { return envInt('SSE_MAX_TOTAL_CLIENTS', 1000, { min: 1 }); },
    get maxClientsPerOrg() { return envInt('SSE_MAX_CLIENTS_PER_ORG', 50, { min: 1 }); },
    get clientTimeoutMs() { return envInt('SSE_CLIENT_TIMEOUT_MS', 1_800_000, { min: 1, max: MAX_TIMER_MS }); }, // 30 minutes
    get cleanupIntervalMs() { return envInt('SSE_CLEANUP_INTERVAL_MS', 300_000, { min: 1, max: MAX_TIMER_MS }); }, // 5 minutes
    // The one reader of SSE_KEEPALIVE_MS, shared with api-core's `initSSEStream`.
    get keepaliveMs() { return sseKeepaliveMs(); },
    subscribeRetryMinMs: envInt('SSE_SUBSCRIBE_RETRY_MIN_MS', 500, { min: 1, max: MAX_TIMER_MS }),
    subscribeRetryMaxMs: envInt('SSE_SUBSCRIBE_RETRY_MAX_MS', 30_000, { min: 1, max: MAX_TIMER_MS }),
    streamOwnerTtlMs: envInt('SSE_STREAM_OWNER_TTL_MS', 24 * 3_600_000, { min: 60_000, max: MAX_TIMER_MS }),
  },
  health: {
    postgresTimeoutMs: envInt('HEALTH_POSTGRES_TIMEOUT_MS', 3000, { min: 1, max: MAX_TIMER_MS }),
    redisTimeoutMs: envInt('HEALTH_REDIS_TIMEOUT_MS', 2000, { min: 1, max: MAX_TIMER_MS }),
  },
  mongo: {
    get maxPoolSize() { return envInt('MONGO_MAX_POOL', 20, { min: 1 }); },
    // At most the max: the driver throws on min > max, which left the pod
    // retrying the connect forever. An explicit larger min is recorded.
    get minPoolSize() { return envInt('MONGO_MIN_POOL', 2, { min: 0, max: this.maxPoolSize }); },
    get serverSelectionTimeoutMs() { return envInt('MONGO_SERVER_SELECTION_MS', 5000, { min: 1, max: MAX_TIMER_MS }); },
  },
  idempotency: {
    get maxBodyBytes() { return envInt('IDEMPOTENCY_MAX_BODY_BYTES', 262_144, { min: 1 }); },
  },
  readReplica: {
    get writePinTtlSeconds() { return envInt('DB_READ_WRITE_PIN_TTL_SECONDS', 10, { min: 1 }); },
  },
};

/**
 * Read every value of {@link apiServerConfig} once, so a bad value of a getter
 * read only per construction / per connect / per write (the SSE caps, the Mongo
 * pool, the write pin) is recorded before `startServer`'s `assertEnvValid` and
 * refuses the boot instead of warning on first use.
 */
export function readEveryApiServerSetting(): void {
  readConfigTree(apiServerConfig);
}
