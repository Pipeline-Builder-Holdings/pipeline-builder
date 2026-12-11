// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { randomUUID } from 'crypto';
import { createLogger, errorMessage, createScheduler, createEnvRedisLock, type Scheduler, leaderLockKey, SYSTEM_ACTOR_ID } from '@pipeline-builder/api-core';
import { incCounter } from '@pipeline-builder/api-server';
import { recordGcRun, type GcRunOutcome } from './gc-history.js';
import { ORG_PREFIX } from './namespaces.js';
import { listRepositoriesUnderPrefix } from './registry-client.js';
import { GC_FAILED_COUNTER, runQuarantineGc, runRegistryGc } from './registry-gc.js';
import { computeStorageUsage } from './storage-usage.js';
import { tunables } from '../config/tunables.js';

const logger = createLogger('gc-scheduler');


// Cross-pod leader-lock key + TTL. Without a lock every replica with
// REGISTRY_GC_ENABLED=true runs the DESTRUCTIVE sweep, so N pods redundantly
// walk the catalog and issue deletes at once. The lock makes exactly one pod
// sweep per window; absent Redis it degrades to no-op (runs on every pod — the
// per-manifest deletes are 404-tolerant, so that stays safe, just wasteful).
// The TTL is the crash-recovery window only: the scheduler heartbeats the lock
// while a (long) sweep runs, so it need not outlast one; it must stay well under
// the interval so the next cycle re-acquires.
const LOCK_KEY = leaderLockKey('image-registry', 'gc-scheduler');

let scheduler: Scheduler | null = null;
let quarantineScheduler: Scheduler | null = null;

/** Leader-lock key of the quarantine sweep (independent of the org sweep's). */
const QUARANTINE_LOCK_KEY = leaderLockKey('image-registry', 'quarantine-gc');

interface SchedulerOptions {
  /** Whether the scheduler should be active. Defaults to false; opt in via env. */
  enabled: boolean;
  /** Interval between full sweeps. Defaults to 24h. */
  intervalMs: number;
  /** Manifests older than this many days are pruned. Defaults to 30. */
  maxAgeDays: number;
  /** Run on startup at `startupDelayMs`, then every `intervalMs`. */
  startupDelayMs: number;
  /** Leader-lock TTL (ms): the crash-recovery window (the lock is heartbeated); under `intervalMs`. */
  lockTtlMs: number;
}

/**
 * Read scheduler config from env. Defaults err on the side of
 * conservative (off + 30d retention) so an operator has to opt in.
 *
 *   REGISTRY_GC_ENABLED (default false)
 *   REGISTRY_GC_INTERVAL_HOURS (default 24)
 *   REGISTRY_GC_MAX_AGE_DAYS (default 30)
 *   REGISTRY_GC_STARTUP_DELAY_MS (default 300000 — 5 min, gives the registry
 *                                  time to settle before we hammer it)
 *   REGISTRY_GC_LOCK_TTL_MS (default api-core DEFAULT_LEADER_LOCK_TTL_MS;
 *                                  the crash-recovery window — the lock is
 *                                  heartbeated while a sweep runs)
 */
function readConfig(): SchedulerOptions {
  return {
    enabled: tunables.gc.enabled,
    intervalMs: tunables.gc.intervalHours * 60 * 60 * 1000,
    maxAgeDays: tunables.gc.maxAgeDays,
    startupDelayMs: tunables.gc.startupDelayMs,
    lockTtlMs: tunables.gc.lockTtlMs,
  };
}

/** What one org sweep did, summed across its namespaces — its run record's counts. */
interface SweepTally {
  reposScanned: number;
  candidates: number;
  manifestsDeleted: number;
  companionsDeleted: number;
  /** Some namespace or repository failed, but not all of them. */
  partial: boolean;
  aborted: boolean;
}

/**
 * One full sweep — discovers every `org-*` namespace from the registry
 * catalog and runs GC on each. A per-org failure doesn't abort the rest of the
 * sweep, but it is COUNTED (`registry_gc_failed_total{stage}`, alerted as
 * RegistryGcFailing). The sweep THROWS when the catalog can't be listed or
 * every namespace failed, so the scheduler records no success and
 * SchedulerJobStale fires — a registry that is down must not look swept.
 *
 * Whatever its outcome, the sweep leaves ONE run record (gc-history.ts) summing
 * its namespaces. It records no `bytesFreed`: that would mean measuring every
 * namespace's storage twice (before and after) per sweep, a full registry scan
 * each time — far too expensive for a background job.
 */
