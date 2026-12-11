// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The scan-step exemption routes' gates, through the REAL api-core middleware
 * (`requirePermission`, `requireAssurance`, `requireStepUp`) on a real Express
 * app: approving needs `compliance:write`, an MFA session (aal2) AND a step-up;
 * requesting needs a PERSON, never a service account or an access key. Only the
 * authentication chain (which would verify a JWT) is replaced, by a header that
 * seeds `req.user`; the store and the pipeline read are fakes.
 */

import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { stubModule } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

const actual = jest.requireActual('@pipeline-builder/api-core') as Record<string, unknown>;

jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', {
  withRoute: (handler: any) => async (req: any, res: any) => {
    const ctx = { log: jest.fn<AnyFn>(), identity: { orgId: 'acme' }, requestId: 'req-1' };
    await handler({ req, res, ctx, orgId: 'acme', userId: req.user?.sub ?? 'user-1' });
  },
  createAuthenticatedWithOrgRoute: () => [],
}));

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  // The REAL gates (the shared mock passes requirePermission through).
  requirePermission: actual.requirePermission,
  requireAssurance: actual.requireAssurance,
  requireStepUp: actual.requireStepUp,
  isHumanPrincipal: actual.isHumanPrincipal,
  recordAudit: () => undefined,
  getParam: (params: Record<string, string>, key: string) => params[key],
}));

const mockFindById = jest.fn<AnyFn>();
jest.unstable_mockModule('../src/services/pipeline-service.js', () => ({
  pipelineService: { findById: (...a: unknown[]) => mockFindById(...a) },
}));
jest.unstable_mockModule('../src/helpers/plugin-contract-check.js', () => ({
  requiredSecretNames: () => [],
  setContractListingSourceForTests: () => {},
  resolveContractPlugin: async (filter: any) => ({ plugin: { name: filter.name, version: '1.0.5', category: 'security', publisher: null, imageDigest: null } }),
  checkPluginContracts: async () => ({ violations: [], vulnerabilities: [], unresolved: [], secretNeeds: [] }),
  checkStepFailureBehaviors: async () => [],
  formatContractViolations: () => '',
  recordPipelineResolution: async () => undefined,
}));

const express = (await import('express')).default;
const { createStepExemptionRoutes } = await import('../src/routes/step-exemption-routes.js');
const { setStepExemptionStoreForTests } = await import('../src/services/step-exemption-store.js');
const { setStepExemptionNotifyForTests } = await import('../src/services/step-exemption-effects.js');

const PIPE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ORG = 'acme';

const person = { principalType: 'user', token_use: 'access', organizationId: ORG, isSuperAdmin: false };
const USERS: Record<string, Record<string, unknown>> = {
  // A person on an MFA session holding everything the routes ask for.
  approver: { ...person, sub: 'u-app', aal: 2, permissions: ['pipelines:read', 'pipelines:write', 'compliance:write'] },
  // The same, without compliance:write.
  writer: { ...person, sub: 'u-w', aal: 2, permissions: ['pipelines:read', 'pipelines:write'] },
  // compliance:write on a password-only session.
  aal1: { ...person, sub: 'u-a1', aal: 1, permissions: ['pipelines:read', 'pipelines:write', 'compliance:write'] },
  // An org service account's key, holding pipelines:write.
  serviceAccount: { principalType: 'service_account', token_use: 'api_key', sub: 'pb_sa_x', organizationId: ORG, isSuperAdmin: false, permissions: ['pipelines:read', 'pipelines:write'] },
  // A person's personal access key.
  pat: { ...person, token_use: 'api_key', sub: 'u-pat', permissions: ['pipelines:read', 'pipelines:write'] },
};

const row = {
  id: 'ex-1',
  orgId: ORG,
  pipelineId: PIPE,
  stepKey: 'Security/npm-audit',
  plugin: 'npm-audit',
  pluginName: 'npm-audit',
  pluginVersion: '1.0.5',
  pluginDigest: null,
  reason: 'Fix ships upstream next sprint.',
  status: 'pending',
  expiresAt: new Date(Date.now() + 86_400_000),
  requestedBy: 'u-req',
  requestedAt: new Date(),
  decidedBy: null,
  decidedAt: null,
  approval: null,
  rejectionReason: null,
  revokedBy: null,
  revokedAt: null,
  updatedAt: new Date(),
};
const store = {
  list: jest.fn<AnyFn>(async () => []),
  listOrg: jest.fn<AnyFn>(async () => []),
  active: jest.fn<AnyFn>(async () => []),
  get: jest.fn<AnyFn>(async () => row),
  create: jest.fn<AnyFn>(async (input: any) => ({ ...row, ...input })),
  decide: jest.fn<AnyFn>(async () => ({ ...row, status: 'approved', decidedBy: 'u-app', approval: 'two_person' })),
  revoke: jest.fn<AnyFn>(async () => null),
  dueForExpiryWarning: jest.fn<AnyFn>(async () => []),
  markExpiryWarned: jest.fn<AnyFn>(async () => true),
};

