// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Which model a pipeline generation runs on, through the route's real
 * seam — `GenerationRun.resolve` / `run` → `resolveOrgModelSelection` — over the
 * REAL ai-core registry, in service mode, with the Platform model on Amazon Bedrock.
 *
 *  - No provider named while the Platform model is available → the Platform model,
 *    even when the org has saved keys (an org key is never picked implicitly).
 *  - No provider named while it is disabled or outside its window → 409
 *    `AI_PROVIDER_REQUIRED` (with `resumesAt` when scheduled off), nothing reserved.
 *  - The Platform model NAMED outside its window → 503 `PLATFORM_MODEL_SCHEDULED_OFF`,
 *    settled with the `scheduled_off` outcome.
 *  - A named provider with an org key works in both states; the request's
 *    own key's `providerRegion` reaches Amazon Bedrock; an org key stays in its saved region.
 *  - `ai_requests_total` carries `key_source`.
 */

import { jest, describe, it, expect, beforeAll, beforeEach, afterEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { stubModule } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

// The Platform model on Amazon Bedrock, always on unless a case schedules it.
process.env.PLATFORM_MODEL_ENABLED = 'true';
process.env.AWS_REGION = 'us-east-1';
process.env.AI_BEDROCK_PROFILES = 'us.anthropic.claude-haiku-5-5';
process.env.PLATFORM_MODEL_SCHEDULE_ENABLED = 'false';

jest.unstable_mockModule('ai', () => ({
  generateText: jest.fn<AnyFn>(),
  streamText: jest.fn<AnyFn>(),
  Output: { object: jest.fn((opts: any) => ({ type: 'object', schema: opts.schema })) },
  tool: (def: unknown) => def,
  generateObject: jest.fn<AnyFn>(),
  stepCountIs: jest.fn((n: number) => n),
  NoObjectGeneratedError: { isInstance: () => false },
  NoOutputGeneratedError: { isInstance: () => false },
  JSONParseError: { isInstance: () => false },
  TypeValidationError: { isInstance: () => false },
}));

const createAmazonBedrock = jest.fn((_opts: unknown) => jest.fn((modelId: string) => ({ provider: 'amazon-bedrock', modelId })));
jest.unstable_mockModule('@ai-sdk/amazon-bedrock', () => ({ createAmazonBedrock }));
jest.unstable_mockModule('@ai-sdk/anthropic', () => ({
  createAnthropic: jest.fn(() => jest.fn((modelId: string) => ({ provider: 'anthropic', modelId }))),
}));
jest.unstable_mockModule('@ai-sdk/openai', () => ({ createOpenAI: jest.fn(() => jest.fn((modelId: string) => ({ provider: 'openai', modelId }))) }));
jest.unstable_mockModule('@ai-sdk/google', () => ({ createGoogleGenerativeAI: jest.fn(() => jest.fn((modelId: string) => ({ provider: 'google', modelId }))) }));
jest.unstable_mockModule('@ai-sdk/xai', () => ({ createXai: jest.fn(() => jest.fn((modelId: string) => ({ provider: 'xai', modelId }))) }));
jest.unstable_mockModule('@aws-sdk/credential-providers', () => ({ fromNodeProviderChain: jest.fn() }));

/** The org's saved keys; a case changes it. */
let orgProviders: string[] = ['anthropic', 'amazon-bedrock'];
const BEDROCK_ORG_KEY = `ABSK${'Q'.repeat(32)}`;
const fetchOrgAIKey = jest.fn(async (_orgId: string, provider: string) =>
  (provider === 'amazon-bedrock' ? { apiKey: BEDROCK_ORG_KEY, region: 'us-east-1' } : { apiKey: 'k'.repeat(24) }));

const recordAudit = jest.fn();
jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  assertOrgAIEnabled: async () => ({ aiEnabled: true, providers: orgProviders }),
  fetchOrgAIKey,
  recordAudit,
}));
const incCounter = jest.fn();
// The shared run (api-server `AiGenerationRun`) is the REAL one; its metrics go
// through the service's `incCounter`, observed here.
jest.unstable_mockModule('@pipeline-builder/api-server', async () => stubModule('@pipeline-builder/api-server', {
  incCounter,
  observe: () => undefined,
  AiGenerationRun: (await import('@pipeline-builder/api-server/lib/api/ai-generation-run.js')).AiGenerationRun,
  createAiRequestMetrics: (await import('@pipeline-builder/api-server/lib/api/ai-request-metrics.js')).createAiRequestMetrics,
}));
jest.unstable_mockModule('@pipeline-builder/pipeline-data', () => stubModule('@pipeline-builder/pipeline-data', {
  db: {},
  schema: { plugin: {} },
  withTenantTx: (fn: (t: unknown) => unknown) => fn({}),
  OFFICIAL_PUBLISHER_HANDLE: 'pipeline-builder',
  drizzleListingSource: () => ({ liveListings: async () => [], publishersByIds: async () => [] }),
  getTenantContext: () => undefined,
  runWithTenantContext: (_c: unknown, fn: () => unknown) => fn(),
  resolvableListings: async () => [],
  buildPluginConditions: () => [],
  withViewerContext: (f: unknown) => f,
}));

