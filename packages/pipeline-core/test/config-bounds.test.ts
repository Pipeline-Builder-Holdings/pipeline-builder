// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * pipeline-core's config sections have lower bounds: a `PORT` outside 1-65535,
 * or a zero / negative timeout, limiter budget, pool or batch size, is nonsense
 * — recorded, so the start-up `assertEnvValid` refuses the boot naming it.
 * `readEveryPipelineCoreSetting` loads every section (they load lazily, on
 * first `Config.get`), so a bad value in a section first read after start-up
 * is in that check too.
 */

import { jest, describe, it, expect, afterEach } from '@jest/globals';
import { apiCoreMock } from './helpers/mock-api-core.js';

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock());

const { Config, readEveryPipelineCoreSetting } = await import('../src/config/app-config.js');
const { loadServerConfig, loadRateLimitConfig } = await import('../src/config/server-config.js');
const { loadPluginBuildConfig, loadDockerConfig, loadDatabaseConfig } = await import('../src/config/infrastructure-config.js');
const { envProblems, resetEnvProblems, assertEnvValid } = await import('@pipeline-builder/api-core');

const BAD = {
  PORT: '0',
  TRUST_PROXY: '-1',
  HTTP_CLIENT_TIMEOUT_MS: '0',
  HTTP_CLIENT_MAX_RETRIES: '-1',
  HTTP_CLIENT_RETRY_DELAY_MS: '-1',
  SSE_MAX_CLIENTS_PER_REQUEST: '0',
  SSE_CLIENT_TIMEOUT_MS: '0',
  SSE_CLEANUP_INTERVAL_MS: '0',
  LIMITER_MAX: '0',
  LIMITER_WINDOW_MS: '-1',
  PLUGIN_BUILD_MAX_ATTEMPTS: '0',
  PLUGIN_BUILD_BACKOFF_DELAY_MS: '-1',
  PLUGIN_BUILD_WORKER_TIMEOUT_MS: '0',
  TEMP_DIR_MAX_AGE_MS: '0',
  PLUGIN_DLQ_MAX_ATTEMPTS: '0',
  PLUGIN_DLQ_BACKOFF_BASE_MS: '-1',
  PLUGIN_DLQ_MAX_SIZE: '0',
  DOCKER_BUILD_TIMEOUT_MS: '0',
  DOCKER_PUSH_TIMEOUT_MS: '0',
  DB_PORT: '70000',
  DRIZZLE_MAX_POOL_SIZE: '0',
  DRIZZLE_IDLE_TIMEOUT_MS: '0',
  DRIZZLE_CONNECTION_TIMEOUT_MS: '0',
} as const;

afterEach(() => {
  for (const k of Object.keys(BAD)) delete process.env[k];
  resetEnvProblems();
  Config._resetForTesting();
});

describe('pipeline-core config lower bounds', () => {
  it('reads the defaults with nothing set, recording nothing', () => {
    resetEnvProblems();
    expect(loadServerConfig().port).toBe(3000);
    expect(loadRateLimitConfig()).toEqual({ max: 100, windowMs: 900_000 });
    loadPluginBuildConfig(); loadDockerConfig(); loadDatabaseConfig();
    expect(Object.keys(BAD).filter((k) => envProblems().has(k))).toEqual([]);
  });

  it('records every out-of-range value', () => {
    Object.assign(process.env, BAD);
    resetEnvProblems();
    loadServerConfig(); loadRateLimitConfig(); loadPluginBuildConfig(); loadDockerConfig(); loadDatabaseConfig();
    expect(Object.keys(BAD).filter((k) => !envProblems().has(k))).toEqual([]);
  });
});

