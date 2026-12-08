// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * GET /compliance/rules/:id for a team reading its parent's propagated rule.
 * The list shows that rule (labelled inherited), so opening it must answer the
 * same labelled rule, not a 404.
 */

import { jest, describe, it, expect } from '@jest/globals';
import { type AnyFn, stubModule } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

const RULE_ID = '11111111-1111-4111-8111-111111111111';
const PARENT = 'org-parent';
const PARENT_RULE = { id: RULE_ID, orgId: PARENT, name: 'parent-rule', propagateToChildren: true };

const findById = jest.fn<AnyFn>(async (_id: string, _orgId: string, parentOrgId?: string) => (parentOrgId === PARENT ? PARENT_RULE : null));

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  sendEntityNotFound: jest.fn((res: any) => res.status(404).json({})),
  sendSuccess: jest.fn((res: any, status: number, data: any) => res.status(status).json({ success: true, data })),
}));
jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', {
  withRoute: (h: Function) => async (req: any, res: any) => {
    await h({ req, res, ctx: { log: jest.fn() }, orgId: 'org-team', userId: 'u-1' });
  },
}));
const inactivePolicyIds = jest.fn<AnyFn>(async () => new Set<string>());
jest.unstable_mockModule('../src/services/compliance-rule-service.js', () => ({ complianceRuleService: { findById, inactivePolicyIds } }));
jest.unstable_mockModule('../src/helpers/org-hierarchy-client.js', () => ({ resolveOrgName: async () => 'Parent Org' }));

const { createReadRuleRoutes } = await import('../src/routes/read-rules.js');

async function get(user: Record<string, unknown>) {
  const layer = (createReadRuleRoutes().stack as any[]).find((l) => l.route?.path === '/:id' && l.route?.methods?.get);
  const json = jest.fn<AnyFn>();
  const status = jest.fn<AnyFn>().mockReturnValue({ json });
  await layer.route.stack[layer.route.stack.length - 1].handle({ params: { id: RULE_ID }, query: {}, user }, { status, json });
  return { status, body: json.mock.calls[0]?.[0] as any };
}

describe('GET /rules/:id — inherited rule', () => {
  it('answers the parent\'s propagated rule to a team, labelled with its source', async () => {
    const { status, body } = await get({ sub: 'u-1', organizationId: 'org-team', parentOrganizationId: PARENT });
    expect(status).toHaveBeenCalledWith(200);
    expect(body.data.rule).toMatchObject({ id: RULE_ID, inherited: true, sourceOrgId: PARENT, sourceOrgName: 'Parent Org' });
    expect(findById).toHaveBeenCalledWith(RULE_ID, 'org-team', PARENT);
  });

  it('a root org (no parent) still 404s a rule it does not own', async () => {
    const { status } = await get({ sub: 'u-1', organizationId: 'org-team' });
    expect(status).toHaveBeenCalledWith(404);
  });
});

describe('GET /rules/:id — rule of a deactivated policy', () => {
  it('is stamped policyInactive, so the UI does not show it as enforced', async () => {
    findById.mockResolvedValueOnce({ id: RULE_ID, orgId: 'org-team', name: 'r', isActive: true, policyId: 'p-off' });
    inactivePolicyIds.mockResolvedValueOnce(new Set(['p-off']));
    const { status, body } = await get({ sub: 'u-1', organizationId: 'org-team' });
    expect(status).toHaveBeenCalledWith(200);
    expect(body.data.rule).toMatchObject({ id: RULE_ID, policyInactive: true });
  });

  it('a rule of an active policy carries no stamp', async () => {
    findById.mockResolvedValueOnce({ id: RULE_ID, orgId: 'org-team', name: 'r', isActive: true, policyId: 'p-on' });
    const { body } = await get({ sub: 'u-1', organizationId: 'org-team' });
    expect(body.data.rule.policyInactive).toBeUndefined();
  });
});
