// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Tests for the GC scheduler's cross-pod LEADER LOCK wiring.
 *
 * The GC sweep is destructive (it DELETEs manifests). Without a leader lock,
 * every replica with REGISTRY_GC_ENABLED=true runs the sweep concurrently. These
 * tests assert that:
 *  - when Redis is configured, the scheduler is created WITH a `lock` (key +
 *    TTL) so only the lock winner sweeps;
 *  - when Redis is unconfigured (createEnvRedisLock → null), no `lock` is passed
 *    and the scheduler degrades to running on every pod (pre-lock behavior);
 *  - the disabled path never touches Redis / creates a scheduler at all.
 *
 * Mocked at the api-core boundary so createScheduler is captured, never run.
 */

import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { stubModule } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

interface CapturedSchedulerOpts {
  name: string;
  intervalMs: number;
  startupDelayMs?: number;
  lock?: { redis: () => unknown; key: string; ttlMs: number };
  run: (r: { signal: AbortSignal }) => Promise<void>;
}

/** A scheduler cycle's `run` argument whose signal never fires. */
const liveRun = () => ({ signal: new AbortController().signal });

const createScheduler = jest.fn<(opts: CapturedSchedulerOpts) => { start: () => void; stop: () => void }>(
  () => ({ start: jest.fn(), stop: jest.fn() }),
);
const fakeLockClient = { set: jest.fn(), get: jest.fn(), del: jest.fn() };
const createEnvRedisLock = jest.fn<() => unknown>(() => fakeLockClient);

jest.unstable_mockModule('@pipeline-builder/api-core', () =>
  apiCoreMock({ createScheduler, createEnvRedisLock }),
);

// The scheduler module imports these at load; stub them so nothing real runs.
const listRepositoriesUnderPrefix = jest.fn<(p: string) => Promise<string[]>>(async () => []);
jest.unstable_mockModule('../src/services/registry-client.js', () => ({
  listRepositoriesUnderPrefix,
}));
const runQuarantineGc = jest.fn(async (_o?: { signal?: AbortSignal }) => ({ reposScanned: 0, deleted: 0, skippedNoTimestamp: 0 }));
interface FakeGcResult { candidates: number; deleted: number; reposScanned: number; companionsDeleted: number; failedRepos: number; aborted?: boolean }
const runRegistryGc = jest.fn<(o: { prefix: string; signal?: AbortSignal }) => Promise<FakeGcResult>>(
  async () => ({ candidates: 0, deleted: 0, reposScanned: 1, companionsDeleted: 0, failedRepos: 0 }),
);
jest.unstable_mockModule('../src/services/registry-gc.js', () => ({
  runRegistryGc,
  runQuarantineGc,
  GC_FAILED_COUNTER: 'registry_gc_failed_total',
}));
const incCounter = jest.fn();
jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', { incCounter }));
const invalidateStorageCache = jest.fn();
jest.unstable_mockModule('../src/services/storage-usage.js', () => ({
  invalidateStorageCache,
  computeStorageUsage: jest.fn(async () => ({ bytes: 0, incomplete: false })),
}));

const {
  startGcScheduler, stopGcScheduler, startQuarantineGcScheduler, stopQuarantineGcScheduler, sweepOnceForTests,
} = await import('../src/services/gc-scheduler.js');
const { createMemoryGcHistoryStore, listGcRuns, setGcHistoryStoreForTests } = await import('../src/services/gc-history.js');

const ENV_KEYS = [
  'REGISTRY_GC_ENABLED', 'REGISTRY_GC_LOCK_TTL_MS', 'REGISTRY_GC_STARTUP_DELAY_MS', 'REGISTRY_QUARANTINE_GC_INTERVAL_MS',
  'REGISTRY_QUARANTINE_GC_STARTUP_DELAY_MS', 'REGISTRY_QUARANTINE_GC_LOCK_TTL_MS',
] as const;
const savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  jest.clearAllMocks();
  setGcHistoryStoreForTests(createMemoryGcHistoryStore());
  createScheduler.mockReturnValue({ start: jest.fn(), stop: jest.fn() });
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
});

