// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Who the root `generalLimiter` (middleware/limiters.ts) does not count. A
 * VERIFIED internal service token is exempt, as it is on api-server's limiter
 * and on platform's own `signInLimiter`: service-to-service calls used to be
 * bucketed into the tenant org named on the token (or one per-pod IP bucket),
 * so peer traffic spent a tenant's budget and could be 429'd.
 */

import { jest, describe, it, expect } from '@jest/globals';
import type { Request } from 'express';
import { apiCoreMock } from './helpers/mock-api-core.js';

process.env.SECRET_ENCRYPTION_KEY ||= '0'.repeat(64);
process.env.MONGODB_URI ||= 'mongodb://stub:27017/test';

type Opts = { name: string; skip?: (req: Request) => boolean };
const built: Opts[] = [];

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  verifyServicePrincipal: (req: Request) => (req as unknown as { svc?: boolean }).svc === true,
}));
jest.unstable_mockModule('../src/middleware/rate-limiter.js', () => ({
  createLimiter: (opts: Opts) => { built.push(opts); return () => undefined; },
}));
jest.unstable_mockModule('../src/middleware/rate-limit-keys.js', () => ({
  rateLimitKey: () => 'k', scimOrgKey: () => 'k', tierLimitedMax: () => 1, verifiedIsSuperAdmin: () => false,
}));
jest.unstable_mockModule('../src/routes/mount.js', () => ({ SCIM_PATH: '/scim/v2' }));

await import('../src/middleware/limiters.js');
const general = built.find((o) => o.name === 'general')!;
const req = (fields: Record<string, unknown>) => ({ method: 'GET', path: '/organization', ...fields }) as unknown as Request;

describe('generalLimiter skip', () => {
  it('exempts a verified service principal', () => {
    expect(general.skip!(req({ svc: true }))).toBe(true);
  });

  it('still counts everyone else', () => {
    expect(general.skip!(req({}))).toBe(false);
  });
});
