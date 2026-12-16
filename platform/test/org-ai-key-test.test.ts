// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `POST /organization/ai-config/test`: test a typed key, or the org's saved
 * key for a provider, with one minimal provider call. 200 `{ ok, provider, model }`,
 * 422 `AI_KEY_INVALID` for a refused key, 502 `AI_PROVIDER_UNAVAILABLE` for an
 * unreachable / throttling provider. Audited `ai.key.test` with provider and region,
 * never key material. The Platform model is not testable here.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { controllerHelperMock } from './helpers/controller-helper-mock.js';
import { apiCoreMock } from './helpers/mock-api-core.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

const actualApiCore = jest.requireActual('@pipeline-builder/api-core') as typeof import('@pipeline-builder/api-core');
const mockAudit = jest.fn();
const mockCounter = jest.fn();
const mockRead = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockProbe = jest.fn<(...a: unknown[]) => Promise<unknown>>();

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  AI_KEY_PROVIDER_IDS: actualApiCore.AI_KEY_PROVIDER_IDS,
  AI_PROVIDER_CATALOG: actualApiCore.AI_PROVIDER_CATALOG,
  AMAZON_BEDROCK_PROVIDER_ID: actualApiCore.AMAZON_BEDROCK_PROVIDER_ID,
  BEDROCK_BYOK_REGIONS: actualApiCore.BEDROCK_BYOK_REGIONS,
  bedrockKeyProblem: actualApiCore.bedrockKeyProblem,
  bedrockProfileFor: actualApiCore.bedrockProfileFor,
  isAIKeyProviderId: actualApiCore.isAIKeyProviderId,
  isReasonableString: actualApiCore.isReasonableString,
  ErrorCode: actualApiCore.ErrorCode,
  sendError: (res: any, status: number, message: string, code?: string) => res.status(status).json({ success: false, message, code }),
  sendSuccess: (res: any, status: number, data: unknown) => res.status(status).json({ success: true, data }),
}));
jest.unstable_mockModule('../src/helpers/controller-helper.js', () => controllerHelperMock());
jest.unstable_mockModule('../src/helpers/audit.js', () => ({ audit: (...a: unknown[]) => mockAudit(...a) }));
jest.unstable_mockModule('../src/observability/metrics.js', () => ({ incCounter: (...a: unknown[]) => mockCounter(...a) }));
jest.unstable_mockModule('../src/utils/secret-blob.js', () => ({ wrapEncrypted: async () => 'x', unwrapEncrypted: async () => 'x' }));
jest.unstable_mockModule('../src/services/index.js', () => ({
  organizationService: { readAIProviderKey: (...a: unknown[]) => mockRead(...a) },
}));
jest.unstable_mockModule('../src/services/ai-key-probe.js', () => ({ probeAIKey: (...a: unknown[]) => mockProbe(...a) }));

const { testOrgAIKey } = await import('../src/controllers/org-ai-key-test.js');
const { OrgAIKeyUnreadableError } = await import('../src/services/org-errors.js');

const ORG = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const KEY = 'sk-' + 'k'.repeat(30);
const BEDROCK_KEY = 'ABSK' + 'Qm'.repeat(30);

function mockRes() {
  const res: any = { statusCode: 0, body: undefined };
  res.status = jest.fn((c: number) => { res.statusCode = c; return res; });
  res.json = jest.fn((b: unknown) => { res.body = b; return res; });
  return res;
}
const post = async (body: unknown) => {
  const res = mockRes();
  const req: any = { method: 'POST', body, user: { sub: 'admin-1', organizationId: ORG }, headers: {} };
  await (testOrgAIKey as any)(req, res);
  return { res, req };
};

beforeEach(() => {
  jest.clearAllMocks();
  mockProbe.mockResolvedValue({ ok: true, model: 'gpt-5.6-sol' });
});

