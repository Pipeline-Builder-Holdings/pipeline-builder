// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Tests for routes/ask (read-only "Ask" agent).
 *
 * Focus: each turn reserves one `aiCalls` slot with a SERVICE-minted auth header
 * (the quota `/increment` endpoint rejects user principals), a completed answer
 * keeps the slot, a failure refunds it, and the stream emits sources → tokens →
 * done. The grounding/answer logic itself is covered in `@pipeline-builder/ai-core`.
 */

import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { stubModule } from '@pipeline-builder/api-core/testing';
import { aiRequestMetricsOver } from './helpers/ai-request-metrics.js';
import { joinedWindow } from './helpers/answer-window.js';
import { apiCoreMock } from './helpers/mock-api-core.js';

// -- Mocks (before imports) ---------------------------------------------------

const SERVICE_TOKEN = 'Bearer service-minted-token';

const mockFetchOrgAIAccess = jest.fn<(...a: any[]) => any>();
/** The route logger: a failure is logged by its bounded code, never the provider's text. */
const mockLogger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
/** Tagged gates, so a test can read where they sit in a route's chain. */
const featureGate = (_req: unknown, _res: unknown, next: () => void) => next();
const orgAIGate = (_req: unknown, _res: unknown, next: () => void) => next();
const actualApiCore = jest.requireActual('@pipeline-builder/api-core') as { AIDisabledError: new () => Error };
/** The Platform model's window (ai-core's own behaviour is its platform-model-window suite). */
const ALWAYS_ON = { state: 'always-on', message: null, resumesAt: null, closesAt: null };
const mockPlatformModelWindow = jest.fn<(...a: any[]) => any>(() => ALWAYS_ON);
/** Ask's own window (ai-core `askWindow`; its behaviour is ai-core's schedule suite). */
const mockAskWindow = jest.fn<(...a: any[]) => any>(() => ALWAYS_ON);
const ASK_CLOSED = { state: 'closed', message: 'Ask runs 08:00-17:00 EST on Wednesday and Friday, and is off right now; back Wednesday at 08:00', resumesAt: '2026-12-16T13:00:00.000Z', closesAt: null };
const mockPlanHowTo = jest.fn<(...a: any[]) => any>(() => ({ messages: [], sources: [] }));
const mockStreamHowTo = jest.fn<(...a: any[]) => any>();

jest.unstable_mockModule('@pipeline-builder/ai-core', () => stubModule('@pipeline-builder/ai-core', {
  AI_ROUTE_TIMEOUT_MS: 135_000,
  platformModelWindow: (...a: unknown[]) => mockPlatformModelWindow(...a),
  askWindow: (...a: unknown[]) => mockAskWindow(...a),
  askAnswerWindow: (now: unknown) => joinedWindow(mockAskWindow(now), mockPlatformModelWindow(now)),
  resolveOrgModelSelection: jest.fn(async () => ({ model: { id: 'model' }, provider: 'anthropic', modelId: 'claude-sonnet-5-5', keySource: 'platform' })),
  resolveModelSelection: jest.fn(() => ({ model: { id: 'model' }, provider: 'anthropic', modelId: 'claude-sonnet-5-5', keySource: 'platform' })),
  // Per-call helpers, reduced to pass-throughs (their behaviour is ai-core's suite).
  aiCallSettings: (o: { signal?: AbortSignal; maxOutputTokens?: number }) => ({ abortSignal: o.signal, maxOutputTokens: o.maxOutputTokens, maxRetries: 2 }),
  planHowTo: (...a: unknown[]) => mockPlanHowTo(...a),
  aiUsageAuditDetails: (sel: { provider: string; modelId: string; keySource: string }, extra: { quotaSlot?: string; promptVersion?: string }) => ({ provider: sel.provider, model: sel.modelId, keySource: sel.keySource, quotaSlot: extra.quotaSlot, promptVersion: extra.promptVersion }),
  tokenUsage: () => ({ inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 }),
  cachedSystemPrompt: (prompt: string) => ({ role: 'system', content: prompt }),
  ASK_HOWTO_PROMPT_VERSION: 'ask-howto@test',
  streamHowTo: mockStreamHowTo,
  getProviderModels: jest.fn(() => [{ id: 'claude-sonnet-5', name: 'Claude Sonnet 5' }]),
}));

const mockGetServiceAuthHeader = jest.fn<(...a: any[]) => string>(() => SERVICE_TOKEN);
const mockReserveQuota = jest.fn<(...a: any[]) => any>(() =>
  Promise.resolve({ exceeded: false, quota: { type: 'aiCalls', limit: 100, used: 1, remaining: 99, resetAt: '2026-09-01T00:00:00Z' } }));
const mockDecrementQuota = jest.fn();

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  recordAudit: (event: unknown) => auditRecord(event, 'ask-agent'),
  createLogger: () => mockLogger,
  getServiceAuthHeader: mockGetServiceAuthHeader,
  reserveQuota: mockReserveQuota,
  decrementQuota: mockDecrementQuota,
  errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  // Route-table gate declarations on the ask routes (the real behaviour is
  // covered by the route-coverage test + api-core's own gate tests).
  requirePermission: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  audited: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  requireFeature: () => featureGate,
  requireOrgAIEnabled: orgAIGate,
  // The switch-only reads ask-agent uses; the access mock's `aiEnabled` drives them.
  fetchOrgAISwitch: async (orgId: string) => (await mockFetchOrgAIAccess(orgId)).aiEnabled,
  assertOrgAISwitchOn: async (orgId: string) => {
    const access = await mockFetchOrgAIAccess(orgId);
    if (!access.aiEnabled) throw new actualApiCore.AIDisabledError();
  },
  initSSEStream: jest.fn((_req: unknown, res: { write: (s: string) => unknown }) => ({
    signal: new AbortController().signal,
    aborted: () => false,
    send: (e: unknown) => { res.write(`data: ${JSON.stringify(e)}\n\n`); },
    done: (e?: unknown) => { if (e !== undefined) res.write(`data: ${JSON.stringify(e)}\n\n`); res.write('data: [DONE]\n\n'); },
  })),
  sendBadRequest: jest.fn((res: any, msg: string) => res.status(400).json({ message: msg })),
  sendQuotaReserveDenied: jest.fn((res: any, _t: string, r: { unavailable?: boolean }) => res.status(r.unavailable ? 503 : 429).json({ message: r.unavailable ? 'quota unavailable' : 'quota exceeded' })),
  sendSuccess: jest.fn((res: any, code: number, data?: any) => res.status(code).json({ success: true, data })),
  handleAIError: jest.fn((res: any, err: unknown) => res.status(502).json({ message: err instanceof Error ? err.message : String(err) })),
}));

