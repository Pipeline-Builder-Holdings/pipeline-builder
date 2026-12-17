// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `POST /pipelines/validate` — what the console's automatic Check and the CLI's
 * `--dry-run` read: the source reported next to the other problems, the taken
 * slot said in words a person can act on, and the hidden `github-token` secret
 * a token-less GitHub source relies on.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { stubModule } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

const ARN = 'arn:aws:codeconnections:us-east-1:123456789012:connection/0a1b2c3d-aaaa-bbbb-cccc-111122223333';

jest.unstable_mockModule('../src/helpers/pipeline-organization.js', () => ({
  pipelineOrganizationOf: async () => 'acme',
  organizationMismatch: () => null,
}));
const mockFindRegistered = jest.fn<AnyFn>().mockResolvedValue(null);
jest.unstable_mockModule('../src/services/pipeline-registry-service.js', () => ({
  pipelineRegistryService: { findByPipelineId: (...a: unknown[]) => mockFindRegistered(...a), deployInFlight: async () => false },
}));
const mockCheckPlugins = jest.fn<AnyFn>().mockResolvedValue({ refusals: [], warnings: [], unresolved: [] });
jest.unstable_mockModule('../src/helpers/plugin-save-check.js', () => ({
  checkPipelinePlugins: (...a: unknown[]) => mockCheckPlugins(...a),
}));
jest.unstable_mockModule('../src/helpers/plugin-contract-check.js', () => ({
  formatContractViolations: (v: unknown[]) => `Pipeline does not meet the contract of ${v.length} plugin step(s)`,
  recordPipelineResolution: async () => undefined,
}));
jest.unstable_mockModule('../src/helpers/toolchain-pin-check.js', () => ({ checkToolchainPin: async () => null }));
const mockElectionRefusal = jest.fn<AnyFn>().mockResolvedValue(null);
jest.unstable_mockModule('../src/helpers/remediation-settings.js', () => ({ electionRefusal: (...a: unknown[]) => mockElectionRefusal(...a) }));
const mockFindOneBySlot = jest.fn<AnyFn>().mockResolvedValue(null);
const mockFindById = jest.fn<AnyFn>().mockResolvedValue(null);
jest.unstable_mockModule('../src/services/pipeline-service.js', () => ({
  pipelineService: { findOneBySlot: (...a: unknown[]) => mockFindOneBySlot(...a), findById: (...a: unknown[]) => mockFindById(...a) },
}));

const mockDryRun = jest.fn<AnyFn>().mockResolvedValue({ violations: [] });
jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  createComplianceClient: () => ({ dryRunPipeline: mockDryRun, validatePipeline: jest.fn() }),
  getQuotaServiceAuthHeader: () => 'Bearer svc',
  resolveVisibility: () => 'org',
  sendSuccess: (res: any, statusCode: number, data?: unknown) => res.status(statusCode).json({ success: true, data }),
  sendBadRequest: (res: any, message: string, code?: string) => res.status(400).json({ success: false, message, code }),
  validateBody: (req: any) => ({ ok: true, value: req.body }),
  sendEntityNotFound: (res: any, entity: string) => res.status(404).json({ success: false, message: `${entity} not found` }),
  PipelineCreateSchema: {},
  PipelineUpdateSchema: {},
}));
jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', {
  createAuthenticatedWithOrgRoute: () => [],
  withRoute: (handler: Function) => async (req: any, res: any) => handler({ req, res, ctx: { log: () => undefined, requestId: 'r' }, orgId: 'org-1', userId: 'u-1' }),
}));
const mockDescribeOperations = jest.fn<AnyFn>(() => ({ errors: [], warnings: [] }));
jest.unstable_mockModule('@pipeline-builder/pipeline-core', () => stubModule('@pipeline-builder/pipeline-core', {
  describeOperationsMetadata: (...a: unknown[]) => mockDescribeOperations(...a),
  CoreConstants: { SECRETS_PATH_PREFIX: 'pipeline-builder', secretPath: (orgId: string, name: string) => `pipeline-builder/${orgId}/${name}` },
  replaceNonAlphanumeric: (s: string, r: string) => s.replace(/[^a-zA-Z0-9]/g, r),
  validatePipelineProps: () => [],
  tokenize: () => [],
  describeDeployAttribution: () => ({ deploys: [], warnings: [] }),
  previewStructure: () => ({ stages: [], deploys: [], iam: { roleType: 'default', callerSupplied: false }, plugins: [] }),
  diffStructure: () => ({ unchanged: true }),
  resolvePipelineProps: (p: unknown) => p,
  // A named pipeline deploys under its name (enough for the identity freeze).
  deployedPipelineNames: (p: { project: string; organization: string; pipelineName?: string | null }) => ({ pipelineName: p.pipelineName ?? `${p.organization}-${p.project}-pipeline`, stackName: `${p.project}-${p.organization}` }),
}));

