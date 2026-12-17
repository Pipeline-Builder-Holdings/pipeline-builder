// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * With `BILLING_ENABLED=false` every `/billing/*` route answers ONE refusal,
 * 503 `BILLING_DISABLED` — its own code, so a caller acting for the user (the
 * Ask agent) can say billing is switched off on this instance instead of
 * "could not be reached" (`SERVICE_UNAVAILABLE` means a dependency failed).
 * `/billing/config` still answers, so the console can hide billing.
 */

import type { AddressInfo } from 'node:net';
import { jest, describe, it, expect, beforeAll, afterAll } from '@jest/globals';

jest.unstable_mockModule('../src/config.js', () => ({ config: { enabled: false, billingProvider: 'stub' } }));

const express = (await import('express')).default;
const { mountRoutes } = await import('../src/app-routes.js');

let baseUrl = '';
let server: import('node:http').Server;

beforeAll(async () => {
  const app = express();
  mountRoutes(app);
  await new Promise<void>((resolve) => { server = app.listen(0, () => resolve()); });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('billing switched off', () => {
  it.each(['/billing/usage', '/billing/plans', '/billing/subscriptions'])('GET %s answers 503 BILLING_DISABLED', async (path) => {
    const r = await fetch(`${baseUrl}${path}`);
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({ code: 'BILLING_DISABLED', message: 'Billing is disabled' });
  });

  it('GET /billing/config still answers, saying billing is off', async () => {
    const r = await fetch(`${baseUrl}/billing/config`);
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ data: { enabled: false } });
  });
});
