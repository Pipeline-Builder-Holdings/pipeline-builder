// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The ingest-health tick posts one signal per org the container has seen. Those
 * posts ran one after another, each with up to the reporting fetch timeout, inside
 * the batch invocation — a fleet forwarder that has seen many orgs could spend
 * most of the Lambda's time budget on them. They now run with bounded concurrency.
 */

import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';

const { reportHealthAndRedrive, recordForwarded, _resetHealthForTests } = await import('../src/health.js');
const { _resetAuthForTests } = await import('../src/auth.js');

const realFetch = globalThis.fetch;
let inFlight = 0;
let maxInFlight = 0;
let posts = 0;

beforeEach(() => {
  _resetHealthForTests();
  _resetAuthForTests();
  process.env.PLATFORM_BASE_URL = 'https://platform.test';
  process.env.PLATFORM_ACCESS_KEY = 'pb_sa_testkey';
  inFlight = 0; maxInFlight = 0; posts = 0;
  (globalThis as { fetch: unknown }).fetch = async (url: string) => {
    if (String(url).endsWith('/api/auth/token/exchange')) {
      return { ok: true, status: 200, json: async () => ({ data: { accessToken: 't', expiresIn: 300 } }) };
    }
    posts += 1;
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, 5));
    inFlight -= 1;
    return { ok: true, status: 200, json: async () => ({}) };
  };
});

afterEach(() => {
  (globalThis as { fetch: unknown }).fetch = realFetch;
  delete process.env.PLATFORM_BASE_URL;
  delete process.env.PLATFORM_ACCESS_KEY;
});

describe('ingest-health fan-out', () => {
  it('posts every org, several at a time rather than strictly one after another', async () => {
    recordForwarded(Array.from({ length: 20 }, (_, i) => ({ orgId: `org-${i}` })));
    await reportHealthAndRedrive('https://platform.test', undefined, 'rid');
    expect(posts).toBe(20);
    expect(maxInFlight).toBeGreaterThan(1);
    expect(maxInFlight).toBeLessThanOrEqual(8);
  });
});