/** The docs index — read AFTER the reservation and BEFORE the send, so its failure is the pre-send case. */
const mockGetDocsIndex = jest.fn<AnyFn>(async () => ({ search: () => [], size: 3 }));
const OPERATOR_DOCS = new Set(['environment-variables.md']);
jest.unstable_mockModule('../src/services/docs-index.js', () => ({
  getDocsIndex: (...a: unknown[]) => mockGetDocsIndex(...a),
  OPERATOR_DOCS,
}));

const auditRecord = jest.fn();

// The REAL reservation helper (its api-core calls hit this file's api-core mock).
let realWithAiCallReservation: (...a: any[]) => unknown;
let realReserveAiCallSlot: (...a: any[]) => unknown;
const mockIncCounter = jest.fn<(...a: any[]) => void>();
const mockObserve = jest.fn<(...a: any[]) => void>();
/** Options each `rateLimitByOrg` limiter was built with, and the middleware it returned. */
const limiters: Array<{ opts: Record<string, unknown>; mw: unknown }> = [];
/** Every extendRequestTimeout(ms) the routes asked for: the middleware, tagged with its ms. */
const deadlineLayers: Array<{ ms: number; handle: (req: unknown, res: unknown, next: () => void) => void }> = [];
jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', {
  ...aiRequestMetricsOver({ incCounter: (...a: [string, Record<string, string>, number?]) => mockIncCounter(...a), observe: (...a: [string, Record<string, string>, number]) => mockObserve(...a) }),
  rateLimitByOrg: (opts: Record<string, unknown>) => {
    const mw = (_req: unknown, _res: unknown, next: () => void) => next();
    limiters.push({ opts, mw });
    return mw;
  },
  extendRequestTimeout: (ms: number) => {
    const handle = (_req: unknown, _res: unknown, next: () => void) => next();
    deadlineLayers.push({ ms, handle });
    return handle;
  },
  withAiCallReservation: (...a: any[]) => realWithAiCallReservation(...a),
  reserveAiCallSlot: (...a: any[]) => realReserveAiCallSlot(...a),
  withRoute: (handler: Function) => async (req: any, res: any) => {
    const ctx = req.context;
    const orgId = ctx.identity.orgId?.toLowerCase() || '';
    if (!orgId) return res.status(400).json({ message: 'Organization ID is required' });
    await handler({ req, res, ctx, orgId, userId: ctx.identity.userId || '' });
  },
  incCounter: mockIncCounter,
  observe: mockObserve,
}));

jest.unstable_mockModule('@pipeline-builder/pipeline-core', () => stubModule('@pipeline-builder/pipeline-core', {
  CoreConstants: { SSE_STREAM_TIMEOUT_MS: 300000 },
}));

({ withAiCallReservation: realWithAiCallReservation, reserveAiCallSlot: realReserveAiCallSlot } = await import('@pipeline-builder/api-server/lib/api/ai-call-reservation.js'));
const { createAskRoutes } = await import('../src/routes/ask.js');
const { AGENT_PROMPT_VERSION } = await import('../src/services/agent-prompt.js');
const ai = await import('@pipeline-builder/ai-core') as unknown as { resolveModelSelection: jest.Mock<AnyFn>; resolveOrgModelSelection: jest.Mock<AnyFn> };

// -- Helpers ------------------------------------------------------------------

const mockQuotaService = { increment: jest.fn(), reserve: jest.fn(), decrement: jest.fn() } as any;
const router = createAskRoutes(mockQuotaService);

/** Return the terminal (withRoute) handler for a route — skips requireFeature. */
function getHandler(method: string, path: string) {
  const layer = (router as any).stack.find((l: any) => l.route?.path === path && l.route?.methods[method]);
  if (!layer) throw new Error(`No handler for ${method.toUpperCase()} ${path}`);
  const stack = layer.route.stack;
  return stack[stack.length - 1].handle;
}

function mockReq(body: unknown): any {
  return {
    body,
    headers: { authorization: 'Bearer USER-BEARER-tok' },
    context: { identity: { orgId: 'ORG-1', userId: 'user-9' }, log: jest.fn(), requestId: 'req-1' },
  };
}

function mockRes(): any {
  const res: any = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  res.write = jest.fn().mockReturnValue(true);
  res.end = jest.fn().mockReturnValue(res);
  res.on = jest.fn().mockReturnValue(res);
  res.writableFinished = false;
  return res;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockPlatformModelWindow.mockReturnValue(ALWAYS_ON);
  mockAskWindow.mockReturnValue(ALWAYS_ON);
  mockPlanHowTo.mockImplementation(() => ({ messages: [], sources: [] }));
  mockFetchOrgAIAccess.mockResolvedValue({ aiEnabled: true, providers: [] });
  mockGetServiceAuthHeader.mockReturnValue(SERVICE_TOKEN);
  mockReserveQuota.mockResolvedValue({ exceeded: false, quota: { type: 'aiCalls', limit: 100, used: 1, remaining: 99, resetAt: '2026-09-01T00:00:00Z' } });
});

/** The provider responds with `text` (the non-stream route collects the stream). */
function answersWith({ text, sources }: { text: string; sources: unknown[] }) {
  mockStreamHowTo.mockReturnValue({
    sources,
    events: (async function* () { yield { type: 'provider-responded' }; yield { type: 'text', text }; })(),
  });
}

/** The provider call fails before it ever responded (bad key, 5xx, network). */
/** The request was sent, and the provider failed before it produced anything. */
function failsBeforeProvider(err: Error) {
  mockStreamHowTo.mockReturnValue({ sources: [], events: (async function* () { throw err; })() });
}

/** The turn fails BEFORE the request is sent (the docs index read after the reservation). */
function failsBeforeSend(err: Error) {
  mockGetDocsIndex.mockRejectedValueOnce(err);
}

// -- Tests --------------------------------------------------------------------

