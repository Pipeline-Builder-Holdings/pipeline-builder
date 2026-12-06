// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A plugin version the caller's read can SEE but its org does not OWN (another
 * org's `public` plugin, a parent org's shared one) is not the caller's to
 * write. Every single-row write route answers it 404, exactly like a missing
 * id, BEFORE any write-side work runs: the delete's in-use check reads every
 * org's pipelines and notifies their owners, the update's frozen check and
 * compliance re-check read the other org's row, and each refusal (403 / 409)
 * described a resource the caller has no business probing. The bulk update
 * ignores such a row instead of refusing the whole batch over it.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { stubModule } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

const mockRequireVisibilityWriteAccess = jest.fn((_req: any, response: any, _row: any) => {
  response.status(403).json({ message: 'needs publish' });
  return false;
});

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  recordAudit: jest.fn(),
  requireVisibilityWriteAccess: mockRequireVisibilityWriteAccess,
  resolveVisibility: (_req: any, v: string) => v,
}));

jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', {
  withRoute: (fn: Function) => async (rq: any, rs: any) => {
    try {
      await fn({ req: rq, res: rs, ctx: { log: jest.fn<AnyFn>(), requestId: 'r-1' }, orgId: 'org-1', userId: 'user-1' });
    } catch (err: any) {
      rs.status(err.statusCode ?? 500).json({ success: false, message: err.message, code: err.code });
    }
  },
}));

jest.unstable_mockModule('@pipeline-builder/pipeline-core', () => stubModule('@pipeline-builder/pipeline-core', {
  CoreConstants: { MAX_BULK_ITEMS: 100 },
}));

const mockFindById = jest.fn<(...a: any[]) => Promise<any>>();
const mockFindByIds = jest.fn<(...a: any[]) => Promise<any>>();
const svc = {
  findById: mockFindById,
  findByIds: mockFindByIds,
  update: jest.fn<AnyFn>(),
  updateMany: jest.fn<(...a: any[]) => Promise<any>>(async () => []),
  versionImmutability: jest.fn<(...a: any[]) => Promise<any>>(async () => null),
  deleteVersion: jest.fn<AnyFn>(),
  setDeprecated: jest.fn<AnyFn>(),
  yankVersion: jest.fn<AnyFn>(),
  unyankVersion: jest.fn<AnyFn>(),
};
jest.unstable_mockModule('../src/services/plugin-service.js', () => ({ pluginService: svc }));
jest.unstable_mockModule('../src/services/version-withdrawal.js', () => ({ onVersionWithdrawn: jest.fn(async () => null) }));
jest.unstable_mockModule('../src/services/remediation/cancel.js', () => ({ cancelRemediationsFor: jest.fn(async () => 0) }));
jest.unstable_mockModule('../src/helpers/deprecation-notice.js', () => ({ onPluginDeprecated: jest.fn() }));
const mockCheckUpdateCompliance = jest.fn<(...a: any[]) => Promise<any>>(async () => ({ outcome: 'allowed' }));
jest.unstable_mockModule('../src/helpers/update-compliance.js', () => ({
  checkUpdateCompliance: mockCheckUpdateCompliance,
  needsComplianceRecheck: () => true,
}));

const { createUpdatePluginRoutes } = await import('../src/routes/update-plugin.js');
const { createDeletePluginRoutes } = await import('../src/routes/delete-plugin.js');
const { createVersionLifecycleRoutes } = await import('../src/routes/version-lifecycle.js');
const { createBulkPluginRoutes } = await import('../src/routes/bulk-plugin.js');

function handler(router: any, method: string, path: string) {
  const layer = router.stack.find((l: any) => l.route?.path === path && l.route?.methods[method]);
  if (!layer) throw new Error(`No handler for ${method} ${path}`);
  return layer.route.stack[layer.route.stack.length - 1].handle;
}
function res(): any {
  const r: any = {};
  r.status = jest.fn<AnyFn>().mockReturnValue(r);
  r.json = jest.fn<AnyFn>().mockReturnValue(r);
  return r;
}