describe('POST /organization/ai-config/test', () => {
  it('tests a typed key on the provider\'s default model, and audits without the key', async () => {
    const { res, req } = await post({ provider: 'openai', apiKey: KEY });
    expect(res.statusCode).toBe(200);
    expect(res.body.data).toEqual({ ok: true, provider: 'openai', model: 'gpt-5.6-sol' });
    expect(mockProbe).toHaveBeenCalledWith({ provider: 'openai', apiKey: KEY, model: 'gpt-5.6-sol' });
    expect(mockRead).not.toHaveBeenCalled();
    expect(mockAudit).toHaveBeenCalledWith(req, 'ai.key.test', expect.objectContaining({
      outcome: 'success', details: { provider: 'openai', model: 'gpt-5.6-sol', source: 'given', result: 'ok' },
    }));
    expect(JSON.stringify(mockAudit.mock.calls.map((c: any[]) => c.slice(1)))).not.toContain(KEY);
    expect(mockCounter).toHaveBeenCalledWith('platform_org_ai_key_tests_total', { provider: 'openai', result: 'ok' });
  });

  it('tests the org\'s SAVED key (and its Bedrock region) when no key is given', async () => {
    mockRead.mockResolvedValue({ apiKey: BEDROCK_KEY, region: 'eu-west-1', sourceOrgId: ORG });
    mockProbe.mockResolvedValue({ ok: true, model: 'anthropic.claude-haiku-5-5' });
    const { res, req } = await post({ provider: 'amazon-bedrock' });
    expect(res.statusCode).toBe(200);
    expect(mockRead).toHaveBeenCalledWith(ORG, 'amazon-bedrock');
    expect(mockProbe).toHaveBeenCalledWith({ provider: 'amazon-bedrock', apiKey: BEDROCK_KEY, region: 'eu-west-1', model: 'anthropic.claude-haiku-5-5' });
    expect(mockAudit).toHaveBeenCalledWith(req, 'ai.key.test', expect.objectContaining({
      details: { provider: 'amazon-bedrock', region: 'eu-west-1', model: 'anthropic.claude-haiku-5-5', source: 'saved', result: 'ok' },
    }));
  });

  it('answers a refused key 422 AI_KEY_INVALID and an outage 502 AI_PROVIDER_UNAVAILABLE, audited as failures', async () => {
    mockProbe.mockResolvedValue({ ok: false, kind: 'invalid', message: 'The provider refused this key.' });
    let { res } = await post({ provider: 'openai', apiKey: KEY });
    expect(res.statusCode).toBe(422);
    expect(res.body).toMatchObject({ code: 'AI_KEY_INVALID', message: 'The provider refused this key.' });
    mockProbe.mockResolvedValue({ ok: false, kind: 'unavailable', message: 'Try again shortly.' });
    ({ res } = await post({ provider: 'openai', apiKey: KEY }));
    expect(res.statusCode).toBe(502);
    expect(res.body.code).toBe('AI_PROVIDER_UNAVAILABLE');
    expect(mockAudit.mock.calls.map((c: any[]) => [c[2].outcome, c[2].details.result])).toEqual([['failure', 'invalid'], ['failure', 'unavailable']]);
  });

  it('refuses the Platform model, an unknown provider or model, a malformed key, a bad region and unknown fields, before any call', async () => {
    const bodies = [
      { provider: 'platform-bedrock' },
      { provider: 'nope', apiKey: KEY },
      { provider: 'openai', apiKey: KEY, model: 'gpt-0' },
      { provider: 'openai', apiKey: KEY + '\n' },
      { provider: 'amazon-bedrock', apiKey: BEDROCK_KEY, region: 'mars-1' },
      { provider: 'amazon-bedrock', apiKey: BEDROCK_KEY },
      { provider: 'openai', apiKey: KEY, extra: 1 },
      { provider: 'openai', apiKey: 42 },
      'openai',
    ];
    for (const body of bodies) {
      const { res } = await post(body);
      expect({ body, status: res.statusCode }).toEqual({ body, status: 400 });
    }
    expect(mockProbe).not.toHaveBeenCalled();
    expect(mockRead).not.toHaveBeenCalled();
  });

  it('refuses a malformed typed key with the SAME message and code as saving it', async () => {
    let { res } = await post({ provider: 'openai', apiKey: KEY + '\n' });
    expect(res.statusCode).toBe(400);
    expect(res.body.code).toBe('ORG_AI_KEY_INVALID');
    ({ res } = await post({ provider: 'amazon-bedrock', apiKey: 'bedrock-api-key-' + 'Qm'.repeat(30), region: 'us-east-1' }));
    expect(res.statusCode).toBe(400);
    expect(res.body.message).toMatch(/^Short-term Amazon Bedrock API keys/);
    expect(mockProbe).not.toHaveBeenCalled();
  });

  it('404s when the org holds no saved key, and 409s one that does not decrypt', async () => {
    mockRead.mockResolvedValue(null);
    expect((await post({ provider: 'openai' })).res.statusCode).toBe(404);
    mockRead.mockRejectedValue(new OrgAIKeyUnreadableError(ORG));
    const { res } = await post({ provider: 'openai' });
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('ORG_AI_KEY_UNREADABLE');
    expect(mockProbe).not.toHaveBeenCalled();
  });
});
