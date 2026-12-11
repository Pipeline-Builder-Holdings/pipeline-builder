// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Template create / update against the REAL run-policy check
 * (`checkStepFailureBehaviors` → `checkPluginContracts`): only the plugin row
 * read is faked. A template whose security step is `warn`, or sets a scan
 * threshold below its plugin's floor, is refused with the code and the steps;
 * a `{{ … }}` threshold is left to the pipeline the template makes.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { stubModule } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

/** The plugin rows the next resolutions return, in order. */
let rows: Array<Record<string, unknown>> = [];
const actualData = jest.requireActual('@pipeline-builder/pipeline-data') as Record<string, unknown>;
jest.unstable_mockModule('@pipeline-builder/pipeline-data', () => stubModule('@pipeline-builder/pipeline-data', {
  ...actualData,
  withTenantTx: async (fn: (tx: unknown) => Promise<unknown>) => {
    const chain = {
      from: () => chain,
      where: () => chain,
      orderBy: () => chain,
      limit: async () => (rows.length > 0 ? [rows.shift()] : []),
    };
    return fn({ select: () => chain });
  },
}));
jest.unstable_mockModule('../src/helpers/pipeline-organization.js', () => ({
  pipelineOrganizationOf: async () => 'o',
  organizationMismatch: () => null,
}));
jest.unstable_mockModule('../src/services/pipeline-registry-service.js', () => ({
  pipelineRegistryService: { findByPipelineId: async () => null, deployInFlight: async () => false },
}));
const svc = {
  findById: jest.fn<AnyFn>(),
  findByNameInOrg: jest.fn<AnyFn>(async () => null),
  create: jest.fn<AnyFn>(async (v: any) => ({ id: 't-new', ...v })),
  update: jest.fn<AnyFn>(async (id: string, v: any) => ({ id, ...v })),
};
jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', {
  withRoute: (handler: any) => async (req: any, res: any) => {
    await handler({ req, res, ctx: { log: jest.fn<AnyFn>(), identity: { orgId: 'acme' }, requestId: 'req-1' }, orgId: 'acme', userId: 'user-1' });
  },
  createAuthenticatedWithOrgRoute: () => [],
}));
jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  recordAudit: jest.fn(),
  getParam: (params: Record<string, string>, key: string) => params[key],
  validateBody: (req: any) => ({ ok: true, value: req.body }),
  requireVisibilityWriteAccess: () => true,
}));
jest.unstable_mockModule('../src/services/pipeline-template-service.js', () => ({ pipelineTemplateService: svc }));
jest.unstable_mockModule('../src/helpers/plugin-save-check.js', () => ({ checkPipelinePlugins: async () => ({ refusals: [], warnings: [] }) }));
jest.unstable_mockModule('../src/helpers/pipeline-template-validator.js', () => ({ validatePipelineTemplates: () => undefined }));

const { createPipelineTemplateRoutes } = await import('../src/routes/pipeline-template-routes.js');

const router = createPipelineTemplateRoutes() as any;
const handler = (method: string, path: string) => {
  const stack = router.stack.find((l: any) => l.route?.path === path && l.route.methods[method]).route.stack;
  return stack[stack.length - 1].handle;
};
const res = () => {
  const r: any = { status: jest.fn<AnyFn>(), json: jest.fn<AnyFn>(), setHeader: jest.fn<AnyFn>() };
  r.status.mockReturnValue(r);
  r.json.mockReturnValue(r);
  return r;
};
const body = (r: any) => r.json.mock.calls[0][0];

const npmAudit = {
  id: 'p-1',
  orgId: 'acme',
  name: 'npm-audit',
  version: '1.0.6',
  category: 'security',
  requiredMetadata: [],
  requiredVars: [],
  metadataTypes: {},
  varsTypes: {},
  secrets: [],
  policyEnv: { AUDIT_LEVEL: { levels: ['info', 'low', 'moderate', 'high', 'critical'], floor: 'high' } },
};
const templateProps = (step: Record<string, unknown>) => ({
  project: '{{ inputs.repo }}',
  stages: [{ stageName: 'Security', steps: [{ plugin: { name: 'npm-audit' }, ...step }] }],
});
const update = (props: unknown) => {
  const r = res();
  return handler('put', '/:id')({ params: { id: 't-1' }, query: {}, headers: {}, user: {}, body: { props } }, r).then(() => r);
};

beforeEach(() => {
  jest.clearAllMocks();
  rows = [];
  svc.findById.mockResolvedValue({ id: 't-1', orgId: 'acme', name: 'svc', visibility: 'org', createdBy: 'user-1', inputs: [{ name: 'repo' }], props: {} });
});

describe('PUT /pipeline-templates/:id — the run policy, unmocked', () => {
  it('refuses a security step set to warn: 400 FAILURE_BEHAVIOR_NOT_ALLOWED, the template heading, nothing written', async () => {
    rows = [npmAudit];
    const r = await update(templateProps({ failureBehavior: 'warn' }));
    expect(r.status).toHaveBeenCalledWith(400);
    expect(body(r)).toMatchObject({
      code: 'FAILURE_BEHAVIOR_NOT_ALLOWED',
      message: expect.stringMatching(/^Template sets a failure behavior its security step can't have \(1 step\):\n {2}• Security\/npm-audit \(npm-audit\): failureBehavior "warn"/),
    });
    expect(svc.update).not.toHaveBeenCalled();
  });

  it('refuses a threshold below the floor: 400 SCAN_THRESHOLD_BELOW_FLOOR with the step path', async () => {
    rows = [npmAudit];
    const r = await update(templateProps({ env: { AUDIT_LEVEL: 'critical' } }));
    expect(r.status).toHaveBeenCalledWith(400);
    expect(body(r).code).toBe('SCAN_THRESHOLD_BELOW_FLOOR');
    expect(JSON.stringify(body(r))).toContain('stages[0].steps[0]');
    expect(svc.update).not.toHaveBeenCalled();
  });

  it('saves a stricter threshold, and a templated one (checked when the pipeline is made)', async () => {
    rows = [npmAudit];
    expect((await update(templateProps({ env: { AUDIT_LEVEL: 'low' } }))).status).toHaveBeenCalledWith(200);
    rows = [npmAudit];
    expect((await update(templateProps({ env: { AUDIT_LEVEL: '{{ inputs.level }}' } }))).status).toHaveBeenCalledWith(200);
    expect(svc.update).toHaveBeenCalledTimes(2);
  });
});
