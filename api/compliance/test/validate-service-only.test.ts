// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * POST /validate/{target} (the ENFORCEMENT leg) is service-only.
 *
 * It writes a compliance_check_log row and notifies the org's channels with the
 * caller's entityId / entityName — only api/plugin and api/pipeline (service
 * tokens, while creating or updating the entity) call it. A user token that
 * could reach it could forge check-log entries and spam every notification
 * channel. People and the Ask agent use the side-effect-free `/dry-run` leg,
 * which keeps accepting a `compliance:read` user.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { stubModule } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

const evaluateEntityMock = jest.fn(async (..._a: unknown[]) => ({
  result: { passed: true, violations: [], warnings: [], blocked: false, rulesEvaluated: 0, rulesSkipped: 0, exemptionsApplied: [] },
  deferredFields: [] as string[],
  unresolved: [] as string[],
}));

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  isSystemAdmin: () => false,
  sendError: jest.fn((res: any, status: number, msg: string, code?: string) => res.status(status).json({ message: msg, code })),
  validateBody: (req: any, _schema: any) => ({ ok: true, value: req.body }),
  sendBadRequest: jest.fn((res: any, msg: string, code?: string) => res.status(400).json({ message: msg, code })),
  sendSuccess: jest.fn((res: any, status: number, data: any) => res.status(status).json({ data })),
  createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }),
}));

jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', {
  incCounter: () => undefined,
  observe: () => undefined,
  withRoute: (h: Function) => async (req: any, res: any) => h({ req, res, ctx: { log: jest.fn() }, orgId: 'org-a', userId: req.user?.sub ?? 'u' }),
}));

jest.unstable_mockModule('@pipeline-builder/pipeline-data', () => stubModule('@pipeline-builder/pipeline-data', {}));
jest.unstable_mockModule('../src/helpers/evaluate-entity.js', () => ({ evaluateEntity: (...a: unknown[]) => evaluateEntityMock(...a) }));
jest.unstable_mockModule('../src/helpers/compliance-check-log.js', () => ({ logComplianceCheck: jest.fn(async () => undefined) }));
jest.unstable_mockModule('../src/helpers/compliance-notifier.js', () => ({
  notifyComplianceBlock: jest.fn(async () => undefined),
  notifyComplianceWarnings: jest.fn(async () => undefined),
}));
jest.unstable_mockModule('../src/helpers/org-hierarchy-client.js', () => ({ resolveParentOrgId: jest.fn(async () => undefined) }));
jest.unstable_mockModule('../src/services/compliance-exemption-service.js', () => ({
  complianceExemptionService: { getActiveExemptionsForEntity: jest.fn(async () => []) },
}));
jest.unstable_mockModule('../src/services/compliance-rule-service.js', () => ({
  complianceRuleService: { findActiveByOrgAndTarget: jest.fn(async () => []) },
}));

const { createValidateRoutes } = await import('../src/routes/validate.js');

/** Run the whole route — every gate, then the handler — the way Express would. */
async function run(path: string, user: any, body: any) {
  const router = createValidateRoutes();
  const layer = (router.stack as any[]).find((l) => l.route?.path === path && l.route?.methods?.post);
  if (!layer) throw new Error(`no POST ${path}`);
  const json = jest.fn();
  const status = jest.fn().mockReturnValue({ json });
  const req = { body, user, method: 'POST', headers: {} } as any;
  const res = { status, json } as any;
  for (const { handle } of layer.route.stack as Array<{ handle: Function }>) {
    let advanced = false;
    await handle(req, res, () => { advanced = true; });
    if (!advanced) break;
  }
  return { status, json };
}

const USER = { sub: 'u-1', organizationId: 'org-a', permissions: ['compliance:read'] };
const SERVICE = { sub: 'service:plugin', principalType: 'service', organizationId: 'org-a' };

beforeEach(() => { jest.clearAllMocks(); });

describe('POST /validate/{target} — enforcement is service-only', () => {
  it.each(['plugin', 'pipeline'])('403s a USER token on /%s, without evaluating', async (target) => {
    const { status } = await run(`/${target}`, USER, { attributes: {}, entityName: 'forged' });
    expect(status).toHaveBeenCalledWith(403);
    expect(evaluateEntityMock).not.toHaveBeenCalled();
  });

  it('serves a SERVICE principal', async () => {
    const { status } = await run('/plugin', SERVICE, { attributes: {} });
    expect(status).toHaveBeenCalledWith(200);
  });

  it('still serves a compliance:read USER on the dry-run leg', async () => {
    const { status } = await run('/plugin/dry-run', USER, { attributes: {} });
    expect(status).toHaveBeenCalledWith(200);
  });
});