const { createValidatePipelineRoutes } = await import('../src/routes/validate-pipeline.js');

const quotaService = { check: jest.fn<AnyFn>().mockResolvedValue({ allowed: true, used: 1, limit: 10, remaining: 9, unlimited: false, resetAt: 'x' }) } as any;
const router = createValidatePipelineRoutes(quotaService);
const handler = (router as any).stack.find((l: any) => l.route?.path === '/validate').route.stack.at(-1).handle;

async function validate(props: Record<string, unknown>, query: Record<string, string> = {}) {
  const res: any = { status: jest.fn(() => res), json: jest.fn() };
  await handler({ body: { project: 'app', props }, query, headers: {}, user: {} }, res);
  return (res.json.mock.calls[0][0] as { data: any }).data;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockFindRegistered.mockResolvedValue(null);
  mockFindById.mockResolvedValue(null);
  mockFindOneBySlot.mockResolvedValue(null);
  mockCheckPlugins.mockResolvedValue({ refusals: [], warnings: [], unresolved: [] });
  mockElectionRefusal.mockResolvedValue(null);
});

describe('POST /pipelines/validate', () => {
  it('reports operations errors as `operations` problems and its warnings as `operations` warnings', async () => {
    mockDescribeOperations.mockImplementationOnce(() => ({
      errors: [{ key: 'schedule', message: 'Invalid schedule: "cron(0 12 * * *)" has 5 fields' }],
      warnings: [{ key: 'aws:cdk:notifications:events', message: '"FAILURE" is not an event name' }],
    }));
    const data = await validate({ synth: { source: { type: 'codestar', options: { repo: 'acme/app', connectionArn: ARN } }, plugin: { name: 'cdk-synth' } } });
    expect(data.valid).toBe(false);
    expect(data.problems).toEqual([expect.objectContaining({ stage: 'operations', details: { code: 'PIPELINE_OPERATIONS_INVALID', key: 'schedule' } })]);
    expect(data.warnings).toEqual(expect.arrayContaining([expect.objectContaining({ stage: 'operations', message: expect.stringContaining('FAILURE') })]));
  });

  it('reports a codestar source without a connection as a `source` problem, NEXT to the contract problems', async () => {
    mockCheckPlugins.mockResolvedValue({ refusals: [{ path: 'stages[0].steps[0]', step: 's', plugin: 'p', version: '1', missing: ['x'], invalid: [] }], warnings: [] });
    const data = await validate({ synth: { source: { type: 'codestar', options: { repo: 'acme/app' } }, plugin: { name: 'cdk-synth' } } });
    expect(data.valid).toBe(false);
    expect(data.problems).toEqual(expect.arrayContaining([
      expect.objectContaining({ stage: 'source', details: expect.objectContaining({ code: 'PIPELINE_SOURCE_INVALID', field: 'synth.source.options.connectionArn' }) }),
      expect.objectContaining({ stage: 'contract' }),
    ]));
  });

  it.each(['FAILURE_BEHAVIOR_NOT_ALLOWED', 'SCAN_THRESHOLD_BELOW_FLOOR'])('reports a run-policy refusal (%s) as a `contract` problem with its steps', async (code) => {
    const refusal = { path: 'stages[0].steps[0]', step: 'Security/npm-audit', plugin: 'npm-audit', version: '1.0.6', missing: [], invalid: [], refusal: { code, reason: 'r', message: 'no' } };
    mockCheckPlugins.mockResolvedValue({ refusals: [refusal], warnings: [], unresolved: [] });
    const data = await validate({ synth: { source: { type: 'codestar', options: { repo: 'acme/app', connectionArn: ARN } }, plugin: { name: 'cdk-synth' } } });
    expect(data.valid).toBe(false);
    expect(data.problems).toEqual([expect.objectContaining({ stage: 'contract', details: { steps: [refusal] } })]);
  });

  it('reports a plugin reference that resolves to nothing as a `plugin` problem (the deploy would fail on it)', async () => {
    mockCheckPlugins.mockResolvedValue({ refusals: [], warnings: [], unresolved: [{ path: 'stages[0].steps[0]', step: 'build/ghost', plugin: 'ghost', version: '' }] });
    const data = await validate({ synth: { source: { type: 'codestar', options: { repo: 'acme/app', connectionArn: ARN } }, plugin: { name: 'cdk-synth' } } });
    expect(data.valid).toBe(false);
    expect(data.problems).toEqual([expect.objectContaining({
      stage: 'plugin',
      message: expect.stringContaining('build/ghost'),
      details: expect.objectContaining({ code: 'PLUGIN_RESOLUTION_FAILED', step: 'build/ghost', plugin: 'ghost' }),
    })]);
  });

  it('a complete codestar source passes', async () => {
    const data = await validate({ synth: { source: { type: 'codestar', options: { repo: 'acme/app', connectionArn: ARN } }, plugin: { name: 'cdk-synth' } } });
    expect(data.valid).toBe(true);
    expect(data.problems).toEqual([]);
  });

  it('warns that a token-less GitHub source reads the org\'s pipeline-builder/<orgId>/github-token, which the deploy checks, and how to store it', async () => {
    const data = await validate({ synth: { source: { type: 'github', options: { repo: 'acme/app' } }, plugin: { name: 'cdk-synth' } } });
    const warning = data.warnings.find((w: any) => w.stage === 'source');
    expect(warning.message).toContain('pipeline-builder/org-1/github-token');
    expect(warning.message).toContain('pipeline-manager infra store-github-token --region <region>');
    expect(warning.message).toMatch(/deploy checks/);
    // The per-owner option, for the source's owner (lowercased).
    const owned = await validate({ synth: { source: { type: 'github', options: { repo: 'AcmeCorp/app' } }, plugin: { name: 'cdk-synth' } } });
    const ownerWarning = owned.warnings.find((w: any) => w.stage === 'source');
    expect(ownerWarning.message).toContain('pipeline-builder/org-1/github-token/acmecorp');
    expect(ownerWarning.message).toContain('pipeline-manager infra store-github-token --region <region> --owner acmecorp');
  });

  it('a compliance outage is a warning that never echoes the client error (the service\'s internal address)', async () => {
    mockDryRun.mockRejectedValueOnce(new Error('connect ECONNREFUSED http://compliance.internal:3000/compliance/internal/dry-run'));
    const data = await validate({ synth: { source: { type: 'codestar', options: { repo: 'acme/app', connectionArn: ARN } }, plugin: { name: 'cdk-synth' } } });
    const warning = data.warnings.find((w: any) => w.stage === 'compliance');
    expect(warning.message).toMatch(/could not be evaluated/);
    expect(JSON.stringify(data)).not.toMatch(/compliance\.internal|ECONNREFUSED|http/);
  });

  it('says a taken slot in words a person can act on — no ?upsert / CLI flags — with the pipeline to open', async () => {
    mockFindOneBySlot.mockResolvedValue({ id: 'p-9', pipelineName: 'acme-app-pipeline', deletedAt: null, props: { project: 'app' }, project: 'app' });
    const data = await validate({ synth: { source: { type: 'codestar', options: { repo: 'acme/app', connectionArn: ARN } }, plugin: { name: 'cdk-synth' } } });
    expect(data.slot).toEqual(expect.objectContaining({ taken: true, pipelineId: 'p-9' }));
    const slotWarning = data.warnings.find((w: any) => w.stage === 'name');
    expect(slotWarning).toEqual(expect.objectContaining({ details: expect.objectContaining({ code: 'PIPELINE_ALREADY_EXISTS', pipelineId: 'p-9' }) }));
    expect(slotWarning.message).toContain('already exists');
    expect(slotWarning.message).not.toMatch(/upsert|--/);
  });
});

