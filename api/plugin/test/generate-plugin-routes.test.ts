// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Tests for routes/generate-plugin.
 *
 * Focus: the aiCalls quota slot must be reserved/rolled back with a
 * SERVICE-minted auth header (getServiceAuthHeader), not the caller's user
 * bearer — the quota `/increment` endpoint rejects non-service principals, so
 * reserving with the user token 403s for every non-admin. Mirrors the
 * upload-plugin / deploy-generated-plugin quota-auth contract.
 *
 * Also: the slot follows PROVIDER CONTACT (kept once the provider responded,
 * refunded otherwise), and every generation is one `plugin.ai.generate` audit row
 * naming the provider/model that SERVED it.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { stubModule, handlerGetter } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

// -- Mocks (before imports) ---------------------------------------------------

const SERVICE_TOKEN = 'Bearer service-minted-token';
const mockGetServiceAuthHeader = jest.fn<(...args: any[]) => string>(() => SERVICE_TOKEN);
const mockReserveQuota = jest.fn<(...args: any[]) => any>(() =>
  Promise.resolve({ exceeded: false, quota: { type: 'aiCalls', limit: 100, used: 1, remaining: 99, resetAt: '2026-08-01T00:00:00Z' } }));
const mockDecrementQuota = jest.fn();
const mockGeneratePluginConfig = jest.fn<(...args: any[]) => any>();
const mockStreamPluginConfig = jest.fn<(...args: any[]) => any>();
const mockRecordAudit = jest.fn<AnyFn>();

/** What `resolveOrgModelSelection` picked for the org. */
const SELECTION = { model: { id: 'model' }, provider: 'anthropic', modelId: 'claude-sonnet-5', keySource: 'platform' };
const mockResolveOrgModelSelection = jest.fn<AnyFn>(async () => SELECTION);
const mockGetAvailableProviders = jest.fn<AnyFn>(() => []);
const mockPlatformDefault = jest.fn<AnyFn>(() => null);
const mockPlatformModelWindow = jest.fn<AnyFn>(() => ({ state: 'disabled', message: 'm', resumesAt: null, closesAt: null }));
jest.unstable_mockModule('@pipeline-builder/ai-core', () => stubModule('@pipeline-builder/ai-core', {
  AI_ROUTE_TIMEOUT_MS: 135_000,
  resolveOrgModelSelection: (...a: unknown[]) => mockResolveOrgModelSelection(...a),
  platformDefault: () => mockPlatformDefault(),
  platformModelWindow: () => mockPlatformModelWindow(),
  aiUsageAuditDetails: (sel: any, extra: any) => ({ provider: sel.provider, model: sel.modelId, keySource: sel.keySource, quotaSlot: extra.quotaSlot, promptVersion: extra.promptVersion, tokens: extra.usage }),
}));

const USAGE = { inputTokens: 900, outputTokens: 300, cachedInputTokens: 0, totalTokens: 1200 };
const SERVED_BY = { provider: 'anthropic', model: 'claude-sonnet-5' };
/** A one-shot generation result (the service's shape). */
const generated = (over: Record<string, unknown> = {}) => ({
  config: { name: 'x' }, dockerfile: 'FROM node', dockerfileViolations: [], usage: USAGE, servedBy: SERVED_BY, promptVersion: 'plugin-generate@99', ...over,
});
/** A streamed generation: `partials`, then `final` — or a mid-stream `error`. */
function streamed(final: Record<string, unknown> | null, opts: { partials?: unknown[]; error?: Error } = {}) {
  return () => ({
    partialOutputStream: (async function* () {
      for (const p of opts.partials ?? []) yield p;
      if (opts.error) throw opts.error;
    })(),
    final: Promise.resolve(final ? { config: { name: final.name }, dockerfile: final.dockerfile, dockerfileViolations: mockDockerfileViolations(String(final.dockerfile)) } : undefined),
    usage: Promise.resolve(USAGE),
    servedBy: SERVED_BY,
    promptVersion: 'plugin-generate@99',
  });
}

/** Stand-in for the service's typed "provider answered, output empty" error. */
class MockAIEmptyOutputError extends Error {}

const mockDockerfileViolations = (dockerfile: string) =>
  (dockerfile.includes('USER 1000:1000') ? [] : ['Dockerfile: the final stage sets no USER']);
