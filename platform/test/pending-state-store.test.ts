// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `createPendingStateStore().putIfAbsent` is the SAML replay guard
 * (helpers/pending-state-store.ts). It must be ATOMIC and FAIL CLOSED: with
 * Redis configured the fleet shares one replay record, so a Redis error answers
 * "already claimed" instead of falling back to a pod-local map the other
 * replicas cannot see. The local map is the store only when Redis is unset.
 */

import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';

let redis: { set: jest.Mock } | null = null;
jest.unstable_mockModule('../src/utils/redis-client.js', () => ({ getRedisClient: async () => redis }));

const { createPendingStateStore, PENDING_STATE_UNAVAILABLE, PENDING_STATE_FULL } = await import('../src/helpers/pending-state-store.js');

const store = () => createPendingStateStore<{ n: number }>({ prefix: 't:', ttlMs: 60_000, cleanupIntervalMs: 60_000, maxEntries: 100 });

beforeEach(() => { redis = null; });

describe('putIfAbsent — replay guard', () => {
  it('claims once through Redis (SET NX), refusing the second claimant', async () => {
    const set = jest.fn<(...a: unknown[]) => Promise<unknown>>().mockResolvedValueOnce('OK').mockResolvedValueOnce(null);
    redis = { set } as never;
    const s = store();
    await expect(s.putIfAbsent('id-1', { n: 1 })).resolves.toBe(true);
    await expect(s.putIfAbsent('id-1', { n: 1 })).resolves.toBe(false);
    expect(set).toHaveBeenCalledWith('t:id-1', JSON.stringify({ n: 1 }), 'PX', 60_000, 'NX');
  });

  it('FAILS CLOSED on a Redis error — never the pod-local map', async () => {
    redis = { set: jest.fn<(...a: unknown[]) => Promise<unknown>>().mockRejectedValue(new Error('down')) } as never;
    const s = store();
    await expect(s.putIfAbsent('id-1', { n: 1 })).resolves.toBe(false);
    // Nothing leaked into the local map: once Redis is gone entirely, the id is
    // still unclaimed there.
    redis = null;
    await expect(s.putIfAbsent('id-1', { n: 1 })).resolves.toBe(true);
  });

  it('uses the local map only when Redis is not configured', async () => {
    const s = store();
    await expect(s.putIfAbsent('id-2', { n: 2 })).resolves.toBe(true);
    await expect(s.putIfAbsent('id-2', { n: 2 })).resolves.toBe(false);
    s._stopSweepForTests();
  });
});

describe('put — production fails closed', () => {
  const prevEnv = process.env.NODE_ENV;
  afterEach(() => { process.env.NODE_ENV = prevEnv; });

  it('THROWS PENDING_STATE_UNAVAILABLE on a Redis error in production — never the pod-local map', async () => {
    process.env.NODE_ENV = 'production';
    redis = { set: jest.fn<(...a: unknown[]) => Promise<unknown>>().mockRejectedValue(new Error('down')) } as never;
    const s = store();
    await expect(s.put('st-1', { n: 1 })).rejects.toThrow(PENDING_STATE_UNAVAILABLE);
    // Nothing was written locally.
    redis = null;
    process.env.NODE_ENV = 'test';
    await expect(s.consume('st-1')).resolves.toBeNull();
    s._stopSweepForTests();
  });

  it('THROWS in production when no Redis client exists at all', async () => {
    process.env.NODE_ENV = 'production';
    const s = store();
    await expect(s.put('st-2', { n: 2 })).rejects.toThrow(PENDING_STATE_UNAVAILABLE);
    s._stopSweepForTests();
  });

  it('putIfAbsent refuses in production when no Redis client exists', async () => {
    process.env.NODE_ENV = 'production';
    const s = store();
    await expect(s.putIfAbsent('id-3', { n: 3 })).resolves.toBe(false);
    s._stopSweepForTests();
  });

  it('outside production a Redis error on put still falls back locally (same-pod callback works)', async () => {
    process.env.NODE_ENV = 'test';
    redis = { set: jest.fn<(...a: unknown[]) => Promise<unknown>>().mockRejectedValue(new Error('down')) } as never;
    const s = store();
    await s.put('st-4', { n: 4 });
    redis = null;
    await expect(s.consume('st-4')).resolves.toEqual({ n: 4 });
    s._stopSweepForTests();
  });
});