describe('GET /ask-agent/availability', () => {
  const availability = async () => {
    const res = mockRes();
    await getHandler('get', '/availability')(mockReq(undefined), res);
    return res.json.mock.calls[0]?.[0]?.data;
  };

  it('says the assistant is off when the org switched AI off', async () => {
    mockFetchOrgAIAccess.mockResolvedValue({ aiEnabled: false, providers: [] });
    expect(await availability()).toMatchObject({ available: false, reason: 'disabled' });
  });

  it('available while the Platform model is; with it disabled, help topics only — an org key never makes Ask available', async () => {
    mockFetchOrgAIAccess.mockResolvedValue({ aiEnabled: true, providers: [] });
    expect(await availability()).toEqual({ available: true });
    mockPlatformModelWindow.mockReturnValue({ state: 'disabled', message: 'This platform has no model of its own — choose an AI provider and key.', resumesAt: null, closesAt: null });
    mockFetchOrgAIAccess.mockResolvedValue({ aiEnabled: true, providers: ['openai'] });
    const answer = await availability();
    expect(answer).toEqual({ available: false, reason: 'platform-model-disabled', message: expect.stringMatching(/help topics/) });
    // Never the generic "choose an AI provider and key": Ask takes no provider.
    expect(answer.message).not.toMatch(/provider|key/i);
  });

  it('never reads the aiCalls quota: the panel\'s own quota read says that', async () => {
    mockQuotaService.check = jest.fn(async () => ({ allowed: false, limit: 100, used: 100, remaining: 0, resetAt: '2026-12-31T00:00:00Z', unlimited: false }));
    try {
      expect(await availability()).toEqual({ available: true });
      expect(mockQuotaService.check).not.toHaveBeenCalled();
    } finally {
      delete mockQuotaService.check;
    }
  });

  it('the Platform model outside its window → scheduled-off with resumesAt, help topics only', async () => {
    mockPlatformModelWindow.mockReturnValue({ state: 'closed', message: 'The platform model runs 07:45-17:00 EST and is off right now; back at 07:45', resumesAt: '2026-12-15T12:45:00.000Z', closesAt: null });
    mockFetchOrgAIAccess.mockResolvedValue({ aiEnabled: true, providers: ['openai'] });
    expect(await availability()).toEqual({
      available: false,
      reason: 'scheduled-off',
      message: expect.stringMatching(/^The platform model runs 07:45-17:00 EST and is off right now; back at 07:45\..*help topics/),
      resumesAt: '2026-12-15T12:45:00.000Z',
    });
  });

  it('ignores a ?provider= query: the answer is the Platform model\'s state alone', async () => {
    mockPlatformModelWindow.mockReturnValue({ state: 'disabled', message: 'm', resumesAt: null, closesAt: null });
    const res = mockRes();
    await getHandler('get', '/availability')({ ...mockReq(undefined), query: { provider: 'amazon-bedrock' } }, res);
    expect(res.json.mock.calls[0]?.[0]?.data).toMatchObject({ available: false, reason: 'platform-model-disabled' });
  });

  it('outside Ask\'s own window → ask-scheduled-off with resumesAt', async () => {
    mockAskWindow.mockReturnValue(ASK_CLOSED);
    expect(await availability()).toEqual({
      available: false,
      reason: 'ask-scheduled-off',
      message: ASK_CLOSED.message,
      resumesAt: ASK_CLOSED.resumesAt,
    });
  });

  it('Ask closed outranks a Platform model that is closed', async () => {
    mockAskWindow.mockReturnValue(ASK_CLOSED);
    mockPlatformModelWindow.mockReturnValue({ state: 'closed', message: 'm', resumesAt: '2026-12-15T12:45:00.000Z', closesAt: null });
    expect(await availability()).toMatchObject({ available: false, reason: 'ask-scheduled-off' });
  });

  it('no Platform model outranks Ask\'s window: it is the deployment\'s setting, and no window brings Ask back without it', async () => {
    mockAskWindow.mockReturnValue(ASK_CLOSED);
    mockPlatformModelWindow.mockReturnValue({ state: 'disabled', message: 'm', resumesAt: null, closesAt: null });
    expect(await availability()).toMatchObject({ available: false, reason: 'platform-model-disabled' });
  });

  it('no Platform model is the deployment\'s setting: it outranks the org\'s switch, as on the question routes', async () => {
    mockPlatformModelWindow.mockReturnValue({ state: 'disabled', message: 'm', resumesAt: null, closesAt: null });
    mockFetchOrgAIAccess.mockResolvedValue({ aiEnabled: false, providers: [] });
    expect(await availability()).toMatchObject({ available: false, reason: 'platform-model-disabled' });
  });

  it('the Platform model\'s close is the edge when it comes first', async () => {
    mockAskWindow.mockReturnValue({ state: 'open', message: null, resumesAt: null, closesAt: '2026-12-16T22:00:00.000Z' });
    mockPlatformModelWindow.mockReturnValue({ state: 'open', message: null, resumesAt: null, closesAt: '2026-12-16T21:00:00.000Z' });
    expect(await availability()).toEqual({ available: true, closesAt: '2026-12-16T21:00:00.000Z' });
  });

  it('the org\'s AI switch outranks Ask\'s window', async () => {
    mockAskWindow.mockReturnValue(ASK_CLOSED);
    mockFetchOrgAIAccess.mockResolvedValue({ aiEnabled: false, providers: [] });
    expect(await availability()).toMatchObject({ available: false, reason: 'disabled' });
  });

  it('inside a scheduled Ask window says when it closes, so the panel can re-read at the edge', async () => {
    mockAskWindow.mockReturnValue({ state: 'open', message: null, resumesAt: null, closesAt: '2026-12-16T22:00:00.000Z' });
    expect(await availability()).toEqual({ available: true, closesAt: '2026-12-16T22:00:00.000Z' });
    mockAskWindow.mockReturnValue(ALWAYS_ON);
    expect(await availability()).toEqual({ available: true });
  });

  it('inside Ask\'s window the Platform model\'s window still applies', async () => {
    mockAskWindow.mockReturnValue({ state: 'open', message: null, resumesAt: null, closesAt: '2026-12-16T22:00:00.000Z' });
    mockPlatformModelWindow.mockReturnValue({ state: 'closed', message: 'm', resumesAt: '2026-12-15T12:45:00.000Z', closesAt: null });
    expect(await availability()).toMatchObject({ available: false, reason: 'scheduled-off' });
  });

  it('predicts from the Platform model when the org settings cannot be read', async () => {
    mockFetchOrgAIAccess.mockRejectedValue(new Error('platform down'));
    expect(await availability()).toEqual({ available: true });
  });
  it('is capped per USER by its own limiter, ahead of the handler', () => {
    const limiter = limiters.find((l) => l.opts.name === 'ask-availability');
    expect(limiter?.opts).toMatchObject({ keyBy: 'user', max: 30, windowMs: 60_000 });
    const layer = (router as any).stack.find((l: any) => l.route?.path === '/availability' && l.route?.methods.get);
    const chain = layer.route.stack.map((s: any) => s.handle);
    expect(chain).toContain(limiter!.mw);
    expect(chain.indexOf(limiter!.mw)).toBeLessThan(chain.length - 1);
  });
});

describe('route chains', () => {
  const chainOf = (method: string, path: string) => (router as any).stack
    .find((l: any) => l.route?.path === path && l.route?.methods[method]).route.stack.map((l: any) => l.handle);
  const askLimiter = () => limiters.find((l) => l.opts.name === 'ask')!.mw;

  it.each(['/', '/stream'])('POST %s draws the org\'s question bucket only AFTER the entitlement check', (path) => {
    const chain = chainOf('post', path);
    expect(chain.indexOf(askLimiter())).toBeGreaterThan(chain.indexOf(featureGate));
    expect(chain.indexOf(featureGate)).toBeGreaterThanOrEqual(0);
  });

  it.each(['/', '/stream'])('POST %s reads the org\'s AI switch in the turn, in the probe\'s precedence — not in a gate ahead of it', (path) => {
    expect(chainOf('post', path)).not.toContain(orgAIGate);
  });

  it('POST /feedback is capped per USER', () => {
    const limiter = limiters.find((l) => l.opts.name === 'ask-feedback');
    expect(limiter?.opts).toMatchObject({ keyBy: 'user', windowMs: 60_000 });
    expect(chainOf('post', '/feedback')).toContain(limiter!.mw);
  });
});