async function sweepOnce(maxAgeDays: number, signal?: AbortSignal): Promise<void> {
  const startedAt = new Date().toISOString();
  const tally: SweepTally = {
    reposScanned: 0, candidates: 0, manifestsDeleted: 0, companionsDeleted: 0, partial: false, aborted: false,
  };
  let failure: unknown;
  try {
    await sweepNamespaces(maxAgeDays, tally, signal);
  } catch (err) {
    failure = err;
    throw err;
  } finally {
    let outcome: GcRunOutcome = 'success';
    if (failure !== undefined) outcome = 'failed';
    else if (tally.aborted) outcome = 'aborted';
    else if (tally.partial) outcome = 'partial';
    await recordGcRun({
      id: randomUUID(),
      trigger: 'scheduled',
      prefix: `${ORG_PREFIX}*`,
      dryRun: false,
      maxAgeDays,
      startedAt,
      finishedAt: new Date().toISOString(),
      by: { id: SYSTEM_ACTOR_ID },
      reposScanned: tally.reposScanned,
      candidates: tally.candidates,
      manifestsDeleted: tally.manifestsDeleted,
      companionsDeleted: tally.companionsDeleted,
      bytesFreed: null,
      outcome,
      ...(failure !== undefined && { error: errorMessage(failure) }),
    });
  }
}

/** The body of {@link sweepOnce}, summing what it did into `tally`. */
async function sweepNamespaces(maxAgeDays: number, tally: SweepTally, signal?: AbortSignal): Promise<void> {
  const startMs = Date.now();
  let repos: string[];
  try {
    repos = await listRepositoriesUnderPrefix(ORG_PREFIX);
  } catch (err) {
    incCounter(GC_FAILED_COUNTER, { stage: 'catalog' });
    throw new Error(`GC sweep: catalog listing failed: ${errorMessage(err)}`);
  }

  // Extract the namespace (e.g. `org-acme/`) so we run GC once per org rather
  // than per-repo — `org-acme/foo` and `org-acme/bar` share the same prefix.
  const orgPrefixes = new Set<string>();
  for (const r of repos) {
    const slash = r.indexOf('/');
    if (slash === -1) continue;
    orgPrefixes.add(r.slice(0, slash + 1));
  }

  // Refresh the `public/*` footprint gauge. The public
  // namespace itself is NOT swept — see isAgeGcExempt in registry-gc.ts.
  try {
    await computeStorageUsage('public/', { force: true });
  } catch (err) {
    logger.warn('GC sweep: public storage rollup failed', { error: errorMessage(err) });
  }

  if (orgPrefixes.size === 0) {
    logger.info('GC sweep: no org-* namespaces found, nothing to do');
    return;
  }

  let failedNamespaces = 0;
  let swept = 0;
  for (const prefix of orgPrefixes) {
    // The leader lock was lost (another pod may be sweeping now) or the pod is
    // shutting down: start no further namespace. runRegistryGc itself stops
    // between repositories. The scheduler stamps no success for an aborted cycle.
    if (signal?.aborted) {
      tally.aborted = true;
      logger.info('GC sweep aborted (leader lock lost or shutting down)', { swept, remaining: orgPrefixes.size - swept });
      return;
    }
    swept++;
    try {
      const result = await runRegistryGc({ prefix, maxAgeDays, signal });
      tally.reposScanned += result.reposScanned;
      tally.candidates += result.candidates;
      tally.manifestsDeleted += result.deleted;
      tally.companionsDeleted += result.companionsDeleted;
      if (result.aborted) tally.aborted = true;
      if (result.failedRepos > 0) tally.partial = true;
      // A namespace none of whose repositories could be walked failed as a whole.
      if (result.reposScanned > 0 && result.failedRepos === result.reposScanned) failedNamespaces++;
      if (result.deleted > 0 || result.companionsDeleted > 0) {
        logger.info('GC sweep: pruned namespace', {
          prefix, candidates: result.candidates, deleted: result.deleted, companionsDeleted: result.companionsDeleted,
        });
      }
    } catch (err) {
      failedNamespaces++;
      tally.partial = true;
      incCounter(GC_FAILED_COUNTER, { stage: 'namespace' });
      logger.warn('GC sweep: per-namespace run failed', { prefix, error: errorMessage(err) });
    }
  }

  // Storage invalidation is runRegistryGc's: it invalidates exactly the
  // namespaces and owners it deleted from.

  logger.info('GC sweep complete', {
    namespaces: orgPrefixes.size,
    failedNamespaces,
    candidates: tally.candidates,
    deleted: tally.manifestsDeleted,
    durationMs: Date.now() - startMs,
  });
  if (failedNamespaces === orgPrefixes.size) {
    throw new Error(`GC sweep: every namespace failed (${failedNamespaces})`);
  }
}

