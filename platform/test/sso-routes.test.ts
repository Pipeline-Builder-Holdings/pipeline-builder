// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * SSO route wiring (`routes/sso.ts`) — which bucket each unauthenticated leg
 * spends. The SAML Single Logout endpoint is public by protocol (the IdP posts
 * to it), parses XML, checks a signature and revokes sessions, so it spends the
 * per-IP `signInLimiter` exactly like the ACS — it used to carry only the root
 * general limiter.
 */

import { jest, describe, it, expect } from '@jest/globals';
import { apiCoreMock } from './helpers/mock-api-core.js';
import { routeChain } from './helpers/route-chain.js';

const tagged = (name: string) => Object.assign((_req: unknown, _res: unknown, next: () => void) => next(), { __mw: name });

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  audited: (...actions: string[]) => tagged(`audited:${actions.join(',')}`),
}));
jest.unstable_mockModule('../src/middleware/index.js', () => ({ requireAuth: tagged('requireAuth') }));
jest.unstable_mockModule('../src/middleware/auth-limiters.js', () => ({
  signInLimiter: tagged('limiter:auth'),
  authDiscoveryLimiter: tagged('limiter:auth-discovery'),
}));
jest.unstable_mockModule('../src/controllers/saml-slo.js', () => ({
  handleSamlSlo: tagged('handleSamlSlo'), startSsoLogout: tagged('startSsoLogout'),
}));
jest.unstable_mockModule('../src/controllers/saml.js', () => ({
  completeSamlLogin: tagged('completeSamlLogin'), getSamlMetadata: tagged('getSamlMetadata'), handleSamlAcs: tagged('handleSamlAcs'),
}));
jest.unstable_mockModule('../src/controllers/sso.js', () => ({
  discoverSso: tagged('discoverSso'),
  getSsoAuthUrl: tagged('getSsoAuthUrl'),
  handleSsoCallback: tagged('handleSsoCallback'),
  startSsoLogin: tagged('startSsoLogin'),
}));

const router = (await import('../src/routes/sso.js')).default;

describe('SSO routes', () => {
  it.each(['get', 'post'] as const)('%s /:orgId/saml/slo spends the per-IP sign-in bucket, ahead of the handler', (method) => {
    const chain = routeChain(router, method, '/:orgId/saml/slo');
    expect(chain).toContain('limiter:auth');
    expect(chain.indexOf('limiter:auth')).toBeLessThan(chain.indexOf('handleSamlSlo'));
  });

  it('keeps the ACS on the same bucket', () => {
    expect(routeChain(router, 'post', '/:orgId/saml/acs')).toContain('limiter:auth');
  });
});
