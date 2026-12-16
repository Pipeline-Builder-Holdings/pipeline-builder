// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `/internal/ai/*`: the org's AI switch + configured provider NAMES, and the decrypted
 * org key for an internal AI caller.
 *
 * What matters is what the key read does NOT do: it never answers a token scoped to a
 * different org, never answers a non-service principal, and its audit row carries the
 * provider name only — never key material.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { controllerHelperMock } from './helpers/controller-helper-mock.js';
import { apiCoreMock } from './helpers/mock-api-core.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

const ORG = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const mockAudit = jest.fn();
const mockAccess = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockKey = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockCounter = jest.fn();

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  getParam: (params: Record<string, unknown>, key: string) => params?.[key],
  isServicePrincipal: (req: any) => req.user?.principalType === 'service',
  sendError: (res: any, status: number, msg: string, code?: string) => res.status(status).json({ success: false, message: msg, code }),
  sendSuccess: (res: any, status: number, data: unknown) => res.status(status).json({ success: true, data }),
}));
jest.unstable_mockModule('../src/helpers/controller-helper.js', () => controllerHelperMock());
jest.unstable_mockModule('../src/observability/metrics.js', () => ({ incCounter: (...a: unknown[]) => mockCounter(...a) }));
jest.unstable_mockModule('../src/helpers/audit.js', () => ({ audit: (...a: unknown[]) => mockAudit(...a) }));
jest.unstable_mockModule('../src/services/index.js', () => ({
  organizationService: {
    getAIAccess: (...a: unknown[]) => mockAccess(...a),
    readAIProviderKey: (...a: unknown[]) => mockKey(...a),
  },
}));

// The real gate chain (middleware/auth.ts) around a stub for the signature check:
// the route test below drives the mounted router, so the contract's callers decide.
const stubServiceAuth = (_req: unknown, _res: unknown, next: () => void) => { next(); };
jest.unstable_mockModule('../src/middleware/index.js', async () => {
  const { requireInternalService } = await import('@pipeline-builder/api-core');
  return { internalServiceOnly: (callers: readonly string[]) => [stubServiceAuth, requireInternalService({ callers: [...callers] })] };
});

const { getOrgAIAccess, getOrgAIKey, getOrgAISwitch } = await import('../src/controllers/ai-internal.js');
const aiRouter = (await import('../src/routes/ai-internal.js')).default as any;
const { OrgAIKeyUnreadableError } = await import('../src/services/org-errors.js');

function mockRes() {
  const res: any = { statusCode: 0, body: undefined };
  res.status = jest.fn((c: number) => { res.statusCode = c; return res; });
  res.json = jest.fn((b: unknown) => { res.body = b; return res; });
  return res;
}

const svc = (orgId = ORG, service = 'pipeline') => ({ principalType: 'service', sub: `service:${service}`, organizationId: orgId });
const call = async (fn: unknown, params: Record<string, string>, user: unknown = svc()) => {
  const res = mockRes();
  const req: any = { method: 'GET', originalUrl: '/internal/ai/x', params, user, headers: {} };
  await (fn as any)(req, res);
  return { res, req };
};

beforeEach(() => {
  jest.clearAllMocks();
  mockAccess.mockResolvedValue({ aiEnabled: true, providers: ['anthropic'] });
  mockKey.mockResolvedValue({ apiKey: 'sk-ant-PLAINTEXT', sourceOrgId: ORG });
});

describe('GET /internal/ai/access/:orgId', () => {
  it('answers the switch and provider NAMES', async () => {
    const { res } = await call(getOrgAIAccess, { orgId: ORG });
    expect(res.statusCode).toBe(200);
    expect(res.body.data).toEqual({ aiEnabled: true, providers: ['anthropic'] });
  });

  it('refuses a token scoped to another org, and a non-service principal', async () => {
    expect((await call(getOrgAIAccess, { orgId: ORG }, svc('bbbbbbbbbbbbbbbbbbbbbbbb'))).res.statusCode).toBe(403);
    expect((await call(getOrgAIAccess, { orgId: ORG }, { sub: 'u', organizationId: ORG })).res.statusCode).toBe(403);
    expect(mockAccess).not.toHaveBeenCalled();
    expect(mockCounter).toHaveBeenCalledWith('platform_org_ai_access_reads_total', { result: 'forbidden' });
  });

  it('counts access reads', async () => {
    await call(getOrgAIAccess, { orgId: ORG });
    expect(mockCounter).toHaveBeenCalledWith('platform_org_ai_access_reads_total', { result: 'ok' });
    mockAccess.mockResolvedValue(null);
    await call(getOrgAIAccess, { orgId: ORG });
    expect(mockCounter).toHaveBeenCalledWith('platform_org_ai_access_reads_total', { result: 'not_found' });
  });

  it('400s a malformed org id and 404s an unknown org', async () => {
    expect((await call(getOrgAIAccess, { orgId: '../x' })).res.statusCode).toBe(400);
    mockAccess.mockResolvedValue(null);
    expect((await call(getOrgAIAccess, { orgId: ORG })).res.statusCode).toBe(404);
  });
});

