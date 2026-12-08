// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The tenant an internal service-token request acts for
 * (helpers/service-tenant.ts): the token's own org is authoritative, and a body
 * `orgId` may only name that same org.
 */

import { jest, describe, it, expect } from '@jest/globals';

const { resolveServiceTenant } = await import('../src/helpers/service-tenant.js');

/* eslint-disable @typescript-eslint/no-explicit-any */
const ORG = '64b7f0c2a1b2c3d4e5f60718';
const OTHER = '64b7f0c2a1b2c3d4e5f60719';
const reqOf = (user: Record<string, unknown>) => ({ user }) as any;
const mockRes = () => {
  const res: any = {};
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);
  return res;
};

describe('resolveServiceTenant', () => {
  it('acts for the token\'s own org', () => {
    const res = mockRes();
    expect(resolveServiceTenant(reqOf({ organizationId: ORG }), res, undefined)).toBe(ORG);
    expect(resolveServiceTenant(reqOf({ organizationId: ORG }), res, ORG)).toBe(ORG);
    expect(res.status).not.toHaveBeenCalled();
  });

  it('accepts a body org that is the token\'s org spelled in another case, and answers the token\'s', () => {
    // ObjectId hex is case-insensitive: the same org must not be refused as foreign.
    const res = mockRes();
    expect(resolveServiceTenant(reqOf({ organizationId: ORG }), res, ORG.toUpperCase())).toBe(ORG);
    expect(res.status).not.toHaveBeenCalled();
  });

  it('refuses a body org naming a DIFFERENT tenant', () => {
    const res = mockRes();
    expect(resolveServiceTenant(reqOf({ organizationId: ORG }), res, OTHER)).toBeNull();
    expect(res.status).toHaveBeenCalledWith(403);
  });

  it('refuses an org-less non-sysadmin token outright', () => {
    const res = mockRes();
    expect(resolveServiceTenant(reqOf({}), res, ORG)).toBeNull();
    expect(res.status).toHaveBeenCalledWith(403);
  });

  it('lets a sysadmin token name any org', () => {
    const res = mockRes();
    expect(resolveServiceTenant(reqOf({ organizationId: ORG, isSuperAdmin: true }), res, OTHER)).toBe(OTHER);
  });
});
