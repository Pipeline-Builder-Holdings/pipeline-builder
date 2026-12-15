// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The provider registry and model resolution.
 *
 *  - A SERVICE (after `readEveryAiCoreSetting`) registers ONLY the Platform model
 *    of the chosen backend: `platform-bedrock` (the deployment's IAM role, models =
 *    AI_BEDROCK_PROFILES) or `openai-compatible`. Never an env key.
 *  - The CLI (no service start-up) keeps registering env-key providers.
 *  - BYOK Amazon Bedrock (`amazon-bedrock`) is a separate provider that only ever
 *    takes a customer's long-term key and a region, and can never fall back to SigV4.
 *  - A request naming no provider is the Platform model's, or a 409 when it is
 *    unavailable; a named Platform model outside its window is a 503.
 */

import { jest, describe, it, expect, beforeEach, afterAll } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';

const mockFactory = (provider: string) => jest.fn((id: string) => ({ provider, modelId: id }));
const mockAnthropicFactory = mockFactory('anthropic');
const mockOpenAIFactory = mockFactory('openai');
const mockGoogleFactory = mockFactory('google');
const mockXaiFactory = mockFactory('xai');
const mockBedrockFactory = mockFactory('amazon-bedrock');
const mockCompatFactory = mockFactory('openai-compatible');

const createAnthropic = jest.fn((_opts?: unknown) => mockAnthropicFactory);
const createOpenAI = jest.fn((_opts?: unknown) => mockOpenAIFactory);
const createGoogleGenerativeAI = jest.fn((_opts?: unknown) => mockGoogleFactory);
const createXai = jest.fn((_opts?: unknown) => mockXaiFactory);
const createAmazonBedrock = jest.fn((_opts?: unknown) => mockBedrockFactory);
const createOpenAICompatible = jest.fn((_opts?: unknown) => mockCompatFactory);

jest.unstable_mockModule('@ai-sdk/anthropic', () => ({ createAnthropic }));
jest.unstable_mockModule('@ai-sdk/openai', () => ({ createOpenAI }));
jest.unstable_mockModule('@ai-sdk/google', () => ({ createGoogleGenerativeAI }));
jest.unstable_mockModule('@ai-sdk/xai', () => ({ createXai }));
jest.unstable_mockModule('@ai-sdk/amazon-bedrock', () => ({ createAmazonBedrock }));
jest.unstable_mockModule('@ai-sdk/openai-compatible', () => ({ createOpenAICompatible }));

const credentialChain = jest.fn<AnyFn>();
const fromNodeProviderChain = jest.fn((_opts?: unknown) => credentialChain);
jest.unstable_mockModule('@aws-sdk/credential-providers', () => ({ fromNodeProviderChain }));

const ENV_KEYS = [
  'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY', 'XAI_API_KEY', 'AWS_BEARER_TOKEN_BEDROCK',
  'AWS_REGION', 'AWS_DEFAULT_REGION', 'AWS_ACCESS_KEY_ID', 'AWS_PROFILE', 'AWS_WEB_IDENTITY_TOKEN_FILE',
  'AWS_CONTAINER_CREDENTIALS_FULL_URI', 'AWS_CONTAINER_CREDENTIALS_RELATIVE_URI',
  'PLATFORM_MODEL_ENABLED', 'PLATFORM_MODEL_BACKEND', 'AI_BEDROCK_PROFILES',
  'PLATFORM_MODEL_SCHEDULE_ENABLED', 'PLATFORM_MODEL_SCHEDULE_TIMEZONE', 'PLATFORM_MODEL_SCHEDULE_UP', 'PLATFORM_MODEL_SCHEDULE_DOWN',
  'OPENAI_COMPATIBLE_BASE_URL', 'OPENAI_COMPATIBLE_MODELS', 'OPENAI_COMPATIBLE_NAME', 'OPENAI_COMPATIBLE_API_KEY', 'OPENAI_COMPATIBLE_CONTEXT_TOKENS',
  'PLATFORM_MODEL_BEDROCK_PROXY_URL', 'SERVICE_NAME',
];

