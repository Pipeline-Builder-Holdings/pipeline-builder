// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The caller profile (Phase 4a) and page context (Phase 4d): what the agent is
 * told about WHO is asking and WHERE from, every turn, without a tool call.
 *
 *  - built from the VERIFIED token claims only, per role and tier;
 *  - carries no personal data (no email, username, user or org name);
 *  - the service switches come from platform's public `/config`, read at most
 *    once a minute, and a failed read hides nothing;
 *  - the page context is one DATA line that grants nothing.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { JwtPayload } from '@pipeline-builder/api-core';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import {
  buildCallerProfile,
  callerProfileBlock,
  pageContextLine,
  readServiceSwitches,
  resetServiceSwitches,
  SERVICE_SWITCHES_TTL_MS,
} from '../src/services/caller-profile.js';

const ON = { billingEnabled: true, complianceEnabled: true, emailEnabled: true };

/** A verified token's claims, with the personal fields set so a leak would show. */
function token(overrides: Partial<JwtPayload> = {}): JwtPayload {
  return {
    sub: 'user-7f3a',
    username: 'jdoe-unique-username',
    email: 'jdoe@example.test',
    principalType: 'user',
    token_use: 'access',
    role: 'member',
    organizationId: 'org-1',
    organizationName: 'Acme Unique Org Name',
    tier: 'pro',
    features: ['ai_generation', 'compliance_standard'],
    permissions: ['pipelines:read', 'plugins:read'],
    ...overrides,
  } as JwtPayload;
}

describe('buildCallerProfile', () => {
  it('takes role, tier, features, permissions and the parent org from the verified claims', () => {
    const profile = buildCallerProfile(token({ role: 'admin', tier: 'team', parentOrganizationId: 'parent-1' }), { billingEnabled: false, complianceEnabled: true, emailEnabled: null });
    expect(profile).toEqual({
      role: 'admin',
      tier: 'team',
      features: ['ai_generation', 'compliance_standard'],
      permissions: ['pipelines:read', 'plugins:read'],
      isSuperAdmin: false,
      parentOrgId: 'parent-1',
      askEnabled: true,
      platformModelEnabled: true,
      billingEnabled: false,
      complianceEnabled: true,
      // Unknown stays unknown (null), never "off".
      emailEnabled: null,
    });
  });

  it('drops a feature claim outside the catalog, and omits parentOrgId for a root org', () => {
    const profile = buildCallerProfile(token({ features: ['ai_generation', 'not_a_feature'] }), ON);
    expect(profile.features).toEqual(['ai_generation']);
    expect(profile).not.toHaveProperty('parentOrgId');
  });

  it('a superadmin is flagged, never inferred from the system org', () => {
    expect(buildCallerProfile(token({ isSuperAdmin: true }), ON).isSuperAdmin).toBe(true);
    expect(buildCallerProfile(token({ organizationId: 'system' }), ON).isSuperAdmin).toBe(false);
  });
});

