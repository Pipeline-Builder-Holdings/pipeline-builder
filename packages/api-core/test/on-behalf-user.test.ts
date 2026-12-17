// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The verified on-behalf user of an anonymous route: requireAuth's own checks on
 * the user's bearer (revocation included) plus a valid marker for that same user
 * and org from an allowed caller. Anything less leaves the request anonymous.
 */

import { describe, it, expect, beforeAll, afterAll, afterEach } from '@jest/globals';
import type { Request, Response } from 'express';
import { onBehalfUserOf, resolveOnBehalfUser, verifiedOnBehalfUser } from '../src/middleware/on-behalf-user.js';
import { ON_BEHALF_HEADER, onBehalfHeaders } from '../src/middleware/on-behalf.js';
import { setTokenRevocationStore } from '../src/middleware/revocation.js';
import { installTestServiceKeys, type TestServiceKeysHandle } from '../src/testing/service-tokens.js';
import { installTestJwks, signTestUserToken, testUserIdentityClaims, type TestJwksHandle } from '../src/testing/user-tokens.js';

let keys: TestServiceKeysHandle;
let jwks: TestJwksHandle;

beforeAll(() => {
  keys = installTestServiceKeys(['ask-agent', 'pipeline', 'plugin']);
  jwks = installTestJwks();
});
afterAll(() => keys.uninstall());
afterEach(() => setTokenRevocationStore(undefined));

const bearer = (over: Record<string, unknown> = {}) => signTestUserToken({
  ...testUserIdentityClaims(), sub: 'user-1', role: 'member', organizationId: 'Org-1', tokenVersion: 3, ...over,
}, { key: jwks.primary });

function marker(service: string, subject = { sub: 'user-1', organizationId: 'org-1' }): string {
  keys.becomeService(service);
  try { return onBehalfHeaders(subject)[ON_BEHALF_HEADER]!; } finally { keys.becomeService('plugin'); }
}

const req = (headers: Record<string, string>) => ({ headers }) as unknown as Request;
const ASK = ['ask-agent'];

describe('verifiedOnBehalfUser', () => {
  it('names the user and org (lowercased) a valid ask-agent marker vouches for', async () => {
    const out = await verifiedOnBehalfUser(req({ authorization: `Bearer ${bearer()}`, [ON_BEHALF_HEADER]: marker('ask-agent') }), ASK);
    expect(out).toEqual({ sub: 'user-1', organizationId: 'org-1', caller: 'ask-agent' });
  });

  it.each([
    ['no marker', () => ({ authorization: `Bearer ${bearer()}` })],
    ['no bearer', () => ({ [ON_BEHALF_HEADER]: marker('ask-agent') })],
    ['an invalid bearer', () => ({ authorization: 'Bearer not-a-token', [ON_BEHALF_HEADER]: marker('ask-agent') })],
    ['a forged marker', () => ({ authorization: `Bearer ${bearer()}`, [ON_BEHALF_HEADER]: 'forged' })],
    ['a marker for another user', () => ({ authorization: `Bearer ${bearer()}`, [ON_BEHALF_HEADER]: marker('ask-agent', { sub: 'user-2', organizationId: 'org-1' }) })],
    ['a marker from a caller not allowed here', () => ({ authorization: `Bearer ${bearer()}`, [ON_BEHALF_HEADER]: marker('pipeline') })],
    ['a bootstrap enrolment session', () => ({ authorization: `Bearer ${bearer({ mfaEnrollmentPending: true })}`, [ON_BEHALF_HEADER]: marker('ask-agent') })],
  ])('is null for %s', async (_label, headers) => {
    expect(await verifiedOnBehalfUser(req(headers()), ASK)).toBeNull();
  });

  it('is null for a REVOKED session, as requireAuth would refuse it', async () => {
    setTokenRevocationStore({
      getCurrentVersion: async () => 4,
      getSessionRevocation: async () => 'live',
      isCredentialRevoked: async () => false,
    });
    expect(await verifiedOnBehalfUser(req({ authorization: `Bearer ${bearer()}`, [ON_BEHALF_HEADER]: marker('ask-agent') }), ASK)).toBeNull();
  });
});

describe('resolveOnBehalfUser + onBehalfUserOf', () => {
  const run = (headers: Record<string, string>) => new Promise<Response>((resolve) => {
    const res = { locals: {} } as unknown as Response;
    resolveOnBehalfUser({ callers: ASK })(req(headers), res, () => resolve(res));
  });

  it('keeps the verified user for the rest of the chain', async () => {
    const res = await run({ authorization: `Bearer ${bearer()}`, [ON_BEHALF_HEADER]: marker('ask-agent') });
    expect(onBehalfUserOf(res)).toEqual({ sub: 'user-1', organizationId: 'org-1', caller: 'ask-agent' });
  });

  it('never refuses: an unverified request continues anonymous', async () => {
    const res = await run({});
    expect(onBehalfUserOf(res)).toBeUndefined();
  });
});
