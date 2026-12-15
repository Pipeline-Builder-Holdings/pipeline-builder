// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * RBAC/audit Tier 2 — the org-configuration mutations must leave a trail:
 *  - `updateOrgAIConfig` → `admin.org.ai-config.update`, recording only WHICH
 *    provider slots changed (field names) and NEVER a provider API-key value.
 * A refactor that silently drops the audit call — or that leaks a key value
 * into `details` — should fail these tests loudly.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { controllerHelperMock } from './helpers/controller-helper-mock.js';
import { apiCoreMock } from './helpers/mock-api-core.js';

const mockAudit = jest.fn();
const mockUpdateAIConfig = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockGetAIConfig = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockUpdateOrg = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockPublishAIChange = jest.fn<(...a: unknown[]) => Promise<unknown>>();
/** What `organizationService.updateAIConfig` resolves to: the view plus the org's own switch before/after. */
const updated = (aiEnabled = true, before = aiEnabled) => ({
  view: { providers: {}, aiEnabled, inherited: { providers: {} } },
  aiSwitch: { before, after: aiEnabled },
});

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  getParam: (params: Record<string, unknown>, key: string) => params?.[key],
  isServicePrincipal: () => false,
  sendError: (res: any, status: number, message: string, code?: string) =>
    res.status(status).json({ success: false, message, code }),
  sendSuccess: (res: any, status: number, data: unknown, message?: string) =>
    res.status(status).json({ success: true, statusCode: status, data, message }),
}));

jest.unstable_mockModule('../src/helpers/org-ai-change.js', () => ({
  publishOrgAIConfigChange: (...a: unknown[]) => mockPublishAIChange(...a),
}));
jest.unstable_mockModule('../src/helpers/audit.js', () => ({ audit: (...a: unknown[]) => mockAudit(...a) }));

jest.unstable_mockModule('../src/helpers/controller-helper.js', () => controllerHelperMock());

jest.unstable_mockModule('../src/helpers/org-hierarchy.js', () => ({ isAncestorOrg: async () => false, expandOrgScope: jest.fn() }));
jest.unstable_mockModule('../src/helpers/seats.js', () => ({ pooledSeatUsage: jest.fn(), pooledFeatureEntitlements: jest.fn() }));

// The AI-config audit records only the changed provider slot NAMES — mirror the
// real helper: return the body's keys (never their secret values).
jest.unstable_mockModule('../src/services/index.js', () => ({
  organizationService: {
    updateAIConfig: (...a: unknown[]) => mockUpdateAIConfig(...a),
    getAIConfig: (...a: unknown[]) => mockGetAIConfig(...a),
    update: (...a: unknown[]) => mockUpdateOrg(...a),
  },
  orgHierarchyService: {},
  changedAiProviderFields: (body: Record<string, unknown>) => Object.keys(body ?? {}).filter((k) => k !== 'regions'),
  // The REAL region helper: what reaches the audit row is exactly what it returns.
  changedAiProviderRegions: (body: Record<string, unknown>) => realChangedRegions(body),
}));
let realChangedRegions: (body: Record<string, unknown>) => Record<string, string | null> = () => ({});

jest.unstable_mockModule('../src/services/org-cascade-service.js', () => ({
  softDeleteOrg: jest.fn(),
  exportOrg: jest.fn(),
}));

jest.unstable_mockModule('../src/utils/validation.js', () => ({
  validateBody: (_schema: unknown, body: unknown) => body,
  createOrganizationSchema: {},
  updateOrganizationSchema: {},
  updateOrgIdentitySchema: {},
}));

const { updateOrganization, updateOrgAIConfig } = await import('../src/controllers/organization.js');
const { ORG_SLUG_IMMUTABLE } = await import('../src/services/org-errors.js');
({ changedAiProviderRegions: realChangedRegions } = await import('../src/services/organization-ai-secrets.js'));

