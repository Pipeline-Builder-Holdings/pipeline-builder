// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * utils/delivery-claim.ts — the cross-replica at-most-once claim for alert
 * deliveries: one Redis `SET NX PX`, falling back to an in-process window
 * (never refusing) when Redis is missing or failing.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';

let redis: { set: jest.Mock<(...a: unknown[]) => Promise<unknown>>; del: jest.Mock<(...a: unknown[]) => Promise<number>> } | undefined;
jest.unstable_mockModule('../src/utils/redis-client.js', () => ({ getRedisClient: async () => redis }));

const { claimDelivery, releaseDelivery, resetLocalDeliveryClaims } = await import('../src/utils/delivery-claim.js');

beforeEach(() => {
  resetLocalDeliveryClaims();
  const held = new Set<string>();
  redis = {
    set: jest.fn(async (key: unknown, _v: unknown, _px: unknown, _ttl: unknown, _nx: unknown) => {
      if (held.has(key as string)) return null;
      held.add(key as string);
      return 'OK';
    }),
    del: jest.fn(async (key: unknown) => (held.delete(key as string) ? 1 : 0)),
  };
});

describe('claimDelivery', () => {
  it('claims once through Redis SET NX PX, shared by every replica', async () => {
    await expect(claimDelivery('fp:firing:t0:d1', 600_000)).resolves.toBe(true);
    await expect(claimDelivery('fp:firing:t0:d1', 600_000)).resolves.toBe(false);
    expect(redis!.set).toHaveBeenCalledWith('ops-center:alert-claim:fp:firing:t0:d1', expect.any(String), 'PX', 600_000, 'NX');
  });

  it('release gives the claim back so a retry delivers', async () => {
    await claimDelivery('k', 1000);
    await releaseDelivery('k');
    await expect(claimDelivery('k', 1000)).resolves.toBe(true);
  });

  it('falls back to the in-process window when Redis is missing or throws — never refuses', async () => {
    redis = undefined;
    await expect(claimDelivery('a', 1000)).resolves.toBe(true);
    await expect(claimDelivery('a', 1000)).resolves.toBe(false);
    redis = { set: jest.fn(async () => { throw new Error('down'); }), del: jest.fn(async () => 0) };
    await expect(claimDelivery('b', 1000)).resolves.toBe(true);
    await expect(claimDelivery('b', 1000)).resolves.toBe(false);
  });

  it('expires an in-process claim after its window', async () => {
    redis = undefined;
    await claimDelivery('c', 1000, 0);
    await expect(claimDelivery('c', 1000, 500)).resolves.toBe(false);
    await expect(claimDelivery('c', 1000, 1001)).resolves.toBe(true);
  });
});