let server: Server;
let base: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const who = req.headers['x-test-user'];
    if (typeof who === 'string' && USERS[who]) (req as { user?: unknown }).user = USERS[who];
    next();
  });
  app.use('/pipelines', createStepExemptionRoutes());
  await new Promise<void>((resolve) => { server = app.listen(0, () => resolve()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  setStepExemptionStoreForTests(null);
  setStepExemptionNotifyForTests(null);
});

beforeEach(() => {
  jest.clearAllMocks();
  setStepExemptionStoreForTests(store as never);
  setStepExemptionNotifyForTests(async () => true);
  mockFindById.mockResolvedValue({ id: PIPE, orgId: ORG, pipelineName: 'shop', props: { stages: [{ stageName: 'Security', steps: [{ plugin: { name: 'npm-audit' } }] }] } });
});

async function call(method: string, path: string, who: string, body?: unknown, headers: Record<string, string> = {}) {
  const r = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-test-user': who, ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: r.status, body: await r.json().catch(() => null) as any };
}

const reviewPath = `/pipelines/${PIPE}/step-exemptions/ex-1/review`;

describe('PUT …/review gates (real middleware)', () => {
  it('refuses a member without compliance:write', async () => {
    const r = await call('PUT', reviewPath, 'writer', { decision: 'approved' });
    expect(r.status).toBe(403);
    expect(store.decide).not.toHaveBeenCalled();
  });

  it('refuses compliance:write on a session without MFA (aal1)', async () => {
    const r = await call('PUT', reviewPath, 'aal1', { decision: 'approved' });
    expect([401, 403]).toContain(r.status);
    expect(JSON.stringify(r.body)).toMatch(/MFA|ASSURANCE|aal/i);
    expect(store.decide).not.toHaveBeenCalled();
  });

  it('refuses compliance:write on an MFA session without a step-up', async () => {
    const r = await call('PUT', reviewPath, 'approver', { decision: 'approved' });
    expect([401, 403]).toContain(r.status);
    expect(JSON.stringify(r.body)).toMatch(/STEP_UP|step-up|step up/i);
    expect(store.decide).not.toHaveBeenCalled();
  });

  it('refuses a bogus step-up token too', async () => {
    const r = await call('PUT', reviewPath, 'approver', { decision: 'approved' }, { 'x-step-up-token': 'x'.repeat(24) });
    expect([401, 403]).toContain(r.status);
    expect(store.decide).not.toHaveBeenCalled();
  });
});

describe('POST request gates (real middleware)', () => {
  const valid = { stepKey: 'Security/npm-audit', reason: 'Fix ships upstream next sprint.', days: 7 };

  it.each(['serviceAccount', 'pat'])('refuses a machine credential (%s): 403 STEP_EXEMPTION_HUMAN_REQUIRED', async (who) => {
    const r = await call('POST', `/pipelines/${PIPE}/step-exemptions`, who, valid);
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('STEP_EXEMPTION_HUMAN_REQUIRED');
    expect(store.create).not.toHaveBeenCalled();
  });

  it('files the request for a person holding pipelines:write', async () => {
    const r = await call('POST', `/pipelines/${PIPE}/step-exemptions`, 'writer', valid);
    expect(r.status).toBe(201);
    expect(store.create).toHaveBeenCalledWith(expect.objectContaining({ requestedBy: 'u-w', pluginName: 'npm-audit', pluginVersion: '1.0.5', pluginDigest: null }), expect.any(Date));
  });
});

describe('GET /pipelines/step-exemptions (the approver queue)', () => {
  it('answers the org-wide list, not a pipeline read, and refuses an unknown status', async () => {
    store.listOrg.mockResolvedValueOnce([{ ...row, pipelineName: 'shop', project: 'p' }]);
    const r = await call('GET', '/pipelines/step-exemptions?status=pending', 'writer');
    expect(r.status).toBe(200);
    expect(store.listOrg).toHaveBeenCalledWith(ORG, 'pending', expect.any(Date));
    expect(r.body.data.exemptions).toEqual([expect.objectContaining({ id: 'ex-1', pipelineName: 'shop', status: 'pending' })]);
    expect(mockFindById).not.toHaveBeenCalled();
    expect((await call('GET', '/pipelines/step-exemptions?status=nope', 'writer')).status).toBe(400);
  });
});
