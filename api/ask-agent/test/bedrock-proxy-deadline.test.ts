// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The Bedrock proxy's own route deadline (AI_ROUTE_TIMEOUT_MS, short here):
 * when it answers the caller 503, the Bedrock call behind it is cancelled too,
 * instead of running on (and billing) with nobody to read it.
 */

import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { jest, it, expect, beforeAll, afterAll } from '@jest/globals';
import { type AnyFn, installTestJwks, stubModule } from '@pipeline-builder/api-core/testing';

process.env.JWT_SECRET ||= 'bedrock-proxy-deadline-test-secret';
delete process.env.REDIS_URL;
delete process.env.REDIS_SENTINELS;
process.env.AWS_REGION = 'us-east-1';

// The REAL signer, loaded before ai-core is stubbed.
const { platformBedrockSignedFetch } = await import('@pipeline-builder/ai-core');
const PROFILE = 'us.anthropic.claude-sonnet-5-5';
jest.unstable_mockModule('@pipeline-builder/ai-core', () => stubModule('@pipeline-builder/ai-core', {
  BEDROCK_PROXY_PREFIX: '/internal/bedrock',
  getAvailableProviders: jest.fn<AnyFn>(() => [{ id: 'platform-bedrock', name: 'Platform model', models: [{ id: PROFILE, name: 'Sonnet' }] }]),
  platformBedrockProfiles: jest.fn(() => [PROFILE]),
  platformModelScheduledOff: () => null,
  platformBedrockRegion: () => 'us-east-1',
  platformBedrockSignedFetch,
  AI_REQUEST_TIMEOUT_MS: 150,
  AI_ROUTE_TIMEOUT_MS: 200,
}));

installTestJwks();
const { createApp } = await import('@pipeline-builder/api-server');
const { getServiceAuthHeader } = await import('@pipeline-builder/api-core');
const { mountRoutes, askAgentAppOptions } = await import('../src/app-routes.js');

let upstreamSignal: AbortSignal | undefined;
const upstream = jest.fn((_url: string, init: RequestInit) => new Promise<Response>(() => { upstreamSignal = init.signal ?? undefined; }));
let server: Server;
let base: string;

beforeAll(async () => {
  const { app } = createApp({ ...askAgentAppOptions, enableOpenApi: false });
  mountRoutes(app, {
    quotaService: {} as never,
    bedrockProxy: {
      credentials: async () => ({ accessKeyId: 'ASIA' + 'X'.repeat(16), secretAccessKey: 's'.repeat(40) }),
      fetch: upstream as unknown as typeof fetch,
    },
  });
  await new Promise<void>((done) => { server = app.listen(0, '127.0.0.1', () => done()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/internal/bedrock`;
});
afterAll(async () => { server.closeAllConnections(); await new Promise((done) => server.close(done)); });

it('cancels the Bedrock call when the route deadline answers its caller 503', async () => {
  const res = await fetch(`${base}/model/${encodeURIComponent(PROFILE)}/converse`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'authorization': getServiceAuthHeader({ serviceName: 'plugin', role: 'member' }) },
    body: '{"messages":[]}',
  });
  expect(res.status).toBe(503);
  await new Promise((done) => setTimeout(done, 50));
  expect(upstream).toHaveBeenCalledTimes(1);
  expect(upstreamSignal?.aborted).toBe(true);
});
