// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Route tests for `DELETE /api/images/:name` — the "prune an entire
 * repository" endpoint the registry UI calls to remove empty/dead repos.
 *
 * The framework plumbing (`withRoute`, `requireSystemAdmin`, the `send*`
 * helpers) and the registry HTTP client are mocked so the test isolates the
 * handler's own logic: tag→digest resolution, digest dedup, idempotent
 * delete, the already-empty short-circuit, and the audit/metric side effects.
 * The router is mounted on a real Express app and driven over HTTP via the
 * built-in `fetch`, so param decoding (`library%2Ffoo` → `library/foo`) is
 * exercised exactly as in production.
 */

import type { Server } from 'http';
import type { AddressInfo } from 'net';
import { jest, beforeAll, afterAll, describe, it, expect, beforeEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { stubModule } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

// --- registry-client mock (the backing registry HTTP calls) ---------------
const listRepositories = jest.fn<AnyFn>();
const listTags = jest.fn<(name: string) => Promise<{ tags: string[] }>>();
const getManifest = jest.fn<(name: string, ref: string) => Promise<{ digest: string }>>();
const deleteManifest = jest.fn<(name: string, digest: string) => Promise<void>>();
const isNotFound = (e: unknown): boolean => (e as { response?: { status?: number } })?.response?.status === 404;
/** HEAD a manifest: what GET resolves, or null on a 404 (the real client's contract). */
const headManifest = jest.fn(async (name: string, ref: string) => {
  try {
    return await getManifest(name, ref);
  } catch (err) {
    if (isNotFound(err)) return null;
    throw err;
  }
});

jest.unstable_mockModule('../src/services/registry-client.js', () => ({
  listRepositories,
  listTags,
  getManifest,
  deleteManifest,
  putManifest: jest.fn<AnyFn>(),
  headManifest,
  headBlob: jest.fn<AnyFn>(),
  getBlobStream: jest.fn<AnyFn>(),
  mountBlob: jest.fn<AnyFn>(),
  isNotFound,
}));

// --- storage caches the deletes must evict ---------------------------------
const invalidateStorageCache = jest.fn<AnyFn>();
const invalidateOrgStorageCache = jest.fn<AnyFn>();
jest.unstable_mockModule('../src/services/storage-usage.js', () => ({ invalidateStorageCache, invalidateOrgStorageCache }));

// --- durable-audit mock (assert the registry.image.delete event shape) ------
const recordAuditMock = jest.fn<AnyFn>();

// --- api-server mock: withRoute passthrough + metric counter ---------------
const incCounter = jest.fn<AnyFn>();
jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', {
  // Passthrough that hands the handler a minimal ctx and mirrors withRoute's
  // "unhandled throw → 500" contract so thrown (non-NotFound) errors surface
  // as 500 exactly like production.
  withRoute: (handler: (rc: unknown) => Promise<void>) => async (req: unknown, res: unknown) => {
    const ctx = { log: jest.fn<AnyFn>(), requestId: 'test-req' };
    try {
      await handler({ req, res, ctx, orgId: '000000000000000000000001', userId: 'admin' });
    } catch (err) {
      const r = res as { headersSent: boolean; status: (n: number) => { json: (b: unknown) => void } };
      const status = (err as { statusCode?: number })?.statusCode ?? 500;
      if (!r.headersSent) r.status(status).json({ success: false, message: (err as Error)?.message });
    }
  },
  incCounter,
}));