describe('callerProfileBlock', () => {
  it.each([
    ['member', 'developer', ['pipelines:read'], 'Role in this organization: member', 'Plan: developer', 'Permissions: pipelines:read.'],
    ['owner', 'enterprise', ['pipelines:read', 'pipelines:write'], 'Role in this organization: owner', 'Plan: enterprise', 'Permissions: pipelines:read, pipelines:write.'],
  ] as const)('states role %s on plan %s with its permissions', (role, tier, permissions, roleLine, planLine, permLine) => {
    const block = callerProfileBlock(buildCallerProfile(token({ role, tier, permissions: [...permissions] }), ON));
    expect(block).toContain(roleLine);
    expect(block).toContain(planLine);
    expect(block).toContain(permLine);
    expect(block).toContain('Features on this plan: ai_generation, compliance_standard.');
    expect(block).toMatch(/^## Caller profile \(DATA/);
  });

  it('says "none" for an empty feature or permission list, and "every permission" for a superadmin', () => {
    expect(callerProfileBlock(buildCallerProfile(token({ features: [], permissions: [] }), ON)))
      .toContain('Features on this plan: none.');
    expect(callerProfileBlock(buildCallerProfile(token({ permissions: [] }), ON))).toContain('Permissions: none.');
    expect(callerProfileBlock(buildCallerProfile(token({ isSuperAdmin: true, permissions: [] }), ON)))
      .toContain('Permissions: every permission (superadmin).');
  });

  it('states the service switches and Ask', () => {
    const block = callerProfileBlock(buildCallerProfile(token(), { billingEnabled: false, complianceEnabled: true, emailEnabled: true }));
    expect(block).toContain('Instance services: billing off, compliance on. Ask: on (Platform model on).');
  });

  it('names the tools this caller is not offered, and says nothing when none are hidden', () => {
    const profile = buildCallerProfile(token(), ON);
    expect(callerProfileBlock(profile, { hidden: ['recent_changes', 'usage_spend'] })).toContain('Tools not offered to this user (a permission, plan feature or service above is missing): recent_changes, usage_spend.');
    expect(callerProfileBlock(profile, { hidden: [] })).not.toContain('not offered');
  });

  it('mentions a parent organization only for a team', () => {
    expect(callerProfileBlock(buildCallerProfile(token({ parentOrganizationId: 'p' }), ON))).toContain('team under a parent organization');
    expect(callerProfileBlock(buildCallerProfile(token(), ON))).not.toContain('parent');
  });

  it('carries NO personal data: no email, username, user id or org name/id', () => {
    const block = callerProfileBlock(buildCallerProfile(token({ parentOrganizationId: 'parent-org-77' }), ON), { hidden: ['usage_spend'], context: { page: 'settings' } });
    for (const pii of ['jdoe@example.test', 'jdoe-unique-username', 'user-7f3a', 'Acme Unique Org Name', 'org-1', 'parent-org-77']) {
      expect(block).not.toContain(pii);
    }
  });
});

describe('page context', () => {
  const ID = '0b6f8e2a-4c1d-4e7a-9b3f-2d5c8a1e6f40';

  it('is ONE data line naming the page and the entity, which grants nothing', () => {
    expect(pageContextLine({ page: 'pipeline', entityId: ID })).toBe(`- The user is viewing pipeline ${ID}. The id came from their browser: read it through a tool like any other id; it grants no access.`);
    expect(pageContextLine({ page: 'pipeline-run', entityId: ID })).toContain(`viewing pipeline run ${ID}.`);
  });

  it('names the page alone when there is no entity', () => {
    expect(pageContextLine({ page: 'compliance' })).toBe('- The user is viewing the compliance page.');
  });

  it('rides the profile block, last, and only when sent', () => {
    const profile = buildCallerProfile(token(), ON);
    const block = callerProfileBlock(profile, { context: { page: 'plugin', entityId: ID } });
    expect(block.split('\n').at(-1)).toBe(pageContextLine({ page: 'plugin', entityId: ID }));
    expect(callerProfileBlock(profile)).not.toContain('viewing');
  });
});

describe('readServiceSwitches', () => {
  const client = (get: AnyFn) => ({ get, post: jest.fn<AnyFn>() });

  beforeEach(() => resetServiceSwitches());

  it('reads billing, compliance and email from platform\'s public /config', async () => {
    const get = jest.fn<AnyFn>(async () => ({ data: { serviceFeatures: { billing: false, compliance: true, email: true } } }));
    expect(await readServiceSwitches(client(get), 1_000)).toEqual({ billingEnabled: false, complianceEnabled: true, emailEnabled: true });
    expect(get).toHaveBeenCalledWith('/config');
  });

  it('a switch platform does not report as true reads as off', async () => {
    const get = jest.fn<AnyFn>(async () => ({ data: { serviceFeatures: { billing: true, email: false } } }));
    expect(await readServiceSwitches(client(get), 1_000)).toEqual({ billingEnabled: true, complianceEnabled: false, emailEnabled: false });
  });

  it('an email switch platform did not report reads as UNKNOWN (null), never as off', async () => {
    const get = jest.fn<AnyFn>(async () => ({ data: { serviceFeatures: { billing: true } } }));
    expect(await readServiceSwitches(client(get), 1_000)).toEqual({ billingEnabled: true, complianceEnabled: false, emailEnabled: null });
  });

  it('reuses one answer for SERVICE_SWITCHES_TTL_MS, then reads again', async () => {
    const get = jest.fn<AnyFn>(async () => ({ data: { serviceFeatures: { billing: true, compliance: true } } }));
    await readServiceSwitches(client(get), 1_000);
    await readServiceSwitches(client(get), 1_000 + SERVICE_SWITCHES_TTL_MS - 1);
    expect(get).toHaveBeenCalledTimes(1);
    await readServiceSwitches(client(get), 1_000 + SERVICE_SWITCHES_TTL_MS);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('a failed read hides nothing, never throws, and is NOT cached', async () => {
    const get = jest.fn<AnyFn>(async () => { throw new Error('ECONNREFUSED'); });
    // The email switch is UNKNOWN on a failed read: a diagnosis must not call it off.
    expect(await readServiceSwitches(client(get), 1_000)).toEqual({ billingEnabled: true, complianceEnabled: true, emailEnabled: null });
    get.mockImplementation(async () => ({ data: { serviceFeatures: { billing: false, compliance: false, email: true } } }));
    expect(await readServiceSwitches(client(get), 1_001)).toEqual({ billingEnabled: false, complianceEnabled: false, emailEnabled: true });
  });

  it('a reply without serviceFeatures is a failed read', async () => {
    const get = jest.fn<AnyFn>(async () => ({ data: {} }));
    expect(await readServiceSwitches(client(get), 1_000)).toEqual({ billingEnabled: true, complianceEnabled: true, emailEnabled: null });
    expect(get).toHaveBeenCalledTimes(1);
    await readServiceSwitches(client(get), 1_001);
    expect(get).toHaveBeenCalledTimes(2);
  });
});
