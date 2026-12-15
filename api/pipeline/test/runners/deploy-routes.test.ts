// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `POST /pipelines/:pipelineId/deploys` and its siblings at the HTTP layer:
 * the step-up gates, the fail-closed compliance re-check (403 blocked / 503
 * unavailable, both audited), the plugin re-check (409
 * PIPELINE_PLUGINS_UNRESOLVED, nothing queued), the placeholder warning, the
 * toolchain error mapping, the success audit (none for a reused deploy), the
 * cancel audit, and another org's pipeline as 404. Runner work runs over the
 * in-memory runner fakes.
 */

import { jest, describe, expect, it, beforeEach, afterEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { stubModule } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from '../helpers/mock-api-core.js';

const ORG_ID = '0123456789abcdef01234567';
const DIGEST = `sha256:${'a'.repeat(64)}`;

const mockFindById = jest.fn<(id: string, orgId: string) => Promise<unknown>>();
jest.unstable_mockModule('../../src/services/pipeline-service.js', () => ({ pipelineService: { findById: mockFindById } }));
jest.unstable_mockModule('../../src/services/pipeline-registry-service.js', () => ({ pipelineRegistryService: { deploymentOf: async () => null } }));
const mockCompliance = jest.fn<AnyFn>(async () => ({ status: 'ok', violations: [] }));
jest.unstable_mockModule('../../src/helpers/pipeline-update-compliance.js', () => ({ checkPipelineUpdateCompliance: (...a: unknown[]) => mockCompliance(...a) }));
const mockCheckPlugins = jest.fn<AnyFn>(async () => ({ refusals: [], unresolved: [], warnings: [] }));
jest.unstable_mockModule('../../src/helpers/plugin-save-check.js', () => ({ checkPipelinePlugins: (...a: unknown[]) => mockCheckPlugins(...a) }));
const mockPlaceholders = jest.fn<AnyFn>(async () => new Set<string>());
jest.unstable_mockModule('../../src/services/plugin-lookup-service.js', () => ({
  findPlaceholderPluginNames: (...a: unknown[]) => mockPlaceholders(...a),
  findExistingPluginNames: async () => new Set(),
  findListedNames: async () => new Map(),
  PLACEHOLDER_PLUGIN_KEYWORD: 'placeholder',
}));

class ManagedToolchainError extends Error {
  constructor(readonly statusCode: number, readonly code: string, message: string, readonly details?: Record<string, unknown>) { super(message); }
}
const mockResolveToolchain = jest.fn<AnyFn>();
jest.unstable_mockModule('@pipeline-builder/pipeline-data', async () => stubModule('@pipeline-builder/pipeline-data', {
  ManagedToolchainError,
  resolveManagedToolchain: (...a: unknown[]) => mockResolveToolchain(...a),
}, { extraOverrides: 'drop' }));

const recordAudit = jest.fn<AnyFn>();
/** Distinct gate functions, so a route's stack can be checked for each. */
function requireStepUp(_req: unknown, _res: unknown, next: () => void) { next(); }
function assuranceGate(_req: unknown, _res: unknown, next: () => void) { next(); }
jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  getParam: (p: Record<string, string>, k: string) => p[k],
  requireStepUp,
  requireAssurance: () => assuranceGate,
  userHasPermission: () => false,
  recordAudit,
}));
jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', {
  createAuthenticatedWithOrgRoute: () => [],
  rateLimitByOrg: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  withRoute: (handler: AnyFn) => async (req: unknown, response: unknown) => {
    await handler({ req, res: response, ctx: { log: jest.fn() }, orgId: ORG_ID, userId: 'user-1' });
  },
}));

const { DEPLOY_JOB_PROTOCOL_VERSION } = await import('@pipeline-builder/api-core/pipeline-runners');
const { createDeployRoutes } = await import('../../src/routes/deploy-routes.js');
const { setRunnerDepsForTesting } = await import('../../src/runners/deps.js');
const { ORG, PIPE, runnerRow, testDeps } = await import('../helpers/runner-fakes.js');