function mockRes() {
  const res: any = {};
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);
  return res;
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('updateOrgAIConfig audit — admin.org.ai-config.update', () => {
  it('records only the changed provider slot NAMES, never a key value', async () => {
    mockUpdateAIConfig.mockResolvedValue(updated());

    const req: any = {
      user: { sub: 'admin-1', organizationId: 'org-acme' },
      body: { openai: 'sk-SUPER-SECRET-KEY-VALUE', anthropic: 'sk-ant-SECRET' },
    };
    await (updateOrgAIConfig as any)(req, mockRes());

    expect(mockAudit).toHaveBeenCalledTimes(1);
    const call = (mockAudit.mock.calls[0] as any);
    expect(call[1]).toBe('admin.org.ai-config.update');
    expect(call[2]).toMatchObject({
      targetType: 'organization',
      targetId: 'org-acme',
      affectedOrgId: 'org-acme',
      details: { providers: ['openai', 'anthropic'] },
    });
    // The secret key values must never reach the audit trail.
    expect(JSON.stringify(call[2].details)).not.toContain('SUPER-SECRET');
    expect(JSON.stringify(call[2].details)).not.toContain('sk-ant-SECRET');
  });

  it('records an Amazon Bedrock key save with its region and never the key', async () => {
    const bedrockKey = 'ABSK' + 'Qm'.repeat(30);
    mockUpdateAIConfig.mockResolvedValue(updated());
    const req: any = {
      user: { sub: 'admin-1', organizationId: 'org-acme' },
      body: { 'amazon-bedrock': bedrockKey, 'regions': { 'amazon-bedrock': 'eu-west-1' } },
    };
    await (updateOrgAIConfig as any)(req, mockRes());
    const call = mockAudit.mock.calls.find((c) => c[1] === 'admin.org.ai-config.update')!;
    expect((call[2] as { details: unknown }).details).toEqual({
      providers: ['amazon-bedrock'],
      regions: { 'amazon-bedrock': 'eu-west-1' },
    });
    expect(JSON.stringify(call[2])).not.toContain(bedrockKey);
  });

  it('records the cleared region when the Bedrock key is cleared', async () => {
    mockUpdateAIConfig.mockResolvedValue(updated());
    const req: any = { user: { sub: 'admin-1', organizationId: 'org-acme' }, body: { 'amazon-bedrock': null } };
    await (updateOrgAIConfig as any)(req, mockRes());
    const call = mockAudit.mock.calls.find((c) => c[1] === 'admin.org.ai-config.update')!;
    expect((call[2] as { details: unknown }).details).toEqual({ providers: ['amazon-bedrock'], regions: { 'amazon-bedrock': null } });
  });

  it('answers a short-term Bedrock key, a missing region and a stale region with explicit errors, unaudited', async () => {
    const errs = await import('../src/services/org-errors.js');
    const cases: Array<[string, number, RegExp]> = [
      [errs.ORG_AI_BEDROCK_KEY_SHORT_TERM, 400, /Short-term Amazon Bedrock API keys.*long-term.*ABSK/],
      [errs.ORG_AI_BEDROCK_KEY_INVALID, 400, /long-term Bedrock API key/],
      [errs.ORG_AI_BEDROCK_REGION_REQUIRED, 400, /needs a region: one of .*eu-west-1/],
      [errs.ORG_AI_BEDROCK_REGION_INVALID, 400, /region must be one of/],
      [errs.ORG_AI_BEDROCK_REGION_WITHOUT_KEY, 400, /stored Amazon Bedrock key/],
      [errs.ORG_AI_REGIONS_INVALID, 400, /only 'amazon-bedrock' takes a region/],
      [errs.ORG_AI_CONFIG_CONFLICT, 409, /reload and try again/],
    ];
    for (const [code, status, message] of cases) {
      mockUpdateAIConfig.mockRejectedValueOnce(new Error(code));
      const res = mockRes();
      await (updateOrgAIConfig as any)({ user: { sub: 'admin-1', organizationId: 'org-acme' }, body: { 'amazon-bedrock': 'x' } }, res);
      expect(res.status).toHaveBeenCalledWith(status);
      expect(res.json.mock.calls[0][0].message).toMatch(message);
    }
    expect(mockAudit).not.toHaveBeenCalled();
  });

  it('400s a provider key that is neither a string nor null, a non-boolean aiEnabled and a non-object body, before any write', async () => {
    const bodies: unknown[] = [
      { openai: 123 },
      { 'amazon-bedrock': { key: 'x' } },
      { anthropic: true },
      { aiEnabled: 'false' },
      ['openai'],
    ];
    for (const body of bodies) {
      const res = mockRes();
      await (updateOrgAIConfig as any)({ user: { sub: 'admin-1', organizationId: 'org-acme' }, body }, res);
      expect(res.status).toHaveBeenCalledWith(400);
    }
    expect(mockUpdateAIConfig).not.toHaveBeenCalled();
    expect(mockGetAIConfig).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  it('accepts a request with no JSON body as a no-op save', async () => {
    mockUpdateAIConfig.mockResolvedValue(updated());
    const res = mockRes();
    await (updateOrgAIConfig as any)({ user: { sub: 'admin-1', organizationId: 'org-acme' }, body: undefined }, res);
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('records the org AI switch with its before/after when it changes', async () => {
    mockUpdateAIConfig.mockResolvedValue(updated(false, true));
    const req: any = { user: { sub: 'admin-1', organizationId: 'org-acme' }, body: { aiEnabled: false } };
    await (updateOrgAIConfig as any)(req, mockRes());
    const call = mockAudit.mock.calls.find((c) => c[1] === 'admin.org.ai-config.update')!;
    expect((call[2] as { details: unknown }).details).toMatchObject({ aiEnabled: { before: true, after: false } });
    // The before/after come from the write itself: no separate pre-read (PLAT-10).
    expect(mockGetAIConfig).not.toHaveBeenCalled();
    // The actor is recorded with the key slots it saves (PLAT-11).
    expect(mockUpdateAIConfig).toHaveBeenCalledWith('org-acme', { aiEnabled: false }, 'admin-1');
  });

  it('publishes the change to every AI service cache after a successful save (PLAT-5)', async () => {
    mockUpdateAIConfig.mockResolvedValue(updated());
    await (updateOrgAIConfig as any)({ user: { sub: 'admin-1', organizationId: 'org-acme' }, body: { openai: null } }, mockRes());
    expect(mockPublishAIChange).toHaveBeenCalledWith('org-acme');
  });

  it('400s an unknown top-level field, naming it, before any write (PLAT-9)', async () => {
    for (const body of [{ amazon_bedrock: 'x' }, { Anthropic: 'x' }, { region: 'us-east-1' }]) {
      const res = mockRes();
      await (updateOrgAIConfig as any)({ user: { sub: 'admin-1', organizationId: 'org-acme' }, body }, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json.mock.calls[0][0].message).toBe(`unknown field ${Object.keys(body)[0]}`);
      expect(res.json.mock.calls[0][0].code).toBe('VALIDATION_ERROR');
    }
    expect(mockUpdateAIConfig).not.toHaveBeenCalled();
    expect(mockPublishAIChange).not.toHaveBeenCalled();
  });

  it('answers a team turning AI on under a parent that has it off with 409 ORG_AI_DISABLED_BY_PARENT, and a malformed key with 400 ORG_AI_KEY_INVALID', async () => {
    const errs = await import('../src/services/org-errors.js');
    for (const [code, status] of [[errs.ORG_AI_DISABLED_BY_PARENT, 409], [errs.ORG_AI_KEY_INVALID, 400]] as const) {
      mockUpdateAIConfig.mockRejectedValueOnce(new Error(code));
      const res = mockRes();
      await (updateOrgAIConfig as any)({ user: { sub: 'admin-1', organizationId: 'org-team' }, body: { aiEnabled: true } }, res);
      expect(res.status).toHaveBeenCalledWith(status);
      expect(res.json.mock.calls[0][0].code).toBe(code);
    }
    expect(mockAudit).not.toHaveBeenCalled();
  });
});

describe('updateOrganization (PUT /organization/:id) — audit + error mapping', () => {
  /**
   * `PUT /organization/:id` is `requireSystemAdmin`-gated and that gate now runs
   * FOR REAL (see helpers/controller-helper-mock.ts) — api-core's
   * `isSystemAdmin` reads the JWT's `isSuperAdmin` claim, so platform-admin
   * authority has to be carried by the FIXTURE.
   */
  const SYSADMIN = { sub: 'admin-1', organizationId: 'sysorg', isSuperAdmin: true };
  const req = (body: Record<string, unknown>, user: unknown = SYSADMIN): any =>
    ({ user, params: { id: 'org-acme' }, headers: {}, body });

  it('audits org.update against the edited org, naming the changed fields', async () => {
    mockUpdateOrg.mockResolvedValue({
      organization: { id: 'org-acme', name: 'Acme Corp', slug: 'acme', description: 'x' },
      before: { id: 'org-acme', name: 'Acme', slug: 'acme', description: '' },
    });
    const r = req({ name: 'Acme Corp', description: 'x' });
    const res = mockRes();
    await (updateOrganization as any)(r, res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(mockAudit).toHaveBeenCalledWith(r, 'org.update', expect.objectContaining({
      targetType: 'organization',
      targetId: 'org-acme',
      affectedOrgId: 'org-acme',
      details: {
        fields: ['name', 'description'],
        before: { name: 'Acme', description: '' },
        after: { name: 'Acme Corp', description: 'x' },
      },
    }));
  });

  it('maps ORG_SLUG_IMMUTABLE to a 400 that says why, instead of a 500', async () => {
    mockUpdateOrg.mockRejectedValue(new Error(ORG_SLUG_IMMUTABLE));
    const res = mockRes();
    await (updateOrganization as any)(req({ slug: 'renamed' }), res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      code: 'ORG_SLUG_IMMUTABLE',
      message: expect.stringContaining('cannot be changed: it names the organization\'s pipelines and pipeline-runner prefixes'),
    }));
    expect(mockAudit).not.toHaveBeenCalled();
  });

  // Negative: this route is fleet-wide (it can move tier/quota), so nothing
  // short of a platform admin reaches the service — not even an owner of the
  // very org named in `:id`.
  it.each([
    ['an anonymous caller', null, 401],
    ['an owner of the target org', { sub: 'o1', organizationId: 'org-acme', role: 'owner' }, 403],
  ] as const)('refuses %s: no write, no audit', async (_label, user, status) => {
    const res = mockRes();
    await (updateOrganization as any)(req({ name: 'Acme Corp' }, user), res);

    expect(res.status).toHaveBeenCalledWith(status);
    expect(mockUpdateOrg).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });
});