const P1 = '11111111-1111-4111-8111-111111111111';
const P2 = '22222222-2222-4222-8222-222222222222';
/** The system org's public `trivy`: visible to every org's read, owned by none of them. */
const foreign = { id: P1, orgId: 'system', name: 'trivy', version: '1.0.0', visibility: 'public', deprecatedAt: null, yankedAt: null, lifecycle: 'production', isActive: true, metadataSources: {} };

const quotaService = {} as never;

beforeEach(() => {
  jest.clearAllMocks();
  mockFindById.mockResolvedValue(foreign);
});

describe('single-row writes on a row the caller can read but does not own', () => {
  const cases: Array<[string, () => any, string, string, unknown]> = [
    ['PUT /:id', () => createUpdatePluginRoutes(), 'put', '/:id', { description: 'x' }],
    ['DELETE /:id', () => createDeletePluginRoutes(quotaService), 'delete', '/:id', {}],
    ['POST /:id/deprecate', () => createVersionLifecycleRoutes(), 'post', '/:id/deprecate', {}],
    ['POST /:id/yank', () => createVersionLifecycleRoutes(), 'post', '/:id/yank', { reason: 'bad' }],
    ['POST /:id/unyank', () => createVersionLifecycleRoutes(), 'post', '/:id/unyank', {}],
  ];

  it.each(cases)('%s answers 404 before any write-side work', async (_name, make, method, path, body) => {
    const r = res();
    await handler(make(), method, path)({ params: { id: P1 }, query: {}, body, headers: {}, user: { sub: 'user-1' } }, r);

    expect(r.status).toHaveBeenCalledWith(404);
    expect(mockRequireVisibilityWriteAccess).not.toHaveBeenCalled();
    expect(svc.versionImmutability).not.toHaveBeenCalled();
    expect(mockCheckUpdateCompliance).not.toHaveBeenCalled();
    for (const write of [svc.update, svc.deleteVersion, svc.setDeprecated, svc.yankVersion, svc.unyankVersion]) {
      expect(write).not.toHaveBeenCalled();
    }
  });

  it('still reaches the write for the org\'s own row (org ids compared case-insensitively)', async () => {
    mockFindById.mockResolvedValue({ ...foreign, orgId: 'ORG-1', visibility: 'org' });
    mockRequireVisibilityWriteAccess.mockImplementationOnce(() => true);
    svc.setDeprecated.mockResolvedValue({ ...foreign, orgId: 'org-1', deprecatedAt: new Date() } as never);
    const r = res();
    await handler(createVersionLifecycleRoutes(), 'post', '/:id/deprecate')({ params: { id: P1 }, query: {}, body: {}, headers: {} }, r);

    expect(svc.setDeprecated).toHaveBeenCalled();
    expect(r.status).toHaveBeenCalledWith(200);
  });
});

describe('PUT /bulk/update with another org\'s row among the ids', () => {
  it('ignores that row rather than refusing the whole batch over it', async () => {
    mockFindByIds.mockResolvedValue([
      foreign,
      { id: P2, orgId: 'org-1', name: 'mine', version: '1.0.0', visibility: 'org', createdBy: 'user-1', env: {}, buildArgs: {} },
    ]);
    svc.updateMany.mockResolvedValue([{ id: P2, name: 'mine', version: '1.0.0' }]);
    const r = res();
    // A member WITHOUT plugins:publish: the foreign row is public, so the
    // visibility ladder would refuse it — but it is not the caller's to write.
    await handler(createBulkPluginRoutes(quotaService), 'put', '/bulk/update')({
      body: { ids: [P1, P2], data: { description: 'x' } }, query: {}, headers: {}, user: { sub: 'user-1', permissions: [] },
    }, r);

    expect(r.status).toHaveBeenCalledWith(200);
    expect(mockCheckUpdateCompliance).toHaveBeenCalledTimes(1);
    expect(mockCheckUpdateCompliance).toHaveBeenCalledWith('org-1', expect.objectContaining({ id: P2 }), expect.anything());
    expect(svc.updateMany).toHaveBeenCalledWith({ id: [P1, P2] }, expect.anything(), 'org-1', 'user-1', expect.anything());
  });
});