afterEach(() => {
  stopGcScheduler();
  stopQuarantineGcScheduler();
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

describe('startGcScheduler leader lock', () => {
  it('wires the leader lock (key + TTL) when Redis is configured', () => {
    process.env.REGISTRY_GC_ENABLED = 'true';
    delete process.env.REGISTRY_GC_LOCK_TTL_MS; // default: api-core DEFAULT_LEADER_LOCK_TTL_MS (120s)

    startGcScheduler();

    expect(createEnvRedisLock).toHaveBeenCalledTimes(1);
    expect(createScheduler).toHaveBeenCalledTimes(1);
    const opts = createScheduler.mock.calls[0][0];
    expect(opts.lock).toBeDefined();
    expect(opts.lock?.key).toBe('image-registry:gc-scheduler:leader');
    // A crash-recovery window, not a run-duration cover: the holder heartbeats for
    // as long as the GC runs, so the TTL only bounds how long a dead pod parks it.
    expect(opts.lock?.ttlMs).toBe(120_000);
    // The redis resolver must return the env lock client (not null).
    expect(opts.lock?.redis()).toBe(fakeLockClient);
  });

  it('honors REGISTRY_GC_LOCK_TTL_MS override', () => {
    process.env.REGISTRY_GC_ENABLED = 'true';
    process.env.REGISTRY_GC_LOCK_TTL_MS = '60000';

    startGcScheduler();

    expect(createScheduler.mock.calls[0][0].lock?.ttlMs).toBe(60000);
  });

  it('omits the lock (runs on every pod) when Redis is unconfigured', () => {
    process.env.REGISTRY_GC_ENABLED = 'true';
    createEnvRedisLock.mockReturnValueOnce(null);

    startGcScheduler();

    expect(createScheduler).toHaveBeenCalledTimes(1);
    expect(createScheduler.mock.calls[0][0].lock).toBeUndefined();
  });

  // Parsed like every other boolean knob (api-core envBool), not as the exact
  // string 'true': `REGISTRY_GC_ENABLED=1` used to leave the sweep silently off.
  it.each(['1', 'yes', 'TRUE'])('treats REGISTRY_GC_ENABLED=%s as enabled', (v) => {
    process.env.REGISTRY_GC_ENABLED = v;
    startGcScheduler();
    expect(createScheduler).toHaveBeenCalledTimes(1);
  });

  it('does nothing (no lock, no scheduler) when disabled', () => {
    delete process.env.REGISTRY_GC_ENABLED;

    startGcScheduler();

    expect(createEnvRedisLock).not.toHaveBeenCalled();
    expect(createScheduler).not.toHaveBeenCalled();
  });
});

// Anonymous-submission builds (`quarantine/*`) are
// removed 30 days after their build whether or not the operator opted in to the
// org sweep: the 30-day bound is a retention promise, not a preference.
describe('shutdown is runServer onShutdown, not a SIGTERM hook', () => {
  it('starting either scheduler registers no SIGTERM listener', () => {
    process.env.REGISTRY_GC_ENABLED = 'true';
    const before = process.listenerCount('SIGTERM');
    startGcScheduler();
    startQuarantineGcScheduler();
    expect(process.listenerCount('SIGTERM')).toBe(before);
  });

  it('the stop functions stop the running schedulers', () => {
    process.env.REGISTRY_GC_ENABLED = 'true';
    const stops = [jest.fn(), jest.fn()];
    createScheduler
      .mockReturnValueOnce({ start: jest.fn(), stop: stops[0] })
      .mockReturnValueOnce({ start: jest.fn(), stop: stops[1] });
    startGcScheduler();
    startQuarantineGcScheduler();
    stopGcScheduler();
    stopQuarantineGcScheduler();
    expect(stops[0]).toHaveBeenCalledTimes(1);
    expect(stops[1]).toHaveBeenCalledTimes(1);
  });
});

describe('startQuarantineGcScheduler', () => {
  it('runs even with REGISTRY_GC_ENABLED unset, under its own leader lock', async () => {
    delete process.env.REGISTRY_GC_ENABLED;

    startQuarantineGcScheduler();

    expect(createScheduler).toHaveBeenCalledTimes(1);
    const opts = createScheduler.mock.calls[0][0];
    expect(opts.name).toBe('quarantine-gc');
    expect(opts.lock?.key).toBe('image-registry:quarantine-gc:leader');
    expect(opts.lock?.key).not.toBe('image-registry:gc-scheduler:leader');
    await opts.run(liveRun());
    expect(runQuarantineGc).toHaveBeenCalledTimes(1);
  });

  it('has its own startup delay and lock TTL, not the opt-in org GC\'s', () => {
    process.env.REGISTRY_GC_STARTUP_DELAY_MS = '1';
    process.env.REGISTRY_GC_LOCK_TTL_MS = '2000';
    process.env.REGISTRY_QUARANTINE_GC_STARTUP_DELAY_MS = '4321';
    process.env.REGISTRY_QUARANTINE_GC_LOCK_TTL_MS = '98765';
    startQuarantineGcScheduler();
    const opts = createScheduler.mock.calls[0][0];
    expect(opts.startupDelayMs).toBe(4321);
    expect(opts.lock?.ttlMs).toBe(98_765);
    stopQuarantineGcScheduler();
  });

  it('hands a failed sweep to the scheduler, so no success is stamped and SchedulerJobStale can fire', async () => {
    // createScheduler catches and logs a throwing run; swallowing it HERE made
    // every failed sweep look like a success.
    startQuarantineGcScheduler();
    runQuarantineGc.mockRejectedValueOnce(new Error('registry down'));
    await expect(createScheduler.mock.calls[0][0].run(liveRun())).rejects.toThrow('registry down');
  });

  it('sweeps every 6h by default and honours REGISTRY_QUARANTINE_GC_INTERVAL_MS, capped at a day', () => {
    delete process.env.REGISTRY_QUARANTINE_GC_INTERVAL_MS;
    startQuarantineGcScheduler();
    expect(createScheduler.mock.calls[0][0].intervalMs).toBe(6 * 3_600_000);
    stopQuarantineGcScheduler();

    process.env.REGISTRY_QUARANTINE_GC_INTERVAL_MS = '600000';
    startQuarantineGcScheduler();
    expect(createScheduler.mock.calls[1][0].intervalMs).toBe(600_000);
    stopQuarantineGcScheduler();

    // Garbage falls back to the default; past a day clamps to a day (the 30-day retention bound).
    process.env.REGISTRY_QUARANTINE_GC_INTERVAL_MS = '6h';
    startQuarantineGcScheduler();
    expect(createScheduler.mock.calls[2][0].intervalMs).toBe(6 * 3_600_000);
    stopQuarantineGcScheduler();
    process.env.REGISTRY_QUARANTINE_GC_INTERVAL_MS = String(7 * 86_400_000);
    startQuarantineGcScheduler();
    expect(createScheduler.mock.calls[3][0].intervalMs).toBe(86_400_000);
  });

  it('is idempotent', () => {
    startQuarantineGcScheduler();
    startQuarantineGcScheduler();
    expect(createScheduler).toHaveBeenCalledTimes(1);
  });
});

// The org sweep's failures must reach the scheduler (SchedulerJobStale) and a
// counter (RegistryGcFailing) — a registry that is down must not look swept.
describe('org sweep storage invalidation', () => {
  it('leaves invalidation to the per-namespace GC (which does it only when it deleted something)', async () => {
    // A blanket invalidation of every org kicked off a concurrent re-measure of
    // the whole registry after every sweep, deletions or not.
    listRepositoriesUnderPrefix.mockResolvedValueOnce(['org-a/x', 'org-b/y']);
    await sweepOnceForTests(30);
    expect(runRegistryGc).toHaveBeenCalledTimes(2);
    expect(invalidateStorageCache).not.toHaveBeenCalled();
  });
});

// The scheduler aborts a cycle's signal when its leader lock is lost (another
// pod may now be sweeping) or the pod is shutting down. A destructive sweep that
// ignored it kept deleting alongside the new leader, or until SIGKILL cut it off
// between an index and its children.
describe('sweeps honour the scheduler\'s abort signal', () => {
  it('the org sweep hands the signal to each namespace and starts no namespace after it fires', async () => {
    listRepositoriesUnderPrefix.mockResolvedValueOnce(['org-a/x', 'org-b/y']);
    const controller = new AbortController();
    runRegistryGc.mockImplementationOnce(async () => {
      controller.abort('lock lost');
      return { candidates: 0, deleted: 0, reposScanned: 1, companionsDeleted: 0, failedRepos: 0 };
    });
    await sweepOnceForTests(30, controller.signal);
    expect(runRegistryGc).toHaveBeenCalledTimes(1);
    expect(runRegistryGc.mock.calls[0][0]).toMatchObject({ prefix: 'org-a/', signal: controller.signal });
  });

  it('both schedulers pass the cycle\'s signal to their sweep', async () => {
    process.env.REGISTRY_GC_ENABLED = 'true';
    startGcScheduler();
    startQuarantineGcScheduler();
    const byName = new Map(createScheduler.mock.calls.map((c) => [c[0].name, c[0]]));
    const run = liveRun();
    await byName.get('quarantine-gc')!.run(run);
    expect(runQuarantineGc).toHaveBeenCalledWith({ signal: run.signal });
    listRepositoriesUnderPrefix.mockResolvedValueOnce(['org-a/x']);
    await byName.get('gc-scheduler')!.run(run);
    expect(runRegistryGc.mock.calls[0][0]).toMatchObject({ signal: run.signal });
  });
});

describe('org sweep failure visibility', () => {
  it('throws, and counts, when the catalog cannot be listed', async () => {
    listRepositoriesUnderPrefix.mockRejectedValueOnce(new Error('registry down'));
    await expect(sweepOnceForTests(30)).rejects.toThrow(/catalog listing failed/);
    expect(incCounter).toHaveBeenCalledWith('registry_gc_failed_total', { stage: 'catalog' });
  });

  it('throws when EVERY namespace failed', async () => {
    listRepositoriesUnderPrefix.mockResolvedValueOnce(['org-a/x', 'org-b/y']);
    runRegistryGc.mockRejectedValue(new Error('boom'));
    await expect(sweepOnceForTests(30)).rejects.toThrow(/every namespace failed/);
    expect(incCounter).toHaveBeenCalledWith('registry_gc_failed_total', { stage: 'namespace' });
    runRegistryGc.mockReset();
  });

  it('counts a namespace none of whose repositories could be walked as failed', async () => {
    listRepositoriesUnderPrefix.mockResolvedValueOnce(['org-a/x']);
    runRegistryGc.mockResolvedValueOnce({ candidates: 0, deleted: 0, reposScanned: 2, companionsDeleted: 0, failedRepos: 2 });
    await expect(sweepOnceForTests(30)).rejects.toThrow(/every namespace failed/);
  });

  it('completes (stamping success) when only SOME namespaces failed — those are counted', async () => {
    listRepositoriesUnderPrefix.mockResolvedValueOnce(['org-a/x', 'org-b/y']);
    runRegistryGc
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce({ candidates: 1, deleted: 1, reposScanned: 1, companionsDeleted: 2, failedRepos: 0 });
    await expect(sweepOnceForTests(30)).resolves.toBeUndefined();
    expect(incCounter).toHaveBeenCalledWith('registry_gc_failed_total', { stage: 'namespace' });
  });
});

// Every org sweep leaves ONE run record summing its namespaces, whatever its
// outcome, so the GC status view can show what the scheduler did.
describe('org sweep run history', () => {
  const result = (over: Partial<FakeGcResult> = {}): FakeGcResult => ({
    candidates: 0, deleted: 0, reposScanned: 1, companionsDeleted: 0, failedRepos: 0, ...over,
  });

  it('records one scheduled record summing every namespace (bytesFreed not measured)', async () => {
    listRepositoriesUnderPrefix.mockResolvedValueOnce(['org-a/x', 'org-a/y', 'org-b/z']);
    runRegistryGc
      .mockResolvedValueOnce(result({ reposScanned: 2, candidates: 3, deleted: 2, companionsDeleted: 1 }))
      .mockResolvedValueOnce(result({ reposScanned: 1, candidates: 4, deleted: 4, companionsDeleted: 2 }));
    await sweepOnceForTests(21);
    const runs = await listGcRuns();
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      trigger: 'scheduled',
      prefix: 'org-*',
      dryRun: false,
      maxAgeDays: 21,
      by: { id: 'system' },
      reposScanned: 3,
      candidates: 7,
      manifestsDeleted: 6,
      companionsDeleted: 3,
      bytesFreed: null,
      outcome: 'success',
    });
    expect(runs[0].error).toBeUndefined();
  });

  it('records a sweep with no org namespaces as a successful empty run', async () => {
    listRepositoriesUnderPrefix.mockResolvedValueOnce([]);
    await sweepOnceForTests(30);
    expect((await listGcRuns())[0]).toMatchObject({ outcome: 'success', reposScanned: 0 });
  });

  it('is partial when some namespaces (or some repositories) failed', async () => {
    listRepositoriesUnderPrefix.mockResolvedValueOnce(['org-a/x', 'org-b/y']);
    runRegistryGc
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(result({ candidates: 1, deleted: 1 }));
    await sweepOnceForTests(30);
    expect((await listGcRuns())[0]).toMatchObject({ outcome: 'partial', manifestsDeleted: 1 });

    listRepositoriesUnderPrefix.mockResolvedValueOnce(['org-a/x']);
    runRegistryGc.mockResolvedValueOnce(result({ reposScanned: 3, failedRepos: 1 }));
    await sweepOnceForTests(30);
    expect((await listGcRuns())[0].outcome).toBe('partial');
  });

  it('is failed, with the error, when the catalog listing throws', async () => {
    listRepositoriesUnderPrefix.mockRejectedValueOnce(new Error('registry down'));
    await expect(sweepOnceForTests(30)).rejects.toThrow();
    const [rec] = await listGcRuns();
    expect(rec.outcome).toBe('failed');
    expect(rec.error).toMatch(/catalog listing failed: registry down/);
  });

  it('is failed when every namespace failed', async () => {
    listRepositoriesUnderPrefix.mockResolvedValueOnce(['org-a/x', 'org-b/y']);
    runRegistryGc.mockRejectedValueOnce(new Error('boom')).mockRejectedValueOnce(new Error('boom'));
    await expect(sweepOnceForTests(30)).rejects.toThrow(/every namespace failed/);
    expect((await listGcRuns())[0]).toMatchObject({ outcome: 'failed', error: expect.stringMatching(/every namespace failed/) });
  });

  it('is aborted when the signal fires mid-sweep, keeping the partial sums', async () => {
    listRepositoriesUnderPrefix.mockResolvedValueOnce(['org-a/x', 'org-b/y']);
    const controller = new AbortController();
    runRegistryGc.mockImplementationOnce(async () => {
      controller.abort('lock lost');
      return result({ deleted: 2, candidates: 2 });
    });
    await sweepOnceForTests(30, controller.signal);
    expect((await listGcRuns())[0]).toMatchObject({ outcome: 'aborted', manifestsDeleted: 2 });
  });

  it('is aborted when a namespace run reports it stopped on the signal', async () => {
    listRepositoriesUnderPrefix.mockResolvedValueOnce(['org-a/x']);
    runRegistryGc.mockResolvedValueOnce({ ...result(), aborted: true } as FakeGcResult);
    await sweepOnceForTests(30);
    expect((await listGcRuns())[0].outcome).toBe('aborted');
  });

  it('a failing history store does not fail the sweep', async () => {
    setGcHistoryStoreForTests({ push: async () => { throw new Error('redis down'); }, list: async () => [] });
    listRepositoriesUnderPrefix.mockResolvedValueOnce(['org-a/x']);
    runRegistryGc.mockResolvedValueOnce(result());
    await expect(sweepOnceForTests(30)).resolves.toBeUndefined();
  });
});
