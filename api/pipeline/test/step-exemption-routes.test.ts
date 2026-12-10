// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Scan-step exemption routes: who may request, approve, reject and revoke; the
 * two-person rule and its one exception (the sole member of a single-seat
 * account, checked against platform at approval time and failing closed); and
 * the active read synth uses. The store is an in-memory fake with the real
 * store's guards (one live request per step, decide-only-pending).
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { stubModule } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

const mockRecordAudit = jest.fn<AnyFn>();
const mockFindById = jest.fn<AnyFn>();
const mockResolve = jest.fn<AnyFn>();

jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', {
  withRoute: (handler: any) => async (req: any, res: any) => {
    const ctx = { log: jest.fn<AnyFn>(), identity: { orgId: 'acme' }, requestId: 'req-1' };
    await handler({ req, res, ctx, orgId: 'acme', userId: req.user?.sub ?? 'user-1' });
  },
  createAuthenticatedWithOrgRoute: () => [],
}));

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  recordAudit: (...a: unknown[]) => mockRecordAudit(...a),
  getParam: (params: Record<string, string>, key: string) => params[key],
}));

jest.unstable_mockModule('../src/services/pipeline-service.js', () => ({
  pipelineService: { findById: (...a: unknown[]) => mockFindById(...a) },
}));
jest.unstable_mockModule('../src/helpers/plugin-contract-check.js', () => ({
  requiredSecretNames: () => [],
  setContractListingSourceForTests: () => {},
  resolveContractPlugin: (...a: unknown[]) => mockResolve(...a),
  checkPluginContracts: async () => ({ violations: [], vulnerabilities: [], unresolved: [], secretNeeds: [] }),
  checkStepFailureBehaviors: async () => [],
  formatContractViolations: () => '',
  recordPipelineResolution: async () => undefined,
}));

const { createStepExemptionRoutes, setApprovalContextFetchForTests } = await import('../src/routes/step-exemption-routes.js');
const { setStepExemptionStoreForTests, StepExemptionExistsError } = await import('../src/services/step-exemption-store.js');

const NOW = new Date('2026-12-10T12:00:00Z');
const PIPE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const pipeline = {
  id: PIPE,
  orgId: 'acme',
  props: { stages: [{ stageName: 'Security', steps: [{ plugin: { name: 'npm-audit' } }, { plugin: { name: 'eslint' } }] }] },
};

/** In-memory store with the real store's guards. */
function memoryStore() {
  const rows: any[] = [];
  let n = 0;
  return {
    rows,
    list: async (o: string, p: string) => rows.filter((r) => r.orgId === o && r.pipelineId === p),
    active: async (o: string, p: string, at: Date) => rows.filter((r) => r.orgId === o && r.pipelineId === p && r.status === 'approved' && r.expiresAt > at),
    get: async (o: string, p: string, id: string) => rows.find((r) => r.orgId === o && r.pipelineId === p && r.id === id) ?? null,
    create: async (input: any, at: Date) => {
      if (rows.some((r) => r.pipelineId === input.pipelineId && r.stepKey === input.stepKey && ['pending', 'approved'].includes(r.status) && r.expiresAt > at)) {
        throw new StepExemptionExistsError();
      }
      const row = { id: `ex-${++n}`, status: 'pending', requestedAt: at, decidedBy: null, decidedAt: null, approval: null, rejectionReason: null, revokedBy: null, revokedAt: null, updatedAt: at, ...input };
      rows.push(row);
      return row;
    },
    decide: async (o: string, p: string, id: string, d: any, at: Date) => {
      const r = rows.find((x) => x.orgId === o && x.pipelineId === p && x.id === id && x.status === 'pending' && (d.status !== 'approved' || x.expiresAt > at));
      if (!r) return null;
      Object.assign(r, { status: d.status, decidedBy: d.decidedBy, decidedAt: at, approval: d.status === 'approved' ? (d.approval ?? 'two_person') : null, rejectionReason: d.rejectionReason ?? null });
      return r;
    },
    revoke: async (o: string, p: string, id: string, by: string, at: Date) => {
      const r = rows.find((x) => x.orgId === o && x.pipelineId === p && x.id === id && ['pending', 'approved'].includes(x.status));
      if (!r) return null;
      Object.assign(r, { status: 'revoked', revokedBy: by, revokedAt: at });
      return r;
    },
  };
}

