// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Write-gate status codes on the dashboard mutation routes.
 *
 * GET /:id answers 404 for a dashboard the caller can't read (a colleague's
 * private one), so update / delete / restore / purge must answer the same 404 —
 * a 403 there confirms the id exists. A dashboard the caller CAN read but not
 * write (an org dashboard for a plain member) is a genuine 403.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { mockConfig } from './helpers/config-mock.js';
import { controllerHelperMock } from './helpers/controller-helper-mock.js';
import { featureQuotaMock } from './helpers/feature-quota-mock.js';
import { apiCoreMock } from './helpers/mock-api-core.js';

const mockCanRead = jest.fn<(row: unknown, ctx: unknown) => boolean>();
const mockCanWrite = jest.fn<(row: unknown, ctx: unknown) => boolean>();
const mockUpdate = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockDelete = jest.fn<(...a: unknown[]) => Promise<boolean>>();
const mockRestore = jest.fn<(...a: unknown[]) => Promise<boolean>>();
const mockPurge = jest.fn<(...a: unknown[]) => Promise<boolean>>();

let ROW: Record<string, unknown> = { id: 'd1', name: 'Theirs', orgId: 'org1', createdBy: 'u2', visibility: 'private', panels: [] };

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  isSystemAdmin: () => false,
  userHasPermission: () => false,
  sendError: (res: any, status: number, msg: string) => res.status(status).json({ success: false, message: msg }),
  sendSuccess: (res: any, status: number, data: unknown) => res.status(status).json({ success: true, statusCode: status, data }),
  sendQuotaReserveDenied: jest.fn(),
}));
jest.unstable_mockModule('../src/helpers/audit.js', () => ({ audit: jest.fn() }));
jest.unstable_mockModule('../src/config/index.js', () => mockConfig({ observability: { dashboardMaxName: 150, dashboardMaxDescription: 1000, dashboardMaxPanelTitle: 200, dashboardMaxPanels: 50 } }));
jest.unstable_mockModule('../src/helpers/controller-helper.js', () => controllerHelperMock());
jest.unstable_mockModule('../src/middleware/quota.js', () => featureQuotaMock({
  reserveFeatureQuota: jest.fn(async () => ({ exceeded: false })),
  releaseFeatureQuota: jest.fn(),
}));
jest.unstable_mockModule('../src/services/dashboard-service.js', () => ({
  dashboardService: {
    findById: async () => ROW,
    findDeletedById: async () => ROW,
    canRead: (row: unknown, ctx: unknown) => mockCanRead(row, ctx),
    canWrite: (row: unknown, ctx: unknown) => mockCanWrite(row, ctx),
    update: (...a: unknown[]) => mockUpdate(...a),
    delete: (...a: unknown[]) => mockDelete(...a),
    restore: (...a: unknown[]) => mockRestore(...a),
    purgeById: (...a: unknown[]) => mockPurge(...a),
  },
}));

const { updateDashboard, deleteDashboard, restoreDashboard, purgeDashboard } = await import('../src/controllers/dashboards.js');

function makeRes() {
  const r: any = { _status: 0, _body: undefined };
  r.status = (s: number) => { r._status = s; return r; };
  r.json = (b: unknown) => { r._body = b; return r; };
  return r;
}

const req = (body: Record<string, unknown> = { name: 'x' }) => ({ user: { sub: 'u1', organizationId: 'org1' }, params: { id: 'd1' }, body }) as any;

const HANDLERS = [
  ['update', updateDashboard, mockUpdate],
  ['delete', deleteDashboard, mockDelete],
  ['restore', restoreDashboard, mockRestore],
  ['purge', purgeDashboard, mockPurge],
] as const;

beforeEach(() => {
  jest.clearAllMocks();
});

describe.each(HANDLERS)('%s dashboard gate', (_name, handler, write) => {
  it('404s (not 403) a dashboard the caller cannot read — no existence leak', async () => {
    mockCanRead.mockReturnValue(false);
    mockCanWrite.mockReturnValue(false);
    const res = makeRes();
    await handler(req(), res);
    expect(res._status).toBe(404);
    expect(write).not.toHaveBeenCalled();
  });

  it('403s a dashboard the caller can read but not write', async () => {
    mockCanRead.mockReturnValue(true);
    mockCanWrite.mockReturnValue(false);
    const res = makeRes();
    await handler(req(), res);
    expect(res._status).toBe(403);
    expect(write).not.toHaveBeenCalled();
  });
});

/**
 * A plain member can't run the admin-only audit keys, so GET /:id withholds
 * those panels. Saving what they were shown must not delete them, and the
 * update response must withhold them exactly as GET does.
 */
describe('update keeps the panels the caller cannot see', () => {
  const panel = (queryKey: string, position: number) => ({ id: `p-${queryKey}`, queryKey, title: queryKey, vizKind: 'line', span: 6, groupBy: null, format: null, position });
  const VISIBLE = 'plugin_builds_per_min';
  const HIDDEN = 'audit_events_per_hour_by_event';

  beforeEach(() => {
    ROW = { id: 'd1', name: 'Mixed', orgId: 'org1', createdBy: 'u1', visibility: 'org', panels: [panel(VISIBLE, 0), panel(HIDDEN, 1)] };
    mockCanRead.mockReturnValue(true);
    mockCanWrite.mockReturnValue(true);
    mockUpdate.mockImplementation(async () => ROW);
  });

  it('carries the hidden panels into a full-set replace', async () => {
    const res = makeRes();
    await updateDashboard(req({ panels: [{ queryKey: VISIBLE, title: 'renamed' }] }), res);
    expect(res._status).toBe(200);
    const input = mockUpdate.mock.calls[0]![1] as { panels: Array<{ queryKey: string; title: string }> };
    expect(input.panels.map((p) => p.queryKey)).toEqual([VISIBLE, HIDDEN]);
    expect(input.panels[0]!.title).toBe('renamed');
  });

  it('withholds the hidden panels from the update response', async () => {
    const res = makeRes();
    await updateDashboard(req({ name: 'Renamed' }), res);
    expect(res._status).toBe(200);
    expect(res._body.data.dashboard.panels.map((p: { queryKey: string }) => p.queryKey)).toEqual([VISIBLE]);
  });
});
