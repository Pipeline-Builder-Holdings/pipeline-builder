// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `apiCoreConfig`'s knobs moved out of module constants: each is read from its
 * env var, defaulted when unset, and a malformed / out-of-range value is
 * recorded for `assertEnvValid`. Every leaf is read once, on first access, so
 * each case loads a fresh module graph.
 */

import { afterEach, describe, expect, it, jest } from '@jest/globals';

const KNOBS: Array<[string, (c: any) => number, number, string, number]> = [
  ['EVENT_BUS_STREAM_MAXLEN', (c) => c.eventBus.streamMaxLen, 100_000, '5000', 5000],
  ['EVENT_BUS_BATCH_SIZE', (c) => c.eventBus.batchSize, 16, '32', 32],
  ['EVENT_BUS_BLOCK_MS', (c) => c.eventBus.blockMs, 5000, '1000', 1000],
  ['EVENT_BUS_MIN_IDLE_MS', (c) => c.eventBus.minIdleMs, 60_000, '30000', 30_000],
  ['EVENT_BUS_MAX_DELIVERIES', (c) => c.eventBus.maxDeliveries, 10, '3', 3],
  ['EVENT_BUS_LAG_CHECK_INTERVAL_MS', (c) => c.eventBus.lagCheckIntervalMs, 60_000, '15000', 15_000],
  ['AUDIT_SPOOL_MAX_DEPTH', (c) => c.auditSpool.maxDepth, 10_000, '50000', 50_000],
  ['AUDIT_SPOOL_STALE_OWNER_MS', (c) => c.auditSpool.staleOwnerMs, 600_000, '120000', 120_000],
  ['AUDIT_SPOOL_DRAIN_INTERVAL_MS', (c) => c.auditSpool.drainIntervalMs, 30_000, '5000', 5000],
  ['LEADER_LOCK_DEFAULT_TTL_MS', (c) => c.leaderLock.defaultTtlMs, 120_000, '300000', 300_000],
  ['LEADER_LOCK_READY_TIMEOUT_MS', (c) => c.leaderLock.readyTimeoutMs, 10_000, '2000', 2000],
  ['REDIS_REQUEST_READY_TIMEOUT_MS', (c) => c.redis.requestReadyTimeoutMs, 2000, '500', 500],
  ['API_KEY_EXCHANGE_CACHE_MAX', (c) => c.apiKeyExchange.cacheMax, 1000, '200', 200],
  ['API_KEY_EXCHANGE_NEGATIVE_TTL_MS', (c) => c.apiKeyExchange.negativeTtlMs, 30_000, '0', 0],
  ['QUOTA_INCREMENT_FLUSH_CONCURRENCY', (c) => c.quota.incrementFlushConcurrency, 8, '2', 2],
  ['HTTP_CLIENT_MAX_RATE_LIMIT_RETRIES', (c) => c.httpClient.maxRateLimitRetries, 4, '1', 1],
  ['HTTP_CLIENT_MAX_RETRY_AFTER_MS', (c) => c.httpClient.maxRetryAfterMs, 60_000, '10000', 10_000],
];

async function fresh() {
  jest.resetModules();
  const { apiCoreConfig } = await import('../src/config.js');
  const { envProblems } = await import('../src/utils/env.js');
  return { cfg: apiCoreConfig, problems: envProblems };
}

afterEach(() => {
  for (const [name] of KNOBS) delete process.env[name];
});

describe('apiCoreConfig', () => {
  it.each(KNOBS)('%s defaults when unset', async (_name, get, def) => {
    const { cfg } = await fresh();
    expect(get(cfg)).toBe(def);
  });

  it.each(KNOBS)('%s is read from the environment', async (name, get, _def, raw, want) => {
    process.env[name] = raw;
    const { cfg } = await fresh();
    expect(get(cfg)).toBe(want);
  });

  it.each(KNOBS)('%s rejects garbage (recorded for the start-up check)', async (name, get, def) => {
    process.env[name] = 'garbage';
    const { cfg, problems } = await fresh();
    expect(get(cfg)).toBe(def);
    expect(problems().get(name)).toMatch(/not an integer/);
  });

  // Node's setTimeout/setInterval treat a delay past 2^31-1 ms as 1 ms (with a
  // TimeoutOverflowWarning), so a "30 day" timeout or interval would fire at
  // once: every internal call timing out instantly, a drain loop spinning.
  it.each([
    ['HTTP_CLIENT_TIMEOUT_MS', (c: any) => c.httpClient.timeoutMs],
    ['HTTP_CLIENT_RETRY_DELAY_MS', (c: any) => c.httpClient.retryDelayMs],
    ['HTTP_CLIENT_MAX_RETRY_AFTER_MS', (c: any) => c.httpClient.maxRetryAfterMs],
    ['QUOTA_CHECK_TIMEOUT_MS', (c: any) => c.quota.checkTimeoutMs],
    ['QUOTA_SERVICE_TIMEOUT_MS', (c: any) => c.quota.requestTimeoutMs],
    ['COMPLIANCE_VALIDATE_TIMEOUT_MS', (c: any) => c.compliance.validateTimeoutMs],
    ['AUDIT_SPOOL_DRAIN_INTERVAL_MS', (c: any) => c.auditSpool.drainIntervalMs],
    ['LEADER_LOCK_DEFAULT_TTL_MS', (c: any) => c.leaderLock.defaultTtlMs],
    ['LEADER_LOCK_READY_TIMEOUT_MS', (c: any) => c.leaderLock.readyTimeoutMs],
    ['REDIS_REQUEST_READY_TIMEOUT_MS', (c: any) => c.redis.requestReadyTimeoutMs],
  ])('%s past the Node timer ceiling is recorded and clamped', async (name, get) => {
    process.env[name] = '3000000000';
    try {
      const { cfg, problems } = await fresh();
      expect(get(cfg)).toBe(2_147_483_647);
      expect(problems().get(name)).toMatch(/outside the allowed range/);
    } finally {
      delete process.env[name];
    }
  });

  // BLOCK 0 is "block forever" to XREADGROUP: the consumer would never reclaim,
  // dead-letter or stop. A min-idle of 0 lets every consumer steal a peer's
  // in-flight entries on each pass, so a slow-but-healthy handler's entry is
  // redelivered concurrently and dead-lettered after maxDeliveries passes.
  // An org's AI switch-off must take effect within the same 5 minutes a
  // cleared key does (ORG_AI_KEY_TTL_MS), not whenever a long TTL lapses.
  it.each([
    ['EVENT_BUS_BLOCK_MS', '0', (c: any) => c.eventBus.blockMs, 1],
    ['EVENT_BUS_MIN_IDLE_MS', '0', (c: any) => c.eventBus.minIdleMs, 1000],
    ['ORG_AI_ACCESS_TTL_MS', '86400000', (c: any) => c.orgAi.accessTtlMs, 300_000],
  ])('%s=%s is recorded and clamped', async (name, raw, get, want) => {
    process.env[name] = raw;
    try {
      const { cfg, problems } = await fresh();
      expect(get(cfg)).toBe(want);
      expect(problems().get(name)).toMatch(/outside the allowed range/);
    } finally {
      delete process.env[name];
    }
  });

  it('records a leader-lock TTL below its 1 s floor', async () => {
    process.env.LEADER_LOCK_DEFAULT_TTL_MS = '10';
    const { cfg, problems } = await fresh();
    expect(cfg.leaderLock.defaultTtlMs).toBe(1000);
    expect(problems().get('LEADER_LOCK_DEFAULT_TTL_MS')).toMatch(/outside the allowed range/);
  });
});
