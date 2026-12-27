// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Tests for GET /plugins/plugin-usage — the aggregation endpoint that powers
 * the "Used by N pipelines" badge on the plugin list. Lives on the plugin
 * service even though the data source is the `pipeline` table — the consumer
 * is the plugins dashboard, and both services share the same Postgres via
 * pipeline-data's drizzle connection.
 *
 * Verifies:
 * - Returns counts map keyed by plugin REFERENCE (`name`, or `publisher/name`).
 * - Coerces postgres COUNT() string results to numbers.
 * - Omits rows with null name or non-finite count.
 * - Forwards caller orgId (lowercased) to the SQL parameters.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { stubModule } from '@pipeline-builder/api-core/testing';
import { sql } from 'drizzle-orm';
import { apiCoreMock } from './helpers/mock-api-core.js';

const mockFindById = jest.fn<AnyFn>();
const mockExecute = jest.fn<AnyFn>();
const mockTenantTx = jest.fn<AnyFn>();
const mockSysadminRead = jest.fn<AnyFn>();

// The listing half of lookup — unit-tested in ecosystem-installs.test.ts.
// The real raw-result reader (a pure function), loaded before the module mock.
const realPgResult = await import('@pipeline-builder/pipeline-data/lib/database/pg-result.js');
const realStepResolution = await import('@pipeline-builder/pipeline-data/lib/api/pipeline-step-resolution.js');
jest.unstable_mockModule('../src/services/ecosystem/lookup.js', () => ({
  resolveListedLookup: jest.fn(async () => null),
  shadowedListing: jest.fn(async () => null),
  verifyListedImage: jest.fn(async () => undefined),
}));
jest.unstable_mockModule('../src/services/plugin-service.js', () => ({
  pluginService: { findById: mockFindById, find: jest.fn<AnyFn>(), findPaginated: jest.fn<AnyFn>() },
}));

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  getParam: (p: any, k: string) => p[k],
  requireVisibilityWriteAccess: () => true,
  sendBadRequest: jest.fn((res: any, msg: string) => res.status(400).json({ message: msg })),
  sendSuccess: jest.fn((res: any, statusCode: number, data?: any) => {
    res.status(statusCode).json({ success: true, statusCode, data });
  }),
  sendPaginatedNested: jest.fn<AnyFn>(),
  sendEntityNotFound: jest.fn<AnyFn>(),
  normalizeArrayFields: (x: any) => x,
  validateQuery: () => ({ ok: true, value: {} }),
  parsePaginationParams: () => ({ limit: 25, offset: 0 }),
  PluginFilterSchema: {},
  // A request lists the permissions it LACKS in `__lacks` (default: none).
  userHasPermission: (req: any, p: string) => !(req.__lacks ?? []).includes(p),
}));

jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', {
  incCounter: jest.fn<AnyFn>(),
  withRoute: (h: Function) => async (req: any, res: any) => {
    await h({ req, res, ctx: { log: jest.fn<AnyFn>() }, orgId: req.__orgId ?? 'org-1', userId: 'u-1' });
  },
}));

