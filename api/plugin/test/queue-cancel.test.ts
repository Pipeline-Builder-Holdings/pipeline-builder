// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The org's live builds (routes/queue-status.ts): `GET /active` lists the
 * caller's queued and running builds, and `POST /:jobId/cancel` removes a
 * queued one (slot refunded, staged context deleted) or flags a running one
 * for its worker to stop; a finished build is 409 PLUGIN_BUILD_NOT_CANCELLABLE,
 * another org's is 404. Every cancel is one `plugin.build.cancel` audit row.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { stubModule } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

const ORG = '000000000000000000000001';
const OTHER = '000000000000000000000002';

/** Jobs per state of the one tier queue. */
let jobsByState: Record<string, any[]> = {};
const getJobs = jest.fn(async (types: string[], start: number = 0, end: number = -1) => {
  const all = types.flatMap((t) => jobsByState[t] ?? []);
  return end < 0 ? all.slice(start) : all.slice(start, end + 1);
});
const getJob = jest.fn(async (id: string) => Object.values(jobsByState).flat().find((j) => j.id === id) ?? null);
const queue = { name: 'plugin-build-developer', getJobs, getJob, getJobCounts: jest.fn() };

const redisKeys = new Map<string, string>();
const redis = {
  set: jest.fn(async (k: string, v: string) => { redisKeys.set(k, v); return 'OK'; }),
  exists: jest.fn(async (k: string) => (redisKeys.has(k) ? 1 : 0)),
};

jest.unstable_mockModule('../src/queue/connections.js', () => ({
  getBuildCfg: () => ({ orgBuildSlots: { standard: 5, flexible: 8 } }),
  getConnectionForDb: () => ({ hgetall: async () => ({}), get: async () => null, eval: async () => 1, decr: async () => 0, hdel: async () => 0 }),
  getConnectionForTier: () => redis,
  getAllTierQueues: () => [{ tier: 'developer', queue }],
  getDeadLetterQueue: () => ({ getJobCounts: jest.fn(), getJobs: jest.fn(), getJob: jest.fn() }),
  findFailedJobs: async () => [],
}));
const releasePluginQuota = jest.fn<AnyFn>();
jest.unstable_mockModule('../src/queue/build-quota.js', () => ({ releasePluginQuota }));
const cleanupBuildArtifacts = jest.fn<AnyFn>();
jest.unstable_mockModule('../src/queue/build-workspace.js', () => ({ cleanupBuildArtifacts }));
jest.unstable_mockModule('../src/queue/plugin-build-dlq.js', () => ({ purgeDlq: jest.fn() }));
jest.unstable_mockModule('../src/queue/requeue.js', () => ({ dismissFailedJob: jest.fn(), replayDlqJob: jest.fn(), retryFailedJob: jest.fn() }));

const recordAudit = jest.fn<AnyFn>();
const recordAuthzDenial = jest.fn<AnyFn>();
jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  recordAudit,
  recordAuthzDenial,
  isSystemOrgRequest: () => false,
  userHasPermission: (req: any, perm: string) => (req.user?.permissions ?? []).includes(perm),
  sendSuccess: jest.fn((res: any, status: number, data: any) => res.status(status).json({ success: true, data })),
  sendPaginatedNested: jest.fn((res: any, key: string, items: unknown[], paging: unknown) => res.status(200).json({ success: true, data: { [key]: items, pagination: paging } })),
  sendError: jest.fn((res: any, status: number, message: string, code?: string, details?: unknown) => res.status(status).json({ success: false, message, code, details })),
  getParam: (params: Record<string, unknown>, key: string) => params[key],
}));
jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', {
  withRoute: (handler: AnyFn) => async (req: any, res: any) => {
    await handler({ req, res, ctx: { requestId: 'r', log: jest.fn() }, orgId: ORG, userId: 'user-1' });
  },
}));

const { createQueueStatusRoutes } = await import('../src/routes/queue-status.js');
const router = createQueueStatusRoutes({} as any) as any;

/** Run a route's full stack (gate + audited tag + handler). */
async function call(method: string, path: string, req: Record<string, unknown>) {
  const layer = router.stack.find((l: any) => l.route?.path === path && l.route?.methods?.[method]);
  const res: any = { statusCode: 0, body: undefined };
  res.status = (c: number) => { res.statusCode = c; return res; };
  res.json = (b: unknown) => { res.body = b; return res; };
  const full = { params: {}, query: {}, headers: {}, user: { sub: 'user-1', permissions: ['plugins:write'] }, ...req };
  const handles = layer.route.stack.map((s: any) => s.handle);
  const step = async (i: number): Promise<void> => {
    if (!handles[i]) return;
    let next: Promise<void> | undefined;
    await handles[i](full, res, () => { next = step(i + 1); return next; });
    await next;
  };
  await step(0);
  return res;
}

function job(id: string, state: string, orgId = ORG, extra: Record<string, unknown> = {}) {
  return {
    id,
    name: 'build',
    queueName: 'plugin-build-developer',
    timestamp: Number(id) * 1000,
    processedOn: state === 'active' ? Number(id) * 1000 + 5 : undefined,
    data: { orgId, requestId: `req-${id}`, pluginRecord: { name: `p${id}`, version: '1.0.0' }, buildRequest: { contextDir: `/tmp/${id}`, s3Key: `k/${id}` } },
    getState: jest.fn(async () => state),
    remove: jest.fn(async () => undefined),
    ...extra,
  };
}

