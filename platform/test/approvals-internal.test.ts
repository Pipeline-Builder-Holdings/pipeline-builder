// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * GET /internal/approvals/:orgId/context — the account's seat limit, seats in
 * use (members + pending invites, as the seat cap counts them) and teams, read
 * at the account ROOT. The pipeline service decides the sole-member rule on it.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { controllerHelperMock } from './helpers/controller-helper-mock.js';
import { apiCoreMock } from './helpers/mock-api-core.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

const ROOT = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const TEAM = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const docs = new Map<string, Record<string, unknown>>();
const mockLineage = jest.fn<(id: string) => Promise<{ rootOrgId: string }>>();
const mockScope = jest.fn<(id: string) => Promise<string[]>>();
const mockSeatsUsed = jest.fn<(ids: readonly string[]) => Promise<number>>();

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  sendError: (res: any, status: number, msg: string) => res.status(status).json({ success: false, message: msg }),
  sendSuccess: (res: any, status: number, data: unknown) => res.status(status).json({ success: true, data }),
}));
jest.unstable_mockModule('../src/helpers/controller-helper.js', () => controllerHelperMock());
jest.unstable_mockModule('../src/helpers/org-hierarchy.js', () => ({
  resolveOrgLineage: (id: string) => mockLineage(id),
  expandOrgScope: (id: string) => mockScope(id),
}));
jest.unstable_mockModule('../src/helpers/seats.js', () => ({ seatsUsedAcross: (ids: readonly string[]) => mockSeatsUsed(ids) }));
jest.unstable_mockModule('../src/models/index.js', () => ({
  Organization: {
    findById: (id: unknown) => ({ select: () => ({ lean: async () => docs.get(String(id)) ?? null }) }),
  },
}));

const { getOrgApprovalContextInternal } = await import('../src/controllers/approvals-internal.js');

function mockRes() {
  const res: any = { statusCode: 0, body: undefined };
  res.status = jest.fn((c: number) => { res.statusCode = c; return res; });
  res.json = jest.fn((b: unknown) => { res.body = b; return res; });
  return res;
}
const call = async (orgId: string) => {
  const res = mockRes();
  await (getOrgApprovalContextInternal as any)(
    { params: { orgId }, user: { principalType: 'service', sub: 'service:pipeline', organizationId: 'system' }, headers: {} },
    res,
  );
  return res;
};

beforeEach(() => {
  docs.clear();
  jest.clearAllMocks();
});

describe('getOrgApprovalContextInternal', () => {
  it('a single-seat account with one member and no teams', async () => {
    docs.set(ROOT, { _id: ROOT, quotas: { seats: 1 } });
    mockLineage.mockResolvedValue({ rootOrgId: ROOT });
    mockScope.mockResolvedValue([ROOT]);
    mockSeatsUsed.mockResolvedValue(1);
    const res = await call(ROOT);
    expect(res.statusCode).toBe(200);
    expect(res.body.data).toEqual({ seatLimit: 1, seatsUsed: 1, teams: 0 });
  });

  it('answers for a team from its account root: the root\'s seats, every team counted', async () => {
    docs.set(TEAM, { _id: TEAM });
    docs.set(ROOT, { _id: ROOT, quotas: { seats: 8 } });
    mockLineage.mockResolvedValue({ rootOrgId: ROOT });
    mockScope.mockResolvedValue([ROOT, TEAM]);
    mockSeatsUsed.mockResolvedValue(4);
    const res = await call(TEAM);
    expect(res.body.data).toEqual({ seatLimit: 8, seatsUsed: 4, teams: 1 });
    expect(mockSeatsUsed).toHaveBeenCalledWith([ROOT, TEAM]);
  });

  it('an unlimited account (no seat quota) is -1', async () => {
    docs.set(ROOT, { _id: ROOT });
    mockLineage.mockResolvedValue({ rootOrgId: ROOT });
    mockScope.mockResolvedValue([ROOT]);
    mockSeatsUsed.mockResolvedValue(1);
    expect((await call(ROOT)).body.data.seatLimit).toBe(-1);
  });

  it('404s an unknown org and 400s a malformed id', async () => {
    expect((await call(ROOT)).statusCode).toBe(404);
    expect((await call('not-an-id')).statusCode).toBe(400);
  });
});