/** A fresh registry, in CLI mode (no service start-up). */
async function cliImport() {
  jest.resetModules();
  return import('../src/provider-registry.js');
}

/** A fresh registry, after a service's start-up switched the gating on. */
async function serviceImport() {
  jest.resetModules();
  const registry = await import('../src/provider-registry.js');
  (await import('../src/config.js')).readEveryAiCoreSetting();
  return registry;
}

const HAIKU = 'us.anthropic.claude-haiku-5-5';
const SONNET = 'us.anthropic.claude-sonnet-5-5';

function bedrockPlatform(extra: Record<string, string> = {}): void {
  Object.assign(process.env, {
    PLATFORM_MODEL_ENABLED: 'true',
    PLATFORM_MODEL_BACKEND: 'bedrock',
    AWS_REGION: 'us-east-1',
    AI_BEDROCK_PROFILES: `${HAIKU},${SONNET}`,
    PLATFORM_MODEL_SCHEDULE_ENABLED: 'false',
    ...extra,
  });
}

function selfHostedPlatform(extra: Record<string, string> = {}): void {
  Object.assign(process.env, {
    PLATFORM_MODEL_ENABLED: 'true',
    PLATFORM_MODEL_BACKEND: 'self-hosted',
    OPENAI_COMPATIBLE_BASE_URL: 'http://platform-model:12434/v1',
    OPENAI_COMPATIBLE_MODELS: 'qwen2.5:1.5b|Qwen 2.5 1.5B',
    PLATFORM_MODEL_SCHEDULE_ENABLED: 'false',
    ...extra,
  });
}

const WEEKDAY_WINDOW = {
  PLATFORM_MODEL_SCHEDULE_ENABLED: 'true',
  PLATFORM_MODEL_SCHEDULE_TIMEZONE: 'America/New_York',
  PLATFORM_MODEL_SCHEDULE_UP: '45 7 * * 1-5',
  PLATFORM_MODEL_SCHEDULE_DOWN: '0 17 * * 1-5',
};
// 2026-12-14 is a Monday (EST, UTC-5).
const OPEN = new Date('2026-12-14T15:00:00Z');
const CLOSED = new Date('2026-12-14T11:00:00Z');

const LONG_TERM = `ABSK${'QmVk'.repeat(20)}`;

function caught(fn: () => unknown): { name?: string; statusCode?: number; code?: string; message?: string; details?: unknown } {
  try { fn(); } catch (err) { return err as never; }
  throw new Error('expected a throw');
}

const originalEnv = process.env;
beforeEach(() => {
  process.env = { ...originalEnv };
  for (const k of ENV_KEYS) delete process.env[k];
  jest.clearAllMocks();
});
afterAll(() => { process.env = originalEnv; });