describe('POST /ask-agent', () => {
  it('gives the JSON answer the AI route deadline and leaves the stream on its own', () => {
    const chainOf = (path: string) => (router as any).stack
      .find((l: any) => l.route?.path === path && l.route?.methods.post).route.stack.map((l: any) => l.handle);
    const json = chainOf('/');
    expect(deadlineLayers.find((d) => json.includes(d.handle))?.ms).toBe(135_000);
    const stream = chainOf('/stream');
    expect(deadlineLayers.some((d) => stream.includes(d.handle))).toBe(false);
  });

  const handler = getHandler('post', '/');

  it('reserves aiCalls with a SERVICE-minted header, not the user bearer', async () => {
    answersWith({ text: 'answer', sources: [{ id: 'deployment.md#x' }] });
    await handler(mockReq({ query: 'how do I deploy' }), mockRes());

    expect(mockGetServiceAuthHeader).toHaveBeenCalledWith({ serviceName: 'ask-agent', orgId: 'org-1', role: 'member' });
    expect(mockReserveQuota).toHaveBeenCalledWith(mockQuotaService, 'org-1', 'aiCalls', SERVICE_TOKEN, 1, expect.objectContaining({ keySource: 'platform' }));
    expect(mockReserveQuota).not.toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.anything(), 'Bearer USER-BEARER-tok');
    expect(mockStreamHowTo).toHaveBeenCalled();
  });

  it('audits an ask.query turn with safe metadata (no raw query) on success', async () => {
    answersWith({ text: 'answer', sources: [{ id: 'deployment.md#x' }] });
    await handler(mockReq({ query: 'how do I deploy my app' }), mockRes());

    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'ask.query',
        orgId: 'org-1',
        outcome: 'success',
        details: expect.objectContaining({ queryLength: 'how do I deploy my app'.length, sources: 1, streamed: false }),
      }),
      'ask-agent',
    );
    expect(JSON.stringify(auditRecord.mock.calls[0]?.[0])).not.toContain('how do I deploy my app');
  });

  it('records the RESOLVED provider/model and the kept aiCalls slot on the audit row', async () => {
    answersWith({ text: 'answer', sources: [] });
    await handler(mockReq({ query: 'how do I deploy my app' }), mockRes());
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({
          // The shared AI usage block: who answered, whose key, the prompt version.
          ai: expect.objectContaining({ provider: 'anthropic', model: 'claude-sonnet-5-5', keySource: 'platform', quotaSlot: 'kept', promptVersion: 'ask-howto@test' }),
          quota: { type: 'aiCalls', slot: 'kept', amount: 1, used: 1, limit: 100 },
        }),
      }),
      'ask-agent',
    );
  });

  it('records a REFUNDED slot when the turn failed before the request was sent', async () => {
    failsBeforeSend(new Error('docs index unavailable'));
    await handler(mockReq({ query: 'anything here' }), mockRes());
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: 'failure', details: expect.objectContaining({ quota: expect.objectContaining({ slot: 'refunded' }) }) }),
      'ask-agent',
    );
  });

  it('audits an ask.query failure when answering throws', async () => {
    failsBeforeProvider(new Error('LLM down'));
    await handler(mockReq({ query: 'anything here' }), mockRes());
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'ask.query', outcome: 'failure' }),
      'ask-agent',
    );
  });

  it('rejects an empty query without reserving quota', async () => {
    const res = mockRes();
    await handler(mockReq({ query: '   ' }), res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(mockReserveQuota).not.toHaveBeenCalled();
    expect(mockStreamHowTo).not.toHaveBeenCalled();
  });

  it('returns 429 (not 403) when the org is at its aiCalls cap', async () => {
    mockReserveQuota.mockResolvedValueOnce({ exceeded: true, quota: { type: 'aiCalls', limit: 1, used: 1, remaining: 0, resetAt: '2026-09-01T00:00:00Z' } });
    const res = mockRes();
    await handler(mockReq({ query: 'hi there friend' }), res);
    expect(res.status).toHaveBeenCalledWith(429);
    expect(mockStreamHowTo).not.toHaveBeenCalled();
  });

  it('a turn the aiCalls reservation refused is audited and metered', async () => {
    mockReserveQuota.mockResolvedValueOnce({ exceeded: true, quota: { type: 'aiCalls', limit: 1, used: 1, remaining: 0, resetAt: '2026-09-01T00:00:00Z' } });
    await handler(mockReq({ query: 'hi there friend' }), mockRes());
    expect(auditRecord).toHaveBeenCalledTimes(1);
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'ask.query', outcome: 'failure', details: expect.objectContaining({ errorCode: 'QUOTA_EXCEEDED', quota: expect.objectContaining({ slot: 'refunded' }) }) }),
      'ask-agent',
    );
    expect(mockIncCounter).toHaveBeenCalledWith('ai_requests_total', expect.objectContaining({ route: 'howto', outcome: 'quota_denied' }));
  });

  it('a quota service that cannot be reached is audited with its own code', async () => {
    mockReserveQuota.mockResolvedValueOnce({ exceeded: true, unavailable: true, quota: { type: 'aiCalls', limit: 0, used: 0, remaining: 0, resetAt: '2026-09-01T00:00:00Z' } });
    await handler(mockReq({ query: 'hi there friend' }), mockRes());
    expect(auditRecord).toHaveBeenCalledWith(expect.objectContaining({ details: expect.objectContaining({ errorCode: 'SERVICE_UNAVAILABLE' }) }), 'ask-agent');
  });

  it('logs a failure by its bounded code, never the provider\'s text', async () => {
    failsBeforeProvider(Object.assign(new Error('Failed after 3 attempts. Last error: MARKER-echo of the prompt'), { statusCode: 500 }));
    await handler(mockReq({ query: 'how do I deploy' }), mockRes());
    expect(mockLogger.error).toHaveBeenCalledWith('Ask how-to failed', expect.objectContaining({ code: expect.any(String), errorClass: 'Error' }));
    expect(JSON.stringify(mockLogger.error.mock.calls)).not.toContain('MARKER');
  });

  it('keeps the slot when a failure happens AFTER the provider answered', async () => {
    answersWith({ text: 'answer', sources: [] });
    // The success audit throws after the (paid) provider round-trip completed.
    auditRecord.mockImplementationOnce(() => { throw new Error('audit sink exploded'); });
    await handler(mockReq({ query: 'how do I deploy' }), mockRes());
    expect(mockDecrementQuota).not.toHaveBeenCalled();
  });

  it('KEEPS the slot when the provider responded and THEN failed (a paid call)', async () => {
    mockStreamHowTo.mockReturnValue({
      sources: [],
      events: (async function* () { yield { type: 'provider-responded' }; yield { type: 'text', text: 'part' }; throw new Error('socket hang up'); })(),
    });
    await handler(mockReq({ query: 'how do I deploy' }), mockRes());
    expect(mockDecrementQuota).not.toHaveBeenCalled();
  });

  it('returns the collected answer text + sources', async () => {
    answersWith({ text: 'the answer', sources: [{ id: 'a.md' }] });
    const res = mockRes();
    await handler(mockReq({ query: 'how do I deploy' }), res);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ data: { text: 'the answer', sources: [{ id: 'a.md' }] } }));
    expect(mockStreamHowTo).toHaveBeenCalledWith(expect.objectContaining({ maxOutputTokens: expect.any(Number) }));
  });

  it('refunds the slot when the turn fails before the send', async () => {
    failsBeforeSend(new Error('docs index unavailable'));
    await handler(mockReq({ query: 'how do I deploy' }), mockRes());
    expect(mockStreamHowTo).not.toHaveBeenCalled();
    expect(mockDecrementQuota).toHaveBeenCalledWith(
      mockQuotaService, 'org-1', 'aiCalls', SERVICE_TOKEN, expect.any(Function), 1, '2026-09-01T00:00:00Z',
      expect.objectContaining({ feature: 'ask', model: 'claude-sonnet-5-5', keySource: 'platform' }),
    );
  });

  it('KEEPS the slot when the provider fails after the send, before it responds', async () => {
    failsBeforeProvider(new Error('LLM down'));
    await handler(mockReq({ query: 'how do I deploy' }), mockRes());
    expect(mockDecrementQuota).not.toHaveBeenCalled();
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: 'failure', details: expect.objectContaining({ quota: expect.objectContaining({ slot: 'kept' }) }) }),
      'ask-agent',
    );
  });

  it.each([
    ['ABORTED', Object.assign(new Error('This operation was aborted'), { name: 'AbortError' })],
    ['TIMED OUT', Object.assign(new Error('The operation timed out'), { name: 'TimeoutError' })],
  ])('KEEPS the slot when the call is %s after the send', async (_label, error) => {
    failsBeforeProvider(error);
    await handler(mockReq({ query: 'how do I deploy' }), mockRes());
    expect(mockDecrementQuota).not.toHaveBeenCalled();
  });
});

