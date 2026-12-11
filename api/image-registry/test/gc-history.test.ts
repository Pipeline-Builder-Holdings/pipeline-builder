// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Tests for services/gc-history: the capped record of registry GC runs (manual
 * and scheduled) the read-only `GET /api/admin/gc/status` serves.
 *
 *  - Redis-less, it keeps the newest {@link GC_HISTORY_CAP} runs in process;
 *  - with Redis, it is a capped list (LPUSH + LTRIM, no TTL) under one key;
 *  - a store failure never fails the GC run that is being recorded.
 */

import { jest, describe, it, expect, beforeEach, afterAll } from '@jest/globals';
import { apiCoreMock } from './helpers/mock-api-core.js';

const createEnvRedisClient = jest.fn<(label: string) => unknown>(() => null);
jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({ createEnvRedisClient }));

const {
  GC_HISTORY_CAP, GC_HISTORY_KEY, gcOutcome, listGcRuns, recordGcRun, setGcHistoryStoreForTests,
} = await import('../src/services/gc-history.js');
type GcRunRecord = import('../src/services/gc-history.js').GcRunRecord;

function run(n: number, over: Partial<GcRunRecord> = {}): GcRunRecord {
  return {
    id: `run-${n}`,
    trigger: 'manual',
    prefix: 'org-acme/',
    dryRun: false,
    maxAgeDays: 30,
    startedAt: new Date(1_700_000_000_000 + n * 1000).toISOString(),
    finishedAt: new Date(1_700_000_000_500 + n * 1000).toISOString(),
    by: { id: 'u1' },
    reposScanned: 1,
    candidates: 0,
    manifestsDeleted: 0,
    companionsDeleted: 0,
    bytesFreed: null,
    outcome: 'success',
    ...over,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  createEnvRedisClient.mockReturnValue(null);
  setGcHistoryStoreForTests(null);
});

afterAll(() => setGcHistoryStoreForTests(null));

describe('in-process fallback (no Redis)', () => {
  it('returns runs newest first', async () => {
    await recordGcRun(run(1));
    await recordGcRun(run(2));
    const runs = await listGcRuns();
    expect(runs.map((r) => r.id)).toEqual(['run-2', 'run-1']);
    expect(createEnvRedisClient).toHaveBeenCalledWith('gc-history');
  });

  it(`keeps only the newest ${50} runs`, async () => {
    expect(GC_HISTORY_CAP).toBe(50);
    for (let i = 1; i <= 60; i++) await recordGcRun(run(i));
    const runs = await listGcRuns();
    expect(runs).toHaveLength(50);
    expect(runs[0].id).toBe('run-60');
    expect(runs[49].id).toBe('run-11');
  });

  it('honours a smaller read limit', async () => {
    for (let i = 1; i <= 5; i++) await recordGcRun(run(i));
    expect((await listGcRuns(2)).map((r) => r.id)).toEqual(['run-5', 'run-4']);
  });
});

describe('Redis store', () => {
  it('LPUSHes the JSON record and LTRIMs to the cap, with no TTL; reads with LRANGE', async () => {
    const list: string[] = [];
    const redis = {
      lpush: jest.fn(async (_k: string, v: string) => list.unshift(v)),
      ltrim: jest.fn(async (_k: string, start: number, stop: number) => { list.splice(stop + 1); void start; return 'OK'; }),
      lrange: jest.fn(async (_k: string, start: number, stop: number) => list.slice(start, stop + 1)),
      expire: jest.fn(),
      set: jest.fn(),
    };
    createEnvRedisClient.mockReturnValue(redis);
    setGcHistoryStoreForTests(null);

    await recordGcRun(run(1));
    await recordGcRun(run(2));
    expect(redis.lpush).toHaveBeenCalledWith(GC_HISTORY_KEY, JSON.stringify(run(1)));
    expect(redis.ltrim).toHaveBeenCalledWith(GC_HISTORY_KEY, 0, GC_HISTORY_CAP - 1);
    expect(redis.expire).not.toHaveBeenCalled();
    expect(redis.set).not.toHaveBeenCalled();
    expect(GC_HISTORY_KEY).toBe('image-registry:gc-history');

    const runs = await listGcRuns(20);
    expect(redis.lrange).toHaveBeenCalledWith(GC_HISTORY_KEY, 0, 19);
    expect(runs.map((r) => r.id)).toEqual(['run-2', 'run-1']);
  });

  it('skips an unparseable entry instead of failing the read', async () => {
    const redis = { lpush: jest.fn(), ltrim: jest.fn(), lrange: jest.fn(async () => ['{not json', JSON.stringify(run(3))]) };
    createEnvRedisClient.mockReturnValue(redis);
    setGcHistoryStoreForTests(null);
    expect((await listGcRuns()).map((r) => r.id)).toEqual(['run-3']);
  });
});

describe('fail-soft writes', () => {
  it('a store that throws on write does not fail recordGcRun', async () => {
    setGcHistoryStoreForTests({
      push: async () => { throw new Error('redis down'); },
      list: async () => [],
    });
    await expect(recordGcRun(run(1))).resolves.toBeUndefined();
  });

  it('a read failure propagates (the status route answers 503)', async () => {
    setGcHistoryStoreForTests({
      push: async () => undefined,
      list: async () => { throw new Error('redis down'); },
    });
    await expect(listGcRuns()).rejects.toThrow('redis down');
  });
});

describe('gcOutcome', () => {
  it('maps a GC result to success / partial / failed / aborted', () => {
    expect(gcOutcome({ reposScanned: 2, failedRepos: 0 })).toBe('success');
    expect(gcOutcome({ reposScanned: 0, failedRepos: 0 })).toBe('success');
    expect(gcOutcome({ reposScanned: 2, failedRepos: 1 })).toBe('partial');
    expect(gcOutcome({ reposScanned: 2, failedRepos: 2 })).toBe('failed');
    expect(gcOutcome({ reposScanned: 2, failedRepos: 0, aborted: true })).toBe('aborted');
  });
});