jest.unstable_mockModule('../src/services/ai-plugin-generation-service.js', () => ({
  AIEmptyOutputError: MockAIEmptyOutputError,
  dockerfileViolations: mockDockerfileViolations,
  getAvailableProviders: () => mockGetAvailableProviders(),
  generatePluginConfig: mockGeneratePluginConfig,
  streamPluginConfig: mockStreamPluginConfig,
  PLUGIN_PROMPT_VERSION: 'plugin-generate@99',
}));

const SIMILAR = [{ id: 'p-1', name: 'eslint-lint', version: '2.0.0', category: 'quality', summary: 'Runs ESLint', keywords: ['lint'] }];
const mockFindSimilarPlugins = jest.fn<(...args: any[]) => Promise<any[]>>(() => Promise.resolve(SIMILAR));

jest.unstable_mockModule('../src/services/similar-plugin-lookup.js', () => ({
  findSimilarPlugins: mockFindSimilarPlugins,
}));

/** A fake SSE stream writing through the route's `res`, as the real one does. */
const sseFor = (aborted: boolean) => (_req: unknown, res: { write: (s: string) => void }) => ({
  signal: new AbortController().signal,
  aborted: () => aborted,
  send: (e: unknown) => { if (!aborted) res.write(`data: ${JSON.stringify(e)}\n\n`); },
  done: () => { if (!aborted) res.write('data: [DONE]\n\n'); },
});

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  getServiceAuthHeader: mockGetServiceAuthHeader,
  reserveQuota: mockReserveQuota,
  decrementQuota: mockDecrementQuota,
  validateBody: jest.fn(() => ({ ok: true, value: { prompt: 'make a linter', provider: 'anthropic', model: 'claude', apiKey: undefined } })),
  sendBadRequest: jest.fn((res: any, msg: string) => res.status(400).json({ message: msg })),
  sendQuotaReserveDenied: jest.fn((res: any, _t: string, r: { unavailable?: boolean }) => res.status(r.unavailable ? 503 : 429).json({ message: r.unavailable ? 'quota unavailable' : 'quota exceeded' })),
  sendSuccess: jest.fn((res: any, statusCode: number, data?: any) => res.status(statusCode).json({ success: true, data })),
  handleAIError: jest.fn((res: any, error: unknown) => res.status(502).json({ message: (error as Error).message })),
  recordAudit: (...a: unknown[]) => mockRecordAudit(...a),
  initSSEStream: jest.fn(sseFor(false)),
  AIGenerateBodySchema: {},
}));

// The REAL reservation helper (its api-core calls hit this file's api-core mock).
let realWithAiCallReservation: (...a: any[]) => unknown;
/** Every extendRequestTimeout(ms) the routes asked for: the middleware, tagged with its ms. */
const deadlineLayers: Array<{ ms: number; handle: (req: unknown, res: unknown, next: () => void) => void }> = [];
const mockExtendRequestTimeout = (ms: number) => {
  const handle = (_req: unknown, _res: unknown, next: () => void) => next();
  deadlineLayers.push({ ms, handle });
  return handle;
};
// The shared settle (api-server `AiGenerationRun`) is the REAL one; its metrics go through the stubbed incCounter/observe.
jest.unstable_mockModule('@pipeline-builder/api-server', async () => stubModule('@pipeline-builder/api-server', {
  AiGenerationRun: (await import('@pipeline-builder/api-server/lib/api/ai-generation-run.js')).AiGenerationRun,
  createAiRequestMetrics: (await import('@pipeline-builder/api-server/lib/api/ai-request-metrics.js')).createAiRequestMetrics,
  extendRequestTimeout: mockExtendRequestTimeout,
  withAiCallReservation: (...a: any[]) => realWithAiCallReservation(...a),
  incCounter: () => undefined,
  observe: () => undefined,
  rateLimitByOrg: () => (_req: any, _res: any, next: () => void) => next(),
  withRoute: (handler: Function, options?: any) => async (req: any, res: any) => {
    const ctx = req.context;
    const orgId = ctx.identity.orgId?.toLowerCase() || '';
    const userId = ctx.identity.userId || '';
    const requireOrgId = options?.requireOrgId !== false;
    if (requireOrgId && !orgId) return res.status(400).json({ message: 'Organization ID is required' });
    await handler({ req, res, ctx, orgId, userId });
  },
}));

