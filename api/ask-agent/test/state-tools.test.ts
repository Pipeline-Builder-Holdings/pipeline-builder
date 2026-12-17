// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The reads of a pipeline's security and deploy state, and of the org's alerts
 * and roles: inspect_pipeline_security, inspect_pipeline_deploy,
 * list_org_alerts, roles_with_permission.
 *
 * Per tool: the routes it reads (GET only, every id encoded, never a param that
 * widens the org), the allowlisted shape (no person, no runner or request id,
 * no member list), masking of text someone else wrote (secrets built in code),
 * the drop of rows outside the caller's org, row caps, and a structured
 * `unavailable` per leg — never a throw.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { stubModule } from '@pipeline-builder/api-core/testing';

import type { ToolMeta } from '../src/services/tool-deps.js';

jest.unstable_mockModule('@pipeline-builder/ai-core', () => stubModule('@pipeline-builder/ai-core', {
  tool: (def: unknown) => def,
}));

const { securityTools, securityToolMeta } = await import('../src/services/tools/security.js');
const { deployTools, deployToolMeta } = await import('../src/services/tools/deploy.js');
const { alertTools, alertToolMeta } = await import('../src/services/tools/alerts.js');
const { accessTools, accessToolMeta } = await import('../src/services/tools/access.js');
const { DownstreamError, PeerTransportError } = await import('../src/services/downstream-error.js');
const { MAX_ROWS } = await import('../src/services/tools/shapes.js');

const ORG = 'org-own';
const OTHER = 'org-other';
const PIPELINE = '0b6f8e2a-4c1d-4e7a-9b3f-2d5c8a1e6f40';
/** A secret-shaped value, built in code (never a literal key-shaped string). */
const SECRET = 'x'.repeat(24);
const withSecret = (text: string) => `${text} password=${SECRET}`;

type Client = { get: jest.Mock<AnyFn>; post: jest.Mock<AnyFn> };
const client = (): Client => ({ get: jest.fn<AnyFn>(), post: jest.fn<AnyFn>() });

let pipeline: Client;
let plugin: Client;
let opsCenter: Client;
let platform: Client;
let profile: Record<string, unknown>;

beforeEach(() => {
  pipeline = client();
  plugin = client();
  opsCenter = client();
  platform = client();
  profile = {
    role: 'member',
    tier: 'pro',
    features: [],
    permissions: ['pipelines:read'],
    isSuperAdmin: false,
    servicesKnown: true,
    billingEnabled: true,
    emailEnabled: true,
  };
});

const deps = () => ({ orgId: ORG, pipeline, plugin, opsCenter, platform, profile }) as never;
type Exec = (input: Record<string, unknown>) => Promise<Record<string, unknown>>;
type Entry = { execute: Exec; description: string; inputSchema: { safeParse: (v: unknown) => { success: boolean } } };
function all(): Record<string, Entry> {
  return { ...securityTools(deps()), ...deployTools(deps()), ...alertTools(deps()), ...accessTools(deps()) } as unknown as Record<string, Entry>;
}
const run = (name: string, input: Record<string, unknown> = {}) => all()[name]!.execute(input);

/** Route a client's GETs by path prefix (longest first); an unrouted path rejects 404. */
function route(c: Client, table: Record<string, unknown>) {
  c.get.mockImplementation(async (path: unknown) => {
    const p = String(path);
    const key = Object.keys(table).sort((a, b) => b.length - a.length).find((k) => p.startsWith(k));
    if (key === undefined) throw new DownstreamError(`GET ${p} -> 404`, 404);
    const v = table[key];
    if (v instanceof Error) throw v;
    return v;
  });
}
const paths = (c: Client) => c.get.mock.calls.map((a) => String(a[0]));
const text = (v: unknown) => JSON.stringify(v);
const noWrites = () => { for (const c of [pipeline, plugin, opsCenter, platform]) expect(c.post).not.toHaveBeenCalled(); };

describe('declarations', () => {
  const meta: Readonly<Record<string, ToolMeta>> = { ...securityToolMeta, ...deployToolMeta, ...alertToolMeta, ...accessToolMeta };

  it('declares requires/scope for exactly the tools built', () => {
    expect(Object.keys(meta).sort()).toEqual(Object.keys(all()).sort());
    expect(meta).toEqual({
      inspect_pipeline_security: { requires: { permission: 'pipelines:read' }, scope: 'own-org' },
      inspect_pipeline_deploy: { requires: { permission: 'pipelines:read' }, scope: 'own-org' },
      list_org_alerts: { requires: { permission: 'observability:read' }, scope: 'own-org' },
      roles_with_permission: { scope: 'own-org' },
    });
  });

  it('every description is at most 600 characters', () => {
    for (const [name, t] of Object.entries(all())) expect([name, t.description.length <= 600]).toEqual([name, true]);
  });
});