describe('POST /ask-agent/stream', () => {
  const handler = getHandler('post', '/stream');

  it('emits sources, then tokens, then done — and keeps the reserved slot', async () => {
    mockStreamHowTo.mockReturnValue({
      sources: [{ id: 'deployment.md#alertmanager', title: 'Alertmanager' }],
      events: (async function* () {
        yield { type: 'provider-responded' };
        yield { type: 'text', text: 'grounded ' };
        yield { type: 'text', text: 'answer' };
      })(),
    });

    const res = mockRes();
    await handler(mockReq({ query: 'wire alertmanager for incidents' }), res);

    const frames = res.write.mock.calls.map((c: any[]) => String(c[0]));
    expect(frames.some((f: string) => f.includes('"type":"sources"') && f.includes('alertmanager'))).toBe(true);
    expect(frames.some((f: string) => f.includes('"type":"token"') && f.includes('grounded'))).toBe(true);
    expect(frames.some((f: string) => f.includes('"type":"done"'))).toBe(true);
    expect(frames.some((f: string) => f.includes('[DONE]'))).toBe(true);
    // Completed stream keeps the slot (provider round-trip already incurred).
    expect(mockDecrementQuota).not.toHaveBeenCalled();
    expect(res.end).toHaveBeenCalled();
  });

  it('keeps the slot + reports an error when the provider fails after the send, before it responds', async () => {
    mockStreamHowTo.mockReturnValue({
      sources: [],
      events: (async function* () { throw new Error('invalid api key'); })(),
    });
    const res = mockRes();
    await handler(mockReq({ query: 'wire alertmanager for incidents' }), res);

    const frames = res.write.mock.calls.map((c: any[]) => String(c[0]));
    expect(frames.some((f: string) => f.includes('[DONE]'))).toBe(false);
    expect(mockDecrementQuota).not.toHaveBeenCalled();
    expect(auditRecord).toHaveBeenCalledWith(expect.objectContaining({ action: 'ask.query', outcome: 'failure' }), 'ask-agent');
  });

  it('refunds when the stream turn fails BEFORE the send', async () => {
    failsBeforeSend(new Error('docs index unavailable'));
    await handler(mockReq({ query: 'wire alertmanager for incidents' }), mockRes());
    expect(mockStreamHowTo).not.toHaveBeenCalled();
    expect(mockDecrementQuota).toHaveBeenCalledTimes(1);
  });

  it('keeps the slot when the stream call TIMES OUT after the send', async () => {
    failsBeforeProvider(Object.assign(new Error('The operation timed out'), { name: 'TimeoutError' }));
    await handler(mockReq({ query: 'wire alertmanager for incidents' }), mockRes());
    expect(mockDecrementQuota).not.toHaveBeenCalled();
  });

  it('keeps the slot when the stream fails AFTER the first token', async () => {
    mockStreamHowTo.mockReturnValue({
      sources: [],
      events: (async function* () {
        yield { type: 'provider-responded' };
        yield { type: 'text', text: 'partial' };
        throw new Error('socket hang up');
      })(),
    });
    await handler(mockReq({ query: 'wire alertmanager for incidents' }), mockRes());
    expect(mockDecrementQuota).not.toHaveBeenCalled();
  });
});

// -- Impersonation: no aiCalls unit -------------------------------------------

describe('POST /ask-agent — a call that spends no aiCalls unit', () => {
  const handler = getHandler('post', '/');
  const usageReport = jest.fn<(...a: any[]) => Promise<void>>(async () => undefined);

  beforeEach(() => { mockQuotaService.reportUsage = usageReport; usageReport.mockClear(); });

  it('an impersonation session reserves nothing (the turn is still audited)', async () => {
    answersWith({ text: 'answer', sources: [] });
    await handler({ ...mockReq({ query: 'how do I deploy my app' }), user: { sub: 'user-9', impersonatorId: 'staff-1' } }, mockRes());
    expect(mockReserveQuota).not.toHaveBeenCalled();
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({ details: expect.objectContaining({ quota: expect.objectContaining({ slot: 'waived', waived: 'impersonation' }) }) }),
      'ask-agent',
    );
  });

  it('caps the TOTAL history a turn may resend', async () => {
    const res = mockRes();
    const history = Array.from({ length: 5 }, () => ({ role: 'user', content: 'x'.repeat(7_000) }));
    await handler(mockReq({ query: 'q', history }), res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(mockReserveQuota).not.toHaveBeenCalled();
  });
});