describe('pipeline-core timer upper bounds', () => {
  // Node runs a timer longer than 2^31-1 ms after 1 ms (TimeoutOverflowWarning):
  // a 30-day DOCKER_BUILD_TIMEOUT_MS used to kill every build at once, a huge
  // SSE / HTTP / pool timeout to fire immediately. Recorded like api-core's
  // own timer knobs (MAX_TIMER_MS), so start-up refuses them.
  const TIMERS = [
    'HTTP_CLIENT_TIMEOUT_MS', 'HTTP_CLIENT_RETRY_DELAY_MS', 'SSE_CLIENT_TIMEOUT_MS', 'SSE_CLEANUP_INTERVAL_MS',
    'BILLING_SERVICE_TIMEOUT_MS', 'LIMITER_WINDOW_MS', 'PLUGIN_BUILD_BACKOFF_DELAY_MS', 'PLUGIN_BUILD_WORKER_TIMEOUT_MS',
    'TEMP_DIR_MAX_AGE_MS', 'PLUGIN_DLQ_BACKOFF_BASE_MS', 'DOCKER_BUILD_TIMEOUT_MS', 'DOCKER_PUSH_TIMEOUT_MS',
    'DRIZZLE_IDLE_TIMEOUT_MS', 'DRIZZLE_CONNECTION_TIMEOUT_MS',
  ];
  afterEach(() => { for (const k of TIMERS) delete process.env[k]; });

  it('records a timer value past 2^31-1 ms and clamps it there', () => {
    for (const k of TIMERS) process.env[k] = '2147483648';
    resetEnvProblems();
    const server = loadServerConfig(); loadRateLimitConfig(); loadPluginBuildConfig(); loadDatabaseConfig();
    const docker = loadDockerConfig();
    expect(TIMERS.filter((k) => !envProblems().has(k))).toEqual([]);
    expect(server.httpClient.timeout).toBe(2_147_483_647);
    expect(docker.timeoutMs).toBe(2_147_483_647);
  });
});

describe('CoreConstants timer upper bounds', () => {
  const TIMERS = ['SSE_STREAM_TIMEOUT_MS', 'DB_RETRY_DELAY_MS', 'IDEMPOTENCY_TTL_MS', 'IDEMPOTENCY_PENDING_TTL_MS', 'IDEMPOTENCY_CLEANUP_INTERVAL_MS'];
  afterEach(() => { for (const k of TIMERS) delete process.env[k]; });

  it('records a timer value past 2^31-1 ms read at import', async () => {
    for (const k of TIMERS) process.env[k] = '2147483648';
    resetEnvProblems();
    const freshAppConfig: string = '../src/config/app-config.js?timers';
    await import(freshAppConfig);
    expect(TIMERS.filter((k) => !envProblems().has(k))).toEqual([]);
  });
});

describe('readEveryPipelineCoreSetting', () => {
  it('loads every section, so a bad value in one read after start-up refuses the boot', () => {
    process.env.DOCKER_BUILD_TIMEOUT_MS = '15m';
    process.env.PLUGIN_DLQ_MAX_SIZE = 'twenty';
    resetEnvProblems();
    readEveryPipelineCoreSetting();
    expect(() => assertEnvValid()).toThrow(/PLUGIN_DLQ_MAX_SIZE="twenty"[\s\S]*DOCKER_BUILD_TIMEOUT_MS="15m"|DOCKER_BUILD_TIMEOUT_MS="15m"[\s\S]*PLUGIN_DLQ_MAX_SIZE="twenty"/);
  });
});

describe('CoreConstants lower bounds', () => {
  const CONST_BAD = {
    PLUGIN_BUILD_COMPLETED_RETENTION_SECS: '0',
    PLUGIN_BUILD_FAILED_RETENTION_SECS: '0',
    MAX_PROMPT_LENGTH: '0',
    SSE_STREAM_TIMEOUT_MS: '0',
    MAX_BULK_ITEMS: '0',
    MAX_EVENTS_PER_BATCH: '0',
    DB_MAX_RETRIES: '-1',
    DB_RETRY_DELAY_MS: '-1',
    COMPRESSION_THRESHOLD_BYTES: '-1',
    IDEMPOTENCY_TTL_MS: '0',
    IDEMPOTENCY_PENDING_TTL_MS: '0',
    IDEMPOTENCY_MAX_STORE_SIZE: '0',
    IDEMPOTENCY_CLEANUP_INTERVAL_MS: '0',
    CACHE_TTL_ENTITY_SECONDS: '0',
    CACHE_TTL_MESSAGE_SECONDS: '0',
    CACHE_TTL_REPORT_INVENTORY_SECONDS: '0',
    CACHE_TTL_REPORT_TIMESERIES_SECONDS: '0',
    CACHE_TTL_COMPLIANCE_RULES_SECONDS: '0',
    CACHE_TTL_BILLING_PLANS_SECONDS: '0',
    SSE_BACKPRESSURE_THRESHOLD: '0',
  } as const;
  afterEach(() => { for (const k of Object.keys(CONST_BAD)) delete process.env[k]; });

  it('records every out-of-range value read at import', async () => {
    Object.assign(process.env, CONST_BAD);
    resetEnvProblems();
    // A query string forces a FRESH module instance, so the `static readonly`
    // constants are read again under the bad env. Passed through a variable:
    // TypeScript cannot resolve a specifier that carries a query.
    const freshAppConfig: string = '../src/config/app-config.js?bounds';
    await import(freshAppConfig);
    expect(Object.keys(CONST_BAD).filter((k) => !envProblems().has(k))).toEqual([]);
  });
});