/** Exported for tests: one org sweep, as the scheduler runs it. */
export const sweepOnceForTests = sweepOnce;

/**
 * Start the in-process GC scheduler if `REGISTRY_GC_ENABLED=true`. Runs
 * an initial sweep after `startupDelayMs`, then every `intervalMs`.
 * Idempotent — calling twice is a no-op.
 *
 * Stopped by runServer's coordinated onShutdown (index.ts).
 */
export function startGcScheduler(): void {
  const cfg = readConfig();
  if (!cfg.enabled) {
    logger.info('Registry GC scheduler disabled (set REGISTRY_GC_ENABLED=true to opt in)');
    return;
  }
  if (scheduler) return;

  // Cross-pod single-runner lock so only ONE replica runs the destructive sweep
  // per window (like the marketplace-metering / compliance-scan crons). Null when
  // Redis is unconfigured — then the scheduler runs on every pod (still safe: the
  // per-manifest deletes tolerate 404s), matching the pre-lock behavior.
  const lockClient = createEnvRedisLock();

  logger.info('Registry GC scheduler starting', {
    intervalHours: cfg.intervalMs / 3_600_000,
    maxAgeDays: cfg.maxAgeDays,
    startupDelayMs: cfg.startupDelayMs,
    locked: !!lockClient,
  });

  // First sweep after a short delay so the registry has had time to start
  // accepting connections; subsequent sweeps run on the cadence.
  scheduler = createScheduler({
    name: 'gc-scheduler',
    intervalMs: cfg.intervalMs,
    startupDelayMs: cfg.startupDelayMs,
    run: ({ signal }) => sweepOnce(cfg.maxAgeDays, signal),
    ...(lockClient ? { lock: { redis: () => lockClient, key: LOCK_KEY, ttlMs: cfg.lockTtlMs } } : {}),
  });
  scheduler.start();
  // Stopped by runServer's coordinated onShutdown (index.ts), not a racing
  // process.once('SIGTERM') of its own.
}

/** Stop the scheduler. Exported mainly for tests / clean shutdown. */
export function stopGcScheduler(): void {
  if (scheduler) {
    scheduler.stop();
    scheduler = null;
  }
}

/**
 * Start the ALWAYS-ON quarantine sweep (anonymous plugin submissions, plugin
 * ecosystem): every `REGISTRY_QUARANTINE_GC_INTERVAL_MS` (6h), delete `quarantine/*` repos older than 30
 * days (runQuarantineGc). Unlike the org sweep this is not opt-in — quarantined
 * builds are disposable by definition and the 30-day bound is a retention
 * promise, not an operator preference. The plugin service deletes a
 * submission's repo as soon as it is decided (DELETE /internal/quarantine/:id);
 * this is the backstop. Idempotent; stopped by runServer's onShutdown.
 */
export function startQuarantineGcScheduler(): void {
  if (quarantineScheduler) return;
  const lockClient = createEnvRedisLock();
  quarantineScheduler = createScheduler({
    name: 'quarantine-gc',
    // Default a quarter of a day; capped at a day so the 30-day bound stays tight.
    intervalMs: tunables.quarantineGc.intervalMs,
    startupDelayMs: tunables.quarantineGc.startupDelayMs,
    // Not caught here: a throw is what keeps the scheduler from stamping a
    // success, so SchedulerJobStale can see a sweep that keeps failing.
    run: async ({ signal }) => {
      await runQuarantineGc({ signal });
    },
    ...(lockClient ? { lock: { redis: () => lockClient, key: QUARANTINE_LOCK_KEY, ttlMs: tunables.quarantineGc.lockTtlMs } } : {}),
  });
  quarantineScheduler.start();
}

/** Stop the quarantine sweep. Exported for tests / clean shutdown. */
export function stopQuarantineGcScheduler(): void {
  if (quarantineScheduler) {
    quarantineScheduler.stop();
    quarantineScheduler = null;
  }
}