// -- Prompt planning, abort, metrics, the Platform model window ----------------

describe.each([['/'], ['/stream']])('POST /ask-agent%s — prompt planning, metrics and the Platform model window', (path) => {
  const route = path === '/' ? 'howto' : 'howto-stream';

  it('plans the prompt from the query and history, before the slot is spent', async () => {
    answersWith({ text: 'answer', sources: [] });
    await getHandler('post', path)(mockReq({ query: 'how do I deploy', history: [{ role: 'user', content: 'earlier' }] }), mockRes());
    expect(mockPlanHowTo).toHaveBeenCalledWith({ query: 'how do I deploy', index: expect.anything(), history: [{ role: 'user', content: 'earlier' }], excludeDocs: OPERATOR_DOCS });
    expect(mockStreamHowTo).toHaveBeenCalledWith(expect.objectContaining({ plan: expect.anything() }));
  });

  it('grounds a superadmin on the operator docs too; everyone else never', async () => {
    answersWith({ text: 'answer', sources: [] });
    await getHandler('post', path)({ ...mockReq({ query: 'how do I deploy' }), user: { sub: 'user-9', isSuperAdmin: true } }, mockRes());
    expect(mockPlanHowTo).toHaveBeenLastCalledWith(expect.objectContaining({ excludeDocs: undefined }));
    await getHandler('post', path)({ ...mockReq({ query: 'how do I deploy' }), user: { sub: 'user-9', isSuperAdmin: false } }, mockRes());
    expect(mockPlanHowTo).toHaveBeenLastCalledWith(expect.objectContaining({ excludeDocs: OPERATOR_DOCS }));
  });

  it('a refusal while planning is answered and REFUNDS the slot (nothing was sent)', async () => {
    const { AppError, ErrorCode } = await import('@pipeline-builder/api-core') as never as { AppError: new (...a: unknown[]) => Error; ErrorCode: Record<string, string> };
    mockPlanHowTo.mockImplementation(() => { throw new AppError(400, ErrorCode.VALIDATION_ERROR, 'The question is too long'); });
    const { handleAIError } = await import('@pipeline-builder/api-core') as unknown as { handleAIError: jest.Mock };
    await getHandler('post', path)(mockReq({ query: 'x' }), mockRes());
    expect(mockStreamHowTo).not.toHaveBeenCalled();
    expect(mockDecrementQuota).toHaveBeenCalledTimes(1);
    expect(handleAIError).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ statusCode: 400 }), expect.any(String), 'platform');
  });

  it('records the retrieval (hits, and an empty one) and the time to first token', async () => {
    mockPlanHowTo.mockImplementation(() => ({ messages: [], sources: [] }));
    answersWith({ text: 'answer', sources: [] });
    await getHandler('post', path)(mockReq({ query: 'how do I deploy' }), mockRes());
    expect(mockObserve).toHaveBeenCalledWith('ask_retrieval_hits', { route }, 0);
    expect(mockIncCounter).toHaveBeenCalledWith('ask_retrieval_empty_total', { route });
    expect(mockObserve).toHaveBeenCalledWith('ai_ttft_seconds', { route, provider: 'anthropic', model: 'claude-sonnet-5-5' }, expect.any(Number));
  });

  it('resolves the Platform model only: no provider, model or key reaches model selection', async () => {
    answersWith({ text: 'answer', sources: [] });
    await getHandler('post', path)(mockReq({ query: 'how do I deploy' }), mockRes());
    // The Platform model, named by nothing: never through the org-key resolver.
    expect(ai.resolveModelSelection).toHaveBeenCalledTimes(1);
    expect(ai.resolveModelSelection.mock.calls[0]?.[0]).toEqual({});
    expect(ai.resolveOrgModelSelection).not.toHaveBeenCalled();
    expect(mockIncCounter).toHaveBeenCalledWith('ai_requests_total', expect.objectContaining({ route, outcome: 'success', key_source: 'platform' }));
  });

  it.each([
    ['provider', 'anthropic'],
    ['model', 'claude-sonnet-5-5'],
    ['apiKey', 'k'.repeat(24)],
    ['providerRegion', 'eu-west-1'],
  ])('refuses a body naming %s with a 400 on that field, before resolving or reserving', async (field, value) => {
    const res = mockRes();
    await getHandler('post', path)(mockReq({ query: 'how do I deploy', [field]: value }), res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json.mock.calls[0]?.[0]?.message).toMatch(new RegExp(`^${field}: not accepted: the body takes only query and history`));
    expect(ai.resolveModelSelection).not.toHaveBeenCalled();
    expect(mockReserveQuota).not.toHaveBeenCalled();
    expect(mockStreamHowTo).not.toHaveBeenCalled();
  });

  it('the Platform model disabled → 503 ASK_DISABLED pointing at help topics, before resolving or reserving', async () => {
    mockPlatformModelWindow.mockReturnValue({ state: 'disabled', message: 'This platform has no model of its own — choose an AI provider and key.', resumesAt: null, closesAt: null });
    const { handleAIError } = await import('@pipeline-builder/api-core') as unknown as { handleAIError: jest.Mock };
    await getHandler('post', path)(mockReq({ query: 'how do I deploy' }), mockRes());
    expect(ai.resolveModelSelection).not.toHaveBeenCalled();
    expect(mockReserveQuota).not.toHaveBeenCalled();
    expect(mockStreamHowTo).not.toHaveBeenCalled();
    expect(handleAIError).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ statusCode: 503, code: 'ASK_DISABLED', message: expect.stringMatching(/help topics/) }), expect.any(String), undefined);
    // Told apart from an operator's ASK_AGENT_ENABLED=false on the metric only.
    expect(mockIncCounter).toHaveBeenCalledWith('ai_requests_total', expect.objectContaining({ route, outcome: 'ask_no_platform_model', key_source: 'unresolved' }));
  });

  it('the Platform model outside its window → 503 ASK_SCHEDULED_OFF with its resumesAt, before resolving or reserving', async () => {
    mockPlatformModelWindow.mockReturnValue({ state: 'closed', message: 'The platform model runs 07:45-17:00 EST and is off right now; back at 07:45', resumesAt: '2026-12-15T12:45:00.000Z', closesAt: null });
    const { handleAIError } = await import('@pipeline-builder/api-core') as unknown as { handleAIError: jest.Mock };
    await getHandler('post', path)(mockReq({ query: 'how do I deploy' }), mockRes());
    expect(ai.resolveModelSelection).not.toHaveBeenCalled();
    expect(mockReserveQuota).not.toHaveBeenCalled();
    expect(handleAIError).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ statusCode: 503, code: 'ASK_SCHEDULED_OFF', message: expect.stringMatching(/help topics/), details: { resumesAt: '2026-12-15T12:45:00.000Z' } }),
      expect.any(String),
      undefined,
    );
    expect(mockIncCounter).toHaveBeenCalledWith('ai_requests_total', expect.objectContaining({ route, outcome: 'ask_scheduled_off' }));
  });
});