// ---------------------------------------------------------------------------
// inspect_pipeline_security
// ---------------------------------------------------------------------------

const exposure = (over: Record<string, unknown> = {}) => ({
  id: 'e1',
  pipelineId: PIPELINE,
  plugin: 'acme/trivy',
  pluginPublisher: 'acme',
  pluginName: 'trivy',
  version: '1.2.0',
  imageDigest: 'sha256:abc',
  source: 'rescan',
  criticalCount: 2,
  highCount: 1,
  topFindings: Array.from({ length: 8 }, (_, i) => ({ id: `CVE-2026-${i}`, severity: 'critical', packageName: withSecret('openssl'), packageVersion: '1.0', fixedIn: ['1.1', '1.2', '1.3', '1.4'], purl: 'pkg:x', locations: [{ path: '/x', layerID: 'l' }] })),
  findingCount: 3,
  triageState: 'accepted',
  acceptance: { active: true, until: '2027-01-01T00:00:00.000Z', findingCount: 3, kev: false },
  triageReason: withSecret('vendor says unreachable'),
  triagedBy: 'user-123',
  triagedAt: '2026-12-01T00:00:00.000Z',
  flaggedAt: '2026-11-01T00:00:00.000Z',
  fixedAt: null,
  ...over,
});

const step = (i: number) => ({
  stepKey: `build:step-${i}`,
  plugin: 'acme/trivy',
  declaredVersion: '^1',
  version: '1.2.0',
  digest: 'sha256:abc',
  withinPolicy: true,
  resolutionComputedAt: '2026-12-01T00:00:00.000Z',
  lastLookupAt: '2026-12-01T00:00:00.000Z',
  warnings: [{ code: 'X', severity: 'warning', message: 'w' }],
  refusal: null,
  catalogState: 'published',
  scan: { flagged: false, kev: 0, criticalFixable: 2, highFixable: 1, critical: 2, high: 1, scannedAt: '2026-12-01T00:00:00.000Z', stale: false, unscanned: false, internal: 'no' },
  severity: 'error',
  currentWarnings: [{ code: 'VULN_CRITICAL_FIXABLE', severity: 'error', message: withSecret('acme/trivy@1.2.0 has 2 fixable criticals') }],
  exposures: [exposure()],
});

const securityBody = (steps = 2) => ({
  data: {
    pipeline: { id: PIPELINE, name: 'web' },
    severity: 'error',
    steps: Array.from({ length: steps }, (_, i) => step(i)),
    buildImage: {
      stepKey: 'build-image',
      plugin: 'pipeline-bootstrap',
      releaseVersion: '3.1.0',
      digest: 'sha256:img',
      imageRepository: 'repo/x',
      severity: 'ok',
      catalogState: 'published',
      behindDefault: true,
      toolchainUnmanaged: false,
      releaseNotes: withSecret('notes'),
      effectiveDefault: { releaseVersion: '3.2.0', resolvedVia: 'platform' },
      scan: { flagged: false, kev: 0, criticalFixable: 0, highFixable: 0, critical: 0, high: 0, scannedAt: null, stale: false, unscanned: true },
      currentWarnings: [],
      exposures: [],
    },
    exposures: [exposure()],
  },
});

const reportsBody = (n = 2, over: Record<string, unknown> = {}) => ({
  data: {
    pipelineId: PIPELINE,
    reports: Array.from({ length: n }, (_, i) => ({
      id: `rep-${i}`,
      orgId: ORG,
      pipelineId: PIPELINE,
      tool: 'trivy',
      format: 'sarif',
      stage: 'Build',
      executionId: 'exec-1',
      counts: { critical: 1, high: 2, medium: 3, low: 4, kev: 0, criticalFixable: 1, highFixable: 1 },
      findings: [
        { id: 'CVE-1', severity: 'low', packageName: 'zlib', packageVersion: '1', fixedIn: [] },
        { id: 'CVE-2', severity: 'critical', packageName: withSecret('lodash'), packageVersion: '4', fixedIn: ['4.1'], target: '/app/package-lock.json' },
      ],
      truncated: false,
      submittedBy: 'user-9',
      createdAt: '2026-12-02T00:00:00.000Z',
      ...over,
    })),
    counts: { critical: 2, high: 4, medium: 6, low: 8, kev: 0, criticalFixable: 2, highFixable: 2 },
    latestAt: '2026-12-02T00:00:00.000Z',
  },
});

