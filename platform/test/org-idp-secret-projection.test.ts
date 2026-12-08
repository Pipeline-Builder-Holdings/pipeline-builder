// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `OrgIdpConfig.clientSecretEncrypted` is out of every DEFAULT projection
 * (`select: false`), so a read that never meant to touch the client secret —
 * an export, a cascade, a report — can't carry its ciphertext along. The
 * service opts back in exactly where the secret is needed: the OIDC login
 * config (decrypt), the write paths (completeness, fingerprint, re-wrap
 * avoidance) and the DTO's `hasClientSecret` flag.
 */

import { jest, describe, it, expect } from '@jest/globals';

process.env.SECRET_ENCRYPTION_KEY ||= '0'.repeat(64);
process.env.MONGODB_URI ||= 'mongodb://stub:27017/test';

const { default: RealOrgIdpConfig } = await import('../src/models/org-idp-config.js');

describe('OrgIdpConfig schema', () => {
  it('keeps clientSecretEncrypted out of the default projection', () => {
    expect(RealOrgIdpConfig.schema.path('clientSecretEncrypted').options.select).toBe(false);
  });
});

describe('OrgIdpService reads that need the secret opt back in', () => {
  it('the OIDC login config and hasClientSecret still see it', async () => {
    jest.resetModules();
    const { wrapEncrypted } = await import('../src/utils/secret-blob.js');
    const blob = await wrapEncrypted('s3cret', '64a000000000000000000001');
    const doc = {
      organizationId: '64a000000000000000000001',
      protocol: 'oidc',
      provider: 'generic-oidc',
      clientId: 'c',
      clientSecretEncrypted: blob,
      discoveryUrl: 'https://idp.test',
      allowedEmailDomains: [],
      enabled: true,
      samlCertificates: [],
      updatedAt: new Date(0),
    };
    /** A query honouring `select: false`: the secret comes back only when asked for. */
    const findOne = jest.fn(() => {
      let projection = '';
      const q = {
        select(p: string) { projection = p; return q; },
        then(ok: (v: unknown) => unknown, fail?: (e: unknown) => unknown) {
          const { clientSecretEncrypted, ...rest } = doc;
          const out = projection.includes('+clientSecretEncrypted') ? { ...rest, clientSecretEncrypted } : rest;
          return Promise.resolve(out).then(ok, fail);
        },
      };
      return q;
    });
    jest.unstable_mockModule('../src/models/org-idp-config.js', () => ({ __esModule: true, default: { findOne } }));
    const { orgIdpService } = await import('../src/services/org-idp-service.js');

    expect((await orgIdpService.getLoginConfig(doc.organizationId))?.clientSecret).toBe('s3cret');
    expect((await orgIdpService.findByOrg(doc.organizationId))?.hasClientSecret).toBe(true);
  });
});
