// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Every answer the app gives business traffic must reach the HTTP metrics —
 * including the ones `createApp`'s own early middleware gives: the readiness
 * guard's 503 (a datastore outage) and the global limiter's 429.
 *
 * The metrics middleware used to be mounted AFTER both, so those answers were
 * never recorded: during an outage that 503s every request, `http_requests_total`
 * showed no 5xx at all and the 5xx-rate alerts stayed silent. Probe and scrape
 * endpoints (`/health`, `/ready`, `/metrics`) stay out of the series.
 */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { jest, describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { apiCoreMock } from './helpers/mock-api-core.js';

process.env.NODE_ENV = 'test';

const actualApiCore = jest.requireActual('@pipeline-builder/api-core') as Record<string, unknown>;
jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  ...actualApiCore,
  createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }),
}));

const { createApp } = await import('../src/api/app-factory.js');
const { setReady } = await import('../src/api/readiness.js');

describe('HTTP metrics cover createApp\'s early answers', () => {
  let server: Server;
  let base: string;

  beforeAll(async () => {
    const { app } = createApp({ enableRateLimit: false, enableOpenApi: false, enableHelmet: false });
    app.get('/widgets', (_req, res) => { res.json({ ok: true }); });
    await new Promise<void>((resolve) => { server = app.listen(0, () => resolve()); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    setReady(true);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const requestsTotal = async (): Promise<string[]> => {
    const text = await (await fetch(`${base}/metrics`)).text();
    return text.split('\n').filter((l) => l.startsWith('http_requests_total{'));
  };

  it('REGRESSION: records the readiness guard\'s 503', async () => {
    setReady(false);
    try {
      const res = await fetch(`${base}/widgets`);
      expect(res.status).toBe(503);
    } finally {
      setReady(true);
    }
    await new Promise((r) => setTimeout(r, 20));
    expect((await requestsTotal()).some((l) => l.includes('status_code="503"') && l.includes('method="GET"'))).toBe(true);
  });

  it('keeps probe and scrape endpoints out of the series', async () => {
    await fetch(`${base}/health`);
    await fetch(`${base}/ready`);
    await fetch(`${base}/metrics`);
    await new Promise((r) => setTimeout(r, 20));
    const lines = await requestsTotal();
    expect(lines.filter((l) => /route="\/(health|ready|metrics)"/.test(l))).toEqual([]);
  });
});