const router = createStepExemptionRoutes(() => NOW) as any;
const handler = (method: string, path: string) => {
  const stack = router.stack.find((l: any) => l.route?.path === path && l.route.methods[method]).route.stack;
  return stack[stack.length - 1].handle;
};
const res = () => {
  const r: any = { status: jest.fn<AnyFn>(), json: jest.fn<AnyFn>(), setHeader: jest.fn<AnyFn>(), headersSent: false };
  r.status.mockReturnValue(r);
  r.json.mockReturnValue(r);
  return r;
};
const body = (r: any) => r.json.mock.calls[0][0];
const req = (over: Record<string, unknown> = {}): any => ({ params: { id: PIPE }, query: {}, body: {}, headers: {}, user: { sub: 'u-req' }, ...over });

const post = handler('post', '/:id/step-exemptions');
const review = handler('put', '/:id/step-exemptions/:exemptionId/review');
const revoke = handler('delete', '/:id/step-exemptions/:exemptionId');
const list = handler('get', '/:id/step-exemptions');
const valid = { stepKey: 'Security/npm-audit', reason: 'Fix ships upstream next sprint (SEC-42).', days: 7 };

let store: ReturnType<typeof memoryStore>;
const approvalCtx = jest.fn<AnyFn>();

beforeEach(() => {
  jest.clearAllMocks();
  store = memoryStore();
  setStepExemptionStoreForTests(store as never);
  setApprovalContextFetchForTests((...a: unknown[]) => approvalCtx(...a));
  mockFindById.mockResolvedValue(pipeline);
  mockResolve.mockImplementation(async (filter: any) => ({
    plugin: { name: filter.name, version: '1.0.5', category: filter.name === 'npm-audit' ? 'security' : 'quality', publisher: null },
  }));
});

async function filed(): Promise<string> {
  const r = res();
  await post(req({ body: valid }), r);
  return body(r).data.exemption.id;
}

// The gates (permission, aal2, step-up) are asserted against the REAL middleware by
// route-coverage.test.ts and the generated route table, not here (this suite mocks api-core).

describe('POST /:id/step-exemptions (request)', () => {
  it('files a pending request on a security step, expiring after the days asked, audited without the reason', async () => {
    const r = res();
    await post(req({ body: valid }), r);
    expect(r.status).toHaveBeenCalledWith(201);
    expect(body(r).data.exemption).toMatchObject({ stepKey: 'Security/npm-audit', plugin: 'npm-audit', status: 'pending', active: false, expiresAt: '2026-12-17T12:00:00.000Z', requestedBy: 'u-req' });
    const audit = mockRecordAudit.mock.calls[0][0] as any;
    expect(audit).toMatchObject({ action: 'pipeline.step_exemption.request', targetType: 'pipeline_step_exemption' });
    expect(JSON.stringify(audit.details)).not.toContain(valid.reason);
  });

  it('refuses a step that is not in the pipeline, or not a security step: 400 STEP_EXEMPTION_NOT_ALLOWED', async () => {
    for (const stepKey of ['Security/trivy', 'Security/eslint', 'synth']) {
      const r = res();
      await post(req({ body: { ...valid, stepKey } }), r);
      expect(r.status).toHaveBeenCalledWith(400);
      expect(body(r).code).toBe('STEP_EXEMPTION_NOT_ALLOWED');
    }
    expect(store.rows).toHaveLength(0);
  });

  it('refuses a second live request on the same step: 409 STEP_EXEMPTION_EXISTS', async () => {
    await filed();
    const r = res();
    await post(req({ body: valid }), r);
    expect(r.status).toHaveBeenCalledWith(409);
    expect(body(r).code).toBe('STEP_EXEMPTION_EXISTS');
  });

  it('404s another org\'s pipeline', async () => {
    mockFindById.mockResolvedValueOnce({ ...pipeline, orgId: 'other' });
    const r = res();
    await post(req({ body: valid }), r);
    expect(r.status).toHaveBeenCalledWith(404);
  });
});