jest.unstable_mockModule('@pipeline-builder/pipeline-core', () => stubModule('@pipeline-builder/pipeline-core', {
  CoreConstants: { SSE_STREAM_TIMEOUT_MS: 300000 },
  // api-server's metrics module (loaded by the REAL AiGenerationRun) reads its service name.
  Config: { getAny: () => ({ serviceName: 'plugin' }) },
}));

({ withAiCallReservation: realWithAiCallReservation } = await import('@pipeline-builder/api-server/lib/api/ai-call-reservation.js'));
const { createGeneratePluginRoutes } = await import('../src/routes/generate-plugin.js');

// A deployment shares one Redis draft store across services (ask-agent redeems
// what this service issues); a process-local memory store would issue no id here.
{
  const { _setAiDraftStoreForTests, createMemoryAiDraftStore } = await import('@pipeline-builder/api-core');
  _setAiDraftStoreForTests({ ...createMemoryAiDraftStore(), crossService: true });
}
const { initSSEStream, handleAIError, validateBody } = await import('@pipeline-builder/api-core');

// -- Helpers ------------------------------------------------------------------

const mockQuotaService = { increment: jest.fn(), reserve: jest.fn(), decrement: jest.fn() } as any;
const router = createGeneratePluginRoutes(mockQuotaService);

/** Return the terminal (withRoute) handler for a route — skips the requireFeature guard. */
const getHandler = handlerGetter(router);

function mockReq(overrides: Record<string, unknown> = {}): any {
  return {
    headers: { authorization: 'Bearer USER-BEARER-tok' },
    context: { identity: { orgId: 'ORG-1', userId: 'user-9' }, log: jest.fn(), requestId: 'req-1' },
    ...overrides,
  };
}

function mockRes(): any {
  const res: any = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  res.write = jest.fn().mockReturnValue(true);
  res.end = jest.fn().mockReturnValue(res);
  res.on = jest.fn();
  return res;
}

/** The `plugin.ai.generate` audit rows recorded. */
function auditRows(): any[] {
  return mockRecordAudit.mock.calls.map((c: any[]) => c[0]).filter((e: any) => e.action === 'plugin.ai.generate');
}

// -- Tests --------------------------------------------------------------------

