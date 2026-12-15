// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * GC run history on the admin surface:
 *
 *  - `POST /api/admin/gc` records every run it makes — real or dry, succeeded
 *    or thrown — with the caller, the counts and (real runs that deleted
 *    something) the drop in the namespace's storage rollup;
 *  - `GET /api/admin/gc/status` serves that history read-only, behind EXACTLY
 *    the gate of the GC itself (`registry:purge` + an MFA session).
 */

import type { Server } from 'http';
import type { AddressInfo } from 'net';
import { jest, describe, it, expect, beforeAll, beforeEach, afterAll } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { stubModule } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

interface FakeGcResult {
  reposScanned: number;
  candidates: number;
  deleted: number;
  companionsDeleted: number;
  failedRepos: number;
  perRepo: unknown[];
  aborted?: boolean;
}
const computeStorageUsage = jest.fn<(prefix: string, opts?: { force?: boolean }) => Promise<{ bytes: number; incomplete?: boolean }>>();
const runRegistryGc = jest.fn<(o: Record<string, unknown>) => Promise<FakeGcResult>>();
jest.unstable_mockModule('../src/services/storage-usage.js', () => ({ computeStorageUsage }));
jest.unstable_mockModule('../src/services/registry-gc.js', () => ({ runRegistryGc, DEFAULT_GC_MAX_AGE_DAYS: 30 }));

jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', {
  withRoute: (handler: (rc: unknown) => Promise<void>) => async (req: unknown, res: unknown) => {
    const ctx = { log: jest.fn<AnyFn>(), requestId: 'test-req' };
    try {
      await handler({ req, res, ctx });
    } catch (err) {
      const r = res as { headersSent: boolean; status: (n: number) => { json: (b: unknown) => void } };
      if (!r.headersSent) r.status(500).json({ success: false, message: (err as Error)?.message });
    }
  },
  incCounter: jest.fn<AnyFn>(),
}));

const { tagRouteGate } = jest.requireActual('@pipeline-builder/api-core') as { tagRouteGate: <T>(gate: T, tag: { kind: 'stepUp' }) => T };

type Res = { status: (n: number) => { json: (b: unknown) => void } };
const audited = jest.fn<AnyFn>();
jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  sendSuccess: (res: Res, status: number, data: unknown) => res.status(status).json({ success: true, data }),
  sendBadRequest: (res: Res, message: string, code?: string) => res.status(400).json({ success: false, message, code }),
  sendError: (res: Res, status: number, message: string, code?: string) => res.status(status).json({ success: false, message, code }),
  getParam: (params: Record<string, string>, key: string) => params[key],
  // A real sweep takes a step-up (admin-storage-gate.test.ts holds that gate);
  // passed here, tagged like the real one so `gateWhen` accepts it.
  requireStepUp: tagRouteGate((_req: unknown, _res: unknown, next: () => void) => next(), { kind: 'stepUp' }),
  audited: (action: string) => {
    audited(action);
    return (_req: unknown, _res: unknown, next: () => void) => next();
  },
}));

const express = (await import('express')).default;
const { createAdminRoutes } = await import('../src/routes/admin.js');
const { createMemoryGcHistoryStore, listGcRuns, setGcHistoryStoreForTests } = await import('../src/services/gc-history.js');

const SYSTEM_ORG = '000000000000000000000001';
const MFA_SESSION = { organizationId: SYSTEM_ORG, aal: 2, principalType: 'user' as const, token_use: 'access' as const };

const USERS: Record<string, Record<string, unknown> | undefined> = {
  super: { ...MFA_SESSION, sub: 'u-super', email: 'root@example.com', isSuperAdmin: true },
  superNoMfa: { ...MFA_SESSION, aal: 1, sub: 'u-super', isSuperAdmin: true },
  reader: { ...MFA_SESSION, sub: 'u-reader', isSuperAdmin: false, permissions: ['registry:read'] },
  promoter: { ...MFA_SESSION, sub: 'u-prom', isSuperAdmin: false, permissions: ['registry:read', 'registry:write'] },
  purger: { ...MFA_SESSION, sub: 'u-purger', isSuperAdmin: false, permissions: ['registry:purge'] },
};

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const who = req.headers['x-test-user'];
    const user = typeof who === 'string' ? USERS[who] : undefined;
    if (user) (req as { user?: unknown }).user = user;
    next();
  });
  app.use('/api/admin', createAdminRoutes());
  await new Promise<void>((resolve) => { server = app.listen(0, () => resolve()); });
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  setGcHistoryStoreForTests(null);
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const okResult = (over: Partial<FakeGcResult> = {}): FakeGcResult => ({
  reposScanned: 3, candidates: 4, deleted: 2, companionsDeleted: 1, failedRepos: 0, perRepo: [], ...over,
});

