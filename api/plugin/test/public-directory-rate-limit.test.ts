// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The public directory's rate limit, with the REAL limiter (in-memory store):
 * anonymous traffic is bucketed per client IP, but Ask's forwarded catalog reads
 * (a verified user bearer + ask-agent's on-behalf marker) all come from the
 * agent's pod IP — they are bucketed per org, so one busy org cannot answer
 * `rate_limited` for every other tenant's Ask turns.
 */

import type { AddressInfo } from 'node:net';
import { jest, describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { installTestJwks, installTestServiceKeys, signTestUserToken, stubModule, testUserIdentityClaims } from '@pipeline-builder/api-core/testing';
import express from 'express';

process.env.PUBLIC_DIRECTORY_RATE_LIMIT_PER_MIN = '1';

const EMPTY = {
  items: [],
  total: 0,
  nextCursor: null,
  facets: { category: {}, tier: {}, license: {}, computeType: {}, needsSecrets: { true: 0, false: 0 } },
};
const mockInsertValues = jest.fn<(v: unknown) => Promise<void>>(async () => undefined);

jest.unstable_mockModule('@pipeline-builder/pipeline-data', () => stubModule('@pipeline-builder/pipeline-data', {
  db: { insert: jest.fn(() => ({ values: mockInsertValues })) },
  schema: { ecosystemSearchMiss: { _: 'ecosystem_search_misses' } },
  isPublicReaderConfigured: () => true,
  searchPublicListings: async () => EMPTY,
  normalizeQuery: (q: string | undefined) => (q ?? '').trim(),
}));
// The REAL limiter (loaded before the module mock); only the route wrapper is
// stubbed (no request-context middleware here).
const { rateLimitByOrg } = await import('@pipeline-builder/api-server/lib/api/rate-limit-by-org.js');
jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', {
  rateLimitByOrg,
  withRoute: (handler: (rc: unknown) => Promise<void>) => async (req: express.Request, res: express.Response) => {
    await handler({ req, res, ctx: { log: () => undefined }, orgId: '', userId: '' });
  },
}));
jest.unstable_mockModule('../src/helpers/supply-chain.js', () => ({
  fetchPublicImageSbom: jest.fn(),
  ImageVerificationError: class extends Error {},
  SbomBusyError: class extends Error {},
}));

const { createPublicDirectoryRoutes } = await import('../src/routes/public-directory.js');
const { ON_BEHALF_HEADER, onBehalfHeaders } = await import('@pipeline-builder/api-core');

const jwks = installTestJwks();
const serviceKeys = installTestServiceKeys(['ask-agent', 'plugin']);
const bearer = (sub: string, org: string) => signTestUserToken({
  ...testUserIdentityClaims(), sub, role: 'member', organizationId: org, permissions: ['plugins:read'],
}, { key: jwks.primary });
function askHeaders(sub: string, org: string): Record<string, string> {
  serviceKeys.becomeService('ask-agent');
  try {
    return { authorization: `Bearer ${bearer(sub, org)}`, [ON_BEHALF_HEADER]: onBehalfHeaders({ sub, organizationId: org })[ON_BEHALF_HEADER]! };
  } finally { serviceKeys.becomeService('plugin'); }
}

let base = '';
let server: ReturnType<express.Express['listen']>;
beforeAll(async () => {
  const app = express();
  app.use('/public', createPublicDirectoryRoutes());
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/public`;
});
afterAll(async () => {
  serviceKeys.uninstall();
  await new Promise<void>((r) => server.close(() => r()));
});

describe('public directory rate limit', () => {
  it('gives each org\'s Ask reads its own bucket, though they share one client IP', async () => {
    expect((await fetch(`${base}/plugins?q=a`, { headers: askHeaders('user-1', 'org-1') })).status).toBe(200);
    expect((await fetch(`${base}/plugins?q=a`, { headers: askHeaders('user-2', 'org-2') })).status).toBe(200);
    // org-1 is at its cap of 1.
    expect((await fetch(`${base}/plugins?q=a`, { headers: askHeaders('user-1', 'org-1') })).status).toBe(429);
    // Ask's verified reads write no miss log (read from the same verified identity).
    expect(mockInsertValues).not.toHaveBeenCalled();
  });

  it('keeps anonymous traffic per client IP, and an unverified marker is anonymous', async () => {
    expect((await fetch(`${base}/plugins?q=a`)).status).toBe(200);
    expect((await fetch(`${base}/plugins?q=a`, { headers: { [ON_BEHALF_HEADER]: 'forged' } })).status).toBe(429);
  });
});