describe('POST /generate — quota reserve auth', () => {
  const handler = getHandler('post', '/generate');

  beforeEach(() => {
    jest.clearAllMocks();
    mockGetServiceAuthHeader.mockReturnValue(SERVICE_TOKEN);
    mockReserveQuota.mockResolvedValue({ exceeded: false, quota: { type: 'aiCalls', limit: 100, used: 1, remaining: 99, resetAt: '2026-08-01T00:00:00Z' } });
  });

  it('reserves aiCalls with a service-minted header, NOT the user bearer', async () => {
    mockGeneratePluginConfig.mockResolvedValue(generated());

    await handler(mockReq(), mockRes());

    // Service token minted for the org with role 'member'.
    expect(mockGetServiceAuthHeader).toHaveBeenCalledWith({ serviceName: 'plugin', orgId: 'org-1', role: 'member' });
    // reserveQuota received the SERVICE token, not 'Bearer USER-BEARER-tok'.
    expect(mockReserveQuota).toHaveBeenCalledWith(mockQuotaService, 'org-1', 'aiCalls', SERVICE_TOKEN, 1, expect.objectContaining({ feature: 'plugin-generate', keySource: 'platform' }));
    expect(mockReserveQuota).not.toHaveBeenCalledWith(
      expect.anything(), expect.anything(), expect.anything(), 'Bearer USER-BEARER-tok',
    );
  });

  it('rolls back with the service header when the work BEFORE the send throws', async () => {
    mockFindSimilarPlugins.mockRejectedValueOnce(new Error('catalog down'));

    await handler(mockReq(), mockRes());

    expect(mockGeneratePluginConfig).not.toHaveBeenCalled();
    expect(mockDecrementQuota).toHaveBeenCalledWith(
      mockQuotaService, 'org-1', 'aiCalls', SERVICE_TOKEN, expect.any(Function), 1, '2026-08-01T00:00:00Z',
      expect.objectContaining({ feature: 'plugin-generate' }),
    );
  });

  // Consumed at send (the platform rule): the request reached the provider and
  // its cost was incurred, so an empty output KEEPS the slot.
  it('keeps the aiCalls slot when the provider answered with empty output', async () => {
    mockGeneratePluginConfig.mockRejectedValue(new MockAIEmptyOutputError('AI did not produce a plugin configuration'));

    const res = mockRes();
    await handler(mockReq(), res);

    expect(mockDecrementQuota).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(502);
  });

  it('resolves the org\'s model (caller key honoured) and audits who SERVED the generation', async () => {
    mockGeneratePluginConfig.mockResolvedValue(generated());
    const res = mockRes();

    await handler(mockReq(), res);

    expect(mockResolveOrgModelSelection).toHaveBeenCalledWith(expect.objectContaining({ orgId: 'org-1', provider: 'anthropic', model: 'claude' }));
    expect(mockGeneratePluginConfig).toHaveBeenCalledWith(
      expect.objectContaining({ prompt: 'make a linter', orgId: 'org-1' }),
      expect.objectContaining({ selection: SELECTION, signal: expect.any(AbortSignal) }),
    );
    expect(res.json.mock.calls[0][0].data).toEqual(expect.objectContaining({ usage: USAGE, servedBy: SERVED_BY, promptVersion: 'plugin-generate@99' }));
    expect(auditRows()).toEqual([expect.objectContaining({
      orgId: 'org-1',
      targetType: 'plugin',
      outcome: 'success',
      details: expect.objectContaining({
        route: 'generate',
        promptLength: 13,
        quota: expect.objectContaining({ slot: 'kept', used: 1, limit: 100 }),
        ai: expect.objectContaining({ provider: 'anthropic', model: 'claude-sonnet-5', keySource: 'platform', quotaSlot: 'kept', tokens: USAGE }),
      }),
    })]);
    expect(JSON.stringify(auditRows())).not.toContain('make a linter');
  });

  it('keeps the slot when the provider responded before the call failed', async () => {
    mockGeneratePluginConfig.mockImplementation(async () => {
      throw new Error('stream reset mid-body');
    });

    await handler(mockReq(), mockRes());

    expect(mockDecrementQuota).not.toHaveBeenCalled();
    expect(auditRows()[0]).toEqual(expect.objectContaining({ outcome: 'failure', details: expect.objectContaining({ quota: expect.objectContaining({ slot: 'kept' }) }) }));
  });

  it('returns 429 (not 403) when the org is at its aiCalls cap', async () => {
    mockReserveQuota.mockResolvedValueOnce({ exceeded: true, quota: { type: 'aiCalls', limit: 1, used: 1, remaining: 0, resetAt: '2026-08-01T00:00:00Z' } });

    const res = mockRes();
    await handler(mockReq(), res);

    expect(res.status).toHaveBeenCalledWith(429);
    expect(mockGeneratePluginConfig).not.toHaveBeenCalled();
  });

  it('returns 503 (not a 429 "quota exceeded") when the quota service could not confirm the slot', async () => {
    mockReserveQuota.mockResolvedValueOnce({ exceeded: true, unavailable: true, quota: { type: 'aiCalls', limit: 0, used: 0, remaining: 0 } });

    const res = mockRes();
    await handler(mockReq(), res);

    expect(res.status).toHaveBeenCalledWith(503);
    expect(mockGeneratePluginConfig).not.toHaveBeenCalled();
  });
});