const { readEveryAiCoreSetting } = await import('@pipeline-builder/ai-core');
const { newGenerationRun } = await import('../src/services/ai-generation-run.js');

const newRun = () => newGenerationRun({ route: 'generate', orgId: 'test-org', userId: 'u-1', promptLength: 16 });

// 2026-12-14 is a Monday; New York is on EST (UTC-5).
const MON_0600_EST = new Date('2026-12-14T11:00:00Z');
const MON_1000_EST = new Date('2026-12-14T15:00:00Z');

function scheduleWeekdays(): void {
  process.env.PLATFORM_MODEL_SCHEDULE_ENABLED = 'true';
  process.env.PLATFORM_MODEL_SCHEDULE_TIMEZONE = 'America/New_York';
  process.env.PLATFORM_MODEL_SCHEDULE_UP = '45 7 * * *';
  process.env.PLATFORM_MODEL_SCHEDULE_DOWN = '0 17 * * *';
}

/** The `ai_requests_total` increments so far. */
const requestMetrics = () => incCounter.mock.calls.filter(([name]) => name === 'ai_requests_total').map(([, labels]) => labels);

describe('newGenerationRun model selection: the Platform model while available, else a named provider and key', () => {
  beforeAll(() => { readEveryAiCoreSetting(); });
  beforeEach(() => {
    jest.clearAllMocks();
    orgProviders = ['anthropic', 'amazon-bedrock'];
    process.env.PLATFORM_MODEL_ENABLED = 'true';
    process.env.PLATFORM_MODEL_SCHEDULE_ENABLED = 'false';
    jest.useFakeTimers({ now: MON_1000_EST, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  });
  afterEach(() => { jest.useRealTimers(); });

  it('no provider + Platform model available → the Platform model, even with org keys saved', async () => {
    const run = newRun();
    const served = await run.run({}, async (selection) => selection);
    expect(served).toMatchObject({ provider: 'platform-bedrock', modelId: 'us.anthropic.claude-haiku-5-5', keySource: 'platform' });
    expect(fetchOrgAIKey).not.toHaveBeenCalled();
    run.succeed({ inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 });
    expect(requestMetrics()).toEqual([expect.objectContaining({ provider: 'platform-bedrock', outcome: 'success', key_source: 'platform' })]);
  });

  it('no provider + Platform model disabled → 409 AI_PROVIDER_REQUIRED, nothing sent', async () => {
    process.env.PLATFORM_MODEL_ENABLED = 'false';
    const attempt = jest.fn<AnyFn>();
    const run = newRun();
    await expect(run.run({}, attempt)).rejects.toMatchObject({
      statusCode: 409,
      code: 'AI_PROVIDER_REQUIRED',
      message: 'This platform has no model of its own — choose an AI provider and key.',
    });
    expect(attempt).not.toHaveBeenCalled();
    expect(run.sent).toBe(false);
    expect(fetchOrgAIKey).not.toHaveBeenCalled();
  });

  it('no provider + outside the window → 409 with resumesAt', async () => {
    scheduleWeekdays();
    jest.setSystemTime(MON_0600_EST);
    await expect(newRun().run({}, jest.fn<AnyFn>())).rejects.toMatchObject({
      statusCode: 409,
      code: 'AI_PROVIDER_REQUIRED',
      details: { resumesAt: '2026-12-14T12:45:00.000Z' },
    });
  });

  it('the Platform model NAMED outside the window → 503 PLATFORM_MODEL_SCHEDULED_OFF, settled as scheduled_off', async () => {
    scheduleWeekdays();
    jest.setSystemTime(MON_0600_EST);
    const run = newRun();
    let error: unknown;
    await run.run({ provider: 'platform-bedrock' }, jest.fn<AnyFn>()).catch((e: unknown) => { error = e; });
    expect(error).toMatchObject({ statusCode: 503, code: 'PLATFORM_MODEL_SCHEDULED_OFF' });
    await run.fail({ error });
    expect(requestMetrics()).toEqual([expect.objectContaining({ outcome: 'scheduled_off', key_source: 'unresolved' })]);
  });

  it.each([
    ['available', () => undefined],
    ['disabled', () => { process.env.PLATFORM_MODEL_ENABLED = 'false'; }],
    ['outside the window', () => { scheduleWeekdays(); jest.setSystemTime(MON_0600_EST); }],
  ])('a named provider with an org key works while the Platform model is %s', async (_state, arrange) => {
    arrange();
    const run = newRun();
    const served = await run.run({ provider: 'anthropic' }, async (selection) => selection);
    expect(served).toMatchObject({ provider: 'anthropic', keySource: 'org' });
    run.succeed({ inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 });
    expect(requestMetrics()).toEqual([expect.objectContaining({ provider: 'anthropic', key_source: 'org' })]);
  });

  it('an org Amazon Bedrock key runs in the org\'s saved region: a request\'s providerRegion never moves it', async () => {
    await newRun().run({ provider: 'amazon-bedrock', providerRegion: 'eu-west-1' }, async (s) => s);
    expect(createAmazonBedrock).toHaveBeenLastCalledWith(expect.objectContaining({ region: 'us-east-1' }));
    await newRun().run({ provider: 'amazon-bedrock' }, async (s) => s);
    expect(createAmazonBedrock).toHaveBeenLastCalledWith(expect.objectContaining({ region: 'us-east-1' }));
  });

  it('a request\'s own Amazon Bedrock key carries its providerRegion', async () => {
    const served = await newRun().run({ provider: 'amazon-bedrock', apiKey: BEDROCK_ORG_KEY, providerRegion: 'ap-northeast-1' }, async (s) => s);
    expect(served).toMatchObject({ provider: 'amazon-bedrock', keySource: 'request' });
    expect(createAmazonBedrock).toHaveBeenLastCalledWith(expect.objectContaining({ region: 'ap-northeast-1' }));
    expect(fetchOrgAIKey).not.toHaveBeenCalled();
  });

  it('a provider failure after the SDK\'s retries is audited with the provider\'s status, not the retry wrapper\'s name', async () => {
    const run = newRun();
    const error = Object.assign(new Error('Failed after 3 attempts'), { name: 'AI_RetryError', lastError: Object.assign(new Error('rate limited'), { statusCode: 429 }) });
    await run.run({}, async () => { throw error; }).catch(() => undefined);
    await run.fail({ error });
    expect(recordAudit).toHaveBeenCalledWith(expect.objectContaining({
      action: 'pipeline.ai.generate',
      outcome: 'failure',
      details: expect.objectContaining({ errorCode: 'provider_429' }),
    }));
  });

  it('a failed attempt is final: there is no failover', async () => {
    const attempt = jest.fn<AnyFn>().mockRejectedValue(Object.assign(new Error('overloaded'), { statusCode: 529 }));
    await expect(newRun().run({}, attempt)).rejects.toThrow('overloaded');
    expect(attempt).toHaveBeenCalledTimes(1);
  });
});