// --- api-core mock: real-enough send helpers + utilities -------------------
const logAuditEvent = jest.fn<AnyFn>();
const { tagRouteGate } = jest.requireActual('@pipeline-builder/api-core') as { tagRouteGate: <T>(gate: T, tag: { kind: 'stepUp' }) => T };
type Res = { status: (n: number) => { json: (b: unknown) => void } };
jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  recordAudit: recordAuditMock,
  sendSuccess: (res: Res, status: number, data: unknown) => res.status(status).json({ success: true, data }),
  sendBadRequest: (res: Res, message: string, code?: string) => res.status(400).json({ success: false, message, code }),
  sendError: (res: Res, status: number, message: string, code?: string) => res.status(status).json({ success: false, message, code }),
  sendEntityNotFound: (res: Res, entity: string) => res.status(404).json({ success: false, message: `${entity} not found` }),
  getParam: (params: Record<string, string>, key: string) => params[key],
  requireSystemAdmin: (_req: unknown, _res: unknown, next: () => void) => next(),
  parsePaginationParams: (q: Record<string, unknown>) => ({ limit: q.limit ? Number(q.limit) : 100 }),
  // Sequential stand-in for the concurrency helper — deterministic, and the
  // handler only relies on side effects, not on parallelism.
  runConcurrent: async <T>(items: T[], _n: number, fn: (t: T) => Promise<void>) => {
    for (const item of items) await fn(item);
  },
  logAuditEvent,
  // A repository DELETE takes a step-up (permission-gates.test.ts holds that
  // gate); passed here so the suite stays on the prune handler.
  requireStepUp: tagRouteGate((_req: unknown, _res: unknown, next: () => void) => next(), { kind: 'stepUp' }),
}));

// SUT + express imported AFTER mocks are registered (ESM linking order).
const express = (await import('express')).default;
const { createImageRoutes } = await import('../src/routes/images.js');
const { setPipelineReferencesFetcherForTests } = await import('../src/services/plugin-image-references.js');

/** The plugin service's answer: which of the asked digests pipelines reference. */
const pipelineRefs = jest.fn<(digests: string[]) => Promise<Array<{ digest: string; pipelineCount: number; pipelines: Array<{ id: string; name: string | null; orgId: string; sources: string[]; deleted: boolean }> }>>>();
setPipelineReferencesFetcherForTests((digests) => pipelineRefs(digests));
beforeEach(() => {
  pipelineRefs.mockReset();
  pipelineRefs.mockResolvedValue([]);
});

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  // Stand-in for requireAuth (which always runs before these routes in prod):
  // seed a superadmin req.user so the per-repo org-ownership gate passes and the
  // suite can focus on the prune handler's own logic.
  app.use((req, _res, next) => {
    // The real gate chain runs here: `requireSystemOrgPermission` composes
    // requireSystemOrg + the permission + `requireAssurance({ minAssurance: 2 })`.
    // So the fixture carries four claims beyond the identity — the system org
    // (the default SYSTEM_ORG_ID), `aal: 2`, and `principalType` + `token_use`,
    // without which `isHumanPrincipal` refuses it as a MACHINE principal rather
    // than for a weak session.
    (req as { user?: unknown }).user = {
      isSuperAdmin: true,
      sub: 'admin',
      organizationId: '000000000000000000000001',
      aal: 2,
      principalType: 'user',
      token_use: 'access',
      // A sign-in from just now: a tag DELETE wants one from the last 15 minutes.
      auth_time: Math.floor(Date.now() / 1000),
    };
    next();
  });
  app.use('/api/images', createImageRoutes());
  await new Promise<void>((resolve) => { server = app.listen(0, () => resolve()); });
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const del = async (name: string) => {
  const res = await fetch(`${baseUrl}/api/images/${encodeURIComponent(name)}`, { method: 'DELETE' });
  return { status: res.status, body: await res.json() as Record<string, unknown> };
};