beforeEach(() => {
  jest.clearAllMocks();
  setGcHistoryStoreForTests(createMemoryGcHistoryStore());
  runRegistryGc.mockResolvedValue(okResult());
  computeStorageUsage.mockResolvedValue({ bytes: 0 });
});

const req = async (method: string, path: string, who: string | undefined, body?: unknown) => {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(who ? { 'x-test-user': who } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, headers: res.headers, body: await res.json() as Record<string, unknown> };
};

describe('POST /api/admin/gc records the run', () => {
  it('a real run: counts, caller, success and the storage drop as bytesFreed', async () => {
    computeStorageUsage
      .mockResolvedValueOnce({ bytes: 5000 }) // before (cached reading is fine)
      .mockResolvedValueOnce({ bytes: 3800 }); // after, forced
    const { status } = await req('POST', '/api/admin/gc', 'super', { prefix: 'org-acme', maxAgeDays: 14 });
    expect(status).toBe(200);

    expect(computeStorageUsage).toHaveBeenNthCalledWith(1, 'org-acme/');
    expect(computeStorageUsage).toHaveBeenNthCalledWith(2, 'org-acme/', { force: true });
    const [rec] = await listGcRuns();
    expect(rec).toMatchObject({
      trigger: 'manual',
      prefix: 'org-acme/',
      dryRun: false,
      maxAgeDays: 14,
      by: { id: 'u-super', email: 'root@example.com' },
      reposScanned: 3,
      candidates: 4,
      manifestsDeleted: 2,
      companionsDeleted: 1,
      bytesFreed: 1200,
      outcome: 'success',
    });
    expect(rec.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(Date.parse(rec.finishedAt)).toBeGreaterThanOrEqual(Date.parse(rec.startedAt));
    expect(rec.error).toBeUndefined();
  });

  it('records the GC default retention when the body omits maxAgeDays', async () => {
    await req('POST', '/api/admin/gc', 'super', { prefix: 'org-acme/' });
    const [rec] = await listGcRuns();
    expect(rec.maxAgeDays).toBe(30);
  });

  it('a dry run: recorded as dryRun with bytesFreed null and no storage measurement', async () => {
    runRegistryGc.mockResolvedValue(okResult({ deleted: 0, companionsDeleted: 2, candidates: 7 }));
    await req('POST', '/api/admin/gc', 'super', { prefix: 'org-acme/', dryRun: true });
    const [rec] = await listGcRuns();
    expect(rec).toMatchObject({ dryRun: true, candidates: 7, manifestsDeleted: 0, bytesFreed: null, outcome: 'success' });
    expect(computeStorageUsage).not.toHaveBeenCalled();
  });

  it('a real run that deleted nothing records bytesFreed 0 without re-measuring', async () => {
    runRegistryGc.mockResolvedValue(okResult({ deleted: 0, companionsDeleted: 0, candidates: 0 }));
    computeStorageUsage.mockResolvedValue({ bytes: 5000 });
    await req('POST', '/api/admin/gc', 'super', { prefix: 'org-acme/' });
    const [rec] = await listGcRuns();
    expect(rec.bytesFreed).toBe(0);
    expect(computeStorageUsage).toHaveBeenCalledTimes(1);
  });

  it('bytesFreed is null when a measurement fails or is incomplete, and is never negative', async () => {
    computeStorageUsage.mockRejectedValueOnce(new Error('registry slow'));
    await req('POST', '/api/admin/gc', 'super', { prefix: 'org-acme/' });
    expect((await listGcRuns())[0].bytesFreed).toBeNull();

    computeStorageUsage.mockResolvedValueOnce({ bytes: 100 }).mockResolvedValueOnce({ bytes: 90, incomplete: true });
    await req('POST', '/api/admin/gc', 'super', { prefix: 'org-acme/' });
    expect((await listGcRuns())[0].bytesFreed).toBeNull();

    // Another push landed during the run: the rollup grew — not a negative free.
    computeStorageUsage.mockResolvedValueOnce({ bytes: 100 }).mockResolvedValueOnce({ bytes: 150 });
    await req('POST', '/api/admin/gc', 'super', { prefix: 'org-acme/' });
    expect((await listGcRuns())[0].bytesFreed).toBe(0);
  });

  it('a run whose repositories partly failed is partial', async () => {
    runRegistryGc.mockResolvedValue(okResult({ failedRepos: 1 }));
    await req('POST', '/api/admin/gc', 'super', { prefix: 'org-acme/' });
    expect((await listGcRuns())[0].outcome).toBe('partial');
  });

  it('a run that throws is recorded as failed with the error, and still answers 500', async () => {
    runRegistryGc.mockRejectedValue(new Error('catalog unreachable'));
    const { status } = await req('POST', '/api/admin/gc', 'super', { prefix: 'org-acme/' });
    expect(status).toBe(500);
    const [rec] = await listGcRuns();
    expect(rec).toMatchObject({
      outcome: 'failed', error: 'catalog unreachable', reposScanned: 0, candidates: 0, manifestsDeleted: 0, bytesFreed: null,
    });
  });

  it('a history store that fails does not fail the GC', async () => {
    setGcHistoryStoreForTests({ push: async () => { throw new Error('redis down'); }, list: async () => [] });
    const { status, body } = await req('POST', '/api/admin/gc', 'super', { prefix: 'org-acme/' });
    expect(status).toBe(200);
    expect(body.success).toBe(true);
  });

  it('a body that fails validation records nothing (no run happened)', async () => {
    await req('POST', '/api/admin/gc', 'super', { prefix: '' });
    expect(await listGcRuns()).toEqual([]);
  });
});

describe('GET /api/admin/gc/status — gated exactly like POST /gc', () => {
  it('allows a superadmin and a registry:purge holder', async () => {
    expect((await req('GET', '/api/admin/gc/status', 'super')).status).toBe(200);
    expect((await req('GET', '/api/admin/gc/status', 'purger')).status).toBe(200);
  });

  it.each(['reader', 'promoter'])('rejects %s without registry:purge (403)', async (who) => {
    const { status, body } = await req('GET', '/api/admin/gc/status', who);
    expect(status).toBe(403);
    expect(body.message).toMatch(/registry:purge/);
  });

  it('rejects a superadmin on a single-factor session (aal1)', async () => {
    const { status } = await req('GET', '/api/admin/gc/status', 'superNoMfa');
    expect([401, 403]).toContain(status);
  });

  it('is not audited (a read)', async () => {
    // audited() is called while the router is BUILT; only POST /gc declares one.
    const { createAdminRoutes: build } = await import('../src/routes/admin.js');
    audited.mockClear();
    build();
    expect(audited.mock.calls).toEqual([['registry.gc']]);
  });
});

describe('GET /api/admin/gc/status — response', () => {
  it('serves config, protected tags, last real run, last preview and the newest 20 runs', async () => {
    // 22 real runs, then a dry run, then another real run.
    for (let i = 0; i < 22; i++) await req('POST', '/api/admin/gc', 'super', { prefix: `org-r${i}/` });
    runRegistryGc.mockResolvedValueOnce(okResult({ deleted: 0, candidates: 9 }));
    await req('POST', '/api/admin/gc', 'super', { prefix: 'org-preview/', dryRun: true });
    await req('POST', '/api/admin/gc', 'super', { prefix: 'org-last/' });

    const { status, headers, body } = await req('GET', '/api/admin/gc/status', 'super');
    expect(status).toBe(200);
    expect(headers.get('cache-control')).toBe('no-store');
    const data = body.data as Record<string, unknown> & { runs: Array<{ prefix: string }> };
    expect(data.scheduler).toEqual({ enabled: false, intervalHours: 24, maxAgeDays: 30 });
    expect(data.protectedTags).toEqual(expect.arrayContaining(['latest']));
    expect(data.lastRun).toMatchObject({ prefix: 'org-last/', dryRun: false });
    expect(data.lastPreview).toMatchObject({ prefix: 'org-preview/', dryRun: true, candidates: 9 });
    expect(data.runs).toHaveLength(20);
    expect(data.runs[0].prefix).toBe('org-last/');
    expect(data.runs[1].prefix).toBe('org-preview/');
  });

  it('serves nulls and an empty list before any run', async () => {
    const { body } = await req('GET', '/api/admin/gc/status', 'super');
    expect(body.data).toMatchObject({ lastRun: null, lastPreview: null, runs: [] });
  });

  it('finds the last preview even when it is older than the newest 20 runs', async () => {
    runRegistryGc.mockResolvedValueOnce(okResult({ deleted: 0, candidates: 5 }));
    await req('POST', '/api/admin/gc', 'super', { prefix: 'org-old-preview/', dryRun: true });
    for (let i = 0; i < 25; i++) await req('POST', '/api/admin/gc', 'super', { prefix: `org-r${i}/` });
    const { body } = await req('GET', '/api/admin/gc/status', 'super');
    expect((body.data as { lastPreview: unknown }).lastPreview).toMatchObject({ prefix: 'org-old-preview/' });
  });

  it('answers 503 SERVICE_UNAVAILABLE when the history cannot be read', async () => {
    setGcHistoryStoreForTests({ push: async () => undefined, list: async () => { throw new Error('redis down'); } });
    const { status, body } = await req('GET', '/api/admin/gc/status', 'super');
    expect(status).toBe(503);
    expect(body.code).toBe('SERVICE_UNAVAILABLE');
  });
});