/**
 * `POST /pipelines/validate?id=<pipelineId>` — the UPDATE checks of `PUT
 * /pipelines/:id` for an update body, writing nothing: the plugin references
 * and template checks with the pipeline's own id, and its identity (a project
 * change, a frozen CodePipeline / stack name once registered). The Ask
 * assistant attaches the verdict to a pipeline edit draft.
 */
describe('POST /pipelines/validate?id= (update mode)', () => {
  const SOURCE = { type: 'codestar', options: { repo: 'acme/app', connectionArn: ARN } };
  const EXISTING = {
    id: 'p-1',
    project: 'app',
    organization: 'acme',
    pipelineName: 'app-main',
    props: { project: 'app', organization: 'acme', pipelineName: 'app-main', synth: { source: SOURCE, plugin: { name: 'cdk-synth' } } },
  };

  async function validateUpdate(body: Record<string, unknown>, user: Record<string, unknown> = {}) {
    const res: any = { status: jest.fn(() => res), json: jest.fn() };
    await handler({ body, query: { id: 'p-1' }, headers: {}, user }, res);
    return { status: res.status.mock.calls[0]?.[0], data: (res.json.mock.calls[0]?.[0] as { data?: any }).data };
  }

  beforeEach(() => { mockFindById.mockResolvedValue(EXISTING); });

  it('a clean update is valid, checked with the pipeline\'s own id, and reads no slot or quota', async () => {
    const { status, data } = await validateUpdate({ description: 'new words' });
    expect(status).toBe(200);
    expect(data).toEqual({ valid: true, problems: [], warnings: [] });
    expect(mockFindOneBySlot).not.toHaveBeenCalled();
    expect(quotaService.check).not.toHaveBeenCalled();
  });

  it('a rename of a REGISTERED pipeline is a `name` problem: PIPELINE_IDENTITY_FROZEN', async () => {
    mockFindRegistered.mockResolvedValue({ id: 'reg-1' });
    const { data } = await validateUpdate({ pipelineName: 'renamed' });
    expect(data.valid).toBe(false);
    expect(data.problems).toEqual([expect.objectContaining({ stage: 'name', details: expect.objectContaining({ code: 'PIPELINE_IDENTITY_FROZEN' }) })]);
  });

  it('props naming a plugin that resolves to nothing is a `plugin` problem, read with the pipeline\'s id', async () => {
    mockCheckPlugins.mockResolvedValue({ refusals: [], warnings: [], unresolved: [{ path: 'stages[0].steps[0]', step: 'build/ghost', plugin: 'ghost', version: '9' }] });
    const { data } = await validateUpdate({ props: EXISTING.props });
    expect(mockCheckPlugins).toHaveBeenCalledWith(EXISTING.props, 'org-1', undefined, 'p-1');
    expect(data.problems).toEqual([expect.objectContaining({ stage: 'plugin', details: expect.objectContaining({ code: 'PLUGIN_RESOLUTION_FAILED' }) })]);
  });

  it('an edit of a PUBLIC pipeline by a caller without pipelines:publish is an `access` problem, as PUT would 403', async () => {
    mockFindById.mockResolvedValue({ ...EXISTING, visibility: 'public', createdBy: 'u-1' });
    const { data } = await validateUpdate({ description: 'x' }, { permissions: ['pipelines:write'] });
    expect(data.valid).toBe(false);
    // Names the missing permission the DENIALS way, as PUT's 403 does, so Ask can say which one.
    expect(data.problems).toEqual([expect.objectContaining({
      stage: 'access',
      message: expect.stringContaining('Missing required permission: pipelines:publish'),
      details: { code: 'INSUFFICIENT_PERMISSIONS', permission: 'pipelines:publish', permissions: ['pipelines:publish'] },
    })]);
    const allowed = await validateUpdate({ description: 'x' }, { permissions: ['pipelines:write', 'pipelines:publish'] });
    expect(allowed.data.valid).toBe(true);
  });

  it('choosing Apply for security fixes where the org does not allow it is an `access` problem, as PUT would 403', async () => {
    mockElectionRefusal.mockResolvedValue('Your organization does not allow pipelines to choose Apply.');
    const { data } = await validateUpdate({ remediationUpgrades: 'apply' });
    expect(mockElectionRefusal).toHaveBeenCalledWith('apply', 'org-1', undefined);
    expect(data.problems).toEqual([expect.objectContaining({ stage: 'access', details: { code: 'PIPELINE_REMEDIATION_APPLY_NOT_ALLOWED' } })]);
    // The election it already holds is not re-checked (PUT checks only a change).
    mockElectionRefusal.mockClear();
    mockFindById.mockResolvedValue({ ...EXISTING, remediationUpgrades: 'apply' });
    expect((await validateUpdate({ remediationUpgrades: 'apply' })).data.valid).toBe(true);
    expect(mockElectionRefusal).not.toHaveBeenCalled();
  });

  it('a pipeline the caller\'s org does not hold is a 404', async () => {
    mockFindById.mockResolvedValue(null);
    expect((await validateUpdate({ description: 'x' })).status).toBe(404);
  });
});
