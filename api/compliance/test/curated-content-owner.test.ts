// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Published rules and template policies are the SYSTEM org's catalog: every
 * read that surfaces them (the published catalog, the template list, rule and
 * policy visibility) looks for them in the system org only.
 *
 * The create routes checked only that the caller was a sysadmin, so a sysadmin
 * whose token named another org minted a published rule / template policy INTO
 * that org: invisible in the catalog, yet subscribable by id (the subscription
 * lookups filter on scope alone), and never enforced for the org that owned it.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { stubModule, routeHandler } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

const SYSTEM_ORG = '000000000000000000000001';

const createRuleMock = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const createPolicyMock = jest.fn<(...a: unknown[]) => Promise<unknown>>();

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  recordAudit: jest.fn(),
  validateBody: (req: any) => ({ ok: true, value: req.body }),
  sendBadRequest: jest.fn((res: any, msg: string) => res.status(400).json({ message: msg })),
  sendError: jest.fn((res: any, status: number, msg: string, code: string) => res.status(status).json({ message: msg, code })),
  sendSuccess: jest.fn((res: any, status: number, data: any) => res.status(status).json({ data })),
}));

jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', {
  withRoute: (h: Function) => async (req: any, res: any) => {
    await h({ req, res, ctx: { log: jest.fn() }, orgId: req.__orgId, userId: req.user?.sub });
  },
}));

jest.unstable_mockModule('../src/services/compliance-rule-service.js', () => ({
  complianceRuleService: { create: (...a: unknown[]) => createRuleMock(...a) },
}));
jest.unstable_mockModule('../src/services/policy-service.js', () => ({
  compliancePolicyService: { createWithRules: (...a: unknown[]) => createPolicyMock(...a) },
}));

const { createCreateRuleRoutes } = await import('../src/routes/create-rules.js');
const { createCreatePolicyRoutes } = await import('../src/routes/create-policies.js');

function makeRes() {
  const json = jest.fn();
  const status = jest.fn().mockReturnValue({ json });
  return { res: { status, json } as any, status };
}

const SUPERADMIN = { sub: 'u-root', isSuperAdmin: true };

beforeEach(() => {
  jest.clearAllMocks();
  createRuleMock.mockResolvedValue({ id: 'r-1', name: 'n', target: 'plugin', scope: 'published' });
  createPolicyMock.mockResolvedValue({ id: 'p-1', name: 'n', version: '1.0.0', isTemplate: true });
});

describe('a published rule is created in the system org only', () => {
  const create = () => routeHandler(createCreateRuleRoutes(), 'post', '/');

  it('refuses a sysadmin whose org is not the system org', async () => {
    const { res, status } = makeRes();
    await create()({ __orgId: 'org-tenant', body: { name: 'n', target: 'plugin', scope: 'published' }, user: SUPERADMIN } as any, res);
    expect(status).toHaveBeenCalledWith(403);
    expect(createRuleMock).not.toHaveBeenCalled();
  });

  it('admits a sysadmin in the system org', async () => {
    const { res, status } = makeRes();
    await create()({ __orgId: SYSTEM_ORG, body: { name: 'n', target: 'plugin', scope: 'published' }, user: SUPERADMIN } as any, res);
    expect(status).toHaveBeenCalledWith(201);
  });

  it('still refuses a non-sysadmin in the system org', async () => {
    const { res, status } = makeRes();
    await create()({ __orgId: SYSTEM_ORG, body: { name: 'n', target: 'plugin', scope: 'published' }, user: { sub: 'u-1' } } as any, res);
    expect(status).toHaveBeenCalledWith(403);
    expect(createRuleMock).not.toHaveBeenCalled();
  });
});

describe('a template policy is created in the system org only', () => {
  const create = () => routeHandler(createCreatePolicyRoutes(), 'post', '/');

  it('refuses a sysadmin whose org is not the system org', async () => {
    const { res, status } = makeRes();
    await create()({ __orgId: 'org-tenant', body: { name: 'n', isTemplate: true }, user: SUPERADMIN } as any, res);
    expect(status).toHaveBeenCalledWith(403);
    expect(createPolicyMock).not.toHaveBeenCalled();
  });

  it('admits a sysadmin in the system org', async () => {
    const { res, status } = makeRes();
    await create()({ __orgId: SYSTEM_ORG, body: { name: 'n', isTemplate: true }, user: SUPERADMIN } as any, res);
    expect(status).toHaveBeenCalledWith(201);
  });
});