describe('POST /generate/stream — quota reserve auth', () => {
  const handler = getHandler('post', '/generate/stream');

  beforeEach(() => {
    jest.clearAllMocks();
    mockGetServiceAuthHeader.mockReturnValue(SERVICE_TOKEN);
    mockReserveQuota.mockResolvedValue({ exceeded: false, quota: { type: 'aiCalls', limit: 100, used: 1, remaining: 99, resetAt: '2026-08-01T00:00:00Z' } });
    mockStreamPluginConfig.mockImplementation(streamed({ dockerfile: 'FROM node', name: 'x' }));
  });

  it('reserves aiCalls with the service-minted header', async () => {
    await handler(mockReq(), mockRes());

    expect(mockGetServiceAuthHeader).toHaveBeenCalledWith({ serviceName: 'plugin', orgId: 'org-1', role: 'member' });
    expect(mockReserveQuota).toHaveBeenCalledWith(mockQuotaService, 'org-1', 'aiCalls', SERVICE_TOKEN, 1, expect.objectContaining({ feature: 'plugin-generate', keySource: 'platform' }));
    expect(mockReserveQuota).not.toHaveBeenCalledWith(
      expect.anything(), expect.anything(), expect.anything(), 'Bearer USER-BEARER-tok',
    );
  });

  // Quota refund policy — a COMPLETED stream KEEPS the reserved aiCalls slot even
  // when the AI produced empty/unparseable final output: the provider round-trip
  // (and its $ cost) was incurred. This matches generate-pipeline.ts; the plugin
  // path previously refunded here, which is the inconsistency this aligns.
  it('does NOT refund the aiCalls slot on a completed but empty stream', async () => {
    (initSSEStream as jest.Mock<AnyFn>).mockImplementation(sseFor(false) as AnyFn);
    // Completed, but empty/unparseable output (the provider answered).
    mockStreamPluginConfig.mockImplementation(streamed(null, { partials: [{ name: 'x' }] }));

    const res = mockRes();
    await handler(mockReq(), res);

    // No draft: the stream ends in the error event (as the JSON route answers),
    // never a bare [DONE], and the run settles as a failure — the slot still kept.
    expect(mockDecrementQuota).not.toHaveBeenCalled();
    expect(res.write).not.toHaveBeenCalledWith('data: [DONE]\n\n');
    expect(handleAIError).toHaveBeenLastCalledWith(res, expect.any(MockAIEmptyOutputError), expect.any(String), 'platform');
    const row = auditRows().at(-1);
    expect(row.outcome).toBe('failure');
    expect(row.details.quota.slot).toBe('kept');
  });

  // Keep-on-provider-contact: once a partial has streamed the provider was
  // reached, so a later failure keeps the slot …
  it('keeps the aiCalls slot when the stream fails AFTER the provider responded', async () => {
    (initSSEStream as jest.Mock<AnyFn>).mockImplementation(sseFor(false) as AnyFn);
    mockStreamPluginConfig.mockImplementation(streamed(null, { partials: [{ name: 'x' }], error: new Error('stream reset mid-flight') }));

    await handler(mockReq(), mockRes());

    expect(mockDecrementQuota).not.toHaveBeenCalled();
  });

  // … while a failure before the request was sent refunds it.
  it('refunds the aiCalls slot when the stream route fails BEFORE the send', async () => {
    (initSSEStream as jest.Mock<AnyFn>).mockImplementation(sseFor(false) as AnyFn);
    mockFindSimilarPlugins.mockRejectedValueOnce(new Error('catalog down'));

    await handler(mockReq(), mockRes());

    expect(mockStreamPluginConfig).not.toHaveBeenCalled();
    expect(mockDecrementQuota).toHaveBeenCalledWith(
      mockQuotaService, 'org-1', 'aiCalls', SERVICE_TOKEN, expect.any(Function), 1, '2026-08-01T00:00:00Z',
      expect.objectContaining({ feature: 'plugin-generate' }),
    );
  });

  // A client disconnect AFTER the send keeps the slot: the provider bills the
  // tokens it processed whether or not the caller read the output.
  it('KEEPS the aiCalls slot when the stream is aborted after the send, before completion', async () => {
    (initSSEStream as jest.Mock<AnyFn>).mockImplementation(sseFor(true) as AnyFn);
    mockStreamPluginConfig.mockImplementation(streamed({ dockerfile: 'FROM node', name: 'x' }));

    await handler(mockReq(), mockRes());

    expect(mockDecrementQuota).not.toHaveBeenCalled();
    expect(auditRows()[0]).toEqual(expect.objectContaining({
      outcome: 'failure',
      details: expect.objectContaining({ aborted: true, route: 'generate-stream', quota: expect.objectContaining({ slot: 'kept' }) }),
    }));
  });

  it('KEEPS the aiCalls slot when the call TIMES OUT after the send', async () => {
    mockGeneratePluginConfig.mockRejectedValue(Object.assign(new Error('The operation timed out'), { name: 'TimeoutError' }));
    const json = getHandler('post', '/generate');

    await json(mockReq(), mockRes());

    expect(mockDecrementQuota).not.toHaveBeenCalled();
    expect(auditRows()[0].details.quota.slot).toBe('kept');
  });
});