describe('GET /internal/ai/switch/:orgId', () => {
  it('answers the effective switch ONLY: no provider names', async () => {
    const { res } = await call(getOrgAISwitch, { orgId: ORG }, svc(ORG, 'ask-agent'));
    expect(res.statusCode).toBe(200);
    expect(res.body.data).toEqual({ aiEnabled: true });
    expect(mockCounter).toHaveBeenCalledWith('platform_org_ai_switch_reads_total', { result: 'ok' });
  });

  it('refuses a token scoped to another org, 400s a malformed id and 404s an unknown org', async () => {
    expect((await call(getOrgAISwitch, { orgId: ORG }, svc('bbbbbbbbbbbbbbbbbbbbbbbb'))).res.statusCode).toBe(403);
    expect((await call(getOrgAISwitch, { orgId: '../x' })).res.statusCode).toBe(400);
    mockAccess.mockResolvedValue(null);
    expect((await call(getOrgAISwitch, { orgId: ORG })).res.statusCode).toBe(404);
  });
});

describe('GET /internal/ai/keys/:orgId/:provider', () => {
  it('returns the key and audits the read with the provider name ONLY', async () => {
    const { res, req } = await call(getOrgAIKey, { orgId: ORG, provider: 'anthropic' });
    expect(res.statusCode).toBe(200);
    expect(res.body.data).toEqual({ provider: 'anthropic', apiKey: 'sk-ant-PLAINTEXT' });
    expect(mockAudit).toHaveBeenCalledWith(req, 'org.ai-key.read', {
      targetType: 'organization', targetId: ORG, affectedOrgId: ORG, details: { provider: 'anthropic', sourceOrgId: ORG },
    });
    expect(JSON.stringify(mockAudit.mock.calls)).not.toContain('PLAINTEXT');
  });

  it('returns an Amazon Bedrock key WITH its region, and audits the region but never the key', async () => {
    const bedrockKey = 'ABSK' + 'Qm'.repeat(30);
    mockKey.mockResolvedValue({ apiKey: bedrockKey, region: 'eu-west-1', sourceOrgId: ORG });
    const { res, req } = await call(getOrgAIKey, { orgId: ORG, provider: 'amazon-bedrock' });
    expect(res.statusCode).toBe(200);
    expect(res.body.data).toEqual({ provider: 'amazon-bedrock', apiKey: bedrockKey, region: 'eu-west-1' });
    expect(mockAudit).toHaveBeenCalledWith(req, 'org.ai-key.read', {
      targetType: 'organization', targetId: ORG, affectedOrgId: ORG, details: { provider: 'amazon-bedrock', region: 'eu-west-1', sourceOrgId: ORG },
    });
    expect(JSON.stringify(mockAudit.mock.calls)).not.toContain(bedrockKey);
  });

  it('a team reading its parent\'s key is audited against the HOLDER, naming the source', async () => {
    const PARENT = 'cccccccccccccccccccccccc';
    mockKey.mockResolvedValue({ apiKey: 'sk-ant-PLAINTEXT', sourceOrgId: PARENT });
    const { res, req } = await call(getOrgAIKey, { orgId: ORG, provider: 'anthropic' });
    expect(res.statusCode).toBe(200);
    expect(res.body.data).toEqual({ provider: 'anthropic', apiKey: 'sk-ant-PLAINTEXT' });
    expect(mockAudit).toHaveBeenCalledWith(req, 'org.ai-key.read', {
      targetType: 'organization', targetId: ORG, affectedOrgId: PARENT, details: { provider: 'anthropic', sourceOrgId: PARENT },
    });
  });

  it('answers a key that does not decrypt with 409 ORG_AI_KEY_UNREADABLE, audited and counted', async () => {
    mockKey.mockRejectedValue(new OrgAIKeyUnreadableError(ORG));
    const { res, req } = await call(getOrgAIKey, { orgId: ORG, provider: 'openai' });
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('ORG_AI_KEY_UNREADABLE');
    expect(res.body.message).toMatch(/re-save/);
    expect(mockAudit).toHaveBeenCalledWith(req, 'org.ai-key.read', expect.objectContaining({
      affectedOrgId: ORG, outcome: 'failure', details: { provider: 'openai', outcome: 'unreadable', sourceOrgId: ORG },
    }));
    expect(mockCounter).toHaveBeenCalledWith('platform_org_ai_key_reads_total', { provider: 'openai', result: 'unreadable' });
  });

  it('counts every key read by result', async () => {
    await call(getOrgAIKey, { orgId: ORG, provider: 'anthropic' });
    expect(mockCounter).toHaveBeenCalledWith('platform_org_ai_key_reads_total', { provider: 'anthropic', result: 'ok' });
    mockKey.mockResolvedValue(null);
    await call(getOrgAIKey, { orgId: ORG, provider: 'openai' });
    expect(mockCounter).toHaveBeenCalledWith('platform_org_ai_key_reads_total', { provider: 'openai', result: 'not_found' });
    await call(getOrgAIKey, { orgId: ORG, provider: 'openai' }, svc('bbbbbbbbbbbbbbbbbbbbbbbb'));
    expect(mockCounter).toHaveBeenCalledWith('platform_org_ai_key_reads_total', { provider: 'openai', result: 'forbidden' });
  });

  it('refuses a Platform-model or unknown provider, and 404s (unaudited) when the org has no key', async () => {
    expect((await call(getOrgAIKey, { orgId: ORG, provider: 'platform-bedrock' })).res.statusCode).toBe(400);
    expect((await call(getOrgAIKey, { orgId: ORG, provider: 'no-such-provider' })).res.statusCode).toBe(400);
    mockKey.mockResolvedValue(null);
    expect((await call(getOrgAIKey, { orgId: ORG, provider: 'openai' })).res.statusCode).toBe(404);
    expect(mockAudit).not.toHaveBeenCalled();
  });

  it('never reads a key for a token scoped to a different org, and records the refusal as authz.denied', async () => {
    const { res, req } = await call(getOrgAIKey, { orgId: ORG, provider: 'anthropic' }, svc('bbbbbbbbbbbbbbbbbbbbbbbb'));
    expect(res.statusCode).toBe(403);
    expect(mockKey).not.toHaveBeenCalled();
    expect(mockAudit).toHaveBeenCalledWith(req, 'authz.denied', expect.objectContaining({
      outcome: 'failure', affectedOrgId: ORG, details: expect.objectContaining({ method: 'GET', required: expect.stringContaining('scoped') }),
    }));
  });
});