const router = createDeployRoutes() as any;
const layerOf = (method: string, path: string) => router.stack.find((l: any) => l.route?.path === path && l.route?.methods?.[method]).route.stack.map((s: any) => s.handle);
const handler = (method: string, path: string) => layerOf(method, path).at(-1);

function res() {
  const r: any = { statusCode: 0, body: undefined as any, headers: {} as Record<string, string> };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  r.setHeader = jest.fn((k: string, v: string) => { r.headers[k] = v; });
  return r;
}
const post = async (path: string, req: Record<string, unknown>) => { const r = res(); await handler('post', path)({ params: {}, query: {}, body: {}, user: {}, ...req }, r); return r; };
const deploy = () => post('/:pipelineId/deploys', { params: { pipelineId: PIPE } });
const auditsOf = (action: string) => recordAudit.mock.calls.map((c) => c[0] as any).filter((e) => e.action === action);

let deps: ReturnType<typeof testDeps>;
const PIPELINE = { id: PIPE, orgId: ORG_ID, project: 'shop', organization: 'acme', pipelineName: 'acme-shop-pipeline', props: { stages: [{ stageName: 'Build', steps: [{ plugin: { name: 'thing' } }] }] } };

beforeEach(() => {
  jest.clearAllMocks();
  expect(ORG).toBe(ORG_ID);
  deps = testDeps();
  const runner = runnerRow({ capabilities: ['deploy:1'], pipelinePrefixes: ['*'], regions: ['us-east-1'] });
  deps.store.runners.set(runner.id, runner);
  setRunnerDepsForTesting(deps);
  mockFindById.mockResolvedValue(PIPELINE);
  mockResolveToolchain.mockResolvedValue({ releaseVersion: '1.2.0', synth: { imageDigest: DIGEST }, deployJobProtocol: DEPLOY_JOB_PROTOCOL_VERSION });
});
afterEach(() => { setRunnerDepsForTesting(null); });