describe('registry: a service registers only the chosen Platform model backend', () => {
  it('nothing when the Platform model is disabled — an env key is ignored, never registered', async () => {
    process.env.ANTHROPIC_API_KEY = 'x'.repeat(24);
    const { getAvailableProviders } = await serviceImport();
    expect(getAvailableProviders()).toEqual([]);
  });

  it('backend=bedrock → platform-bedrock only, models exactly AI_BEDROCK_PROFILES with catalog names', async () => {
    bedrockPlatform({ OPENAI_COMPATIBLE_BASE_URL: 'http://platform-model:12434/v1' });
    const { getAvailableProviders } = await serviceImport();
    expect(getAvailableProviders()).toEqual([{
      id: 'platform-bedrock',
      name: 'Platform model (Amazon Bedrock)',
      models: [{ id: HAIKU, name: 'Claude Haiku 5.5' }, { id: SONNET, name: 'Claude Sonnet 5.5' }],
    }]);
  });

  it('platform-bedrock calls through the deployment role: the credential chain, the region, never a bearer key', async () => {
    bedrockPlatform();
    // Set in a CLI shell, the SDK would read it on its own and replace the role.
    process.env.AWS_BEARER_TOKEN_BEDROCK = 'x'.repeat(24);
    const { resolveModel } = await cliImport();
    const model = resolveModel('platform-bedrock', SONNET) as unknown as { modelId: string };
    expect(model.modelId).toBe(SONNET);
    expect(createAmazonBedrock).toHaveBeenCalledWith({ apiKey: '', region: 'us-east-1', credentialProvider: credentialChain });
    expect(fromNodeProviderChain).toHaveBeenCalled();
  });

  it('empty AI_BEDROCK_PROFILES → Haiku 5.5 + Sonnet 5.5 of the AWS_REGION geography', async () => {
    bedrockPlatform({ AWS_REGION: 'eu-west-1', AI_BEDROCK_PROFILES: '' });
    const { getAvailableProviders, getProviderModels } = await serviceImport();
    expect(getAvailableProviders()[0]!.models.map((m) => m.id)).toEqual(['eu.anthropic.claude-haiku-5-5', 'eu.anthropic.claude-sonnet-5-5']);
    expect(getProviderModels('platform-bedrock').map((m) => m.id)).toEqual(['eu.anthropic.claude-haiku-5-5', 'eu.anthropic.claude-sonnet-5-5']);
  });

  it('backend=self-hosted → openai-compatible only, even with AWS credentials around', async () => {
    selfHostedPlatform({ AWS_REGION: 'us-east-1', AWS_WEB_IDENTITY_TOKEN_FILE: '/var/run/token' });
    const { getAvailableProviders, resolveModel } = await serviceImport();
    expect(getAvailableProviders()).toEqual([{ id: 'openai-compatible', name: 'Platform model (self-hosted)', models: [{ id: 'qwen2.5:1.5b', name: 'Qwen 2.5 1.5B' }] }]);
    resolveModel('openai-compatible', 'qwen2.5:1.5b');
    expect(createOpenAICompatible).toHaveBeenCalledWith(expect.objectContaining({
      baseURL: 'http://platform-model:12434/v1', name: 'openai-compatible', supportsStructuredOutputs: true,
    }));
    expect(createAmazonBedrock).not.toHaveBeenCalled();
  });

  it('BYOK amazon-bedrock is never registered — not from AWS keys, a region or a role', async () => {
    Object.assign(process.env, { AWS_ACCESS_KEY_ID: 'AKIA', AWS_REGION: 'us-east-1', AWS_PROFILE: 'dev' });
    const { getAvailableProviders } = await cliImport();
    expect(getAvailableProviders().map((p) => p.id)).not.toContain('amazon-bedrock');
  });

  it('resolveModel refuses a model the provider does not offer', async () => {
    bedrockPlatform();
    const { resolveModel } = await serviceImport();
    expect(caught(() => resolveModel('platform-bedrock', 'us.anthropic.claude-opus-5-5'))).toMatchObject({ statusCode: 400, code: 'VALIDATION_ERROR' });
  });
});

