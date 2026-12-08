// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A `kid` (an RFC 7638 thumbprint) names exactly ONE signer: the service whose
 * key it is. A bundle that publishes the same key under two service names is
 * ambiguous about who that signer is, and the loader used to let the LAST name
 * win — so a deploy-bootstrap key (held outside the cluster, opt-in only) that
 * a bundle mistake also listed under `platform` could mint `service:platform`
 * tokens every service accepted. Such a kid is now trusted for neither name.
 */

import { describe, it, expect, afterAll } from '@jest/globals';

const { verifyServiceJwt, isServiceKid } = await import('../src/services/service-keys.js');
const { installTestServiceKeys } = await import('../src/testing/service-tokens.js');

const keys = installTestServiceKeys(['deploy-bootstrap', 'platform', 'billing']);
afterAll(() => keys.uninstall());

describe('service-key bundle: one kid, one signer', () => {
  it('refuses a kid published under two service names (fail closed)', () => {
    const bootstrap = keys.keys.get('deploy-bootstrap')!;
    keys.publishKeys({
      'deploy-bootstrap': [bootstrap],
      'platform': [bootstrap, keys.keys.get('platform')!],
      'billing': [keys.keys.get('billing')!],
    });
    const forged = keys.signAs('deploy-bootstrap', 'platform');
    expect(() => verifyServiceJwt(forged, { kid: bootstrap.kid })).toThrow(/No published service key/);
    expect(isServiceKid(bootstrap.kid)).toBe(false);
    // The unambiguous keys in the same bundle still verify.
    const billing = keys.sign('billing');
    expect(verifyServiceJwt<{ sub: string }>(billing, { kid: keys.keys.get('billing')!.kid }).sub).toBe('service:billing');
  });
});