describe('DELETE /api/images/:name', () => {
  it('short-circuits an already-empty repo (0 tags) without deleting or emitting a metric', async () => {
    listTags.mockResolvedValue({ tags: [] });

    const { status, body } = await del('library/plugin-snyk-base');

    expect(status).toBe(200);
    expect(body.data).toEqual({
      name: 'library/plugin-snyk-base',
      deletedManifests: 0,
      deletedTags: 0,
      alreadyEmpty: true,
    });
    expect(deleteManifest).not.toHaveBeenCalled();
    // No work done → no audit, no metric.
    expect(logAuditEvent).not.toHaveBeenCalled();
    expect(incCounter).not.toHaveBeenCalled();
  });

  it('dedupes digests: two tags sharing a digest delete one manifest, reports both tags', async () => {
    listTags.mockResolvedValue({ tags: ['1.0', 'latest', '2.0'] });
    // 1.0 and latest point at the same digest; 2.0 is distinct.
    const digests: Record<string, string> = { '1.0': 'sha256:aaa', 'latest': 'sha256:aaa', '2.0': 'sha256:bbb' };
    getManifest.mockImplementation(async (_name, ref) => ({ digest: digests[ref] }));
    deleteManifest.mockResolvedValue(undefined);

    const { status, body } = await del('org-acme/api');

    expect(status).toBe(200);
    expect(body.data).toEqual({ name: 'org-acme/api', deletedManifests: 2, deletedTags: 3 });
    // Two UNIQUE digests deleted, not three tags.
    expect(deleteManifest).toHaveBeenCalledTimes(2);
    const deletedDigests = deleteManifest.mock.calls.map((c) => c[1]).sort();
    expect(deletedDigests).toEqual(['sha256:aaa', 'sha256:bbb']);
    // Repo-name is URL-decoded back to its `/`-containing form for every call.
    expect(deleteManifest.mock.calls.every((c) => c[0] === 'org-acme/api')).toBe(true);
    expect(incCounter).toHaveBeenCalledWith('registry_repo_delete_total');
    expect(logAuditEvent).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        event: 'registry.repo.delete',
        repo: 'org-acme/api',
        deletedManifests: 2,
        deletedTags: 3,
      }),
    );
    // Durable trail: the actor is the (system-org) superadmin, but the AFFECTED
    // org is the repo's owner — so acme's admins can see their repo was pruned.
    expect(recordAuditMock).toHaveBeenCalledWith(expect.objectContaining({
      action: 'registry.image.delete',
      orgId: '000000000000000000000001',
      affectedOrgId: 'acme',
      details: expect.objectContaining({ scope: 'repo' }),
    }));
  });

  it('returns 404 when the repo itself does not exist (listTags 404)', async () => {
    listTags.mockRejectedValue(Object.assign(new Error('not found'), { response: { status: 404 } }));

    const { status, body } = await del('org-acme/missing');

    expect(status).toBe(404);
    expect(body.message).toMatch(/not found/i);
    expect(deleteManifest).not.toHaveBeenCalled();
    expect(incCounter).not.toHaveBeenCalled();
  });

  it('is idempotent: a digest that 404s on delete is skipped, others still counted', async () => {
    listTags.mockResolvedValue({ tags: ['a', 'b'] });
    getManifest.mockImplementation(async (_name, ref) => ({ digest: ref === 'a' ? 'sha256:aaa' : 'sha256:bbb' }));
    deleteManifest.mockImplementation(async (_name, digest) => {
      if (digest === 'sha256:aaa') throw Object.assign(new Error('gone'), { response: { status: 404 } });
    });

    const { status, body } = await del('org-acme/racey');

    expect(status).toBe(200);
    // Only the one that actually deleted is counted; both tags reported.
    expect(body.data).toEqual({ name: 'org-acme/racey', deletedManifests: 1, deletedTags: 2 });
    expect(incCounter).toHaveBeenCalledWith('registry_repo_delete_total');
  });

  it('propagates a non-NotFound delete error as 500', async () => {
    listTags.mockResolvedValue({ tags: ['x'] });
    getManifest.mockResolvedValue({ digest: 'sha256:xxx' });
    deleteManifest.mockRejectedValue(Object.assign(new Error('registry 500'), { statusCode: 500 }));

    const { status } = await del('org-acme/boom');

    expect(status).toBe(500);
    // A failed prune must NOT emit a success metric.
    expect(incCounter).not.toHaveBeenCalled();
  });
});