// catalog context — the closest existing plugins go into the prompt and
// back to the caller as a `similarPlugins` hint.
describe('similarPlugins hint', () => {
  const generate = getHandler('post', '/generate');
  const stream = getHandler('post', '/generate/stream');

  beforeEach(() => {
    jest.clearAllMocks();
    mockReserveQuota.mockResolvedValue({ exceeded: false, quota: { type: 'aiCalls', limit: 100, used: 1, remaining: 99, resetAt: '2026-08-01T00:00:00Z' } });
    mockFindSimilarPlugins.mockResolvedValue(SIMILAR);
    (initSSEStream as jest.Mock<AnyFn>).mockImplementation(sseFor(false) as AnyFn);
  });

  it('POST /generate looks up similar plugins for the caller (with parent org), passes them to the model, and returns them', async () => {
    mockGeneratePluginConfig.mockResolvedValue(generated({ dockerfileViolations: ['Dockerfile: the final stage sets no USER'] }));
    const res = mockRes();

    await generate(mockReq({ user: { parentOrganizationId: 'parent-1' } }), res);

    expect(mockFindSimilarPlugins).toHaveBeenCalledWith('make a linter', 'org-1', 'parent-1');
    expect(mockGeneratePluginConfig).toHaveBeenCalledWith(expect.objectContaining({ similarPlugins: SIMILAR }), expect.anything());
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      data: {
        config: { name: 'x' },
        dockerfile: 'FROM node',
        dockerfileViolations: ['Dockerfile: the final stage sets no USER'],
        similarPlugins: SIMILAR,
        usage: USAGE,
        servedBy: SERVED_BY,
        promptVersion: 'plugin-generate@99',
        draftId: expect.stringMatching(/^[A-Za-z0-9_-]{32}$/),
      },
    });
    const { getAiDraftStore } = await import('@pipeline-builder/api-core');
    expect(await getAiDraftStore().redeem(res.json.mock.calls[0][0].data.draftId, { orgId: 'org-1', userId: 'user-9', feature: 'plugin-generate' }))
      .toEqual({ verdict: 'ok', labels: { promptVersion: 'plugin-generate@99' } });
  });

  it('POST /generate still succeeds with an empty hint when the lookup yields nothing', async () => {
    mockFindSimilarPlugins.mockResolvedValue([]);
    mockGeneratePluginConfig.mockResolvedValue(generated());
    const res = mockRes();

    await generate(mockReq(), res);

    expect(mockFindSimilarPlugins).toHaveBeenCalledWith('make a linter', 'org-1', undefined);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json.mock.calls[0][0].data.similarPlugins).toEqual([]);
  });

  it('POST /generate/stream includes similarPlugins in the done event', async () => {
    mockStreamPluginConfig.mockImplementation(streamed({ dockerfile: 'FROM node', name: 'x' }, { partials: [{ name: 'x' }] }));
    const res = mockRes();

    await stream(mockReq(), res);

    expect(mockStreamPluginConfig).toHaveBeenCalledWith(expect.objectContaining({ similarPlugins: SIMILAR }), expect.anything());
    const done = res.write.mock.calls
      .map((c: any[]) => c[0] as string)
      .find((line: string) => line.includes('"type":"done"'));
    expect(done).toBeDefined();
    const event = JSON.parse(done!.replace(/^data: /, ''));
    expect(event.data.similarPlugins).toEqual(SIMILAR);
    expect(event.data.dockerfile).toBe('FROM node');
    // The final Dockerfile is checked against the catalog rules; violations ride the done event.
    expect(event.data.dockerfileViolations).toEqual(['Dockerfile: the final stage sets no USER']);
    // Who served it and what it cost ride the done event too.
    expect(event.data).toEqual(expect.objectContaining({ usage: USAGE, servedBy: SERVED_BY, promptVersion: 'plugin-generate@99' }));
    // The single-use id the outcome is reported under: plugin-generate, this org + user.
    const { getAiDraftStore } = await import('@pipeline-builder/api-core');
    expect((await getAiDraftStore().redeem(event.data.draftId, { orgId: 'org-1', userId: 'user-9', feature: 'agent' })).verdict).toBe('invalid');
    // Bound at issue to the prompt that drafted it (ai_draft_outcomes_total{prompt_version}).
    expect(await getAiDraftStore().redeem(event.data.draftId, { orgId: 'org-1', userId: 'user-9', feature: 'plugin-generate' }))
      .toEqual({ verdict: 'ok', labels: { promptVersion: 'plugin-generate@99' } });
  });
});