describe.each([['/'], ['/stream']])('POST /ask-agent%s outside Ask\'s own window', (path) => {
  const route = path === '/' ? 'howto' : 'howto-stream';

  it('refuses with 503 ASK_SCHEDULED_OFF before resolving a model or reserving anything', async () => {
    mockAskWindow.mockReturnValue(ASK_CLOSED);
    const { handleAIError } = await import('@pipeline-builder/api-core') as unknown as { handleAIError: jest.Mock };
    await getHandler('post', path)(mockReq({ query: 'how do I deploy' }), mockRes());
    expect(ai.resolveModelSelection).not.toHaveBeenCalled();
    expect(mockReserveQuota).not.toHaveBeenCalled();
    expect(mockStreamHowTo).not.toHaveBeenCalled();
    expect(handleAIError).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ statusCode: 503, code: 'ASK_SCHEDULED_OFF', message: ASK_CLOSED.message, details: { resumesAt: ASK_CLOSED.resumesAt } }),
      expect.any(String),
      undefined,
    );
  });

  it('meters the refusal as outcome="ask_scheduled_off"', async () => {
    mockAskWindow.mockReturnValue(ASK_CLOSED);
    await getHandler('post', path)(mockReq({ query: 'how do I deploy' }), mockRes());
    expect(mockIncCounter).toHaveBeenCalledWith('ai_requests_total', expect.objectContaining({ route, outcome: 'ask_scheduled_off', key_source: 'unresolved' }));
  });

  it('answers while Ask\'s window is open', async () => {
    mockAskWindow.mockReturnValue({ state: 'open', message: null, resumesAt: null, closesAt: '2026-12-16T22:00:00.000Z' });
    answersWith({ text: 'answer', sources: [] });
    await getHandler('post', path)(mockReq({ query: 'how do I deploy' }), mockRes());
    expect(mockStreamHowTo).toHaveBeenCalled();
  });
});

describe.each([['/', 'howto'], ['/stream', 'howto-stream']])('POST %s — a failed turn says WHY, in the audit row and the metric', (path, route) => {
  it('records the bounded error code (a provider 429 is RATE_LIMIT_EXCEEDED), never the provider\'s text', async () => {
    failsBeforeProvider(Object.assign(new Error('ThrottlingException for org ORG-1'), { statusCode: 429 }));
    await getHandler('post', path)(mockReq({ query: 'how do I deploy' }), mockRes());
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'ask.query', outcome: 'failure', details: expect.objectContaining({ errorCode: 'RATE_LIMIT_EXCEEDED' }) }),
      'ask-agent',
    );
    expect(mockIncCounter).toHaveBeenCalledWith('ai_requests_total', expect.objectContaining({ route, outcome: 'error', code: 'RATE_LIMIT_EXCEEDED' }));
    expect(JSON.stringify(auditRecord.mock.calls)).not.toContain('ThrottlingException');
  });

  it('labels a success code="none"', async () => {
    answersWith({ text: 'answer', sources: [] });
    await getHandler('post', path)(mockReq({ query: 'how do I deploy' }), mockRes());
    expect(mockIncCounter).toHaveBeenCalledWith('ai_requests_total', expect.objectContaining({ route, outcome: 'success', code: 'none' }));
  });
});

describe.each([['/', 'howto'], ['/stream', 'howto-stream']])('POST %s — the org switched AI off', (path, route) => {
  it('refuses 403 AI_DISABLED before resolving or reserving, audited and metered ai_disabled', async () => {
    mockFetchOrgAIAccess.mockResolvedValue({ aiEnabled: false, providers: [] });
    const { handleAIError } = await import('@pipeline-builder/api-core') as unknown as { handleAIError: jest.Mock };
    await getHandler('post', path)(mockReq({ query: 'how do I deploy' }), mockRes());
    expect(ai.resolveModelSelection).not.toHaveBeenCalled();
    expect(mockReserveQuota).not.toHaveBeenCalled();
    expect(handleAIError).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ statusCode: 403, code: 'AI_DISABLED' }), expect.any(String), undefined);
    expect(auditRecord).toHaveBeenCalledWith(expect.objectContaining({ action: 'ask.query', outcome: 'failure', details: expect.objectContaining({ errorCode: 'AI_DISABLED' }) }), 'ask-agent');
    expect(mockIncCounter).toHaveBeenCalledWith('ai_requests_total', expect.objectContaining({ route, outcome: 'ai_disabled', key_source: 'unresolved' }));
  });

  it('the deployment\'s switch outranks it: 503 ASK_DISABLED, as availability says', async () => {
    process.env.ASK_AGENT_ENABLED = 'false';
    mockFetchOrgAIAccess.mockResolvedValue({ aiEnabled: false, providers: [] });
    const { handleAIError } = await import('@pipeline-builder/api-core') as unknown as { handleAIError: jest.Mock };
    try {
      await getHandler('post', path)(mockReq({ query: 'how do I deploy' }), mockRes());
    } finally {
      delete process.env.ASK_AGENT_ENABLED;
    }
    expect(handleAIError).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ code: 'ASK_DISABLED' }), expect.any(String), undefined);
  });

  it('refuses a repoToken: the how-to routes read no repository', async () => {
    const res = mockRes();
    await getHandler('post', path)(mockReq({ query: 'how do I deploy', repoToken: 't' }), res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json.mock.calls[0]?.[0]?.message).toMatch(/^repoToken: not accepted/);
  });
});