describe('DELETE /api/images/:name/manifests/:reference', () => {
  const hex = 'c'.repeat(64);
  const digest = `sha256:${hex}`;
  const delManifest = async (name: string, ref: string) => {
    const res = await fetch(`${baseUrl}/api/images/${encodeURIComponent(name)}/manifests/${encodeURIComponent(ref)}`, { method: 'DELETE' });
    return { status: res.status, body: await res.json() as Record<string, unknown> };
  };

  beforeEach(() => {
    jest.clearAllMocks();
    getManifest.mockReset();
    deleteManifest.mockReset();
  });

  it('also deletes the cosign signature + attestation tags of the deleted digest', async () => {
    getManifest.mockImplementation(async (_name, ref) => {
      if (ref === '1.0.0') return { digest };
      if (ref === `sha256-${hex}.sig`) return { digest: 'sha256:sig' };
      if (ref === `sha256-${hex}.att`) return { digest: 'sha256:att' };
      throw Object.assign(new Error('nope'), { response: { status: 404 } });
    });
    deleteManifest.mockResolvedValue(undefined);

    const { status } = await delManifest('org-acme/foo', '1.0.0');

    expect(status).toBe(200);
    expect(deleteManifest.mock.calls.map((c) => c[1])).toEqual([digest, 'sha256:sig', 'sha256:att']);
  });

  it('tolerates an unsigned image (no companion tags)', async () => {
    getManifest.mockImplementation(async (_name, ref) => {
      if (ref === '1.0.0') return { digest };
      throw Object.assign(new Error('nope'), { response: { status: 404 } });
    });
    deleteManifest.mockResolvedValue(undefined);

    const { status } = await delManifest('org-acme/foo', '1.0.0');

    expect(status).toBe(200);
    expect(deleteManifest).toHaveBeenCalledTimes(1);
  });

  it('a companion delete that fails AFTER the image is gone still evicts storage and leaves a failure row', async () => {
    getManifest.mockImplementation(async (_name, ref) => {
      if (ref === '1.0.0') return { digest };
      if (ref === `sha256-${hex}.sig`) return { digest: 'sha256:sig' };
      throw Object.assign(new Error('nope'), { response: { status: 404 } });
    });
    deleteManifest.mockImplementation(async (_name, d) => {
      if (d === 'sha256:sig') throw Object.assign(new Error('registry 500'), { response: { status: 500 } });
    });

    const { status } = await delManifest('org-acme/foo', '1.0.0');

    expect(status).toBe(500);
    // The image itself was deleted: there is no undo, so it must be on the trail…
    expect(recordAuditMock).toHaveBeenCalledWith(expect.objectContaining({
      action: 'registry.image.delete',
      outcome: 'failure',
      targetId: 'org-acme/foo',
      details: expect.objectContaining({ scope: 'tag', digest, partial: true, reason: 'companions-delete-failed' }),
    }));
    // …and the freed bytes must show (the org namespace's invalidation covers the org).
    expect(invalidateStorageCache).toHaveBeenCalledWith('org-acme/');
  });
});

