// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { DEFAULT_LEADER_LOCK_TTL_MS, envBool, envInt, MAX_TIMER_MS, envList, readConfigTree } from '@pipeline-builder/api-core';

/**
 * The image-registry service's operational tunables (timeouts, caches, rate
 * limits, concurrency, scheduler cadences), in one place. Exposed as
 * `config.tunables` by `./index.ts`.
 *
 * Kept in its own module, with no required variables, because `./index.ts`
 * THROWS without `IMAGE_REGISTRY_HOST` and the token-signing keys and is
 * replaced by partial mocks in many suites — the helpers that only need a
 * timeout or a cache TTL import this module directly so they stay loadable on
 * their own.
 *
 * Every value is read through api-core's `envInt` / `envBool` / `envList` so the docs-drift
 * guard (`packages/api-core/test/env-documented.test.ts`) sees it. Plain values
 * resolve once at import time. The members declared as getters re-read the
 * environment on every access, as their original call sites did (the
 * schedulers read their settings when started; the GC protected-tag list and
 * the scan concurrency are read per use, and their tests vary them).
 */
export interface RegistryTunables {
  registryHttp: {
    /** Timeout (ms) on an ordinary registry API call. */
    timeoutMs: number;
    /** Socket-idle timeout (ms) on a streamed blob download. */
    blobStreamTimeoutMs: number;
    /** Pre-authed management clients cached (one per scope set). */
    clientCacheMaxEntries: number;
    /** TTL (ms) of a cached management client. */
    clientCacheTtlMs: number;
    /** Repositories per `/v2/_catalog` page. */
    catalogPageSize: number;
    /** Largest JSON blob (bytes) read into memory (an image config). */
    maxJsonBlobBytes: number;
  };
  /** Timeout (ms) on the platform `/auth/login` forward of a `docker login` (shared `HTTP_CLIENT_TIMEOUT_MS`). */
  platformLoginTimeoutMs: number;
  /** Largest blob (bytes) the images API proxies through. */
  maxBlobProxyBytes: number;
  /** Largest SBOM (bytes) accepted for an attestation. */
  sbomMaxBytes: number;
  /** Largest JSON body (bytes) the non-SBOM `/internal/*` routes accept. */
  internalJsonLimitBytes: number;
  /** Most `scope` parameters one `/token` request may carry. */
  tokenMaxScopesPerRequest: number;
  /** Longest lifetime (s) of a quarantine build credential. */
  quarantineCredentialMaxTtlSeconds: number;
  copy: {
    /** Child manifests copied concurrently. */
    parallelChildren: number;
    /** Blobs (and tag/repository fan-outs) handled concurrently. */
    parallelBlobs: number;
  };
  tokenRateLimit: {
    windowMs: number;
    /** Token requests per principal per window. */
    max: number;
    /** Token requests per source IP per window. */
    ipMax: number;
    /** Cap on in-memory buckets when Redis is unavailable. */
    maxBuckets: number;
  };
  /** When true, an unverifiable storage cap lets a push through (default fail-closed). */
  storageFailOpen: boolean;
  storage: {
    /** TTL (ms) of one org's storage-usage reading. */
    cacheTtlMs: number;
    /** Prefix rollups and org breakdowns each kept in the cache. */
    cacheMaxEntries: number;
    /** Oldest (ms) a cached per-repository breakdown may be served. */
    breakdownMaxStaleMs: number;
    /** Registry calls a storage scan keeps in flight. Read per scan. */
    readonly scanConcurrency: number;
  };
  /** TTL (ms) of the public-publication ownership cache. */
  publicationCacheTtlMs: number;
  /** TTL (ms) of a public-namespace publisher verification. */
  publicVerifyCacheTtlMs: number;
  /** Publisher verifications kept in the cache. */
  publicVerifyCacheMaxEntries: number;
  /** Cross-replica lock on one `public/*` repository while a publication mutates it (heartbeated: the crash-recovery window). */
  publicationLockTtlMs: number;
  /** Cache of a parent org's `public` plugin names (the parent repos a team may pull). */
  parentPublicPlugins: {
    /** TTL (ms) of a successful read. */
    cacheTtlMs: number;
    /** TTL (ms) of a failed read (an empty set: parent pulls refused until it expires). */
    failureTtlMs: number;
    /** Orgs kept in the cache. */
    maxEntries: number;
  };
  /** Registry GC scheduler. Every member is read per access. */
  gc: {
    readonly enabled: boolean;
    readonly intervalHours: number;
    readonly maxAgeDays: number;
    readonly startupDelayMs: number;
    readonly lockTtlMs: number;
    /**
     * Floating tag names a sweep never deletes a digest under
     * (`REGISTRY_GC_PROTECTED_TAGS`, comma-separated; {@link DEFAULT_GC_PROTECTED_TAGS} when unset).
     */
    readonly protectedTags: string[];
    /** Deleted manifests named in one GC audit row. */
    readonly auditDigestCap: number;
  };
  /** The always-on `quarantine/*` age sweep. Read when the scheduler starts. */
  quarantineGc: {
    /** Cadence (ms); at most a day, so the 30-day retention bound stays tight. */
    readonly intervalMs: number;
    readonly startupDelayMs: number;
    readonly lockTtlMs: number;
  };
  /** Storage snapshot scheduler. Every member is read per access. */
  storageSnapshot: {
    readonly intervalMs: number;
    readonly startupDelayMs: number;
    readonly lockTtlMs: number;
    /** Read-merge-write attempts before one org record write gives up. */
    readonly mergeAttempts: number;
    /** Expiry (s) of a stored org record and the run marker. */
    readonly recordTtlSeconds: number;
  };
}

