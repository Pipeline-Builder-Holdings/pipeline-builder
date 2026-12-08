// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `startServer` reads every lazily read shared knob (api-core's and
 * api-server's) before its `assertEnvValid`, so a bad value of one refuses the
 * boot naming it rather than warning on first use after the port is open.
 */

import { jest, describe, it, expect, beforeAll, afterAll, afterEach } from '@jest/globals';
import { stubModule } from '@pipeline-builder/api-core/testing';
import express from 'express';
import { apiCoreMock } from './helpers/mock-api-core.js';

const readPipelineCore = jest.fn((): void => {
  if (process.env.DOCKER_BUILD_TIMEOUT_MS === '15m') throw new Error('Invalid environment variable DOCKER_BUILD_TIMEOUT_MS="15m" is not an integer');
});

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  installCrashHandlers: jest.fn(),
  resolveRedisConnection: () => null,
  retryForever: async (fn: () => Promise<void>) => fn(),
}));
jest.unstable_mockModule('@pipeline-builder/pipeline-core', () => stubModule('@pipeline-builder/pipeline-core', {
  Config: { get: () => ({ port: 0, platformUrl: 'http://platform' }), getAny: () => ({ serviceName: 'test' }) },
  readEveryPipelineCoreSetting: readPipelineCore,
  CoreConstants: new Proxy({}, { get: () => 60_000 }),
}));
jest.unstable_mockModule('@pipeline-builder/pipeline-data', () => stubModule('@pipeline-builder/pipeline-data', {
  getConnection: () => ({ testConnection: async () => true }),
  closeConnection: async () => undefined,
}));
jest.unstable_mockModule('../src/api/tracing.js', () => ({ shutdownTracing: async () => undefined }));

const { startServer } = await import('../src/api/server.js');
const { resetEnvProblems } = await import('@pipeline-builder/api-core');

const savedEnv = { ...process.env };
beforeAll(() => {
  process.env.SERVICE_SIGNING_KEY_FILE = '/dev/null';
  process.env.SERVICE_KEY_BUNDLE_FILE = '/dev/null';
});
afterEach(() => { delete process.env.PLUGIN_VULN_GATE_KEV; delete process.env.SSE_MAX_CLIENTS_PER_ORG; delete process.env.DOCKER_BUILD_TIMEOUT_MS; resetEnvProblems(); });
afterAll(() => { process.env = savedEnv; });

/** Start, closing the server if it did come up, so a regression fails instead of hanging the suite. */
async function startError(): Promise<string> {
  try {
    const result = await startServer(express(), { port: 0, testDatabase: false, closeDatabase: false });
    result.server.close();
    return 'started';
  } catch (err) {
    return (err as Error).message;
  }
}

describe('startServer env check', () => {
  it('refuses to start on a bad api-core knob that is only read per call', async () => {
    process.env.PLUGIN_VULN_GATE_KEV = 'maybe';
    expect(await startError()).toMatch(/PLUGIN_VULN_GATE_KEV="maybe"/);
  });

  it('refuses to start on a bad api-server knob that is only read per construction', async () => {
    process.env.SSE_MAX_CLIENTS_PER_ORG = 'fifty';
    expect(await startError()).toMatch(/SSE_MAX_CLIENTS_PER_ORG="fifty"/);
  });

  it('loads every pipeline-core config section before the check', async () => {
    process.env.DOCKER_BUILD_TIMEOUT_MS = '15m';
    expect(await startError()).toMatch(/DOCKER_BUILD_TIMEOUT_MS="15m"/);
    expect(readPipelineCore).toHaveBeenCalled();
  });
});