jest.unstable_mockModule('../src/helpers/supply-chain.js', () => ({
  verifyImageSignature: jest.fn<AnyFn>(),
  fetchImageSbom: jest.fn<AnyFn>(),
  ImageVerificationError: class extends Error {},
  // vuln-scan validates the digest it reads an SBOM for with the real pattern.
  DIGEST_RE: /^sha256:[0-9a-f]{64}$/,
  SUPPLY_CHAIN_STEPS: [],
  attachSupplyChain: jest.fn(),
  discardPluginImage: jest.fn(),
}));
jest.unstable_mockModule('@pipeline-builder/pipeline-core', () => stubModule('@pipeline-builder/pipeline-core', {
  pluginImageRepository: (p: { orgId: string; name: string; buildType?: string | null }) => (p.buildType === 'metadata_only' ? null : `${p.orgId === '000000000000000000000001' ? 'system' : `org-${p.orgId}`}/${p.name}`),
  CoreConstants: { CACHE_CONTROL_LIST: 'private, max-age=30', CACHE_CONTROL_DETAIL: 'private, max-age=60' },
  Config: { get: () => ({}) },
}));
// The lookup's per-org consumption policy comes from the install-policy rows;
// none here, so the defaults apply.
jest.unstable_mockModule('../src/services/ecosystem/installs-store.js', () => ({
  listingSource: { policiesForOrgs: async () => [] },
}));
jest.unstable_mockModule('@pipeline-builder/pipeline-data', () => stubModule('@pipeline-builder/pipeline-data', {
  // The lookup's consumption-policy read (lookup-vuln-policy.ts): default policy.
  effectiveConsumptionPolicy: () => ({ blockOnFlagged: false, maxFixableHigh: null }),
  scopeOrgIds: (s: { orgId: string }) => [s.orgId],
  executeRows: realPgResult.executeRows,
  stepLabelOf: realStepResolution.stepLabelOf,
  // The viewer's private rung (its SQL is pinned in pipeline-data viewer-context.test.ts
  // and against Postgres in plugin-usage-sql.test.ts): a marker here.
  privateRungSql: (alias: string) => sql.raw(`PRIVATE_RUNG(${alias})`),
  // Exact `x.y.z[-pre][+build]` is a pin; anything else is a range (mirrors pipeline-data).
  isVersionRange: (spec: string) => !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/.test(spec),
  // The route was migrated from direct `db.execute(...)` to
  // `withTenantTx(tx => tx.execute(...))`. The mock hands back a tx whose
  // execute funnels through the same mockExecute spy so per-test
  // mockExecute.mockResolvedValue(...) calls still drive responses.
  runAsSysadminRead: (fn: () => unknown) => { mockSysadminRead(); return fn(); },
  withTenantTx: (fn: (tx: unknown) => unknown) => {
    mockTenantTx();
    return fn({ execute: (...args: unknown[]) => mockExecute(...args) });
  },
}));;

const { createReadPluginRoutes } = await import('../src/routes/read-plugins.js');

const router = createReadPluginRoutes();

function getHandler(path: string) {
  const layer = (router as any).stack.find(
    (l: any) => l.route?.path === path && l.route?.methods.get,
  );
  if (!layer) throw new Error(`no GET ${path}`);
  // The terminal withRoute handler is the LAST entry in the route stack: each
  // route now carries its permission gate (and, on writes, the `audited(...)`
  // declaration) ahead of it.
  return layer.route.stack[layer.route.stack.length - 1].handle;
}

function mockRes() {
  const res: any = { status: jest.fn<AnyFn>(), json: jest.fn<AnyFn>(), setHeader: jest.fn<AnyFn>() };
  res.status.mockReturnValue(res);
  res.json.mockReturnValue(res);
  return res;
}

/** Flatten every string primitive reachable from a drizzle `SQL` object
 *  (StringChunk `.value` fragments + inlined param values) so a test can
 *  assert on both the emitted SQL text and its bound parameters. */
function collectStrings(root: unknown): string[] {
  const out: string[] = [];
  const seen = new Set<object>();
  const stack: unknown[] = [root];
  while (stack.length) {
    const c = stack.pop();
    if (typeof c === 'string') { out.push(c); continue; }
    if (c == null || typeof c !== 'object' || seen.has(c)) continue;
    seen.add(c);
    for (const v of Array.isArray(c) ? c : Object.values(c)) stack.push(v);
  }
  return out;
}

/** Every number bound into a drizzle `SQL` object (its LIMIT, for one). */
function collectNumbers(root: unknown): number[] {
  const out: number[] = [];
  const seen = new Set<object>();
  const stack: unknown[] = [root];
  while (stack.length) {
    const c = stack.pop();
    if (typeof c === 'number') { out.push(c); continue; }
    if (c == null || typeof c !== 'object' || seen.has(c)) continue;
    seen.add(c);
    for (const v of Array.isArray(c) ? c : Object.values(c)) stack.push(v);
  }
  return out;
}