describe('ASK_AGENT_ENABLED=false: the deployment turned Ask off', () => {
  afterEach(() => { delete process.env.ASK_AGENT_ENABLED; });

  it.each([['/', 'howto'], ['/stream', 'howto-stream']])('POST %s refuses with 503 ASK_DISABLED before resolving or reserving', async (path, route) => {
    process.env.ASK_AGENT_ENABLED = 'false';
    const { handleAIError } = await import('@pipeline-builder/api-core') as unknown as { handleAIError: jest.Mock };
    await getHandler('post', path)(mockReq({ query: 'how do I deploy' }), mockRes());
    expect(ai.resolveModelSelection).not.toHaveBeenCalled();
    expect(mockReserveQuota).not.toHaveBeenCalled();
    expect(mockStreamHowTo).not.toHaveBeenCalled();
    expect(handleAIError).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ statusCode: 503, code: 'ASK_DISABLED' }), expect.any(String), undefined);
    expect(mockIncCounter).toHaveBeenCalledWith('ai_requests_total', expect.objectContaining({ route, outcome: 'ask_disabled' }));
  });

  it('GET /availability says disabled-by-deployment, and outranks every other reason', async () => {
    process.env.ASK_AGENT_ENABLED = 'false';
    mockAskWindow.mockReturnValue(ASK_CLOSED);
    mockFetchOrgAIAccess.mockResolvedValue({ aiEnabled: false, providers: [] });
    const res = mockRes();
    await getHandler('get', '/availability')(mockReq(undefined), res);
    expect(res.json.mock.calls[0]?.[0]?.data).toEqual({
      available: false,
      reason: 'disabled-by-deployment',
      message: expect.any(String),
    });
  });

  it('POST /feedback still records (help topics stay)', async () => {
    process.env.ASK_AGENT_ENABLED = 'false';
    const res = mockRes();
    await getHandler('post', '/feedback')(mockReq({ kind: 'help-search-miss' }), res);
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('a value other than exactly true|false leaves Ask on (the boot refuses it)', async () => {
    process.env.ASK_AGENT_ENABLED = 'no';
    answersWith({ text: 'answer', sources: [] });
    await getHandler('post', '/')(mockReq({ query: 'how do I deploy' }), mockRes());
    expect(mockStreamHowTo).toHaveBeenCalled();
  });
});

describe('POST /ask-agent — the client left before the answer was collected', () => {
  it('records "aborted", audits a failure with the slot KEPT, and sends nothing', async () => {
    const res = mockRes();
    // clientAbortSignal listens for the response's close: fire it mid-answer.
    let close: (() => void) | undefined;
    res.on = jest.fn((ev: string, fn: () => void) => { if (ev === 'close') close = fn; return res; });
    mockStreamHowTo.mockReturnValue({
      sources: [],
      events: (async function* () { yield { type: 'provider-responded' }; close?.(); yield { type: 'text', text: 'partial' }; })(),
    });
    await getHandler('post', '/')(mockReq({ query: 'how do I deploy' }), res);
    expect(res.json).not.toHaveBeenCalled();
    expect(mockIncCounter).toHaveBeenCalledWith('ai_requests_total', expect.objectContaining({ route: 'howto', outcome: 'aborted' }));
    expect(auditRecord).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'failure', details: expect.objectContaining({ quota: expect.objectContaining({ slot: 'kept' }) }) }), 'ask-agent');
    expect(mockDecrementQuota).not.toHaveBeenCalled();
  });
});

describe('POST /ask-agent/feedback — a rated answer carries the prompt version, stamped server-side', () => {
  it('labels the vote and its audit row with the agent prompt version now serving; a client-sent version is ignored', async () => {
    auditRecord.mockClear();
    mockIncCounter.mockClear();
    const res = mockRes();
    await getHandler('post', '/feedback')(mockReq({ kind: 'answer', rating: 'up', sources: ['billing.md'], promptVersion: 'ask-agent@1', prompt_version: 'forged' }), res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(mockIncCounter).toHaveBeenCalledWith('ask_feedback_total', { rating: 'up', grounded: 'true', prompt_version: AGENT_PROMPT_VERSION });
    expect(auditRecord).toHaveBeenCalledWith(expect.objectContaining({
      action: 'ask.feedback', details: { rating: 'up', promptVersion: AGENT_PROMPT_VERSION, sources: ['billing.md'] },
    }), 'ask-agent');
  });
});

describe('POST /ask-agent/feedback — a thumbs-down reason', () => {
  it('counts the allowlisted reason and audits it with the cited docs, never a vote', async () => {
    auditRecord.mockClear();
    mockIncCounter.mockClear();
    const res = mockRes();
    await getHandler('post', '/feedback')(mockReq({ kind: 'answer-reason', reason: 'outdated', sources: ['billing.md'] }), res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(mockIncCounter).toHaveBeenCalledWith('ask_feedback_reason_total', { reason: 'outdated', prompt_version: AGENT_PROMPT_VERSION });
    expect(mockIncCounter).not.toHaveBeenCalledWith('ask_feedback_total', expect.anything());
    expect(auditRecord).toHaveBeenCalledWith(expect.objectContaining({
      action: 'ask.feedback', details: { reason: 'outdated', promptVersion: AGENT_PROMPT_VERSION, sources: ['billing.md'] },
    }), 'ask-agent');
  });

  it('refuses a reason outside the allowlist', async () => {
    const res = mockRes();
    await getHandler('post', '/feedback')(mockReq({ kind: 'answer-reason', reason: 'free text here' }), res);
    expect(res.status).toHaveBeenCalledWith(400);
  });
});

describe('a how-to answer cut at the output cap is reported as incomplete', () => {
  const cutShort = () => mockStreamHowTo.mockReturnValue({
    sources: [],
    events: (async function* () {
      yield { type: 'provider-responded' };
      yield { type: 'text', text: 'half an ans' };
      yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 2048 }, finishReason: 'length' };
    })(),
  });
  const auditDetails = (): Record<string, unknown> => (auditRecord.mock.calls.at(-1)?.[0] as { details: Record<string, unknown> }).details;

  it('POST /ask-agent answers with incomplete:"length", audits it and counts it', async () => {
    cutShort();
    const res = mockRes();
    await getHandler('post', '/')(mockReq({ query: 'how do I deploy' }), res);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ data: { text: 'half an ans', sources: [], incomplete: 'length' } }));
    expect(auditDetails().incomplete).toBe('length');
    expect(mockIncCounter).toHaveBeenCalledWith('ask_turn_incomplete_total', { route: 'howto', reason: 'length' });
  });

  it('POST /ask-agent/stream puts incomplete:"length" on the done event', async () => {
    cutShort();
    const res = mockRes();
    await getHandler('post', '/stream')(mockReq({ query: 'how do I deploy' }), res);
    const frames = res.write.mock.calls.map((c: any[]) => String(c[0]));
    const done = JSON.parse(frames.find((f: string) => f.includes('"type":"done"'))!.replace(/^data: /, '').trim());
    expect(done.data.incomplete).toBe('length');
    expect(auditDetails().incomplete).toBe('length');
    expect(mockIncCounter).toHaveBeenCalledWith('ask_turn_incomplete_total', { route: 'howto-stream', reason: 'length' });
  });

  it('a whole answer carries no incomplete', async () => {
    answersWith({ text: 'all of it', sources: [] });
    const res = mockRes();
    await getHandler('post', '/')(mockReq({ query: 'how do I deploy' }), res);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ data: { text: 'all of it', sources: [] } }));
    expect(mockIncCounter).not.toHaveBeenCalledWith('ask_turn_incomplete_total', expect.anything());
  });
});