describe('POST /generate — BYOK spends no aiCalls unit', () => {
  const handler = getHandler('post', '/generate');
  beforeEach(() => { jest.clearAllMocks(); });

  it.each(['org', 'request'])('a %s key reserves nothing and audits the slot as waived', async (keySource) => {
    mockResolveOrgModelSelection.mockResolvedValueOnce({ ...SELECTION, keySource });
    mockGeneratePluginConfig.mockResolvedValue(generated());
    await handler(mockReq(), mockRes());
    expect(mockReserveQuota).not.toHaveBeenCalled();
    expect(mockDecrementQuota).not.toHaveBeenCalled();
    expect(auditRows()[0].details).toEqual(expect.objectContaining({ quota: { type: 'aiCalls', slot: 'waived', waived: 'byok', amount: 0 } }));
  });
});

describe('Platform model selection on the plugin routes', () => {
  beforeEach(() => { jest.clearAllMocks(); });

  it('GET /providers answers the providers, the Platform model default and its window', async () => {
    const window = { state: 'open', message: null, resumesAt: null, closesAt: '2026-12-14T22:00:00.000Z' };
    const def = { provider: 'platform-bedrock', model: 'us.anthropic.claude-haiku-5-5', backend: 'bedrock', window };
    mockGetAvailableProviders.mockReturnValueOnce([{ id: 'platform-bedrock', name: 'Platform model (Amazon Bedrock)', models: [] }]);
    mockPlatformDefault.mockReturnValueOnce(def);
    mockPlatformModelWindow.mockReturnValueOnce(window);
    const res = mockRes();
    await getHandler('get', '/providers')(mockReq(), res);
    expect(res.json).toHaveBeenCalledWith({ success: true, data: { providers: [{ id: 'platform-bedrock', name: 'Platform model (Amazon Bedrock)', models: [] }], default: def, window } });
  });

  it.each(['/generate', '/generate/stream'])('%s forwards the body\'s providerRegion to model selection', async (path) => {
    (validateBody as jest.Mock<AnyFn>).mockReturnValueOnce({ ok: true, value: { prompt: 'make a linter', provider: 'amazon-bedrock', apiKey: 'k', providerRegion: 'eu-west-1' } });
    mockGeneratePluginConfig.mockResolvedValue(generated());
    mockStreamPluginConfig.mockImplementation(streamed({ name: 'x', dockerfile: 'FROM node' }));
    await getHandler('post', path)(mockReq(), mockRes());
    expect(mockResolveOrgModelSelection).toHaveBeenCalledWith(expect.objectContaining({ provider: 'amazon-bedrock', apiKey: 'k', region: 'eu-west-1' }));
  });

  it('audits a provider refusal behind the SDK\'s spent retries by the provider\'s status', async () => {
    const lastError = Object.assign(new Error('Too many requests'), { statusCode: 429 });
    mockGeneratePluginConfig.mockRejectedValueOnce(Object.assign(new Error('Failed after 3 attempts'), { name: 'AI_RetryError', lastError }));
    await getHandler('post', '/generate')(mockReq(), mockRes());
    expect(auditRows().at(-1).details.errorCode).toBe('provider_429');
  });

  it.each(['/generate', '/generate/stream'])('%s hands handleAIError whose key failed, undefined before resolution', async (path) => {
    mockGeneratePluginConfig.mockRejectedValueOnce(Object.assign(new Error('forbidden'), { statusCode: 403 }));
    mockStreamPluginConfig.mockImplementationOnce(() => { throw Object.assign(new Error('forbidden'), { statusCode: 403 }); });
    await getHandler('post', path)(mockReq(), mockRes());
    expect(handleAIError).toHaveBeenLastCalledWith(expect.anything(), expect.any(Error), expect.any(String), 'platform');

    mockResolveOrgModelSelection.mockRejectedValueOnce(Object.assign(new Error('choose an AI provider and key'), { code: 'AI_PROVIDER_REQUIRED', statusCode: 409 }));
    await getHandler('post', path)(mockReq(), mockRes());
    expect(handleAIError).toHaveBeenLastCalledWith(expect.anything(), expect.any(Error), expect.any(String), undefined);
  });
});