describe('PUT /:id/step-exemptions/:exemptionId/review (two-person rule)', () => {
  it('a different person approves: two_person, active, audited', async () => {
    const id = await filed();
    const r = res();
    await review(req({ params: { id: PIPE, exemptionId: id }, body: { decision: 'approved' }, user: { sub: 'u-app' } }), r);
    expect(r.status).toHaveBeenCalledWith(200);
    expect(body(r).data.exemption).toMatchObject({ status: 'approved', active: true, approval: 'two_person', decidedBy: 'u-app' });
    expect(approvalCtx).not.toHaveBeenCalled();
    expect(mockRecordAudit).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'pipeline.step_exemption.approve', details: expect.objectContaining({ approval: 'two_person' }) }));
  });

  it('the requester approving their own: refused on a multi-seat account (403, failed approval audited)', async () => {
    const id = await filed();
    approvalCtx.mockResolvedValueOnce({ seatLimit: 3, seatsUsed: 1, teams: 0 });
    const r = res();
    await review(req({ params: { id: PIPE, exemptionId: id }, body: { decision: 'approved' }, user: { sub: 'u-req', isAdmin: true } }), r);
    expect(r.status).toHaveBeenCalledWith(403);
    expect(body(r).code).toBe('STEP_EXEMPTION_SELF_APPROVE');
    expect(store.rows[0].status).toBe('pending');
    expect(mockRecordAudit).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'pipeline.step_exemption.approve', outcome: 'failure' }));
  });

  it('the sole member of a single-seat account, an admin, may approve their own: sole_member, with the seat counts audited', async () => {
    const id = await filed();
    approvalCtx.mockResolvedValueOnce({ seatLimit: 1, seatsUsed: 1, teams: 0 });
    const r = res();
    await review(req({ params: { id: PIPE, exemptionId: id }, body: { decision: 'approved' }, user: { sub: 'u-req', isAdmin: true } }), r);
    expect(r.status).toHaveBeenCalledWith(200);
    expect(body(r).data.exemption).toMatchObject({ status: 'approved', approval: 'sole_member' });
    expect(approvalCtx).toHaveBeenCalledWith('acme');
    expect(mockRecordAudit).toHaveBeenLastCalledWith(expect.objectContaining({
      action: 'pipeline.step_exemption.approve',
      details: expect.objectContaining({ approval: 'sole_member', seats: { seatLimit: 1, seatsUsed: 1, teams: 0 } }),
    }));
  });

  it('the sole member who is not an admin, or with a pending invite, is refused', async () => {
    const id = await filed();
    for (const [ctx, isAdmin] of [[{ seatLimit: 1, seatsUsed: 1, teams: 0 }, false], [{ seatLimit: 1, seatsUsed: 2, teams: 0 }, true]] as const) {
      approvalCtx.mockResolvedValueOnce(ctx);
      const r = res();
      await review(req({ params: { id: PIPE, exemptionId: id }, body: { decision: 'approved' }, user: { sub: 'u-req', isAdmin } }), r);
      expect(r.status).toHaveBeenCalledWith(403);
    }
  });

  it('fails closed when platform can\'t confirm the membership', async () => {
    const id = await filed();
    approvalCtx.mockRejectedValueOnce(new Error('platform down'));
    const r = res();
    await review(req({ params: { id: PIPE, exemptionId: id }, body: { decision: 'approved' }, user: { sub: 'u-req', isAdmin: true } }), r);
    expect(r.status).toHaveBeenCalledWith(403);
    expect(body(r).message).toMatch(/could not be confirmed/);
    expect(store.rows[0].status).toBe('pending');
  });

  it('the requester may reject (withdraw) their own without the rule; a decided request is not pending (409)', async () => {
    const id = await filed();
    const r = res();
    await review(req({ params: { id: PIPE, exemptionId: id }, body: { decision: 'rejected', rejectionReason: 'fixed it' }, user: { sub: 'u-req' } }), r);
    expect(r.status).toHaveBeenCalledWith(200);
    expect(approvalCtx).not.toHaveBeenCalled();
    const again = res();
    await review(req({ params: { id: PIPE, exemptionId: id }, body: { decision: 'approved' }, user: { sub: 'u-app' } }), again);
    expect(again.status).toHaveBeenCalledWith(409);
    expect(body(again).code).toBe('STEP_EXEMPTION_NOT_PENDING');
  });
});

describe('DELETE (revoke) and GET (list / active)', () => {
  it('revokes an approved exemption, after which synth sees none', async () => {
    const id = await filed();
    await review(req({ params: { id: PIPE, exemptionId: id }, body: { decision: 'approved' }, user: { sub: 'u-app' } }), res());

    const active = res();
    await list(req({ query: { active: 'true' } }), active);
    expect(body(active).data.exemptions).toEqual([expect.objectContaining({ stepKey: 'Security/npm-audit', approvedBy: 'u-app', approval: 'two_person', requestedBy: 'u-req' })]);

    const r = res();
    await revoke(req({ params: { id: PIPE, exemptionId: id }, user: { sub: 'u-rev' } }), r);
    expect(r.status).toHaveBeenCalledWith(200);
    expect(mockRecordAudit).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'pipeline.step_exemption.revoke' }));

    const after = res();
    await list(req({ query: { active: 'true' } }), after);
    expect(body(after).data.exemptions).toEqual([]);

    const again = res();
    await revoke(req({ params: { id: PIPE, exemptionId: id } }), again);
    expect(again.status).toHaveBeenCalledWith(404);
  });

  it('lists every request with its status, including the reason (the org\'s own text)', async () => {
    await filed();
    const r = res();
    await list(req(), r);
    expect(body(r).data.exemptions).toEqual([expect.objectContaining({ status: 'pending', reason: valid.reason })]);
  });
});