const cancels = () => recordAudit.mock.calls.map((c) => c[0] as any).filter((e) => e.action === 'plugin.build.cancel');

beforeEach(() => {
  jest.clearAllMocks();
  redisKeys.clear();
  jobsByState = {};
});

describe('GET /active', () => {
  it('lists the caller org\'s queued and running builds, newest first, never another org\'s or a remediation', async () => {
    jobsByState = {
      waiting: [job('3', 'waiting'), job('4', 'waiting', OTHER)],
      delayed: [job('2', 'delayed')],
      active: [job('1', 'active'), { ...job('5', 'active'), name: 'plugin-remediation' }],
    };
    redisKeys.set('plugin-build-cancel:plugin-build-developer:1', 'user-1');
    const res = await call('get', '/active', {});
    expect(res.statusCode).toBe(200);
    expect(res.body.data.jobs.map((j: any) => [j.id, j.state, j.cancelRequested])).toEqual([['3', 'waiting', false], ['2', 'delayed', false], ['1', 'active', true]]);
    expect(res.body.data.jobs[0]).toMatchObject({ tier: 'developer', pluginName: 'p3', version: '1.0.0', requestId: 'req-3' });
    expect(res.body.data.jobs[0]).not.toHaveProperty('orgId');
  });

  it('needs plugins:write', async () => {
    const res = await call('get', '/active', { user: { sub: 'u', permissions: ['plugins:read'] } });
    expect(res.statusCode).toBe(403);
  });
});

describe('POST /:jobId/cancel', () => {
  it('a queued build is removed, its plugins slot refunded and its staged context deleted: 200, one audit row', async () => {
    const queued = job('3', 'waiting');
    jobsByState = { waiting: [queued] };
    const res = await call('post', '/:jobId/cancel', { params: { jobId: '3' } });
    expect([res.statusCode, res.body.data.outcome]).toEqual([200, 'removed']);
    expect(queued.remove).toHaveBeenCalled();
    expect(releasePluginQuota).toHaveBeenCalledWith(queued, expect.anything());
    expect(cleanupBuildArtifacts).toHaveBeenCalledWith(queued.data.buildRequest);
    expect(redis.set).not.toHaveBeenCalled();
    expect(cancels()).toEqual([expect.objectContaining({ orgId: ORG, details: expect.objectContaining({ jobId: '3', state: 'waiting', outcome: 'removed', pluginName: 'p3' }) })]);
  });

  it('a running build is flagged for its worker to stop: 202, nothing released here (the failure path does)', async () => {
    jobsByState = { active: [job('1', 'active')] };
    const res = await call('post', '/:jobId/cancel', { params: { jobId: '1' } });
    expect([res.statusCode, res.body.data.outcome]).toEqual([202, 'cancelling']);
    expect(redisKeys.get('plugin-build-cancel:plugin-build-developer:1')).toBe('user-1');
    expect(releasePluginQuota).not.toHaveBeenCalled();
    expect(cancels()).toEqual([expect.objectContaining({ details: expect.objectContaining({ outcome: 'cancelling', state: 'active' }) })]);
  });

  it('a queued build that started before it could be removed is flagged instead', async () => {
    const racing = job('6', 'waiting', ORG, { remove: jest.fn(async () => { throw new Error('locked'); }) });
    racing.getState.mockResolvedValueOnce('waiting').mockResolvedValueOnce('active');
    jobsByState = { waiting: [racing] };
    const res = await call('post', '/:jobId/cancel', { params: { jobId: '6' } });
    expect([res.statusCode, res.body.data.outcome]).toEqual([202, 'cancelling']);
    expect(releasePluginQuota).not.toHaveBeenCalled();
  });

  it('a finished build is 409 PLUGIN_BUILD_NOT_CANCELLABLE, and not audited', async () => {
    jobsByState = { completed: [job('8', 'completed')] };
    const res = await call('post', '/:jobId/cancel', { params: { jobId: '8' } });
    expect([res.statusCode, res.body.code, res.body.details]).toEqual([409, 'PLUGIN_BUILD_NOT_CANCELLABLE', { state: 'completed' }]);
    expect(cancels()).toEqual([]);
  });

  it('another org\'s build answers 404 like a missing one, and the denial is recorded', async () => {
    const theirs = job('4', 'waiting', OTHER);
    jobsByState = { waiting: [theirs] };
    const res = await call('post', '/:jobId/cancel', { params: { jobId: '4' } });
    expect(res.statusCode).toBe(404);
    expect(theirs.remove).not.toHaveBeenCalled();
    expect(recordAuthzDenial).toHaveBeenCalled();
    expect((await call('post', '/:jobId/cancel', { params: { jobId: '99' } })).statusCode).toBe(404);
  });

  it('needs plugins:write', async () => {
    jobsByState = { waiting: [job('3', 'waiting')] };
    const res = await call('post', '/:jobId/cancel', { params: { jobId: '3' }, user: { sub: 'u', permissions: ['plugins:read'] } });
    expect(res.statusCode).toBe(403);
  });
});
