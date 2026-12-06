// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `POST /observability/client-vitals/passkey` over HTTP with the REAL
 * limiters: the anonymous passkey endpoint spends client-vitals' existing
 * per-IP bucket (CLIENT_VITALS_LIMITER_IP_MAX) as well as its own tighter one
 * — this file isolates the shared bucket; client-passkey-limits.test.ts the
 * passkey one.
 */

import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { jest, describe, it, expect, beforeAll, afterAll } from '@jest/globals';

process.env.CLIENT_VITALS_LIMITER_PASSKEY_IP_MAX = '1000';
process.env.CLIENT_VITALS_LIMITER_IP_MAX = '3';

const incCounter = jest.fn();
jest.unstable_mockModule('../src/observability/metrics.js', () => ({ incCounter, observe: jest.fn() }));

const { default: express } = await import('express');
const { default: router, CLIENT_VITALS_PATH } = await import('../src/routes/client-vitals.js');

let server: Server;
let base: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use(CLIENT_VITALS_PATH, router);
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}${CLIENT_VITALS_PATH}/passkey`;
});
afterAll(async () => { await new Promise<void>((resolve) => server.close(() => resolve())); });

const post = (samples: unknown[]) => fetch(base, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ samples }),
});
const ok = { kind: 'passkey', mode: 'button', outcome: 'started', browser: 'safari' };

describe('the anonymous passkey-outcome endpoint shares client-vitals\' per-IP bucket', () => {
  it('refuses an IP that has spent CLIENT_VITALS_LIMITER_IP_MAX, even under its own passkey bucket', async () => {
    for (let i = 0; i < 3; i += 1) expect((await post([ok])).status).toBe(204);
    expect((await post([ok])).status).toBe(429);
    expect(incCounter).toHaveBeenCalledTimes(3);
  });
});
