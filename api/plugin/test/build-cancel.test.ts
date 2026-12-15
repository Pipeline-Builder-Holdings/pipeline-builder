// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The cancel flag a running plugin build polls for (queue/build-cancel.ts):
 * keyed per tier queue, set by the cancel route, seen by the worker's watch,
 * which aborts its signal and throws a terminal BuildCancelledError.
 */

import { describe, it, expect, jest } from '@jest/globals';

const { buildCancelKey, requestBuildCancel, buildCancelRequested, watchBuildCancel, BuildCancelledError } = await import('../src/queue/build-cancel.js');
const { UnrecoverableError } = await import('bullmq');

function fakeRedis() {
  const keys = new Map<string, string>();
  return {
    keys,
    set: jest.fn(async (k: string, v: string, _mode: 'EX', _seconds: number) => { keys.set(k, v); return 'OK'; }),
    exists: jest.fn(async (k: string) => (keys.has(k) ? 1 : 0)),
  };
}

describe('build cancel flag', () => {
  it('is keyed by queue AND job id (ids collide across tier queues), with a TTL', async () => {
    const redis = fakeRedis();
    await requestBuildCancel(redis, 'plugin-build-pro', '7', 'user-1');
    expect(redis.set).toHaveBeenCalledWith(buildCancelKey('plugin-build-pro', '7'), 'user-1', 'EX', expect.any(Number));
    expect(await buildCancelRequested(redis, 'plugin-build-pro', '7')).toBe(true);
    expect(await buildCancelRequested(redis, 'plugin-build-developer', '7')).toBe(false);
  });

  it('a watch aborts its signal once the flag is set, and check() then throws a terminal cancel', async () => {
    jest.useFakeTimers();
    try {
      const redis = fakeRedis();
      const watch = watchBuildCancel(redis, 'q', '1', 1_000);
      await expect(watch.check()).resolves.toBeUndefined();
      await requestBuildCancel(redis, 'q', '1', 'u');
      await jest.advanceTimersByTimeAsync(1_000);
      expect(watch.signal.aborted).toBe(true);
      const err = await watch.check().catch((e: unknown) => e);
      expect(err).toBeInstanceOf(BuildCancelledError);
      expect(err).toBeInstanceOf(UnrecoverableError);
      expect(err).toMatchObject({ code: 'PLUGIN_BUILD_CANCELLED', statusCode: 409 });
      watch.stop();
    } finally {
      jest.useRealTimers();
    }
  });

  it('a Redis error never cancels a build', async () => {
    const redis = { set: jest.fn(async () => 'OK'), exists: jest.fn(async () => { throw new Error('redis down'); }) };
    const watch = watchBuildCancel(redis, 'q', '1', 60_000);
    await expect(watch.check()).resolves.toBeUndefined();
    expect(watch.signal.aborted).toBe(false);
    watch.stop();
  });
});
