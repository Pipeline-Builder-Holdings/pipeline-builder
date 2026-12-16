// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * RUNTIME apiCalls quota enforcement through the REAL `/ask-agent` mount.
 *
 * The route-coverage test only trusts route-gate TAGS: a router that
 * authenticated some other way could show "checked" while the deferred check
 * `apiCallsQuota` arms is never run. This suite drives real HTTP through the
 * real `createApp` + `mountRoutes` with a real ES256 user token, so the check
 * runs only if api-core `requireAuth` actually fires it. Only the handler's own
 * dependency (the ai-core provider registry) and the quota client are doubled.
 */

import http from 'node:http';
import { jest, describe, it, expect, beforeAll, beforeEach, afterAll } from '@jest/globals';
import type { QuotaService } from '@pipeline-builder/api-core';
import {
  type AnyFn,
  installTestJwks,
  signTestUserToken,
  stubModule,
  testUserIdentityClaims,
} from '@pipeline-builder/api-core/testing';

process.env.JWT_SECRET ||= 'api-calls-quota-runtime-test-secret';
delete process.env.REDIS_URL;
delete process.env.REDIS_SENTINELS;
// Observe every request on its own: no per-pod check cache (a denied reading
// would otherwise carry into the next test) and no increment batching. Set
// before api-server loads, which reads them at import.
process.env.QUOTA_CHECK_CACHE_TTL_MS = '0';
process.env.QUOTA_CHECK_DENIED_CACHE_MS = '0';
process.env.QUOTA_INCREMENT_FLUSH_MS = '0';

// The probe's model reading: a spy proves whether the route was reached.
const mockPlatformModelWindow = jest.fn<AnyFn>(() => ({ state: 'disabled', message: 'm', resumesAt: null, closesAt: null }));
jest.unstable_mockModule('@pipeline-builder/ai-core', () => stubModule('@pipeline-builder/ai-core', {
  // Where ask-agent mounts the Bedrock proxy (app-routes reads it at mount).
  BEDROCK_PROXY_PREFIX: '/internal/bedrock',
  // Ask's own window: always on here (its behaviour is ai-core's schedule suite).
  askWindow: jest.fn(() => ({ state: 'always-on', message: null, resumesAt: null, closesAt: null })),
  // GET /availability reads the Platform model's window (disabled here).
  platformModelWindow: mockPlatformModelWindow,
  // Read at load by internal-http (the delegated-generation timeout).
  AI_REQUEST_TIMEOUT_MS: 120_000,
}));

const ORG = 'org-quota-1';
const usage = { used: 0, limit: 100 };
const quotaService = {
  check: jest.fn(async () => ({
    allowed: usage.used < usage.limit,
    limit: usage.limit,
    used: usage.used,
    remaining: Math.max(0, usage.limit - usage.used),
    resetAt: '2099-01-01T00:00:00.000Z',
    unlimited: false,
  })),
  increment: jest.fn(async () => undefined),
  incrementMetered: jest.fn(async (_org: string, _type: string, _auth: string, groups: Array<{ amount: number }>) =>
    ({ counted: groups.reduce((n, g) => n + g.amount, 0), overshoot: 0 })),
  reserve: jest.fn<AnyFn>(),
  decrement: jest.fn(async () => undefined),
  getTier: jest.fn(async () => 'developer' as const),
  getTierStrict: jest.fn(async () => 'developer' as const),
} as unknown as QuotaService & Record<'check' | 'increment' | 'incrementMetered', jest.Mock<AnyFn>>;

const jwks = installTestJwks();
const { createApp, attachRequestContext } = await import('@pipeline-builder/api-server');
const { mountRoutes } = await import('../src/app-routes.js');

let server: http.Server;
let baseUrl: string;

beforeAll(async () => {
  // Boot order of src/index.ts: request context, then the route mounts.
  const { app, sseManager } = createApp({ enableOpenApi: false });
  app.use(attachRequestContext(sseManager));
  mountRoutes(app, { quotaService });
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  usage.used = 0;
});