/**
 * Tag names treated as mutable "floating" pointers that operators re-point at a
 * known-good build (which may be an OLD build) — the `REGISTRY_GC_PROTECTED_TAGS`
 * default.
 */
export const DEFAULT_GC_PROTECTED_TAGS: readonly string[] = [
  'latest', 'stable', 'main', 'master', 'release', 'prod', 'production', 'edge',
];

export const tunables: RegistryTunables = {
  registryHttp: {
    timeoutMs: envInt('REGISTRY_HTTP_TIMEOUT_MS', 30_000, { min: 1, max: MAX_TIMER_MS }),
    blobStreamTimeoutMs: envInt('REGISTRY_BLOB_STREAM_TIMEOUT_MS', 30_000, { min: 1, max: MAX_TIMER_MS }),
    clientCacheMaxEntries: envInt('REGISTRY_CLIENT_CACHE_MAX_ENTRIES', 500, { min: 1 }),
    clientCacheTtlMs: envInt('REGISTRY_CLIENT_CACHE_TTL_MS', 60_000, { min: 1000, max: MAX_TIMER_MS }),
    catalogPageSize: envInt('REGISTRY_CATALOG_PAGE_SIZE', 100, { min: 1, max: 1000 }),
    maxJsonBlobBytes: envInt('REGISTRY_MAX_JSON_BLOB_BYTES', 1024 * 1024, { min: 1024 }),
  },
  platformLoginTimeoutMs: envInt('HTTP_CLIENT_TIMEOUT_MS', 5000, { min: 1, max: MAX_TIMER_MS }),
  maxBlobProxyBytes: envInt('REGISTRY_MAX_BLOB_PROXY_BYTES', 5 * 1024 * 1024, { min: 1 }),
  sbomMaxBytes: envInt('REGISTRY_SBOM_MAX_BYTES', 256 * 1024 * 1024, { min: 1024 }),
  internalJsonLimitBytes: envInt('REGISTRY_INTERNAL_JSON_LIMIT_BYTES', 16 * 1024, { min: 1024 }),
  tokenMaxScopesPerRequest: envInt('REGISTRY_TOKEN_MAX_SCOPES', 32, { min: 1, max: 256 }),
  quarantineCredentialMaxTtlSeconds: envInt('REGISTRY_QUARANTINE_CREDENTIAL_MAX_TTL_SECONDS', 3 * 3600, { min: 60 }),
  copy: {
    parallelChildren: envInt('REGISTRY_COPY_PARALLEL_CHILDREN', 3, { min: 1 }),
    parallelBlobs: envInt('REGISTRY_COPY_PARALLEL_BLOBS', 8, { min: 1 }),
  },
  tokenRateLimit: {
    windowMs: envInt('REGISTRY_TOKEN_RATE_LIMIT_WINDOW_MS', 60_000, { min: 1, max: MAX_TIMER_MS }),
    max: envInt('REGISTRY_TOKEN_RATE_LIMIT_MAX', 60, { min: 1 }),
    ipMax: envInt('REGISTRY_TOKEN_RATE_LIMIT_IP_MAX', 300, { min: 1 }),
    maxBuckets: envInt('REGISTRY_TOKEN_RATE_LIMIT_MAX_BUCKETS', 10_000, { min: 1 }),
  },
  // A security escape hatch: off unless set to a boolean true; any other value
  // is recorded, so the service refuses to boot rather than guess.
  storageFailOpen: envBool('QUOTA_STORAGE_FAIL_OPEN', false),
  storage: {
    cacheTtlMs: envInt('REGISTRY_STORAGE_CACHE_TTL_MS', 60_000, { min: 1, max: MAX_TIMER_MS }),
    cacheMaxEntries: envInt('REGISTRY_STORAGE_CACHE_MAX_ENTRIES', 1000, { min: 1 }),
    breakdownMaxStaleMs: envInt('REGISTRY_STORAGE_BREAKDOWN_MAX_STALE_MS', 600_000, { min: 1, max: MAX_TIMER_MS }),
    get scanConcurrency() {
      return envInt('REGISTRY_STORAGE_SCAN_CONCURRENCY', 8, { min: 1, max: 64 });
    },
  },
  publicationCacheTtlMs: envInt('REGISTRY_PUBLICATION_CACHE_TTL_MS', 60_000, { min: 1, max: MAX_TIMER_MS }),
  publicVerifyCacheTtlMs: envInt('PUBLIC_VERIFY_CACHE_TTL_MS', 60_000, { min: 1, max: MAX_TIMER_MS }),
  publicVerifyCacheMaxEntries: envInt('PUBLIC_VERIFY_CACHE_MAX_ENTRIES', 5000, { min: 1 }),
  publicationLockTtlMs: envInt('REGISTRY_PUBLICATION_LOCK_TTL_MS', 60_000, { min: 1000, max: MAX_TIMER_MS }),
  parentPublicPlugins: {
    cacheTtlMs: envInt('REGISTRY_PARENT_PUBLIC_CACHE_TTL_MS', 60_000, { min: 1, max: MAX_TIMER_MS }),
    failureTtlMs: envInt('REGISTRY_PARENT_PUBLIC_FAILURE_TTL_MS', 10_000, { min: 1, max: MAX_TIMER_MS }),
    maxEntries: envInt('REGISTRY_PARENT_PUBLIC_CACHE_MAX_ENTRIES', 1000, { min: 1 }),
  },
  gc: {
    get enabled() {
      return envBool('REGISTRY_GC_ENABLED', false);
    },
    get intervalHours() {
      return envInt('REGISTRY_GC_INTERVAL_HOURS', 24, { min: 1 });
    },
    get maxAgeDays() {
      return envInt('REGISTRY_GC_MAX_AGE_DAYS', 30, { min: 1 });
    },
    get startupDelayMs() {
      return envInt('REGISTRY_GC_STARTUP_DELAY_MS', 300_000, { min: 0, max: MAX_TIMER_MS });
    },
    get lockTtlMs() {
      return envInt('REGISTRY_GC_LOCK_TTL_MS', DEFAULT_LEADER_LOCK_TTL_MS, { min: 1, max: MAX_TIMER_MS });
    },
    get protectedTags() {
      return envList('REGISTRY_GC_PROTECTED_TAGS', DEFAULT_GC_PROTECTED_TAGS);
    },
    get auditDigestCap() {
      return envInt('REGISTRY_GC_AUDIT_DIGEST_CAP', 100, { min: 1, max: 10_000 });
    },
  },
  quarantineGc: {
    get intervalMs() {
      return envInt('REGISTRY_QUARANTINE_GC_INTERVAL_MS', 6 * 60 * 60 * 1000, { min: 60_000, max: 24 * 60 * 60 * 1000 });
    },
    get startupDelayMs() {
      return envInt('REGISTRY_QUARANTINE_GC_STARTUP_DELAY_MS', 300_000, { min: 0, max: MAX_TIMER_MS });
    },
    get lockTtlMs() {
      return envInt('REGISTRY_QUARANTINE_GC_LOCK_TTL_MS', DEFAULT_LEADER_LOCK_TTL_MS, { min: 1000, max: MAX_TIMER_MS });
    },
  },
  storageSnapshot: {
    get intervalMs() {
      return envInt('REGISTRY_STORAGE_SNAPSHOT_INTERVAL_MS', 600_000, { min: 60_000, max: MAX_TIMER_MS });
    },
    get startupDelayMs() {
      return envInt('REGISTRY_STORAGE_SNAPSHOT_STARTUP_DELAY_MS', 30_000, { min: 0, max: MAX_TIMER_MS });
    },
    get lockTtlMs() {
      return envInt('REGISTRY_STORAGE_SNAPSHOT_LOCK_TTL_MS', DEFAULT_LEADER_LOCK_TTL_MS, { min: 1, max: MAX_TIMER_MS });
    },
    get mergeAttempts() {
      return envInt('REGISTRY_STORAGE_SNAPSHOT_MERGE_ATTEMPTS', 5, { min: 1, max: 50 });
    },
    get recordTtlSeconds() {
      return envInt('REGISTRY_STORAGE_SNAPSHOT_RECORD_TTL_SECONDS', 7 * 24 * 60 * 60, { min: 3600 });
    },
  },
};

/**
 * Read every tunable once, now. The GC, quarantine-GC, snapshot and scan
 * settings are getters read when their scheduler starts or per pass (after the
 * port opens), so a bad value would otherwise be recorded only after
 * runServer's `assertEnvValid`: a warning and the fallback. index.ts calls this
 * before runServer, so each such value refuses the boot naming its variable.
 */
export function readEveryRegistrySetting(): void {
  readConfigTree(tunables);
}