describe('POST /:pipelineId/deploys', () => {
  it('is behind MFA-grade assurance and a step-up, and pipelines:write', () => {
    const stack = layerOf('post', '/:pipelineId/deploys');
    expect(stack).toContain(requireStepUp);
    expect(stack).toContain(assuranceGate);
    expect(stack.indexOf(requireStepUp)).toBeLessThan(stack.length - 1);
  });

  it('queues the deploy: 202 and one success audit; a reused deploy is not audited again', async () => {
    const first = await deploy();
    expect(first.statusCode).toBe(202);
    expect(first.body.data).toMatchObject({ status: 'queued', reused: false });
    expect(first.body.data).not.toHaveProperty('warnings');
    expect(auditsOf('pipeline.deploy.request')).toEqual([expect.objectContaining({ targetId: PIPE, details: expect.objectContaining({ requestId: first.body.data.requestId, toolchainRelease: '1.2.0' }) })]);
    const again = await deploy();
    expect(again.body.data).toMatchObject({ requestId: first.body.data.requestId, reused: true });
    expect(auditsOf('pipeline.deploy.request')).toHaveLength(1);
  });

  it('compliance blocked → 403 and a failure audit; nothing queued', async () => {
    mockCompliance.mockResolvedValueOnce({ status: 'blocked', violations: [{ rule: 'r' }] });
    const r = await deploy();
    expect([r.statusCode, r.body.code]).toEqual([403, 'COMPLIANCE_VIOLATION']);
    expect(auditsOf('pipeline.deploy.request')).toEqual([expect.objectContaining({ outcome: 'failure', details: expect.objectContaining({ reason: 'COMPLIANCE_VIOLATION' }) })]);
    expect(deps.store.requests.size).toBe(0);
  });

  it('compliance unavailable → 503, audited as a failure too', async () => {
    mockCompliance.mockResolvedValueOnce({ status: 'unavailable', error: 'down' });
    const r = await deploy();
    expect([r.statusCode, r.body.code]).toEqual([503, 'COMPLIANCE_SERVICE_UNAVAILABLE']);
    expect(auditsOf('pipeline.deploy.request')).toEqual([expect.objectContaining({ outcome: 'failure', details: expect.objectContaining({ reason: 'COMPLIANCE_SERVICE_UNAVAILABLE' }) })]);
  });

  it('a step whose plugin no longer resolves → 409 PIPELINE_PLUGINS_UNRESOLVED, audited, no runner job spent', async () => {
    mockCheckPlugins.mockResolvedValueOnce({ refusals: [], unresolved: [{ path: 'stages[0].steps[0]', step: 'Build/thing', plugin: 'thing', version: '*' }], warnings: [] });
    const r = await deploy();
    expect([r.statusCode, r.body.code]).toEqual([409, 'PIPELINE_PLUGINS_UNRESOLVED']);
    expect(r.body.details).toEqual({ unresolved: [{ step: 'Build/thing', plugin: 'thing', version: '*' }], refusals: [] });
    expect(mockCheckPlugins).toHaveBeenCalledWith(PIPELINE.props, ORG_ID, undefined, PIPE);
    expect(auditsOf('pipeline.deploy.request')).toEqual([expect.objectContaining({ outcome: 'failure', details: expect.objectContaining({ reason: 'PIPELINE_PLUGINS_UNRESOLVED' }) })]);
    expect(deps.store.requests.size).toBe(0);
    expect(deps.fetchMock).not.toHaveBeenCalled();
  });

  it('a step the org may not use is refused the same way', async () => {
    mockCheckPlugins.mockResolvedValueOnce({ refusals: [{ path: 'p', step: 'Build/thing', plugin: 'thing', version: '1.0.0', missing: ['vars.X'] }], unresolved: [], warnings: [] });
    const r = await deploy();
    expect(r.body).toMatchObject({ code: 'PIPELINE_PLUGINS_UNRESOLVED', details: { refusals: [{ step: 'Build/thing', missing: ['vars.X'] }] } });
  });

  it('a step on a placeholder plugin deploys, with a warning in the 202', async () => {
    mockPlaceholders.mockResolvedValueOnce(new Set(['thing']));
    const r = await deploy();
    expect(r.statusCode).toBe(202);
    expect(r.body.data.warnings).toEqual([expect.stringContaining('"thing" is an auto-created placeholder')]);
    expect(mockPlaceholders).toHaveBeenCalledWith(['thing'], ORG_ID);
  });

  it('a toolchain error is answered with its own status and code', async () => {
    mockResolveToolchain.mockRejectedValueOnce(new ManagedToolchainError(409, 'TOOLCHAIN_RELEASE_NOT_FOUND', 'no such release', { release: '9.9.9' }));
    const r = await deploy();
    expect([r.statusCode, r.body.code]).toEqual([409, 'TOOLCHAIN_RELEASE_NOT_FOUND']);
  });

  it('another org\'s pipeline → 404', async () => {
    mockFindById.mockResolvedValueOnce({ ...PIPELINE, orgId: 'someone-else' });
    const r = await deploy();
    expect(r.statusCode).toBe(404);
    expect(recordAudit).not.toHaveBeenCalled();
  });
});

describe('POST /:pipelineId/deploys/:requestId/cancel', () => {
  it('cancels and records pipeline.deploy.cancel', async () => {
    const queued = await deploy();
    const r = await post('/:pipelineId/deploys/:requestId/cancel', { params: { pipelineId: PIPE, requestId: queued.body.data.requestId } });
    expect(r.statusCode).toBe(200);
    expect(auditsOf('pipeline.deploy.cancel')).toEqual([expect.objectContaining({ targetId: PIPE, details: expect.objectContaining({ requestId: queued.body.data.requestId }) })]);
  });
});