function userToken(sub = 'user-1'): string {
  return signTestUserToken({
    ...testUserIdentityClaims(),
    sub,
    role: 'member',
    organizationId: ORG,
    permissions: ['pipelines:read'],
    features: ['ai_generation'],
  }, { key: jwks.primary });
}

async function getAvailability(sub?: string) {
  const res = await fetch(`${baseUrl}/ask-agent/availability`, { headers: { authorization: `Bearer ${userToken(sub)}` } });
  return { status: res.status, json: await res.json() as any };
}

/** apiCalls units metered for the org, whichever client method carried them. */
function meteredUnits(): number {
  const single = quotaService.increment.mock.calls
    .filter(([org, type]) => org === ORG && type === 'apiCalls')
    .reduce((n, call) => n + ((call[3] as number | undefined) ?? 1), 0);
  const batched = quotaService.incrementMetered.mock.calls
    .filter(([org, type]) => org === ORG && type === 'apiCalls')
    .reduce((n, call) => n + (call[3] as Array<{ amount: number }>).reduce((m, g) => m + g.amount, 0), 0);
  return single + batched;
}

/** The meter fires on response `finish`, after the client has the body: poll for it. */
async function waitForMeteredUnits(expected: number, timeoutMs = 3000): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  while (meteredUnits() < expected && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
  return meteredUnits();
}

/** Long enough for a `finish` listener (and an unbatched send) to have run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

/** A metered route that reaches no model and no peer: a help-search miss. */
async function postFeedback() {
  const res = await fetch(`${baseUrl}/ask-agent/feedback`, {
    method: 'POST',
    headers: { 'authorization': `Bearer ${userToken()}`, 'content-type': 'application/json' },
    body: JSON.stringify({ kind: 'help-search-miss' }),
  });
  return { status: res.status, json: await res.json() as any };
}

describe('ask-agent apiCalls quota at runtime', () => {
  it('refuses an org at its apiCalls limit with 429 QUOTA_EXCEEDED before the handler runs', async () => {
    usage.used = usage.limit;

    const res = await postFeedback();

    expect(res.status).toBe(429);
    expect(res.json.code).toBe('QUOTA_EXCEEDED');
    expect(quotaService.check).toHaveBeenCalledWith(ORG, 'apiCalls', expect.any(String));
    await settle();
    expect(meteredUnits()).toBe(0);
  });

  it('serves an org under its limit and meters one apiCall for it', async () => {
    const res = await postFeedback();

    expect(res.status).toBe(200);
    expect(await waitForMeteredUnits(1)).toBe(1);
  });
});

describe('the panel\'s configuration probe is neither billed nor counted against the org\'s Ask (LLM) limit', () => {
  it('GET /availability is served to an org at its apiCalls limit, and meters nothing', async () => {
    usage.used = usage.limit;
    const res = await getAvailability();
    expect(res.status).toBe(200);
    expect(mockPlatformModelWindow).toHaveBeenCalled();
    await settle();
    expect(meteredUnits()).toBe(0);
  });

  it('more probes than ASK_RATE_LIMIT_PER_MIN (30) in a minute are all served, and leave the question budget untouched', async () => {
    const statuses: number[] = [];
    // Two members of the org, 20 each: the probe's own cap is per USER (30), the
    // question limit per ORG (30), so 40 probes would trip the latter if counted.
    for (let i = 0; i < 40; i++) statuses.push((await getAvailability(i % 2 ? 'user-2' : 'user-3')).status);
    expect(statuses.filter((s) => s !== 200)).toEqual([]);
    // A question afterwards is not refused by the per-org Ask limit.
    const q = await fetch(`${baseUrl}/ask-agent`, {
      method: 'POST',
      headers: { 'authorization': `Bearer ${userToken()}`, 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'how do I deploy' }),
    });
    expect(q.status).not.toBe(429);
  });
});
