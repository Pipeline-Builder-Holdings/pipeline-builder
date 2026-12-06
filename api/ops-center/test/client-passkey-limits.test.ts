// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `POST /observability/client-vitals/passkey` end to end over HTTP, with the
 * REAL limiters and validation: the anonymous passkey-outcome endpoint's own
 * per-IP bucket (CLIENT_VITALS_LIMITER_PASSKEY_IP_MAX) refuses past its limit,
 * and anything outside the closed label sets is refused before a counter
 * moves. The shared client-vitals bucket: client-passkey-shared-ip-limit.test.ts.
 */

import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { jest, describe, it, expect, beforeAll, afterAll } from '@jest/globals';

process.env.CLIENT_VITALS_LIMITER_PASSKEY_IP_MAX = '3';
process.env.CLIENT_VITALS_LIMITER_IP_MAX = '1000';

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

describe('the anonymous passkey-outcome endpoint, over HTTP', () => {
  it('rejects labels outside the closed sets with 400, counting nothing', async () => {
    expect((await post([{ ...ok, outcome: 'pwned' }])).status).toBe(400);
    expect((await post([{ ...ok, browser: 'Mozilla/5.0 (iPhone)' }])).status).toBe(400);
    expect(incCounter).not.toHaveBeenCalled();
  });

  it('takes a valid batch with no session, and refuses the IP with 429 once its bucket is spent — junk included', async () => {
    // The two refusals above spent two of the three: a bucket that counted only
    // valid posts would let junk through for free.
    expect((await post([ok])).status).toBe(204);
    expect(incCounter).toHaveBeenCalledTimes(1);
    expect(incCounter).toHaveBeenCalledWith('client_passkey_ceremonies_total', { mode: 'button', outcome: 'started', browser: 'safari' });
    const refused = await post([ok]);
    expect(refused.status).toBe(429);
    expect(incCounter).toHaveBeenCalledTimes(1);
  });
});