describe('inspect_pipeline_security', () => {
  it('reads the plugin-side security view and the uploaded reports, both GET, id encoded', async () => {
    route(plugin, { '/plugins/pipelines/': securityBody() });
    route(pipeline, { '/pipelines/': reportsBody() });
    const out = await run('inspect_pipeline_security', { pipelineId: PIPELINE });
    expect(paths(plugin)).toEqual([`/plugins/pipelines/${PIPELINE}/security`]);
    expect(paths(pipeline)).toEqual([`/pipelines/${PIPELINE}/security-reports`]);
    noWrites();
    expect(out.link).toBe(`/dashboard/pipelines/${PIPELINE}`);
  });

  it('shapes steps and exposures by allowlist: no person, no digest, findings capped, text masked', async () => {
    route(plugin, { '/plugins/pipelines/': securityBody() });
    route(pipeline, { '/pipelines/': reportsBody() });
    const out = await run('inspect_pipeline_security', { pipelineId: PIPELINE });
    const plugins = out.plugins as Record<string, unknown>;
    expect(plugins.severity).toBe('error');
    const steps = plugins.steps as Array<Record<string, unknown>>;
    expect(steps).toHaveLength(2);
    expect(steps[0]).toMatchObject({ stepKey: 'build:step-0', plugin: 'acme/trivy', version: '1.2.0', severity: 'error', withinPolicy: true, catalogState: 'published' });
    expect(steps[0]!.scan).toEqual({ flagged: false, kev: 0, criticalFixable: 2, highFixable: 1, critical: 2, high: 1, scannedAt: '2026-12-01T00:00:00.000Z', stale: false, unscanned: false });
    const exp = (steps[0]!.exposures as Array<Record<string, unknown>>)[0]!;
    expect(exp).toMatchObject({ plugin: 'acme/trivy', version: '1.2.0', criticalCount: 2, highCount: 1, findingCount: 3, triageState: 'accepted', acceptance: { active: true, until: '2027-01-01T00:00:00.000Z' } });
    expect(exp).not.toHaveProperty('triagedBy');
    expect(exp).not.toHaveProperty('imageDigest');
    expect((exp.topFindings as unknown[]).length).toBeLessThanOrEqual(3);
    expect((exp.topFindings as Array<Record<string, unknown>>)[0]).toEqual({ id: 'CVE-2026-0', severity: 'critical', packageName: expect.any(String), packageVersion: '1.0', fixedIn: ['1.1', '1.2', '1.3'] });
    expect(plugins.buildImage).toEqual({
      releaseVersion: '3.1.0',
      severity: 'ok',
      catalogState: 'published',
      behindDefault: true,
      toolchainUnmanaged: false,
      defaultReleaseVersion: '3.2.0',
      scan: { flagged: false, kev: 0, criticalFixable: 0, highFixable: 0, critical: 0, high: 0, scannedAt: null, stale: false, unscanned: true },
      warnings: [],
      exposures: [],
    });
    const s = text(out);
    expect(s).not.toContain(SECRET);
    expect(s).not.toContain('user-123');
    expect(s).not.toContain('user-9');
    expect(s).not.toContain('sha256:');
    expect(s).not.toContain('pkg:x');
    expect(s).toContain('vendor says unreachable');
  });

  it('grades the build image like a step: its scan, warnings and open exposures (no digest, no person)', async () => {
    const body = securityBody();
    Object.assign(body.data.buildImage, {
      severity: 'error',
      scan: { flagged: true, kev: 1, criticalFixable: 1, highFixable: 0, critical: 1, high: 0, scannedAt: '2026-12-01T00:00:00.000Z', stale: false, unscanned: false },
      currentWarnings: [{ code: 'VULN_KEV', severity: 'error', message: withSecret('a KEV-listed critical') }],
      exposures: [exposure({ plugin: 'pipeline-bootstrap', version: '3.1.0' })],
    });
    route(plugin, { '/plugins/pipelines/': body });
    route(pipeline, { '/pipelines/': reportsBody() });
    const out = await run('inspect_pipeline_security', { pipelineId: PIPELINE });
    const image = (out.plugins as Record<string, unknown>).buildImage as Record<string, unknown>;
    expect(image).toMatchObject({ severity: 'error', scan: { flagged: true, kev: 1, critical: 1 } });
    expect((image.warnings as Array<Record<string, unknown>>).map((w) => w.code)).toEqual(['VULN_KEV']);
    expect((image.exposures as Array<Record<string, unknown>>)[0]).toMatchObject({ plugin: 'pipeline-bootstrap', version: '3.1.0', triageState: 'accepted' });
    const s = text(image);
    expect(s).not.toContain(SECRET);
    expect(s).not.toContain('user-123');
    expect(s).not.toContain('sha256:');
  });

  it('names an uploaded report\'s Critical findings before its High ones', async () => {
    const findings = [
      { id: 'CVE-H1', severity: 'high', packageName: 'a', packageVersion: '1', fixedIn: [] },
      { id: 'CVE-H2', severity: 'high', packageName: 'b', packageVersion: '1', fixedIn: [] },
      { id: 'CVE-H3', severity: 'high', packageName: 'c', packageVersion: '1', fixedIn: [] },
      { id: 'CVE-C1', severity: 'critical', packageName: 'd', packageVersion: '1', fixedIn: [] },
    ];
    route(plugin, { '/plugins/pipelines/': securityBody() });
    route(pipeline, { '/pipelines/': reportsBody(1, { findings }) });
    const out = await run('inspect_pipeline_security', { pipelineId: PIPELINE });
    const r = ((out.uploadedReports as Record<string, unknown>).reports as Array<Record<string, unknown>>)[0]!;
    expect((r.topFindings as Array<Record<string, unknown>>).map((f) => f.id)).toEqual(['CVE-C1', 'CVE-H1', 'CVE-H2']);
  });

  it('sums the uploaded reports: counts, latest, and per report its tool, stage and worst findings', async () => {
    route(plugin, { '/plugins/pipelines/': securityBody() });
    route(pipeline, { '/pipelines/': reportsBody(1) });
    const out = await run('inspect_pipeline_security', { pipelineId: PIPELINE });
    const up = out.uploadedReports as Record<string, unknown>;
    expect(up.counts).toEqual({ critical: 2, high: 4, medium: 6, low: 8, kev: 0, criticalFixable: 2, highFixable: 2 });
    expect(up.latestAt).toBe('2026-12-02T00:00:00.000Z');
    const r = (up.reports as Array<Record<string, unknown>>)[0]!;
    expect(r).toMatchObject({ tool: 'trivy', stage: 'Build', format: 'sarif', truncated: false, createdAt: '2026-12-02T00:00:00.000Z' });
    // Only Critical/High findings are named; low ones are only counted.
    expect((r.topFindings as Array<Record<string, unknown>>).map((f) => f.id)).toEqual(['CVE-2']);
    expect(r).not.toHaveProperty('submittedBy');
    expect(r).not.toHaveProperty('executionId');
    expect(text(out)).not.toContain(SECRET);
  });

  it('caps steps and reports at MAX_ROWS and says there is more', async () => {
    route(plugin, { '/plugins/pipelines/': securityBody(MAX_ROWS + 5) });
    route(pipeline, { '/pipelines/': reportsBody(MAX_ROWS + 3) });
    const out = await run('inspect_pipeline_security', { pipelineId: PIPELINE });
    const plugins = out.plugins as Record<string, unknown>;
    expect((plugins.steps as unknown[]).length).toBe(MAX_ROWS);
    expect(plugins.hasMore).toBe(true);
    const up = out.uploadedReports as Record<string, unknown>;
    expect((up.reports as unknown[]).length).toBe(MAX_ROWS);
    expect(up.hasMore).toBe(true);
  });

  it('drops an uploaded report of another org', async () => {
    route(plugin, { '/plugins/pipelines/': securityBody() });
    route(pipeline, { '/pipelines/': reportsBody(1, { orgId: OTHER }) });
    const out = await run('inspect_pipeline_security', { pipelineId: PIPELINE });
    expect((out.uploadedReports as Record<string, unknown>).reports).toEqual([]);
  });

  it('a refused leg is a structured unavailable beside the leg that answered', async () => {
    route(plugin, { '/plugins/pipelines/': new DownstreamError('GET -> 403', 403, 'INSUFFICIENT_PERMISSIONS', { permission: 'pipelines:read' }) });
    route(pipeline, { '/pipelines/': reportsBody(1) });
    const out = await run('inspect_pipeline_security', { pipelineId: PIPELINE });
    expect(out.plugins).toEqual({ unavailable: expect.objectContaining({ kind: 'forbidden' }) });
    expect((out.uploadedReports as Record<string, unknown>).latestAt).toBe('2026-12-02T00:00:00.000Z');
  });

  it('a 404 on the security view of a pipeline that IS readable says the view is not visible, not that the pipeline is missing', async () => {
    route(plugin, { '/plugins/pipelines/': new DownstreamError('GET -> 404', 404, 'NOT_FOUND') });
    route(pipeline, { '/pipelines/': reportsBody(1) });
    const out = await run('inspect_pipeline_security', { pipelineId: PIPELINE });
    expect(out.plugins).toEqual({ notVisible: true, note: expect.stringContaining('private pipeline only to its author') });
    expect(text(out.plugins)).not.toMatch(/not found/i);
  });

  it('a 404 from both legs (another member\'s private pipeline, or none) is one not-visible answer', async () => {
    route(plugin, { '/plugins/pipelines/': new DownstreamError('GET -> 404', 404, 'NOT_FOUND') });
    route(pipeline, { '/pipelines/': new DownstreamError('GET -> 404', 404, 'NOT_FOUND') });
    const out = await run('inspect_pipeline_security', { pipelineId: PIPELINE });
    expect(out).toEqual({ pipelineId: PIPELINE, unavailable: expect.objectContaining({ kind: 'not_found' }), note: expect.stringContaining('private pipeline') });
  });

  it('refuses a pipeline id that is not an opaque id', () => {
    expect(all().inspect_pipeline_security!.inputSchema.safeParse({ pipelineId: '../admin' }).success).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// inspect_pipeline_deploy
// ---------------------------------------------------------------------------

const pipelineBody = { data: { pipeline: { id: PIPELINE, pipelineName: 'web', orgId: ORG, props: { env: { TOKEN: SECRET } } }, registration: { registered: true, lastDeployed: '2026-12-03T00:00:00.000Z', stackName: 'web-stack', region: 'us-east-1', hasEvents: true, identityMismatch: { expected: 'a', actual: 'b' } } } };
const deployBody = { data: { requestId: 'req-1', pipelineId: PIPELINE, status: 'failed', stage: 'deploy', runnerId: 'runner-1', runnerLabel: withSecret('prod-connector'), region: 'us-east-1', errorCode: 'DEPLOY_STACK_FAILED', failureClass: 'stack', retryable: true, requestedAt: '2026-12-03T00:00:00.000Z', acceptedAt: '2026-12-03T00:00:01.000Z', finishedAt: '2026-12-03T00:05:00.000Z', deadlineAt: '2026-12-03T01:00:00.000Z', logHint: 'runner-1/build-9' } };
const linkBody = { data: { pipelineId: PIPELINE, status: 'linked', runner: { id: 'runner-1', label: 'prod-connector', health: 'healthy', lastDeliveryAt: '2026-12-03T00:00:00.000Z', ownerOrgName: 'Parent Co', isOwn: false, capabilities: ['deploy:1'] }, checkedAt: '2026-12-03T00:00:00.000Z', detail: { runnersChecked: ['a'], matched: ['a'] }, deliveriesPaused: false } };

describe('inspect_pipeline_deploy', () => {
  it('for one pipeline: the pipeline, its latest deploy and its connector link — three GETs, nothing written', async () => {
    route(pipeline, {
      [`/pipelines/${PIPELINE}/deploys/latest`]: deployBody,
      [`/pipelines/${PIPELINE}/runner-link`]: linkBody,
      [`/pipelines/${PIPELINE}`]: pipelineBody,
    });
    const out = await run('inspect_pipeline_deploy', { pipelineId: PIPELINE });
    expect(paths(pipeline).sort()).toEqual([`/pipelines/${PIPELINE}`, `/pipelines/${PIPELINE}/deploys/latest`, `/pipelines/${PIPELINE}/runner-link`].sort());
    noWrites();
    expect(out).toMatchObject({ pipelineId: PIPELINE, pipelineName: 'web', link: `/dashboard/pipelines/${PIPELINE}` });
    expect(out.registration).toEqual({ registered: true, lastDeployed: '2026-12-03T00:00:00.000Z', region: 'us-east-1', hasEvents: true, identityMismatch: true });
    expect(out.latestDeploy).toEqual({
      status: 'failed',
      stage: 'deploy',
      region: 'us-east-1',
      errorCode: 'DEPLOY_STACK_FAILED',
      failureClass: 'stack',
      retryable: true,
      requestedAt: '2026-12-03T00:00:00.000Z',
      acceptedAt: '2026-12-03T00:00:01.000Z',
      finishedAt: '2026-12-03T00:05:00.000Z',
      connector: expect.stringContaining('prod-connector'),
      link: '/dashboard/deployments',
    });
    expect(out.connector).toEqual({
      status: 'linked',
      checkedAt: '2026-12-03T00:00:00.000Z',
      deliveriesPaused: false,
      link: '/dashboard/runners',
      runner: { label: 'prod-connector', health: 'healthy', lastDeliveryAt: '2026-12-03T00:00:00.000Z', isOwn: false },
    });
    const s = text(out);
    expect(s).not.toContain(SECRET);
    expect(s).not.toContain('runner-1');
    expect(s).not.toContain('req-1');
    expect(s).not.toContain('Parent Co');
  });

  it('a 404 on the deploy is "not deployed yet", on the link "not registered" — answers, not failures', async () => {
    route(pipeline, {
      [`/pipelines/${PIPELINE}/deploys/latest`]: new DownstreamError('GET -> 404', 404, 'NOT_FOUND'),
      [`/pipelines/${PIPELINE}/runner-link`]: new DownstreamError('GET -> 404', 404, 'NOT_FOUND'),
      [`/pipelines/${PIPELINE}`]: pipelineBody,
    });
    const out = await run('inspect_pipeline_deploy', { pipelineId: PIPELINE });
    expect(out.latestDeploy).toEqual({ notDeployed: true });
    expect(out.connector).toEqual({ notRegistered: true });
  });

  it('a pipeline of another org (a shared one, a sample) is said to be not the org\'s, its record not shown', async () => {
    route(pipeline, {
      [`/pipelines/${PIPELINE}/deploys/latest`]: deployBody,
      [`/pipelines/${PIPELINE}/runner-link`]: linkBody,
      [`/pipelines/${PIPELINE}`]: { data: { pipeline: { id: PIPELINE, pipelineName: 'their-pipeline', orgId: OTHER } } },
    });
    const out = await run('inspect_pipeline_deploy', { pipelineId: PIPELINE });
    expect(out).toMatchObject({ pipelineId: PIPELINE, ownPipeline: false });
    expect(text(out)).not.toContain('their-pipeline');
    expect(out).not.toHaveProperty('latestDeploy');
  });

  it('a pipeline it cannot read is unavailable as a whole', async () => {
    route(pipeline, {});
    const out = await run('inspect_pipeline_deploy', { pipelineId: PIPELINE });
    expect(out).toEqual({ pipelineId: PIPELINE, unavailable: expect.objectContaining({ kind: 'not_found' }) });
  });

  it('another failure of a leg is a structured unavailable', async () => {
    route(pipeline, {
      [`/pipelines/${PIPELINE}/deploys/latest`]: new PeerTransportError('GET -> unreachable', 'unreachable'),
      [`/pipelines/${PIPELINE}/runner-link`]: new DownstreamError('GET -> 403', 403, 'INSUFFICIENT_PERMISSIONS', { permission: 'pipelines:read' }),
      [`/pipelines/${PIPELINE}`]: pipelineBody,
    });
    const out = await run('inspect_pipeline_deploy', { pipelineId: PIPELINE });
    expect(out.latestDeploy).toEqual({ unavailable: expect.objectContaining({ kind: 'unreachable' }) });
    expect(out.connector).toEqual({ unavailable: expect.objectContaining({ kind: 'forbidden', permission: 'pipelines:read' }) });
  });

  it('without a pipeline: the org\'s deployed pipelines, never asking for another org, foreign rows dropped', async () => {
    const row = (i: number, orgId = ORG) => ({ id: `reg-${i}`, pipelineId: `p-${i}`, orgId, pipelineName: `web-${i}`, region: 'us-east-1', project: 'x', organization: 'y', lastDeployed: '2026-12-03T00:00:00.000Z', stackName: `stack-${i}`, identityMismatch: null, runner: { id: 'runner-1', label: 'prod' }, createdAt: 'c', updatedAt: 'u' });
    route(pipeline, { '/pipelines/registry': { data: { registry: [row(0), row(1, OTHER), row(2)], pagination: { hasMore: true } } } });
    const out = await run('inspect_pipeline_deploy', {});
    expect(paths(pipeline)).toEqual([`/pipelines/registry?limit=${MAX_ROWS}`]);
    expect(paths(pipeline)[0]).not.toContain('orgId');
    const rows = out.deployed as Array<Record<string, unknown>>;
    expect(rows.map((r) => r.pipelineId)).toEqual(['p-0', 'p-2']);
    expect(rows[0]).toEqual({ pipelineId: 'p-0', pipelineName: 'web-0', region: 'us-east-1', lastDeployed: '2026-12-03T00:00:00.000Z', identityMismatch: false, connector: 'prod', link: '/dashboard/pipelines/p-0' });
    expect(out.hasMore).toBe(true);
    expect(out.link).toBe('/dashboard/deployments');
    expect(text(out)).not.toContain('runner-1');
  });

  it('without a pipeline: a refused list is unavailable', async () => {
    route(pipeline, { '/pipelines/registry': new DownstreamError('GET -> 500', 500) });
    const out = await run('inspect_pipeline_deploy', {});
    expect(out).toEqual({ unavailable: expect.objectContaining({ kind: 'error' }) });
  });
});

// ---------------------------------------------------------------------------
// list_org_alerts
// ---------------------------------------------------------------------------

const alert = (labels: Record<string, string>, over: Record<string, unknown> = {}) => ({
  fingerprint: 'f',
  status: { state: 'active', silencedBy: [], inhibitedBy: [] },
  labels: { alertname: 'PipelineFailing', severity: 'warning', ...labels },
  annotations: { summary: withSecret('Pipeline web failing'), description: withSecret('3 failures in 10m') },
  startsAt: '2026-12-04T00:00:00.000Z',
  endsAt: '2026-12-04T01:00:00.000Z',
  updatedAt: '2026-12-04T00:10:00.000Z',
  generatorURL: 'http://prometheus.internal:9090/graph',
  ...over,
});

describe('list_org_alerts', () => {
  it('keeps only the caller\'s org alerts, even when the read is unfiltered (a sysadmin\'s)', async () => {
    route(opsCenter, {
      '/observability/alerts': {
        data: {
          alerts: [
            alert({ org_id: ORG, tenancy: 'org' }),
            alert({ org_id: ORG, tenancy: 'platform', alertname: 'OpsOnly' }),
            alert({ org_id: OTHER, tenancy: 'org', alertname: 'TheirAlert' }),
            alert({ tenancy: 'org', alertname: 'NoOrg' }),
            alert({ org_id: ORG, tenancy: 'org', alertname: 'Muted' }, { status: { state: 'suppressed', silencedBy: ['s1'] } }),
          ],
        },
      },
    });
    profile.isSuperAdmin = true;
    const out = await run('list_org_alerts');
    expect(paths(opsCenter)).toEqual(['/observability/alerts']);
    noWrites();
    const rows = out.alerts as Array<Record<string, unknown>>;
    expect(rows.map((r) => r.alertname)).toEqual(['PipelineFailing', 'Muted']);
    expect(rows[0]).toEqual({ alertname: 'PipelineFailing', severity: 'warning', state: 'active', silenced: false, startsAt: '2026-12-04T00:00:00.000Z', summary: expect.any(String), description: expect.any(String) });
    expect(rows[1]).toMatchObject({ state: 'suppressed', silenced: true });
    expect(out.firing).toBe(1);
    expect(out.link).toBe('/dashboard/observability/alerts');
    const s = text(out);
    expect(s).not.toContain(SECRET);
    expect(s).not.toContain('prometheus.internal');
    expect(s).not.toContain('OpsOnly');
    expect(s).not.toContain('TheirAlert');
  });

  it('caps the rows and says there are more', async () => {
    route(opsCenter, { '/observability/alerts': { data: { alerts: Array.from({ length: MAX_ROWS + 4 }, () => alert({ org_id: ORG, tenancy: 'org' })) } } });
    const out = await run('list_org_alerts');
    expect((out.alerts as unknown[]).length).toBe(MAX_ROWS);
    expect(out.hasMore).toBe(true);
    expect(out.firing).toBe(MAX_ROWS + 4);
  });

  it('an Alertmanager the route could not reach (its degraded empty list) is unreachable, not "nothing alerting"', async () => {
    route(opsCenter, { '/observability/alerts': { data: { alerts: [], degraded: true } } });
    const out = await run('list_org_alerts');
    expect(out).toEqual({ unavailable: expect.objectContaining({ kind: 'unreachable' }) });
  });

  it('lists firing alerts before muted ones, newest first, so the cap never hides a firing one', async () => {
    const muted = Array.from({ length: MAX_ROWS }, (_, i) => alert({ org_id: ORG, tenancy: 'org', alertname: `Muted${i}` }, { status: { state: 'suppressed', silencedBy: ['s'] } }));
    route(opsCenter, {
      '/observability/alerts': {
        data: {
          alerts: [
            ...muted,
            alert({ org_id: ORG, tenancy: 'org', alertname: 'Older' }, { startsAt: '2026-12-01T00:00:00.000Z' }),
            alert({ org_id: ORG, tenancy: 'org', alertname: 'Newer' }, { startsAt: '2026-12-05T00:00:00.000Z' }),
          ],
        },
      },
    });
    const out = await run('list_org_alerts');
    const names = (out.alerts as Array<Record<string, unknown>>).map((r) => r.alertname);
    expect(names.slice(0, 2)).toEqual(['Newer', 'Older']);
    expect(out.firing).toBe(2);
  });

  it('a refused read is unavailable', async () => {
    route(opsCenter, { '/observability/alerts': new DownstreamError('GET -> 403', 403, 'INSUFFICIENT_PERMISSIONS', { permission: 'observability:read' }) });
    const out = await run('list_org_alerts');
    expect(out).toEqual({ unavailable: expect.objectContaining({ kind: 'forbidden', permission: 'observability:read' }) });
  });
});

// ---------------------------------------------------------------------------
// roles_with_permission
// ---------------------------------------------------------------------------

const roles = (n = 0) => ({
  data: {
    roles: [
      { id: 'r-admin', name: 'Admin', grantsRole: 'admin', permissions: ['pipelines:read', 'pipelines:write'], system: true, members: [{ id: 'u1', username: 'ann', email: 'ann@example.com' }] },
      { id: 'r-member', name: 'Member', grantsRole: 'member', permissions: ['pipelines:read'], system: true, members: [] },
      { id: 'r-rel', name: withSecret('Release manager'), description: withSecret('ships'), grantsRole: 'member', permissions: ['pipelines:write'], system: false, members: [{ id: 'u2', username: 'bob', email: 'bob@example.com' }, { id: 'u3', username: 'cy', email: 'cy@example.com' }] },
      ...Array.from({ length: n }, (_, i) => ({ id: `r-x${i}`, name: `Extra ${i}`, grantsRole: 'member', permissions: ['pipelines:write'], system: false, members: [] })),
    ],
    pagination: { total: 3 + n },
  },
});

describe('roles_with_permission', () => {
  it('names the org\'s roles that hold the permission, built-in and custom, with member COUNTS only', async () => {
    route(platform, { [`/organization/${ORG}/roles`]: roles() });
    const out = await run('roles_with_permission', { permission: 'pipelines:write' });
    expect(paths(platform)).toEqual([`/organization/${ORG}/roles`]);
    noWrites();
    expect(out.permission).toBe('pipelines:write');
    expect(out.youHoldIt).toBe(false);
    const held = out.roles as Array<Record<string, unknown>>;
    expect(held.map((r) => r.builtIn)).toEqual([true, false]);
    expect(held[0]).toEqual({ name: 'Admin', builtIn: true, grantsRole: 'admin', memberCount: 1 });
    expect(held[1]).toMatchObject({ builtIn: false, grantsRole: 'member', memberCount: 2 });
    expect(out.totalRoles).toBe(3);
    expect(out.link).toBe('/dashboard/members?tab=roles');
    const s = text(out);
    expect(s).not.toContain(SECRET);
    for (const personal of ['ann', 'bob', 'example.com', 'u1', 'u2', 'r-admin']) expect([personal, s.includes(personal)]).toEqual([personal, false]);
  });

  it('caps the roles listed', async () => {
    route(platform, { [`/organization/${ORG}/roles`]: roles(MAX_ROWS + 2) });
    const out = await run('roles_with_permission', { permission: 'pipelines:write' });
    expect((out.roles as unknown[]).length).toBe(MAX_ROWS);
    expect(out.hasMore).toBe(true);
  });

  it('says whether the caller holds it', async () => {
    route(platform, { [`/organization/${ORG}/roles`]: roles() });
    expect((await run('roles_with_permission', { permission: 'pipelines:read' })).youHoldIt).toBe(true);
  });

  it('a refused read is unavailable', async () => {
    route(platform, {});
    const out = await run('roles_with_permission', { permission: 'pipelines:write' });
    expect(out).toEqual({ permission: 'pipelines:write', unavailable: expect.objectContaining({ kind: 'not_found' }) });
  });

  it('takes only a permission the platform has', () => {
    const schema = all().roles_with_permission!.inputSchema;
    expect(schema.safeParse({ permission: 'pipelines:write' }).success).toBe(true);
    expect(schema.safeParse({ permission: 'pipelines:everything' }).success).toBe(false);
  });
});