describe('the mounted /internal/ai router admits its contract callers only', () => {
  /** Drive the router for GET `url` as `service`, resolving with the captured res. */
  const route = (url: string, service: string): Promise<any> => {
    const res = mockRes();
    const req: any = { method: 'GET', url, originalUrl: `/internal/ai${url}`, params: {}, headers: {}, header: () => undefined, user: svc(ORG, service) };
    return new Promise((resolve) => {
      aiRouter(req, res, () => undefined);
      setImmediate(() => resolve(res));
    });
  };

  it('refuses ask-agent the decrypted key: Ask answers only with the platform model', async () => {
    const res = await route(`/keys/${ORG}/anthropic`, 'ask-agent');
    expect(res.statusCode).toBe(403);
    expect(mockKey).not.toHaveBeenCalled();
  });

  it('answers ask-agent and message the org AI switch ONLY: never which providers a tenant holds keys for', async () => {
    for (const reader of ['ask-agent', 'message']) {
      expect([reader, (await route(`/switch/${ORG}`, reader)).statusCode]).toEqual([reader, 200]);
      expect([reader, (await route(`/access/${ORG}`, reader)).statusCode]).toEqual([reader, 403]);
    }
  });

  it('still answers pipeline the switch, the access and the key', async () => {
    expect((await route(`/switch/${ORG}`, 'pipeline')).statusCode).toBe(200);
    expect((await route(`/access/${ORG}`, 'pipeline')).statusCode).toBe(200);
    expect((await route(`/keys/${ORG}/anthropic`, 'pipeline')).statusCode).toBe(200);
    expect(mockKey).toHaveBeenCalledTimes(1);
  });
});