describe('increment — atomic counter (device-flow poll ceiling)', () => {
  it('counts every concurrent call in the local map (no lost increments)', async () => {
    const s = store();
    const counts = await Promise.all(Array.from({ length: 20 }, () => s.increment('c-1', 60_000)));
    expect([...counts].sort((a, b) => a - b)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    s._stopSweepForTests();
  });

  it('increments in ONE server-side step through Redis (INCR + PEXPIRE on first use)', async () => {
    const evalFn = jest.fn<(...a: unknown[]) => Promise<unknown>>().mockResolvedValue(3);
    redis = { set: jest.fn(), eval: evalFn } as never;
    const s = store();
    await expect(s.increment('c-2', 5_000)).resolves.toBe(3);
    expect(evalFn).toHaveBeenCalledWith(expect.stringContaining('INCR'), 1, 't:c-2', 5_000);
  });

  it('THROWS PENDING_STATE_UNAVAILABLE in production when Redis cannot count', async () => {
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      redis = { set: jest.fn(), eval: jest.fn<(...a: unknown[]) => Promise<unknown>>().mockRejectedValue(new Error('down')) } as never;
      await expect(store().increment('c-3', 5_000)).rejects.toThrow(PENDING_STATE_UNAVAILABLE);
    } finally {
      process.env.NODE_ENV = prevEnv;
    }
  });
});

/**
 * A full in-memory fallback (Redis-less deployments). The default EVICTS the
 * oldest tenth — right for a CSRF `state`, where losing an abandoned flow costs
 * nothing — but wrong where every entry is a live ceremony someone is in the
 * middle of (a passkey sign-in) or a replay record (a SAML assertion id), so
 * those stores opt into REFUSING: `put` throws PENDING_STATE_FULL and
 * `putIfAbsent` answers "already claimed", while expired entries are always
 * swept first so a map full of dead entries still accepts.
 */
describe('a full in-memory fallback', () => {
  const small = (whenFull?: 'evict' | 'refuse') => createPendingStateStore<{ n: number }>({
    prefix: 'f:', ttlMs: 60_000, cleanupIntervalMs: 60_000, maxEntries: 3, ...(whenFull ? { whenFull } : {}),
  });

  it('evicts the oldest by default', async () => {
    const s = small();
    for (let i = 0; i < 4; i += 1) await s.put(`k${i}`, { n: i });
    await expect(s.peek('k0')).resolves.toBeNull();
    await expect(s.peek('k3')).resolves.toEqual({ n: 3 });
    s._stopSweepForTests();
  });

  it('with whenFull: refuse, keeps every live entry and refuses the new one', async () => {
    const s = small('refuse');
    for (let i = 0; i < 3; i += 1) await s.put(`k${i}`, { n: i });
    await expect(s.put('k3', { n: 3 })).rejects.toThrow(PENDING_STATE_FULL);
    await expect(s.putIfAbsent('k4', { n: 4 })).resolves.toBe(false);
    for (let i = 0; i < 3; i += 1) await expect(s.peek(`k${i}`)).resolves.toEqual({ n: i });
    s._stopSweepForTests();
  });

  it('with whenFull: refuse, sweeps expired entries before deciding it is full', async () => {
    const s = small('refuse');
    for (let i = 0; i < 3; i += 1) await s.put(`k${i}`, { n: i }, 1);
    await new Promise((r) => setTimeout(r, 5));
    await expect(s.put('fresh', { n: 9 })).resolves.toBeUndefined();
    await expect(s.peek('fresh')).resolves.toEqual({ n: 9 });
    s._stopSweepForTests();
  });

  it('overwriting an existing key is not a new entry, even when full', async () => {
    const s = small('refuse');
    for (let i = 0; i < 3; i += 1) await s.put(`k${i}`, { n: i });
    await expect(s.put('k1', { n: 10 })).resolves.toBeUndefined();
    s._stopSweepForTests();
  });
});

/**
 * `consume` is what makes a ceremony / CSRF state single-use, so two
 * concurrent redemptions of the same key must yield exactly ONE value — on a
 * client with atomic GETDEL and on one without it (where GET then DEL is two
 * round trips, and only the caller whose DEL removed the key may have it).
 */
describe('consume — exactly once under concurrency', () => {
  /** A Redis fake whose GETs both land before either DEL (the race window). */
  function racingRedis(withGetdel: boolean) {
    const data = new Map<string, string>([['t:k', JSON.stringify({ n: 1 })]]);
    let gets = 0;
    let release!: () => void;
    const bothRead = new Promise<void>((r) => { release = r; });
    return {
      set: jest.fn(),
      get: async (k: string) => {
        const v = data.get(k) ?? null;
        gets += 1;
        if (gets === 2) release();
        await bothRead;
        return v;
      },
      del: async (k: string) => (data.delete(k) ? 1 : 0),
      ...(withGetdel ? { getdel: async (k: string) => { const v = data.get(k) ?? null; data.delete(k); return v; } } : {}),
    };
  }

  it.each([['with GETDEL', true], ['without GETDEL (GET then DEL)', false]])('%s', async (_label, withGetdel) => {
    redis = racingRedis(withGetdel) as never;
    const s = store();
    const results = await Promise.all([s.consume('k'), s.consume('k')]);
    expect(results.filter((r) => r !== null)).toEqual([{ n: 1 }]);
    s._stopSweepForTests();
  });

  it('in the local map', async () => {
    const s = store();
    await s.put('k', { n: 1 });
    const results = await Promise.all([s.consume('k'), s.consume('k')]);
    expect(results.filter((r) => r !== null)).toEqual([{ n: 1 }]);
    s._stopSweepForTests();
  });
});