// POST /generate answers once the whole model call is done; the server-wide 25s
// deadline would answer 503 while a slower model is still working.
describe('AI route deadline', () => {
  const layerFor = (path: string) => (router as any).stack.find((l: any) => l.route?.path === path && l.route?.methods.post);

  it('gives POST /generate the AI route deadline and leaves the stream on its own', () => {
    const generate = layerFor('/generate').route.stack.map((l: any) => l.handle);
    expect(deadlineLayers.find((d) => generate.includes(d.handle))?.ms).toBe(135_000);
    const stream = layerFor('/generate/stream').route.stack.map((l: any) => l.handle);
    expect(deadlineLayers.some((d) => stream.includes(d.handle))).toBe(false);
  });
});

describe('PIPE-4/13/18: body schema, the violation count on the stream row, usage on a failed settle', () => {
  const flush = () => new Promise((r) => setImmediate(r));

  beforeEach(() => {
    jest.clearAllMocks();
    mockGetServiceAuthHeader.mockReturnValue(SERVICE_TOKEN);
    mockReserveQuota.mockResolvedValue({ exceeded: false, quota: { type: 'aiCalls', limit: 100, used: 1, remaining: 99, resetAt: '2026-08-01T00:00:00Z' } });
    mockFindSimilarPlugins.mockResolvedValue(SIMILAR);
    (initSSEStream as jest.Mock<AnyFn>).mockImplementation(sseFor(false) as AnyFn);
  });

  it('both routes validate with the plugin body schema, which refuses a pipeline-only previousConfig', async () => {
    const { AIGeneratePluginBodySchema } = await import('@pipeline-builder/api-core');
    mockGeneratePluginConfig.mockResolvedValue(generated());
    mockStreamPluginConfig.mockImplementation(streamed({ dockerfile: 'FROM node\nUSER 1000:1000', name: 'x' }));
    await getHandler('post', '/generate')(mockReq(), mockRes());
    await getHandler('post', '/generate/stream')(mockReq(), mockRes());
    expect((validateBody as jest.Mock<AnyFn>).mock.calls.map((c) => c[1])).toEqual([AIGeneratePluginBodySchema, AIGeneratePluginBodySchema]);
    expect(AIGeneratePluginBodySchema.safeParse({ prompt: 'make a linter', previousConfig: { stages: [] } }).success).toBe(false);
  });

  it('a completed stream records how many Dockerfile rules its answer broke, as the JSON route does', async () => {
    mockStreamPluginConfig.mockImplementation(streamed({ dockerfile: 'FROM node', name: 'x' }));
    await getHandler('post', '/generate/stream')(mockReq(), mockRes());
    expect(auditRows().at(-1)).toEqual(expect.objectContaining({ outcome: 'success', details: expect.objectContaining({ dockerfileViolations: 1 }) }));
  });

  it('an answer the provider produced but that failed parsing still reports the tokens it spent', async () => {
    const invalid = Object.assign(new Error('cut off at the output cap'), { code: 'AI_OUTPUT_INVALID' });
    mockGeneratePluginConfig.mockImplementation(async (_req: unknown, call: { onUsage?: (u: Promise<unknown>) => void }) => {
      call.onUsage?.(Promise.resolve(USAGE));
      throw invalid;
    });
    await getHandler('post', '/generate')(mockReq(), mockRes());
    await flush();
    const row = auditRows().at(-1);
    expect(row.outcome).toBe('failure');
    expect(row.details.ai.tokens).toEqual(USAGE);
  });

  it('a stream the client abandoned after the send reports the tokens the provider counted', async () => {
    (initSSEStream as jest.Mock<AnyFn>).mockImplementation(sseFor(true) as AnyFn);
    mockStreamPluginConfig.mockImplementation((_req: unknown, call: { onUsage?: (u: Promise<unknown>) => void }) => {
      const s = streamed({ dockerfile: 'FROM node', name: 'x' })();
      call.onUsage?.(s.usage);
      return s;
    });
    await getHandler('post', '/generate/stream')(mockReq(), mockRes());
    await flush();
    const row = auditRows().at(-1);
    expect(row.details.aborted).toBe(true);
    expect(row.details.ai.tokens).toEqual(USAGE);
  });
});