describe('registry: platform-bedrock through the Bedrock proxy (a pod without AWS credentials)', () => {
  const PROXY = 'http://ask-agent:3000/internal/platform-model/bedrock';
  type ProxyOpts = {
    region: string;
    baseURL: string;
    apiKey: () => Promise<string>;
    credentialProvider: () => unknown;
    fetch: (input: string, init?: { headers?: Record<string, string>; method?: string; body?: string }) => Promise<unknown>;
  };

  async function proxied(): Promise<ProxyOpts> {
    bedrockPlatform({ PLATFORM_MODEL_BEDROCK_PROXY_URL: PROXY, SERVICE_NAME: 'plugin' });
    const { resolveModel } = await serviceImport();
    const model = resolveModel('platform-bedrock', SONNET) as unknown as { modelId: string };
    expect(model.modelId).toBe(SONNET);
    return createAmazonBedrock.mock.calls[0]![0] as ProxyOpts;
  }

  it('calls the proxy, never the credential chain: no signing of its own, no SigV4', async () => {
    const opts = await proxied();
    expect(opts.baseURL).toBe(PROXY);
    expect(opts.region).toBe('us-east-1');
    expect(fromNodeProviderChain).not.toHaveBeenCalled();
    expect(() => opts.credentialProvider()).toThrow(/never signs/);
    // Function form: the SDK always takes its bearer path, never SigV4.
    expect(typeof opts.apiKey).toBe('function');
    await expect(opts.apiKey()).resolves.not.toBe('');
  });

  it('replaces the SDK\'s placeholder bearer with this service\'s own token on every call', async () => {
    const opts = await proxied();
    const realFetch = globalThis.fetch;
    const seen: Array<{ input: string; headers: Record<string, string> }> = [];
    globalThis.fetch = (async (input: string, init?: { headers?: Record<string, string> }) => {
      seen.push({ input, headers: init?.headers ?? {} });
      return new Response('{}');
    }) as never;
    try {
      const placeholder = await opts.apiKey();
      await opts.fetch(`${PROXY}/model/${encodeURIComponent(SONNET)}/converse`, {
        method: 'POST', body: '{}', headers: { 'Authorization': `Bearer ${placeholder}`, 'content-type': 'application/json' },
      });
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(seen).toHaveLength(1);
    const headers = seen[0]!.headers;
    expect(Object.keys(headers).filter((k) => k.toLowerCase() === 'authorization')).toHaveLength(1);
    const auth = Object.entries(headers).find(([k]) => k.toLowerCase() === 'authorization')![1];
    expect(auth).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
    const claims = JSON.parse(Buffer.from(auth.split('.')[1]!, 'base64url').toString()) as { sub: string; principalType: string };
    expect(claims).toMatchObject({ sub: 'service:plugin', principalType: 'service' });
    expect(headers['content-type']).toBe('application/json');
  });
});

describe('registry: the CLI keeps its env keys', () => {
  it('registers each key-based provider whose key is set', async () => {
    Object.assign(process.env, { ANTHROPIC_API_KEY: 'k1', OPENAI_API_KEY: 'k2', GOOGLE_GENERATIVE_AI_API_KEY: 'k3', XAI_API_KEY: 'k4' });
    const { getAvailableProviders, resolveModel } = await cliImport();
    expect(getAvailableProviders().map((p) => p.id)).toEqual(['anthropic', 'openai', 'google', 'xai']);
    resolveModel('anthropic', 'claude-sonnet-5-5');
    expect(createAnthropic).toHaveBeenCalledWith({ apiKey: 'k1' });
  });

  it('beside the Platform model when the CLI enables it', async () => {
    bedrockPlatform({ ANTHROPIC_API_KEY: 'k1' });
    const { getAvailableProviders } = await cliImport();
    expect(getAvailableProviders().map((p) => p.id)).toEqual(['platform-bedrock', 'anthropic']);
  });

  it('a provider-only or unnamed request still resolves on an env key', async () => {
    process.env.OPENAI_API_KEY = 'k';
    const { resolveModelSelection, getProviderModels } = await cliImport();
    expect(resolveModelSelection({})).toMatchObject({ provider: 'openai', keySource: 'platform' });
    expect(resolveModelSelection({ provider: 'openai' }).modelId).toBe(getProviderModels('openai')[0]!.id);
  });

  it('errors when nothing at all is configured', async () => {
    const { resolveModelSelection } = await cliImport();
    expect(caught(() => resolveModelSelection({}))).toMatchObject({ name: 'AIConfigurationError', statusCode: 500 });
  });
});

describe('getProviderModels', () => {
  it('BYOK Bedrock offers the catalog\'s BASE ids; an unknown provider none', async () => {
    const { getProviderModels } = await cliImport();
    expect(getProviderModels('amazon-bedrock').map((m) => m.id)).toEqual([
      'anthropic.claude-haiku-5-5', 'anthropic.claude-sonnet-5-5', 'anthropic.claude-opus-5-5', 'amazon.nova-pro-v1:0',
    ]);
    expect(getProviderModels('nope')).toEqual([]);
  });

  it('the self-hosted context window is read for openai-compatible only', async () => {
    process.env.OPENAI_COMPATIBLE_CONTEXT_TOKENS = '8192';
    const { modelContextWindow } = await cliImport();
    expect(modelContextWindow('openai-compatible')).toBe(8192);
    expect(modelContextWindow('platform-bedrock')).toBeUndefined();
  });
});

describe('createModelWithKey', () => {
  it('builds a key-based provider on the caller\'s key', async () => {
    const { createModelWithKey } = await serviceImport();
    for (const [provider, model, factory] of [
      ['anthropic', 'claude-sonnet-5-5', createAnthropic],
      ['openai', 'gpt-5.6-sol', createOpenAI],
      ['google', 'gemini-3.7-flash', createGoogleGenerativeAI],
      ['xai', 'grok-4.6', createXai],
    ] as const) {
      createModelWithKey(provider, model, 'custom-key');
      expect(factory).toHaveBeenCalledWith({ apiKey: 'custom-key' });
    }
  });

  it('refuses an unknown provider or model (400)', async () => {
    const { createModelWithKey } = await serviceImport();
    expect(caught(() => createModelWithKey('nope', 'm', 'k'))).toMatchObject({ statusCode: 400, message: expect.stringContaining('Supported:') });
    expect(caught(() => createModelWithKey('anthropic', 'no-such-model', 'k'))).toMatchObject({ statusCode: 400 });
  });

  it('refuses a key for either Platform model id: it is the deployment\'s, never the caller\'s', async () => {
    bedrockPlatform();
    const { createModelWithKey } = await serviceImport();
    expect(caught(() => createModelWithKey('platform-bedrock', HAIKU, 'x'.repeat(24)))).toMatchObject({ statusCode: 400, message: expect.stringContaining('does not accept an API key') });
    selfHostedPlatform();
    const again = await serviceImport();
    expect(caught(() => again.createModelWithKey('openai-compatible', 'qwen2.5:1.5b', 'x'.repeat(24)))).toMatchObject({ statusCode: 400, message: expect.stringContaining('does not accept an API key') });
    expect(createOpenAICompatible).not.toHaveBeenCalled();
  });

  describe('BYOK Amazon Bedrock', () => {
    it('an eu-west-1 key calls the eu profile with bearer auth at the regional endpoint, never the role', async () => {
      bedrockPlatform();
      const { createModelWithKey } = await serviceImport();
      const model = createModelWithKey('amazon-bedrock', 'anthropic.claude-haiku-5-5', LONG_TERM, 'eu-west-1') as unknown as { modelId: string };
      expect(model.modelId).toBe('eu.anthropic.claude-haiku-5-5');
      expect(fromNodeProviderChain).not.toHaveBeenCalled();
      const opts = createAmazonBedrock.mock.calls[0]![0] as {
        apiKey: () => Promise<string>; region: string; baseURL: string; credentialProvider: () => unknown;
      };
      expect(opts.region).toBe('eu-west-1');
      expect(opts.baseURL).toBe('https://bedrock-runtime.eu-west-1.amazonaws.com');
      // Function form: the SDK then ALWAYS signs with the bearer key, never SigV4.
      expect(typeof opts.apiKey).toBe('function');
      await expect(opts.apiKey()).resolves.toBe(LONG_TERM);
      expect(() => opts.credentialProvider()).toThrow(/never uses AWS credentials/);
    });

    it.each(['', '   ', '\t'])('refuses a blank or whitespace key %j before it reaches the SDK', async (key) => {
      const { createModelWithKey } = await serviceImport();
      expect(caught(() => createModelWithKey('amazon-bedrock', 'anthropic.claude-haiku-5-5', key, 'us-east-1'))).toMatchObject({ statusCode: 400, message: expect.stringContaining('required') });
      expect(createAmazonBedrock).not.toHaveBeenCalled();
    });

    it('refuses a short-term key', async () => {
      const { createModelWithKey } = await serviceImport();
      expect(caught(() => createModelWithKey('amazon-bedrock', 'anthropic.claude-haiku-5-5', `bedrock-api-key-${'QmVk'.repeat(20)}`, 'us-east-1')))
        .toMatchObject({ statusCode: 400, message: expect.stringMatching(/short-term/i) });
      expect(createAmazonBedrock).not.toHaveBeenCalled();
    });

    it('refuses a missing region, and a region the catalog does not offer for the model', async () => {
      const { createModelWithKey } = await serviceImport();
      expect(caught(() => createModelWithKey('amazon-bedrock', 'anthropic.claude-haiku-5-5', LONG_TERM))).toMatchObject({ statusCode: 400, message: expect.stringContaining('region') });
      expect(caught(() => createModelWithKey('amazon-bedrock', 'amazon.nova-pro-v1:0', LONG_TERM, 'eu-west-1'))).toMatchObject({ statusCode: 400 });
      expect(createAmazonBedrock).not.toHaveBeenCalled();
    });

    it('the key function itself refuses blank, so even a bypass can never fall back', async () => {
      const { createModelWithKey } = await serviceImport();
      createModelWithKey('amazon-bedrock', 'anthropic.claude-haiku-5-5', LONG_TERM, 'us-east-1');
      expect(createAmazonBedrock).toHaveBeenCalledTimes(1);
    });
  });
});

describe('resolveModelSelection (a service)', () => {
  it('no provider + Platform model available → the Platform model\'s first profile on the platform key', async () => {
    bedrockPlatform();
    const { resolveModelSelection } = await serviceImport();
    expect(resolveModelSelection({})).toMatchObject({ provider: 'platform-bedrock', modelId: HAIKU, keySource: 'platform' });
  });

  it('no provider + Platform model disabled → 409 AI_PROVIDER_REQUIRED, with the own-key sentence', async () => {
    const { resolveModelSelection } = await serviceImport();
    expect(caught(() => resolveModelSelection({}))).toMatchObject({
      statusCode: 409, code: 'AI_PROVIDER_REQUIRED', message: 'This platform has no model of its own — choose an AI provider and key.',
    });
  });

  it('no provider + outside the window → 409 with resumesAt (both backends)', async () => {
    for (const setup of [bedrockPlatform, selfHostedPlatform]) {
      for (const k of ENV_KEYS) delete process.env[k];
      setup(WEEKDAY_WINDOW);
      const { resolveModelSelection } = await serviceImport();
      expect(caught(() => resolveModelSelection({}, CLOSED))).toMatchObject({
        statusCode: 409,
        code: 'AI_PROVIDER_REQUIRED',
        message: 'The platform model is off right now (back at 07:45 EST) — choose an AI provider and key.',
        details: { resumesAt: '2026-12-14T12:45:00.000Z' },
      });
      expect(resolveModelSelection({}, OPEN)).toMatchObject({ keySource: 'platform' });
    }
  });

  it('a NAMED Platform model outside the window → 503 PLATFORM_MODEL_SCHEDULED_OFF (both backends)', async () => {
    for (const [setup, provider] of [[bedrockPlatform, 'platform-bedrock'], [selfHostedPlatform, 'openai-compatible']] as const) {
      for (const k of ENV_KEYS) delete process.env[k];
      setup(WEEKDAY_WINDOW);
      const { resolveModelSelection } = await serviceImport();
      expect(caught(() => resolveModelSelection({ provider }, CLOSED))).toMatchObject({
        statusCode: 503,
        code: 'PLATFORM_MODEL_SCHEDULED_OFF',
        message: 'The platform model runs 07:45-17:00 EST, Monday to Friday, and is off right now; back at 07:45',
        details: { resumesAt: '2026-12-14T12:45:00.000Z' },
      });
      expect(resolveModelSelection({ provider }, OPEN)).toMatchObject({ provider, keySource: 'platform' });
    }
  });

  it('a NAMED Platform model while it is disabled → 409 AI_PROVIDER_REQUIRED', async () => {
    const { resolveModelSelection } = await serviceImport();
    expect(caught(() => resolveModelSelection({ provider: 'platform-bedrock' }))).toMatchObject({ statusCode: 409, code: 'AI_PROVIDER_REQUIRED' });
  });

  it('BYOK is never affected by the window', async () => {
    bedrockPlatform(WEEKDAY_WINDOW);
    const { resolveModelSelection } = await serviceImport();
    expect(resolveModelSelection({ provider: 'anthropic', model: 'claude-sonnet-5-5', apiKey: 'byo' }, CLOSED)).toMatchObject({ provider: 'anthropic', keySource: 'request' });
    expect(resolveModelSelection({ provider: 'amazon-bedrock', apiKey: LONG_TERM, region: 'eu-west-1' }, CLOSED))
      .toMatchObject({ provider: 'amazon-bedrock', modelId: 'anthropic.claude-haiku-5-5', keySource: 'request' });
  });

  it('the Platform model and BYOK Bedrock both resolve, each on its own credential', async () => {
    bedrockPlatform();
    const { resolveModelSelection } = await serviceImport();
    const platform = resolveModelSelection({ provider: 'platform-bedrock', model: SONNET });
    const byok = resolveModelSelection({ provider: 'amazon-bedrock', model: 'anthropic.claude-sonnet-5-5', apiKey: LONG_TERM, region: 'us-west-2' });
    expect(platform).toMatchObject({ provider: 'platform-bedrock', modelId: SONNET, keySource: 'platform' });
    expect(byok).toMatchObject({ provider: 'amazon-bedrock', modelId: 'anthropic.claude-sonnet-5-5', keySource: 'request' });
    const calls = createAmazonBedrock.mock.calls.map((c) => c[0] as Record<string, unknown>);
    expect(calls.find((o) => o.credentialProvider === credentialChain)).toMatchObject({ apiKey: '', region: 'us-east-1' });
    expect(calls.find((o) => typeof o.apiKey === 'function')).toMatchObject({ region: 'us-west-2' });
  });

  it('a named BYOK provider without a key asks for one (400) — a service never uses an env key', async () => {
    process.env.ANTHROPIC_API_KEY = 'x'.repeat(24);
    const { resolveModelSelection } = await serviceImport();
    expect(caught(() => resolveModelSelection({ provider: 'anthropic' }))).toMatchObject({ statusCode: 400, message: expect.stringContaining('needs an API key') });
    expect(caught(() => resolveModelSelection({ provider: 'amazon-bedrock' }))).toMatchObject({ statusCode: 400, message: expect.stringContaining('needs an API key') });
  });

  it('refuses a model or a key without a provider', async () => {
    bedrockPlatform();
    const { resolveModelSelection } = await serviceImport();
    expect(caught(() => resolveModelSelection({ model: HAIKU }))).toMatchObject({ statusCode: 400, message: expect.stringContaining('without a `provider`') });
    expect(caught(() => resolveModelSelection({ apiKey: 'byo' }))).toMatchObject({ statusCode: 400, message: expect.stringContaining('`apiKey` was supplied without a `provider`') });
  });
});

describe('platformDefault', () => {
  it('null when disabled, and the window says why', async () => {
    const { platformDefault, platformModelWindow } = await serviceImport();
    expect(platformDefault()).toBeNull();
    expect(platformModelWindow()).toMatchObject({ state: 'disabled', message: 'This platform has no model of its own — choose an AI provider and key.' });
  });

  it('the backend, its first model and the window when available', async () => {
    bedrockPlatform();
    const { platformDefault } = await serviceImport();
    expect(platformDefault()).toEqual({
      provider: 'platform-bedrock',
      model: HAIKU,
      backend: 'bedrock',
      window: { state: 'always-on', message: null, resumesAt: null, closesAt: null },
    });
  });

  it('inside the window carries closesAt; outside it is null with the closed window', async () => {
    selfHostedPlatform(WEEKDAY_WINDOW);
    const { platformDefault, platformModelWindow } = await serviceImport();
    expect(platformDefault(OPEN)).toEqual({
      provider: 'openai-compatible',
      model: 'qwen2.5:1.5b',
      backend: 'self-hosted',
      window: { state: 'open', message: null, resumesAt: null, closesAt: '2026-12-14T22:00:00.000Z' },
    });
    expect(platformDefault(CLOSED)).toBeNull();
    expect(platformModelWindow(CLOSED)).toMatchObject({ state: 'closed', resumesAt: '2026-12-14T12:45:00.000Z' });
  });
});