describe('GET /plugins/plugin-usage', () => {
  const handler = getHandler('/plugin-usage');

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('scopes the aggregation to the caller org (explicit org_id predicate + bound param)', async () => {
    // Cross-org leak regression: the query must NOT rely on Postgres RLS alone
    // (documented as running in owner-BYPASS mode). It must carry an explicit
    // `p.org_id = <callerOrg>` predicate so only the caller's pipelines are
    // counted.
    mockExecute.mockResolvedValue({ rows: [] });
    const res = mockRes();
    await handler({ __orgId: 'org-a', query: {} } as any, res);

    // The by-reference counts, the per-version / per-digest usage, then the
    // template counts — all scoped.
    expect(mockExecute).toHaveBeenCalledTimes(3);
    for (const call of mockExecute.mock.calls) {
      const strings = collectStrings(call[0]);
      // SQL text carries an explicit org predicate...
      expect(strings.some((s) => s.includes('org_id'))).toBe(true);
      // ...bound to the caller's (already-lowercased) org, not some other tenant.
      expect(strings).toContain('org-a');
      expect(strings).not.toContain('org-b');
    }
  });

  it('binds a DIFFERENT caller org into the predicate (no fixed/leaky org)', async () => {
    mockExecute.mockResolvedValue({ rows: [] });
    const res = mockRes();
    await handler({ __orgId: 'org-zzz', query: {} } as any, res);
    const strings = collectStrings(mockExecute.mock.calls[0][0]);
    expect(strings).toContain('org-zzz');
  });

  it('keys qualified references by publisher/name and counts the synth plugin', async () => {
    mockExecute.mockResolvedValue({ rows: [{ ref_key: 'lint', cnt: '2' }, { ref_key: 'acme/lint', cnt: '1' }] });
    const res = mockRes();
    await handler({ __orgId: 'org-a', query: {} } as any, res);
    expect(res.json.mock.calls[0][0].data.counts).toEqual({ 'lint': 2, 'acme/lint': 1 });
    const strings = collectStrings(mockExecute.mock.calls[0][0]).join(' ');
    expect(strings).toContain("ref->>'publisher'");
    expect(strings).toContain('p.props');
    expect(strings).toContain("->'synth'->'plugin'");
  });

  it('returns counts map keyed by plugin name', async () => {
    mockExecute.mockResolvedValueOnce({
      rows: [
        { ref_key: 'snyk-scan', cnt: '5' },
        { ref_key: 'docker-build', cnt: '12' },
        { ref_key: 'pytest', cnt: '3' },
      ],
    }).mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [] });
    const res = mockRes();
    await handler({ __orgId: 'org-a', query: {} } as any, res);

    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      success: true,
      data: { counts: { 'snyk-scan': 5, 'docker-build': 12, 'pytest': 3 }, templateCounts: {}, versions: [] },
    }));
  });

  /** "Used by 12" says nothing about whether any of the 12 runs the vulnerable image. */
  it('reports usage per version + digest, deployed vs declared', async () => {
    const DIGEST = `sha256:${'a'.repeat(64)}`;
    mockExecute
      .mockResolvedValueOnce({ rows: [{ ref_key: 'trivy', cnt: '3' }] })
      .mockResolvedValueOnce({
        rows: [
          { plugin: 'trivy', publisher: null, version: '1.0.0', image_digest: DIGEST, deployed: '2', declared: '1' },
          { plugin: 'trivy', publisher: 'pipeline-builder', version: '2.0.0', image_digest: null, deployed: 0, declared: '3' },
        ],
      });
    const res = mockRes();
    await handler({ __orgId: 'org-a', query: {} } as any, res);
    expect(res.json.mock.calls[0][0].data.versions).toEqual([
      { plugin: 'trivy', publisher: null, version: '1.0.0', imageDigest: DIGEST, deployedPipelines: 2, declaredPipelines: 1 },
      { plugin: 'trivy', publisher: 'pipeline-builder', version: '2.0.0', imageDigest: null, deployedPipelines: 0, declaredPipelines: 3 },
    ]);
    const versionSql = collectStrings(mockExecute.mock.calls[1][0]).join(' ');
    expect(versionSql).toContain('pipeline_step_manifests');
    expect(versionSql).toContain('pipeline_plugin_resolution');
  });

  it('coerces string COUNT() results to numbers', async () => {
    mockExecute.mockResolvedValue({
      rows: [{ ref_key: 'jest-runner', cnt: '7' }],
    });
    const res = mockRes();
    await handler({ __orgId: 'org-a', query: {} } as any, res);
    const payload = res.json.mock.calls[0][0];
    expect(payload.data.counts['jest-runner']).toBe(7);
    expect(typeof payload.data.counts['jest-runner']).toBe('number');
  });

  it('returns empty counts when org has no pipelines', async () => {
    mockExecute.mockResolvedValue({ rows: [] });
    const res = mockRes();
    await handler({ __orgId: 'org-fresh', query: {} } as any, res);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      data: { counts: {}, templateCounts: {}, versions: [] },
    }));
  });

  it('omits rows with null/missing name', async () => {
    mockExecute.mockResolvedValue({
      rows: [
        { ref_key: 'good', cnt: '1' },
        { ref_key: null, cnt: '99' },
      ],
    });
    const res = mockRes();
    await handler({ __orgId: 'org-a', query: {} } as any, res);
    const payload = res.json.mock.calls[0][0];
    expect(payload.data.counts).toEqual({ good: 1 });
  });

  it('omits rows with non-finite count', async () => {
    mockExecute.mockResolvedValue({
      rows: [
        { ref_key: 'good', cnt: '1' },
        { ref_key: 'bad', cnt: 'not-a-number' },
      ],
    });
    const res = mockRes();
    await handler({ __orgId: 'org-a', query: {} } as any, res);
    const payload = res.json.mock.calls[0][0];
    expect(payload.data.counts).toEqual({ good: 1 });
  });

  it('falls back to bare-array drivers (rows in result.rows or top-level array)', async () => {
    // Some drivers return the rows array directly without a .rows wrapper.
    mockExecute.mockResolvedValue([{ ref_key: 'flat', cnt: 4 }]);
    const res = mockRes();
    await handler({ __orgId: 'org-a', query: {} } as any, res);
    const payload = res.json.mock.calls[0][0];
    expect(payload.data.counts).toEqual({ flat: 4 });
  });

  it('sets cache-control header', async () => {
    mockExecute.mockResolvedValue({ rows: [] });
    const res = mockRes();
    await handler({ __orgId: 'org-a', query: {} } as any, res);
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'private, max-age=30');
  });

  /** A yank or a deprecation says which starters it touches. */
  describe('templateCounts', () => {
    it('counts the caller\'s visible templates per plugin, scoped to the org and the catalog', async () => {
      mockExecute
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [{ ref_key: 'lint', cnt: '3' }, { ref_key: 'acme/trivy', cnt: 1 }] });
      const res = mockRes();
      await handler({ __orgId: 'org-a', query: {} } as any, res);
      expect(res.json.mock.calls[0][0].data.templateCounts).toEqual({ 'lint': 3, 'acme/trivy': 1 });
      const strings = collectStrings(mockExecute.mock.calls[2][0]);
      const text = strings.join(' ');
      expect(text).toContain('pipeline_templates');
      expect(text).toContain('PRIVATE_RUNG(t)');
      expect(strings).toContain('org-a');
      expect(strings).toContain('000000000000000000000001');
      // No parent: RLS already shows the system catalog, no widening.
      expect(mockSysadminRead).not.toHaveBeenCalled();
    });

    it('with a parent org, adds its public templates and widens that read only', async () => {
      mockExecute.mockResolvedValue({ rows: [] });
      const res = mockRes();
      await handler({ __orgId: 'org-a', user: { parentOrganizationId: 'Parent-Org' }, query: {} } as any, res);
      expect(collectStrings(mockExecute.mock.calls[2][0])).toContain('parent-org');
      expect(mockSysadminRead).toHaveBeenCalledTimes(1);
    });
  });

  /** Ask's "who does an upgrade affect": the pipelines on one plugin, with their steps. */
  describe('?name= — the pipelines using one plugin', () => {
    const PID = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;

    it('lists each pipeline on each version with its step keys, scoped to the org and the plugin identity', async () => {
      mockExecute
        .mockResolvedValueOnce({ rows: [{ ref_key: 'trivy', cnt: '2' }] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({
          rows: [
            { pipeline_id: PID(1), pipeline_name: 'api', version: '1.2.0', steps: [['Build', 'scan'], ['synth', 'synth']] },
            { pipeline_id: PID(2), pipeline_name: null, version: null, steps: [['Test', 'scan']] },
          ],
        });
      const res = mockRes();
      await handler({ __orgId: 'org-a', query: { name: 'trivy', publisher: 'pipeline-builder' } } as any, res);
      const data = res.json.mock.calls[0][0].data;
      expect(data.counts).toEqual({ trivy: 2 });
      expect(data.versions).toEqual([]);
      expect(data.pipelines).toEqual([
        { id: PID(1), name: 'api', version: '1.2.0', stepKeys: ['Build/scan', 'synth'] },
        { id: PID(2), name: null, version: null, stepKeys: ['Test/scan'] },
      ]);
      expect(data.truncated).toBe(false);
      // The three pipeline reads, then the template counts.
      expect(mockExecute).toHaveBeenCalledTimes(4);
      const strings = collectStrings(mockExecute.mock.calls[2][0]);
      expect(strings.join(' ')).toContain('pipeline_plugin_resolution');
      expect(strings).toContain('org-a');
      expect(strings).toContain('trivy');
      expect(strings).toContain('pipeline-builder');
    });

    it('without publisher, matches the org\'s own plugin (no publisher) only', async () => {
      mockExecute.mockResolvedValue({ rows: [] });
      const res = mockRes();
      await handler({ __orgId: 'org-a', query: { name: 'lint' } } as any, res);
      expect(res.json.mock.calls[0][0].data).toMatchObject({ pipelines: [], truncated: false });
      const text = collectStrings(mockExecute.mock.calls[2][0]).join(' ');
      expect(text).toContain('plugin_publisher IS NULL');
    });

    it('caps the list at 50 and says it was cut', async () => {
      const rows = Array.from({ length: 51 }, (_, i) => ({ pipeline_id: PID(i), pipeline_name: `p${i}`, version: '1.0.0', steps: [['Build', 'x']] }));
      mockExecute.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows });
      const res = mockRes();
      await handler({ __orgId: 'org-a', query: { name: 'lint' } } as any, res);
      const data = res.json.mock.calls[0][0].data;
      expect(data.pipelines).toHaveLength(50);
      expect(data.truncated).toBe(true);
      // One row past the cap is read to know there are more.
      expect(collectNumbers(mockExecute.mock.calls[2][0])).toContain(51);
    });

    it('without name, no pipelines list (no pipelines read)', async () => {
      mockExecute.mockResolvedValue({ rows: [] });
      const res = mockRes();
      await handler({ __orgId: 'org-a', query: {} } as any, res);
      expect(res.json.mock.calls[0][0].data).toEqual({ counts: {}, templateCounts: {}, versions: [] });
      expect(mockExecute).toHaveBeenCalledTimes(3);
    });

    it('refuses a caller without pipelines:read with 403 naming it, before any read', async () => {
      const res = mockRes();
      await handler({ __orgId: 'org-a', __lacks: ['pipelines:read'], query: { name: 'lint' } } as any, res);
      expect(res.status).toHaveBeenCalledWith(403);
      expect(res.json.mock.calls[0][0].details).toEqual({ permission: 'pipelines:read', permissions: ['pipelines:read'] });
      expect(mockExecute).not.toHaveBeenCalled();
    });

    it('without name, a caller without pipelines:read still gets the counts', async () => {
      mockExecute.mockResolvedValue({ rows: [] });
      const res = mockRes();
      await handler({ __orgId: 'org-a', __lacks: ['pipelines:read'], query: {} } as any, res);
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('applies the viewer\'s private rung to the pipelines read (another author\'s private pipeline stays out)', async () => {
      mockExecute.mockResolvedValue({ rows: [] });
      const res = mockRes();
      await handler({ __orgId: 'org-a', query: { name: 'lint' } } as any, res);
      expect(collectStrings(mockExecute.mock.calls[2][0]).join(' ')).toContain('PRIVATE_RUNG(p)');
    });

    it('runs the three pipeline reads in ONE tenant transaction, the template counts in their own', async () => {
      mockExecute.mockResolvedValue({ rows: [] });
      const res = mockRes();
      await handler({ __orgId: 'org-a', query: { name: 'lint' } } as any, res);
      expect(mockExecute).toHaveBeenCalledTimes(4);
      expect(mockTenantTx).toHaveBeenCalledTimes(2);
    });

    it('restricts versions to the named plugin identity', async () => {
      mockExecute.mockResolvedValue({ rows: [] });
      const res = mockRes();
      await handler({ __orgId: 'org-a', query: { name: 'lint', publisher: 'acme' } } as any, res);
      const versionSql = collectStrings(mockExecute.mock.calls[1][0]);
      expect(versionSql.join(' ')).toContain('IS NOT DISTINCT FROM');
      expect(versionSql).toContain('lint');
      expect(versionSql).toContain('acme');
    });

    it.each([
      ['a repeated name', { name: ['a', 'b'] }],
      ['an empty name', { name: '' }],
      ['an over-long name', { name: 'n'.repeat(256) }],
      ['an over-long publisher', { name: 'lint', publisher: 'p'.repeat(40) }],
      ['a publisher without a name', { publisher: 'acme' }],
    ])('refuses %s with 400', async (_label, query) => {
      const res = mockRes();
      await handler({ __orgId: 'org-a', query } as any, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(mockExecute).not.toHaveBeenCalled();
    });
  });
});