describe('an image a pipeline references is never deleted', () => {
  const inUse = (digest: string) => ({
    digest,
    pipelineCount: 2,
    pipelines: [
      { id: 'p-1', name: 'web', orgId: 'acme', sources: ['deployed'], deleted: false },
      { id: 'p-2', name: null, orgId: 'beta', sources: ['declared'], deleted: false },
    ],
  });

  beforeEach(() => {
    jest.clearAllMocks();
    getManifest.mockReset();
    deleteManifest.mockReset();
    deleteManifest.mockResolvedValue(undefined);
    // One tag on the image (the one a manifest DELETE names).
    listTags.mockResolvedValue({ tags: ['1.0.0'] });
  });

  it('DELETE a manifest refuses 409 naming the pipelines, deletes nothing, and records the refusal', async () => {
    getManifest.mockResolvedValue({ digest: 'sha256:aaa' });
    pipelineRefs.mockResolvedValue([inUse('sha256:aaa')]);

    const res = await fetch(`${baseUrl}/api/images/${encodeURIComponent('org-acme/app')}/manifests/1.0.0`, { method: 'DELETE' });
    const body = await res.json() as { code?: string; message: string };

    expect(res.status).toBe(409);
    expect(body.code).toBe('PLUGIN_VERSION_IN_USE');
    expect(body.message).toMatch(/in use by 2 pipelines \(web, p-2\)/);
    expect(pipelineRefs).toHaveBeenCalledWith(['sha256:aaa']);
    expect(deleteManifest).not.toHaveBeenCalled();
    expect(invalidateStorageCache).not.toHaveBeenCalled();
    expect(recordAuditMock).toHaveBeenCalledWith(expect.objectContaining({
      action: 'registry.image.delete',
      outcome: 'failure',
      affectedOrgId: 'acme',
      details: expect.objectContaining({ refusal: 'PLUGIN_VERSION_IN_USE', digests: ['sha256:aaa'], pipelineCount: 2 }),
    }));
  });

  it('DELETE a repo refuses when ANY of its images is referenced — none of them is deleted', async () => {
    listTags.mockResolvedValue({ tags: ['1.0', '2.0'] });
    getManifest.mockImplementation(async (_n, ref) => ({ digest: ref === '1.0' ? 'sha256:aaa' : 'sha256:bbb' }));
    pipelineRefs.mockImplementation(async (digests) => digests.filter((d) => d === 'sha256:bbb').map(inUse));

    const { status, body } = await del('org-acme/app');

    expect(status).toBe(409);
    expect(body.code).toBe('PLUGIN_VERSION_IN_USE');
    expect([...pipelineRefs.mock.calls[0]![0]].sort()).toEqual(['sha256:aaa', 'sha256:bbb']);
    expect(deleteManifest).not.toHaveBeenCalled();
    expect(incCounter).not.toHaveBeenCalled();
  });

  it('asks about a large repo in chunks the plugin route accepts (50 digests each)', async () => {
    const tags = Array.from({ length: 60 }, (_, i) => `v${i}`);
    listTags.mockResolvedValue({ tags });
    getManifest.mockImplementation(async (_n, ref) => ({ digest: `sha256:${ref}` }));

    const { status } = await del('org-acme/big');

    expect(status).toBe(200);
    expect(pipelineRefs.mock.calls.map((c) => c[0].length)).toEqual([50, 10]);
  });

  it('fails safe: an unreadable answer deletes nothing (503)', async () => {
    getManifest.mockResolvedValue({ digest: 'sha256:aaa' });
    pipelineRefs.mockRejectedValue(new Error('plugin service answered HTTP 502'));

    const res = await fetch(`${baseUrl}/api/images/${encodeURIComponent('org-acme/app')}/manifests/1.0.0`, { method: 'DELETE' });

    expect(res.status).toBe(503);
    expect(deleteManifest).not.toHaveBeenCalled();
  });

  it('an unreferenced image is deleted and the owner\'s storage figures are evicted', async () => {
    getManifest.mockImplementation(async (_n, ref) => {
      if (ref === '1.0.0') return { digest: 'sha256:aaa' };
      throw Object.assign(new Error('nope'), { response: { status: 404 } });
    });

    const res = await fetch(`${baseUrl}/api/images/${encodeURIComponent('org-acme/app')}/manifests/1.0.0`, { method: 'DELETE' });

    expect(res.status).toBe(200);
    expect(deleteManifest).toHaveBeenCalledWith('org-acme/app', 'sha256:aaa');
    expect(invalidateStorageCache).toHaveBeenCalledWith('org-acme/');
    // Once: invalidating the org namespace already re-measures the org; a second
    // org invalidation mid-refresh queued a second full scan of it.
    expect(invalidateOrgStorageCache).not.toHaveBeenCalled();
  });

  it('a repo prune evicts the storage figures once it deleted something', async () => {
    listTags.mockResolvedValue({ tags: ['1.0'] });
    getManifest.mockResolvedValue({ digest: 'sha256:aaa' });

    const { status } = await del('org-acme/app');

    expect(status).toBe(200);
    expect(invalidateStorageCache).toHaveBeenCalledWith('org-acme/');
    // Once: invalidating the org namespace already re-measures the org; a second
    // org invalidation mid-refresh queued a second full scan of it.
    expect(invalidateOrgStorageCache).not.toHaveBeenCalled();
  });
});

/**
 * A multi-arch INDEX lists its per-architecture manifests by digest; deleting
 * the index leaves them as UNTAGGED manifests. The blob GC runs without
 * `--delete-untagged` and no app-level sweep can list untagged manifests, so
 * children a manual delete leaves behind hold their layers on disk forever.
 */
describe('a deleted multi-arch index takes its no-longer-needed children with it', () => {
  const IDX_MT = 'application/vnd.oci.image.index.v1+json';
  const IMG_MT = 'application/vnd.oci.image.manifest.v1+json';
  const A = `sha256:${'a'.repeat(64)}`;
  const B = `sha256:${'b'.repeat(64)}`;
  const IDX1 = `sha256:${'1'.repeat(64)}`;
  const IDX2 = `sha256:${'2'.repeat(64)}`;
  const notFound = () => Object.assign(new Error('nope'), { response: { status: 404 } });
  type M = { digest: string; body?: unknown; mediaType?: string };
  const manifest = getManifest as unknown as jest.Mock<(name: string, ref: string) => Promise<M>>;

  beforeEach(() => {
    jest.clearAllMocks();
    getManifest.mockReset();
    listTags.mockReset();
    deleteManifest.mockReset();
    deleteManifest.mockResolvedValue(undefined);
  });

  it('DELETE a repo deletes the children of its indexes too', async () => {
    listTags.mockResolvedValue({ tags: ['1.0'] });
    manifest.mockImplementation(async (_n, ref) => {
      if (ref === '1.0' || ref === IDX1) return { digest: IDX1, mediaType: IDX_MT, body: { manifests: [{ digest: A }, { digest: B }] } };
      throw notFound();
    });

    const { status, body } = await del('org-acme/multi');

    expect(status).toBe(200);
    expect(deleteManifest.mock.calls.map((c) => c[1]).sort()).toEqual([A, B, IDX1].sort());
    expect(body.data).toEqual({ name: 'org-acme/multi', deletedManifests: 3, deletedTags: 1 });
  });

  it('DELETE a repo refuses when a pipeline pins one of an index\'s CHILDREN (a per-arch digest)', async () => {
    listTags.mockResolvedValue({ tags: ['1.0'] });
    manifest.mockImplementation(async (_n, ref) => {
      if (ref === '1.0') return { digest: IDX1, mediaType: IDX_MT, body: { manifests: [{ digest: A }] } };
      throw notFound();
    });
    pipelineRefs.mockImplementation(async (digests) => digests.filter((d) => d === A).map((digest) => ({
      digest, pipelineCount: 1, pipelines: [{ id: 'p-1', name: 'arm-only', orgId: 'acme', sources: ['deployed'], deleted: false }],
    })));

    const { status } = await del('org-acme/multi');

    expect(status).toBe(409);
    expect(deleteManifest).not.toHaveBeenCalled();
  });

  it('DELETE an index manifest deletes the children no surviving tag still needs', async () => {
    // 1.0 → IDX1 [A, B]; 2.0 → IDX2 [B]. Deleting 1.0 frees A; B is still 2.0's.
    listTags.mockResolvedValue({ tags: ['1.0', '2.0'] });
    manifest.mockImplementation(async (_n, ref) => {
      if (ref === '1.0' || ref === IDX1) return { digest: IDX1, mediaType: IDX_MT, body: { manifests: [{ digest: A }, { digest: B }] } };
      if (ref === '2.0' || ref === IDX2) return { digest: IDX2, mediaType: IDX_MT, body: { manifests: [{ digest: B }] } };
      if (ref === A || ref === B) return { digest: ref, mediaType: IMG_MT, body: { layers: [] } };
      throw notFound();
    });

    const res = await fetch(`${baseUrl}/api/images/${encodeURIComponent('org-acme/multi')}/manifests/1.0`, { method: 'DELETE' });

    expect(res.status).toBe(200);
    expect(deleteManifest.mock.calls.map((c) => c[1])).toEqual([IDX1, A]);
    // The pipelines check covers the child about to go, not only the index.
    expect([...pipelineRefs.mock.calls[0]![0]].sort()).toEqual([A, IDX1].sort());
  });

  it('DELETE a per-arch child a surviving tagged index still lists refuses 409 and deletes nothing', async () => {
    // 1.0 → IDX1 [A, B]. Deleting A by digest would leave 1.0 pointing at an
    // index whose amd64 manifest is gone: every pull of 1.0 on that arch fails.
    listTags.mockResolvedValue({ tags: ['1.0'] });
    manifest.mockImplementation(async (_n, ref) => {
      if (ref === '1.0' || ref === IDX1) return { digest: IDX1, mediaType: IDX_MT, body: { manifests: [{ digest: A }, { digest: B }] } };
      if (ref === A || ref === B) return { digest: ref, mediaType: IMG_MT, body: { layers: [] } };
      throw notFound();
    });

    const res = await fetch(`${baseUrl}/api/images/${encodeURIComponent('org-acme/multi')}/manifests/${encodeURIComponent(A)}`, { method: 'DELETE' });

    expect(res.status).toBe(409);
    expect(deleteManifest).not.toHaveBeenCalled();
  });

  it('DELETE by TAG refuses (409) when another tag shares the digest — it would vanish with it, unasked', async () => {
    // A by-digest delete removes EVERY tag on the digest: deleting `1.0` would
    // silently take `latest` too.
    listTags.mockResolvedValue({ tags: ['1.0', 'latest'] });
    manifest.mockImplementation(async (_n, ref) => {
      if (ref === '1.0' || ref === 'latest' || ref === A) return { digest: A, mediaType: IMG_MT, body: { layers: [] } };
      throw notFound();
    });

    const res = await fetch(`${baseUrl}/api/images/${encodeURIComponent('org-acme/multi')}/manifests/1.0`, { method: 'DELETE' });
    const body = await res.json() as { message: string };

    expect(res.status).toBe(409);
    expect(body.message).toMatch(/latest/);
    expect(deleteManifest).not.toHaveBeenCalled();
  });

  it('DELETE by DIGEST removes the image and every tag on it (the explicit form)', async () => {
    listTags.mockResolvedValue({ tags: ['1.0', 'latest'] });
    manifest.mockImplementation(async (_n, ref) => {
      if (ref === '1.0' || ref === 'latest' || ref === A) return { digest: A, mediaType: IMG_MT, body: { layers: [] } };
      throw notFound();
    });

    const res = await fetch(`${baseUrl}/api/images/${encodeURIComponent('org-acme/multi')}/manifests/${encodeURIComponent(A)}`, { method: 'DELETE' });

    expect(res.status).toBe(200);
    expect(deleteManifest.mock.calls.map((c) => c[1])).toEqual([A]);
  });

  it('DELETE a child digest no tagged index lists any more is allowed', async () => {
    // A is an orphaned per-arch manifest (its index was deleted): nothing tagged needs it.
    listTags.mockResolvedValue({ tags: ['2.0'] });
    manifest.mockImplementation(async (_n, ref) => {
      if (ref === '2.0' || ref === IDX2) return { digest: IDX2, mediaType: IDX_MT, body: { manifests: [{ digest: B }] } };
      if (ref === A || ref === B) return { digest: ref, mediaType: IMG_MT, body: { layers: [] } };
      throw notFound();
    });

    const res = await fetch(`${baseUrl}/api/images/${encodeURIComponent('org-acme/multi')}/manifests/${encodeURIComponent(A)}`, { method: 'DELETE' });

    expect(res.status).toBe(200);
    expect(deleteManifest.mock.calls.map((c) => c[1])).toEqual([A]);
  });
});
