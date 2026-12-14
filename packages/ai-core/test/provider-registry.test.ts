// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { jest, describe, it, expect, beforeEach, afterAll } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';

// Mock all AI SDK providers BEFORE importing the module under test

const mockAnthropicModel = { provider: 'anthropic', modelId: '' };
const mockOpenAIModel = { provider: 'openai', modelId: '' };
const mockGoogleModel = { provider: 'google', modelId: '' };
const mockXaiModel = { provider: 'xai', modelId: '' };
const mockBedrockModel = { provider: 'amazon-bedrock', modelId: '' };

const mockAnthropicFactory = jest.fn((id: string) => ({ ...mockAnthropicModel, modelId: id }));
const mockOpenAIFactory = jest.fn((id: string) => ({ ...mockOpenAIModel, modelId: id }));
const mockGoogleFactory = jest.fn((id: string) => ({ ...mockGoogleModel, modelId: id }));
const mockXaiFactory = jest.fn((id: string) => ({ ...mockXaiModel, modelId: id }));
const mockBedrockFactory = jest.fn((id: string) => ({ ...mockBedrockModel, modelId: id }));

const mockCompatModel = { provider: 'openai-compatible', modelId: '' };
const mockCompatFactory = jest.fn((id: string) => ({ ...mockCompatModel, modelId: id }));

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

// Bedrock is keyless — it authenticates through the AWS credential chain.
const credentialChain = jest.fn<AnyFn>();
const fromNodeProviderChain = jest.fn((_opts?: unknown) => credentialChain);
jest.unstable_mockModule('@aws-sdk/credential-providers', () => ({ fromNodeProviderChain }));

// Helpers

/**
 * The registry is lazily initialized once — between test groups we need to
 * re-import the module so the registry starts fresh. This helper clears the
 * module cache and returns a fresh import.
 */
async function freshImport() {
  // Clear cached module so the registry Map resets
  jest.resetModules();
  return import('../src/provider-registry.js');
}

// Tests

describe('ai-core provider-registry', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    // Shallow clone env so tests can safely mutate it
    process.env = { ...originalEnv };
    // Bedrock (keyless) registers when an AWS region is present — clear it so the
    // "no key" cases are deterministic; the Bedrock-specific tests set it.
    delete process.env.AWS_REGION;
    delete process.env.AWS_DEFAULT_REGION;
    // ...and the credential-source markers, so a developer's own AWS_PROFILE
    // (or a CI role) can't make Bedrock appear in the "nothing configured" cases.
    delete process.env.AWS_CONTAINER_CREDENTIALS_FULL_URI;
    delete process.env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI;
    delete process.env.AWS_WEB_IDENTITY_TOKEN_FILE;
    delete process.env.AWS_PROFILE;
    delete process.env.BEDROCK_ENABLED;
    // The OpenAI-compatible (local) provider registers when a base URL is present —
    // clear it so the fixed-provider counts are deterministic; its own tests set it.
    delete process.env.OPENAI_COMPATIBLE_BASE_URL;
    delete process.env.OPENAI_COMPATIBLE_MODELS;
    delete process.env.OPENAI_COMPATIBLE_NAME;
    delete process.env.OPENAI_COMPATIBLE_API_KEY;
    jest.clearAllMocks();
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  // getAvailableProviders
  describe('getAvailableProviders', () => {
    it('should return an empty array when no API keys are set', async () => {
      // Ensure all provider env vars are unset
      delete process.env.ANTHROPIC_API_KEY;
      delete process.env.OPENAI_API_KEY;
      delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
      delete process.env.XAI_API_KEY;
      delete process.env.AWS_ACCESS_KEY_ID;

      const { getAvailableProviders } = await freshImport();
      const providers = getAvailableProviders();

      expect(providers).toEqual([]);
    });

    it('should return only providers with API keys configured', async () => {
      process.env.ANTHROPIC_API_KEY = 'test-key';
      delete process.env.OPENAI_API_KEY;
      delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
      delete process.env.XAI_API_KEY;
      delete process.env.AWS_ACCESS_KEY_ID;

      const { getAvailableProviders } = await freshImport();
      const providers = getAvailableProviders();

      expect(providers).toHaveLength(1);
      expect(providers[0].id).toBe('anthropic');
      expect(providers[0].name).toBe('Anthropic');
    });

    it('should return multiple providers when multiple keys are set', async () => {
      process.env.ANTHROPIC_API_KEY = 'test-key-1';
      process.env.OPENAI_API_KEY = 'test-key-2';
      process.env.GOOGLE_GENERATIVE_AI_API_KEY = 'test-key-3';
      delete process.env.XAI_API_KEY;
      delete process.env.AWS_ACCESS_KEY_ID;

      const { getAvailableProviders } = await freshImport();
      const providers = getAvailableProviders();

      expect(providers).toHaveLength(3);
      const ids = providers.map((p) => p.id);
      expect(ids).toContain('anthropic');
      expect(ids).toContain('openai');
      expect(ids).toContain('google');
    });

    it('should return all five providers when all keys are set', async () => {
      process.env.ANTHROPIC_API_KEY = 'key-1';
      process.env.OPENAI_API_KEY = 'key-2';
      process.env.GOOGLE_GENERATIVE_AI_API_KEY = 'key-3';
      process.env.XAI_API_KEY = 'key-4';
      process.env.AWS_ACCESS_KEY_ID = 'key-5';
      // Bedrock is keyless: static keys are a credential SOURCE, but it still
      // needs a region to call AND an explicit opt-in, so all three are required.
      process.env.AWS_REGION = 'us-east-1';
      process.env.BEDROCK_ENABLED = 'true';

      const { getAvailableProviders } = await freshImport();
      const providers = getAvailableProviders();

      expect(providers).toHaveLength(5);
    });

    /** Clear every provider key + AWS credential-source marker. */
    const clearProviderEnv = () => {
      for (const k of [
        'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY', 'XAI_API_KEY',
        'AWS_ACCESS_KEY_ID', 'AWS_CONTAINER_CREDENTIALS_FULL_URI',
        'AWS_CONTAINER_CREDENTIALS_RELATIVE_URI', 'AWS_WEB_IDENTITY_TOKEN_FILE',
        'AWS_PROFILE', 'BEDROCK_ENABLED',
      ]) delete process.env[k];
    };

    it('REGRESSION: does NOT register Bedrock when only a REGION is set', async () => {
      // Every deploy target sets AWS_REGION (pipeline synthesis needs it),
      // including minikube and docker-compose where nothing grants the pod AWS
      // credentials. Advertising Bedrock off the region alone made it the ONLY
      // provider on a local install, so `resolveAskModel` defaulted to it and
      // every Ask turn failed with "Could not load credentials from any
      // providers" — an AWS error in response to a docs question.
      clearProviderEnv();
      process.env.AWS_REGION = 'us-east-1';

      const { getAvailableProviders } = await freshImport();

      expect(getAvailableProviders().map((p) => p.id)).not.toContain('amazon-bedrock');
    });

    const CREDENTIAL_SOURCES = [
      ['static keys', 'AWS_ACCESS_KEY_ID', 'AKIAEXAMPLE'],
      ['EKS Pod Identity', 'AWS_CONTAINER_CREDENTIALS_FULL_URI', 'http://169.254.170.23/v1/credentials'],
      ['ECS task role', 'AWS_CONTAINER_CREDENTIALS_RELATIVE_URI', '/v2/credentials/abc'],
      ['IRSA', 'AWS_WEB_IDENTITY_TOKEN_FILE', '/var/run/secrets/token'],
      ['a shared-config profile', 'AWS_PROFILE', 'dev'],
    ] as const;

    it.each(CREDENTIAL_SOURCES)('registers Bedrock (keyless / IAM role) with %s once opted in, and no API key', async (_label, envVar, value) => {
      clearProviderEnv();
      process.env.AWS_REGION = 'us-east-1';
      process.env[envVar] = value;
      process.env.AI_BEDROCK_PROFILES = 'us.anthropic.claude-haiku-5-5';

      const { getAvailableProviders } = await freshImport();

      expect(getAvailableProviders().map((p) => p.id)).toEqual(['amazon-bedrock']);
    });

    it.each(CREDENTIAL_SOURCES)('REGRESSION: does NOT register Bedrock with %s alone — credentials are not a choice of provider', async (_label, envVar, value) => {
      // On EKS a service gets a Pod Identity role for unrelated grants (KMS, SES);
      // Bedrock then registered FIRST, became every picker's choice and every
      // default request's provider, and failed with AccessDenied on a role never
      // granted Bedrock.
      clearProviderEnv();
      process.env.AWS_REGION = 'us-east-1';
      process.env[envVar] = value;

      const { getAvailableProviders } = await freshImport();

      expect(getAvailableProviders().map((p) => p.id)).not.toContain('amazon-bedrock');
    });

    it('registers Bedrock with the EC2 instance-profile opt-in (BEDROCK_ENABLED is both opt-in and credential marker)', async () => {
      clearProviderEnv();
      process.env.AWS_REGION = 'us-east-1';
      process.env.BEDROCK_ENABLED = 'true';

      const { getAvailableProviders } = await freshImport();

      expect(getAvailableProviders().map((p) => p.id)).toEqual(['amazon-bedrock']);
    });

    it('offers EXACTLY the granted profiles, in their order, catalog names where known', async () => {
      // The IAM grant (eks setup.sh) covers only these profiles: offering the rest of
      // the catalog let a picker choose a model whose every call is AccessDenied.
      clearProviderEnv();
      process.env.AWS_REGION = 'us-east-1';
      process.env.AWS_CONTAINER_CREDENTIALS_FULL_URI = 'http://169.254.170.23/v1/credentials';
      process.env.AI_BEDROCK_PROFILES = ' us.anthropic.claude-sonnet-5-5, us.custom.profile ,us.anthropic.claude-sonnet-5-5';

      const { getAvailableProviders, getProviderModels, resolveModelSelection, resolveModel } = await freshImport();

      const expected = [
        { id: 'us.anthropic.claude-sonnet-5-5', name: 'Claude Sonnet 5.5' },
        { id: 'us.custom.profile', name: 'us.custom.profile' },
      ];
      expect(getAvailableProviders()[0]!.models).toEqual(expected);
      expect(getProviderModels('amazon-bedrock')).toEqual(expected);
      expect(resolveModelSelection({ provider: 'amazon-bedrock' }).modelId).toBe('us.anthropic.claude-sonnet-5-5');
      expect(() => resolveModel('amazon-bedrock', 'us.anthropic.claude-haiku-5-5')).toThrow('is not available for provider "amazon-bedrock"');
    });

    it('does NOT register Bedrock when credentials exist but no region does', async () => {
      // The chain could resolve, but there is no region to call.
      clearProviderEnv();
      delete process.env.AWS_REGION;
      delete process.env.AWS_DEFAULT_REGION;
      process.env.AWS_WEB_IDENTITY_TOKEN_FILE = '/var/run/secrets/token';

      const { getAvailableProviders } = await freshImport();

      expect(getAvailableProviders().map((p) => p.id)).not.toContain('amazon-bedrock');
    });

    it('should include models in each provider entry', async () => {
      process.env.ANTHROPIC_API_KEY = 'test-key';
      delete process.env.OPENAI_API_KEY;
      delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
      delete process.env.XAI_API_KEY;
      delete process.env.AWS_ACCESS_KEY_ID;

      const { getAvailableProviders } = await freshImport();
      const providers = getAvailableProviders();

      expect(providers[0].models).toBeDefined();
      expect(providers[0].models.length).toBeGreaterThan(0);
      expect(providers[0].models[0]).toHaveProperty('id');
      expect(providers[0].models[0]).toHaveProperty('name');
    });
  });

  // getProviderModels
  describe('getProviderModels', () => {
    it('should return models for a known provider', async () => {
      const { getProviderModels } = await freshImport();
      const models = getProviderModels('anthropic');

      expect(models.length).toBeGreaterThan(0);
      expect(models[0]).toHaveProperty('id');
      expect(models[0]).toHaveProperty('name');
    });

    it('should return an empty array for an unknown provider', async () => {
      const { getProviderModels } = await freshImport();
      const models = getProviderModels('unknown-provider');

      expect(models).toEqual([]);
    });

    it('should return models without requiring env vars (static catalog lookup)', async () => {
      // No env vars set — getProviderModels reads from the static catalog
      delete process.env.ANTHROPIC_API_KEY;

      const { getProviderModels } = await freshImport();
      const models = getProviderModels('anthropic');

      expect(models.length).toBeGreaterThan(0);
    });

    it('should return correct models for each provider', async () => {
      const { getProviderModels } = await freshImport();

      expect(getProviderModels('anthropic').map((m) => m.id)).toContain('claude-sonnet-5-5');
      expect(getProviderModels('openai').map((m) => m.id)).toContain('gpt-5.6-sol');
      expect(getProviderModels('google').map((m) => m.id)).toContain('gemini-3.7-flash');
      expect(getProviderModels('xai').map((m) => m.id)).toContain('grok-4.6');
      expect(getProviderModels('amazon-bedrock').length).toBeGreaterThan(0);
    });
  });

  // Lazy initialization
  describe('lazy initialization', () => {
    it('should only initialize the registry once (idempotent)', async () => {
      process.env.ANTHROPIC_API_KEY = 'test-key';
      delete process.env.OPENAI_API_KEY;
      delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
      delete process.env.XAI_API_KEY;
      delete process.env.AWS_ACCESS_KEY_ID;

      const { getAvailableProviders } = await freshImport();

      // First call initializes registry
      getAvailableProviders();
      const firstCallCount = createAnthropic.mock.calls.length;

      // Second call should NOT re-initialize
      getAvailableProviders();
      expect(createAnthropic.mock.calls.length).toBe(firstCallCount);
    });

    it('should initialize on first resolveModel call if not already done', async () => {
      process.env.ANTHROPIC_API_KEY = 'test-key';
      delete process.env.OPENAI_API_KEY;
      delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
      delete process.env.XAI_API_KEY;
      delete process.env.AWS_ACCESS_KEY_ID;

      const { resolveModel } = await freshImport();

      // resolveModel should trigger init
      resolveModel('anthropic', 'claude-sonnet-5-5');
      expect(createAnthropic).toHaveBeenCalled();
    });
  });

  // resolveModel
  describe('resolveModel', () => {
    it('should throw when provider is not configured', async () => {
      delete process.env.ANTHROPIC_API_KEY;
      delete process.env.OPENAI_API_KEY;
      delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
      delete process.env.XAI_API_KEY;
      delete process.env.AWS_ACCESS_KEY_ID;

      const { resolveModel } = await freshImport();

      expect(() => resolveModel('anthropic', 'claude-sonnet-5-5')).toThrow(
        'AI provider "anthropic" is not configured',
      );
    });

    it('should throw when model is not valid for the provider', async () => {
      process.env.ANTHROPIC_API_KEY = 'test-key';
      delete process.env.OPENAI_API_KEY;
      delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
      delete process.env.XAI_API_KEY;
      delete process.env.AWS_ACCESS_KEY_ID;

      const { resolveModel } = await freshImport();

      expect(() => resolveModel('anthropic', 'nonexistent-model')).toThrow(
        'Model "nonexistent-model" is not available for provider "anthropic"',
      );
    });

    it('should include available models in the error message', async () => {
      process.env.ANTHROPIC_API_KEY = 'test-key';
      delete process.env.OPENAI_API_KEY;
      delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
      delete process.env.XAI_API_KEY;
      delete process.env.AWS_ACCESS_KEY_ID;

      const { resolveModel } = await freshImport();

      expect(() => resolveModel('anthropic', 'bad-model')).toThrow('Available models:');
    });

    it('should return a LanguageModel for a valid provider + model', async () => {
      process.env.ANTHROPIC_API_KEY = 'test-key';
      delete process.env.OPENAI_API_KEY;
      delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
      delete process.env.XAI_API_KEY;
      delete process.env.AWS_ACCESS_KEY_ID;

      const { resolveModel } = await freshImport();
      const model = resolveModel('anthropic', 'claude-sonnet-5-5');

      expect(model).toBeDefined();
      expect(mockAnthropicFactory).toHaveBeenCalledWith('claude-sonnet-5-5');
    });

    it('should resolve models for each configured provider', async () => {
      process.env.ANTHROPIC_API_KEY = 'key-1';
      process.env.OPENAI_API_KEY = 'key-2';
      process.env.GOOGLE_GENERATIVE_AI_API_KEY = 'key-3';
      process.env.XAI_API_KEY = 'key-4';
      process.env.AWS_ACCESS_KEY_ID = 'key-5';
      // Bedrock is keyless: static keys are a credential SOURCE, but it still
      // needs a region to call AND an explicit opt-in, so all three are required.
      process.env.AWS_REGION = 'us-east-1';
      process.env.BEDROCK_ENABLED = 'true';

      const { resolveModel } = await freshImport();

      expect(resolveModel('anthropic', 'claude-sonnet-5-5')).toBeDefined();
      expect(resolveModel('openai', 'gpt-5.6-sol')).toBeDefined();
      expect(resolveModel('google', 'gemini-3.7-flash')).toBeDefined();
      expect(resolveModel('xai', 'grok-4.6')).toBeDefined();
      expect(resolveModel('amazon-bedrock', 'us.anthropic.claude-sonnet-5-5')).toBeDefined();
    });
  });

  // createModelWithKey
  describe('createModelWithKey', () => {
    it('should throw for an unknown provider', async () => {
      const { createModelWithKey } = await freshImport();

      expect(() => createModelWithKey('fake-provider', 'model-1', 'key')).toThrow(
        'Unknown AI provider "fake-provider"',
      );
    });

    it('should include supported providers in the error message', async () => {
      const { createModelWithKey } = await freshImport();

      expect(() => createModelWithKey('fake-provider', 'model-1', 'key')).toThrow('Supported:');
    });

    it('should throw for an invalid model on a valid provider', async () => {
      const { createModelWithKey } = await freshImport();

      expect(() => createModelWithKey('anthropic', 'nonexistent-model', 'key')).toThrow(
        'Model "nonexistent-model" is not available for provider "anthropic"',
      );
    });

    it('should create a model with a custom key for Anthropic', async () => {
      const { createModelWithKey } = await freshImport();

      const model = createModelWithKey('anthropic', 'claude-sonnet-5-5', 'custom-key');

      expect(model).toBeDefined();
      expect(createAnthropic).toHaveBeenCalledWith({ apiKey: 'custom-key' });
    });

    it('should create a model with a custom key for OpenAI', async () => {
      const { createModelWithKey } = await freshImport();

      const model = createModelWithKey('openai', 'gpt-5.6-sol', 'custom-key');

      expect(model).toBeDefined();
      expect(createOpenAI).toHaveBeenCalledWith({ apiKey: 'custom-key' });
    });

    it('should create a model with a custom key for Google', async () => {
      const { createModelWithKey } = await freshImport();

      const model = createModelWithKey('google', 'gemini-3.7-flash', 'custom-key');

      expect(model).toBeDefined();
      expect(createGoogleGenerativeAI).toHaveBeenCalledWith({ apiKey: 'custom-key' });
    });

    it('should create a model with a custom key for xAI', async () => {
      const { createModelWithKey } = await freshImport();

      const model = createModelWithKey('xai', 'grok-4.6', 'custom-key');

      expect(model).toBeDefined();
      expect(createXai).toHaveBeenCalledWith({ apiKey: 'custom-key' });
    });

    it('REFUSES a bring-your-own key for Bedrock rather than serving it on the platform\'s AWS role', async () => {
      // Bedrock has no key to bring: it authenticates with the runtime IAM role.
      // Honouring the key would silently bill the platform's credentials — the
      // BYO → platform fallback the selection rules forbid.
      process.env.AWS_REGION = 'us-east-1';
      process.env.AWS_WEB_IDENTITY_TOKEN_FILE = '/var/run/secrets/token';
      const { createModelWithKey } = await freshImport();

      expect(() => createModelWithKey('amazon-bedrock', 'us.anthropic.claude-sonnet-5-5', 'key'))
        .toThrow('does not accept an API key');
      expect(createAmazonBedrock).not.toHaveBeenCalled();
    });

    it('should not affect the registry (uses ephemeral provider instances)', async () => {
      // No env vars — registry is empty
      delete process.env.ANTHROPIC_API_KEY;
      delete process.env.OPENAI_API_KEY;
      delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
      delete process.env.XAI_API_KEY;
      delete process.env.AWS_ACCESS_KEY_ID;

      const { createModelWithKey, getAvailableProviders } = await freshImport();

      // createModelWithKey works without env vars
      const model = createModelWithKey('anthropic', 'claude-sonnet-5-5', 'custom-key');
      expect(model).toBeDefined();

      // But registry is still empty
      const providers = getAvailableProviders();
      expect(providers).toEqual([]);
    });
  });

  // OpenAI-compatible (local / self-hosted Docker model) provider
  describe('openai-compatible (local) provider', () => {
    it('does NOT register when no base URL is configured', async () => {
      const { getAvailableProviders } = await freshImport();
      expect(getAvailableProviders().map((p) => p.id)).not.toContain('openai-compatible');
    });

    it('registers from OPENAI_COMPATIBLE_BASE_URL with models parsed from env', async () => {
      process.env.OPENAI_COMPATIBLE_BASE_URL = 'http://ask-model:12434/v1';
      process.env.OPENAI_COMPATIBLE_MODELS = 'qwen2.5-coder|Qwen 2.5 Coder, llama3.3';

      const { getAvailableProviders } = await freshImport();
      const compat = getAvailableProviders().find((p) => p.id === 'openai-compatible');

      expect(compat).toBeDefined();
      expect(compat!.models).toEqual([
        { id: 'qwen2.5-coder', name: 'Qwen 2.5 Coder' },
        { id: 'llama3.3', name: 'llama3.3' },
      ]);
    });

    it('falls back to a generic "local" model when no model list is set', async () => {
      process.env.OPENAI_COMPATIBLE_BASE_URL = 'http://ask-model:12434/v1';

      const { getAvailableProviders } = await freshImport();
      const compat = getAvailableProviders().find((p) => p.id === 'openai-compatible');

      expect(compat!.models).toEqual([{ id: 'local', name: 'Local model' }]);
    });

    it('resolveModel builds the model via createOpenAICompatible with the configured base URL', async () => {
      process.env.OPENAI_COMPATIBLE_BASE_URL = 'http://ask-model:12434/v1';
      process.env.OPENAI_COMPATIBLE_MODELS = 'qwen2.5-coder';

      const { resolveModel } = await freshImport();
      const model = resolveModel('openai-compatible', 'qwen2.5-coder') as unknown as { modelId: string };

      expect(createOpenAICompatible).toHaveBeenCalledWith(
        expect.objectContaining({ baseURL: 'http://ask-model:12434/v1', name: 'openai-compatible' }),
      );
      expect(model.modelId).toBe('qwen2.5-coder');
    });

    it('enables structured outputs so Output.object sends the JSON Schema to the local server', async () => {
      process.env.OPENAI_COMPATIBLE_BASE_URL = 'http://ask-model:12434/v1';
      process.env.OPENAI_COMPATIBLE_MODELS = 'qwen2.5-coder';

      const { resolveModel } = await freshImport();
      resolveModel('openai-compatible', 'qwen2.5-coder');

      expect(createOpenAICompatible).toHaveBeenCalledWith(
        expect.objectContaining({ supportsStructuredOutputs: true }),
      );
    });

    it('REFUSES a bring-your-own key: the endpoint is the platform\'s own server, not the caller\'s account', async () => {
      // A local server ignores the key, so honouring one served the request on
      // the PLATFORM's model while recording keySource 'request' — which the
      // quota ledger leaves out of the platform token budget — and forwarded the
      // caller's secret to the operator's endpoint.
      process.env.OPENAI_COMPATIBLE_BASE_URL = 'http://ask-model:12434/v1';
      process.env.OPENAI_COMPATIBLE_MODELS = 'qwen2.5-coder';
      const { createModelWithKey, resolveModelSelection } = await freshImport();
      const key = 'x'.repeat(24);

      expect(() => createModelWithKey('openai-compatible', 'qwen2.5-coder', key)).toThrow('does not accept an API key');
      expect(() => resolveModelSelection({ provider: 'openai-compatible', model: 'qwen2.5-coder', apiKey: key })).toThrow('does not accept an API key');
      expect(createOpenAICompatible).not.toHaveBeenCalled();
    });

    it('resolveModel rejects a model id not served by the local endpoint', async () => {
      process.env.OPENAI_COMPATIBLE_BASE_URL = 'http://ask-model:12434/v1';
      process.env.OPENAI_COMPATIBLE_MODELS = 'qwen2.5-coder';

      const { resolveModel } = await freshImport();
      expect(() => resolveModel('openai-compatible', 'not-served')).toThrow(/not available/);
    });
  });

  // Module exports
  describe('resolveModelSelection', () => {
    const onlyKeys = (keys: Record<string, string>) => {
      for (const k of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY', 'XAI_API_KEY', 'AWS_ACCESS_KEY_ID']) delete process.env[k];
      Object.assign(process.env, keys);
    };

    it('uses the requested provider + model', async () => {
      onlyKeys({ ANTHROPIC_API_KEY: 'k' });
      const { resolveModelSelection } = await freshImport();
      const r = resolveModelSelection({ provider: 'anthropic', model: 'claude-sonnet-5-5' });
      expect(r).toMatchObject({ provider: 'anthropic', modelId: 'claude-sonnet-5-5', model: { modelId: 'claude-sonnet-5-5' } });
      expect(r.fallbackFrom).toBeUndefined();
    });

    it('defaults to the provider\'s first catalog model when only a provider is named', async () => {
      onlyKeys({ ANTHROPIC_API_KEY: 'k' });
      const { resolveModelSelection, getProviderModels } = await freshImport();
      expect(resolveModelSelection({ provider: 'anthropic' }).modelId).toBe(getProviderModels('anthropic')[0].id);
    });

    it('refuses a model without a provider', async () => {
      onlyKeys({ ANTHROPIC_API_KEY: 'k' });
      const { resolveModelSelection } = await freshImport();
      expect(() => resolveModelSelection({ model: 'claude-sonnet-5-5' })).toThrow(/without a `provider`/);
      // REGRESSION: a caller's key with no provider used to be dropped and the
      // request served on the platform key.
      expect(() => resolveModelSelection({ apiKey: 'byo' })).toThrow(/`apiKey` was supplied without a `provider`/);
    });

    it('picks the first configured provider when nothing is named, and errors when none is', async () => {
      onlyKeys({ OPENAI_API_KEY: 'k' });
      let mod = await freshImport();
      expect(mod.resolveModelSelection({}).provider).toBe('openai');

      onlyKeys({});
      mod = await freshImport();
      expect(() => mod.resolveModelSelection({})).toThrow(/AI is not configured/);
    });

    it('throws its configuration errors as AIConfigurationErrors (ours, so handleAIError keeps their env-var text)', async () => {
      const caught = (fn: () => unknown): { name?: string; statusCode?: number; code?: string; message?: string } => {
        try { fn(); } catch (err) { return err as never; }
        throw new Error('expected a throw');
      };
      onlyKeys({});
      let mod = await freshImport();
      expect(caught(() => mod.resolveModelSelection({}))).toMatchObject({ name: 'AIConfigurationError', statusCode: 500, code: 'INTERNAL_ERROR' });
      expect(caught(() => mod.resolveModel('anthropic', 'claude-sonnet-5-5'))).toMatchObject({ name: 'AIConfigurationError', statusCode: 500 });
      expect(caught(() => mod.resolveModelSelection({ model: 'm' }))).toMatchObject({ name: 'AIConfigurationError', statusCode: 400, code: 'VALIDATION_ERROR' });
      expect(caught(() => mod.createModelWithKey('nope', 'm', 'k'))).toMatchObject({ name: 'AIConfigurationError', statusCode: 400 });
      expect(caught(() => mod.createModelWithKey('openai', 'no-such-model', 'k'))).toMatchObject({ name: 'AIConfigurationError', statusCode: 400 });

      onlyKeys({ OPENAI_API_KEY: 'k' });
      mod = await freshImport();
      expect(caught(() => mod.resolveModel('openai', 'no-such-model'))).toMatchObject({ name: 'AIConfigurationError', statusCode: 400, code: 'VALIDATION_ERROR' });
    });

    it('falls back to a platform provider when the requested one fails', async () => {
      onlyKeys({ OPENAI_API_KEY: 'k' });
      const { resolveModelSelection, getProviderModels } = await freshImport();
      const r = resolveModelSelection({ provider: 'anthropic', model: 'claude-sonnet-5-5', fallbacks: ['google', 'openai'] });
      expect(r).toMatchObject({ provider: 'openai', modelId: getProviderModels('openai')[0].id, fallbackFrom: 'anthropic' });
    });

    it('never falls back for a BYO-key request, even when a fallback would resolve', async () => {
      onlyKeys({ OPENAI_API_KEY: 'k' });
      const { resolveModelSelection } = await freshImport();
      expect(() => resolveModelSelection({
        provider: 'anthropic', model: 'nonexistent-model', apiKey: 'byo', fallbacks: ['openai'],
      })).toThrow(/not available for provider/);
    });

    it('rethrows the original error when every fallback is unavailable', async () => {
      onlyKeys({});
      const { resolveModelSelection } = await freshImport();
      expect(() => resolveModelSelection({ provider: 'anthropic', model: 'claude-sonnet-5-5', fallbacks: ['openai'] }))
        .toThrow('AI provider "anthropic" is not configured');
    });
  });

  describe('module exports', () => {
    it('should export all expected functions', async () => {
      const mod = await freshImport();

      expect(typeof mod.getAvailableProviders).toBe('function');
      expect(typeof mod.getProviderModels).toBe('function');
      expect(typeof mod.resolveModel).toBe('function');
      expect(typeof mod.createModelWithKey).toBe('function');
    });
  });
});

describe('Bedrock credentials', () => {
  const ENV = process.env;
  beforeEach(() => {
    jest.clearAllMocks();
    // A region AND a credential source — Bedrock needs both to be advertised.
    process.env = { ...ENV, AWS_REGION: 'us-east-1', AWS_WEB_IDENTITY_TOKEN_FILE: '/var/run/secrets/token', BEDROCK_ENABLED: 'true' };
    delete process.env.AWS_ACCESS_KEY_ID;
    delete process.env.AWS_SECRET_ACCESS_KEY;
  });
  afterAll(() => { process.env = ENV; });

  it('hands Bedrock the AWS credential chain, so an IAM role works without static keys', async () => {
    // Regression: bare `createAmazonBedrock()` reads only AWS_ACCESS_KEY_ID /
    // AWS_SECRET_ACCESS_KEY, so on EKS Pod Identity (no env keys) every call
    // failed with "AWS SigV4 authentication requires AWS credentials".
    const { resolveModel } = await freshImport();
    resolveModel('amazon-bedrock', 'us.anthropic.claude-sonnet-5-5');

    expect(fromNodeProviderChain).toHaveBeenCalled();
    expect(createAmazonBedrock).toHaveBeenCalledWith(
      expect.objectContaining({ credentialProvider: credentialChain }),
    );
  });
});

/**
 * The operator's default (`AI_DEFAULT_PROVIDER` / `AI_DEFAULT_MODEL`).
 *
 * Mirrors the EKS install: every pod has `AWS_REGION` (app-env) and the self-hosted
 * model's URL. Opting Bedrock in (`AI_BEDROCK_PROFILES` plus a Pod Identity role,
 * which injects `AWS_CONTAINER_CREDENTIALS_FULL_URI`) registers it AFTER the
 * self-hosted provider, so without a configured default the self-hosted model stays
 * the effective default; these pin that, and what a configured default changes.
 */
describe('platform default provider (AI_DEFAULT_PROVIDER)', () => {
  const ENV = process.env;
  const EKS_BASE = {
    AWS_REGION: 'us-east-1',
    OPENAI_COMPATIBLE_BASE_URL: 'http://ask-model:11434/v1',
    OPENAI_COMPATIBLE_MODELS: 'qwen2.5:32b-instruct-ctx16k|Qwen 2.5 32B Instruct',
  };
  // A Bedrock grant as eks setup.sh produces it: the Pod Identity role plus the
  // opted-in profiles (app-env carries AI_BEDROCK_PROFILES to every pod).
  const POD_IDENTITY = {
    AWS_CONTAINER_CREDENTIALS_FULL_URI: 'http://169.254.170.23/v1/credentials',
    AI_BEDROCK_PROFILES: 'us.anthropic.claude-haiku-5-5,us.anthropic.claude-sonnet-5-5',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = { ...ENV, ...EKS_BASE };
    for (const k of [
      'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY', 'XAI_API_KEY',
      'AWS_ACCESS_KEY_ID', 'AWS_CONTAINER_CREDENTIALS_FULL_URI', 'AWS_CONTAINER_CREDENTIALS_RELATIVE_URI',
      'AWS_WEB_IDENTITY_TOKEN_FILE', 'AWS_PROFILE', 'BEDROCK_ENABLED', 'AI_BEDROCK_PROFILES', 'AI_DEFAULT_PROVIDER', 'AI_DEFAULT_MODEL',
      'AI_FAILOVER_PROVIDERS',
    ]) delete process.env[k];
  });
  afterAll(() => { process.env = ENV; });

  it('REGRESSION: without a default, the self-hosted model stays the implicit default after Bedrock is opted in', async () => {
    // Registry order decides it, and the self-hosted provider used to register LAST,
    // so every service without a pin (reporting, message, compose) went to Bedrock.
    Object.assign(process.env, POD_IDENTITY);
    const { resolveModelSelection, getAvailableProviders } = await freshImport();
    expect(getAvailableProviders().map((p) => p.id)).toEqual(['openai-compatible', 'amazon-bedrock']);
    expect(resolveModelSelection({}).provider).toBe('openai-compatible');
  });

  it('keeps the self-hosted model as the default when AI_DEFAULT_PROVIDER names it, even after Bedrock appears', async () => {
    Object.assign(process.env, POD_IDENTITY, { AI_DEFAULT_PROVIDER: 'openai-compatible' });
    const { resolveModelSelection, getAvailableProviders } = await freshImport();
    expect(getAvailableProviders().map((p) => p.id)).toEqual(['openai-compatible', 'amazon-bedrock']);
    expect(resolveModelSelection({})).toMatchObject({
      provider: 'openai-compatible', modelId: 'qwen2.5:32b-instruct-ctx16k', keySource: 'platform',
    });
  });

  it('serves the configured default model', async () => {
    Object.assign(process.env, POD_IDENTITY, {
      AI_DEFAULT_PROVIDER: 'amazon-bedrock', AI_DEFAULT_MODEL: 'us.anthropic.claude-sonnet-5-5',
    });
    const { resolveModelSelection } = await freshImport();
    expect(resolveModelSelection({})).toMatchObject({ provider: 'amazon-bedrock', modelId: 'us.anthropic.claude-sonnet-5-5' });
  });

  it('uses the provider\'s FIRST model when only AI_DEFAULT_PROVIDER is set — Haiku 5.5 for Bedrock, never Sonnet', async () => {
    Object.assign(process.env, POD_IDENTITY, { AI_DEFAULT_PROVIDER: 'amazon-bedrock' });
    const { resolveModelSelection } = await freshImport();
    expect(resolveModelSelection({}).modelId).toBe('us.anthropic.claude-haiku-5-5');
  });

  it('accepts the provider id case-insensitively (envOneOf canonical spelling)', async () => {
    Object.assign(process.env, { AI_DEFAULT_PROVIDER: 'OpenAI-Compatible' });
    const { resolveModelSelection } = await freshImport();
    expect(resolveModelSelection({}).provider).toBe('openai-compatible');
  });

  it('FAILS — never falls back — when the configured default provider is not available', async () => {
    // Bedrock named, but this runtime has no AWS role: refusing beats quietly sending
    // the request to the self-hosted model (or anywhere else) the operator did not pick.
    Object.assign(process.env, { AI_DEFAULT_PROVIDER: 'amazon-bedrock' });
    const { resolveModelSelection, platformDefaultProblem } = await freshImport();
    expect(() => resolveModelSelection({})).toThrow(/AI_DEFAULT_PROVIDER/);
    expect(platformDefaultProblem()).toMatchObject({
      setting: 'AI_DEFAULT_PROVIDER',
      detail: expect.stringContaining('AI_DEFAULT_PROVIDER is "amazon-bedrock", but that provider is not configured'),
    });
  });

  it('FAILS when AI_DEFAULT_MODEL is not offered by the default provider; the details (what is) are logged, not sent', async () => {
    Object.assign(process.env, POD_IDENTITY, { AI_DEFAULT_PROVIDER: 'amazon-bedrock', AI_DEFAULT_MODEL: 'anthropic.claude-typo' });
    const { resolveModelSelection, platformDefaultProblem } = await freshImport();
    expect(() => resolveModelSelection({})).toThrow(/AI_DEFAULT_MODEL/);
    expect(platformDefaultProblem()!.detail).toMatch(/AI_DEFAULT_MODEL is "anthropic\.claude-typo".*us\.anthropic\.claude-haiku-5-5/);
  });

  it('FAILS when AI_DEFAULT_MODEL is a catalog model the deployment did not grant', async () => {
    Object.assign(process.env, POD_IDENTITY, { AI_DEFAULT_PROVIDER: 'amazon-bedrock', AI_DEFAULT_MODEL: 'us.anthropic.claude-opus-5-5' });
    const { resolveModelSelection, platformDefaultProblem } = await freshImport();
    expect(() => resolveModelSelection({})).toThrow(/AI_DEFAULT_MODEL/);
    expect(platformDefaultProblem()!.detail).toContain('AI_DEFAULT_MODEL is "us.anthropic.claude-opus-5-5"');
  });

  it('REGRESSION: the tenant-facing error names ONLY the env var — no provider ids, model ids or granted profiles', async () => {
    // classifyAIError passes an AIConfigurationError's message to the tenant verbatim.
    const caught = (fn: () => unknown): Error => {
      try { fn(); } catch (err) { return err as Error; }
      throw new Error('expected a throw');
    };
    Object.assign(process.env, POD_IDENTITY, { AI_DEFAULT_PROVIDER: 'amazon-bedrock', AI_DEFAULT_MODEL: 'anthropic.claude-typo' });
    let mod = await freshImport();
    let err = caught(() => mod.resolveModelSelection({}));
    expect(err).toMatchObject({ name: 'AIConfigurationError', statusCode: 500 });
    expect(err.message).toContain('AI_DEFAULT_MODEL');
    expect(err.message).not.toMatch(/claude|bedrock|haiku|sonnet|typo/i);
    expect(mod.platformDefaultProblem()!.message).toBe(err.message);

    delete process.env.AI_DEFAULT_MODEL;
    delete process.env.AI_BEDROCK_PROFILES;
    delete process.env.AWS_CONTAINER_CREDENTIALS_FULL_URI;
    mod = await freshImport();
    err = caught(() => mod.resolveModelSelection({}));
    expect(err.message).toContain('AI_DEFAULT_PROVIDER');
    expect(err.message).not.toMatch(/bedrock/i);
  });

  it('warnOnMisconfiguredAiDefault() reports the problem at boot, and nothing when the default can serve', async () => {
    Object.assign(process.env, POD_IDENTITY, { AI_DEFAULT_PROVIDER: 'amazon-bedrock', AI_DEFAULT_MODEL: 'us.anthropic.claude-opus-5-5' });
    expect((await freshImport()).warnOnMisconfiguredAiDefault()).toContain('AI_DEFAULT_MODEL is "us.anthropic.claude-opus-5-5"');
    process.env.AI_DEFAULT_MODEL = 'us.anthropic.claude-sonnet-5-5';
    expect((await freshImport()).warnOnMisconfiguredAiDefault()).toBeNull();
    delete process.env.AI_DEFAULT_PROVIDER;
    expect((await freshImport()).warnOnMisconfiguredAiDefault()).toBeNull();
  });

  it('platformDefault() reports the SAME resolution the server enforces, never throwing', async () => {
    process.env.AI_DEFAULT_PROVIDER = 'openai-compatible';
    expect((await freshImport()).platformDefault()).toEqual({ provider: 'openai-compatible', model: 'qwen2.5:32b-instruct-ctx16k', available: true, configured: true });

    // Named but not configured here (no AWS role): reported, flagged unavailable.
    process.env.AI_DEFAULT_PROVIDER = 'amazon-bedrock';
    expect((await freshImport()).platformDefault()).toEqual({ provider: 'amazon-bedrock', model: null, available: false, configured: true });

    Object.assign(process.env, POD_IDENTITY, { AI_DEFAULT_MODEL: 'us.anthropic.claude-opus-5-5' });
    const m = await freshImport();
    expect(m.platformDefault()).toEqual({ provider: 'amazon-bedrock', model: 'us.anthropic.claude-opus-5-5', available: false, configured: true });
    expect(() => m.resolveModelSelection({})).toThrow(/AI_DEFAULT_MODEL/);

    process.env.AI_DEFAULT_MODEL = 'us.anthropic.claude-sonnet-5-5';
    const ok = await freshImport();
    expect(ok.platformDefault()).toEqual({ provider: 'amazon-bedrock', model: 'us.anthropic.claude-sonnet-5-5', available: true, configured: true });
    expect(ok.resolveModelSelection({}).modelId).toBe('us.anthropic.claude-sonnet-5-5');
  });

  it('REGRESSION: with no AI_DEFAULT_PROVIDER, platformDefault() reports the EFFECTIVE default (configured: false), never null', async () => {
    // `default: null` let the dashboard's pickers choose by their own ordering —
    // "Amazon Bedrock" sorts first — and send it explicitly with the repo token.
    Object.assign(process.env, POD_IDENTITY);
    const m = await freshImport();
    expect(m.platformDefault()).toEqual({ provider: 'openai-compatible', model: 'qwen2.5:32b-instruct-ctx16k', available: true, configured: false });
    // Exactly what a request naming no provider is served by.
    expect(m.resolveModelSelection({})).toMatchObject({ provider: 'openai-compatible', modelId: 'qwen2.5:32b-instruct-ctx16k' });
    expect(m.platformDefaultProblem()).toBeNull();
  });

  it('platformDefault() is null only when no provider is available at all', async () => {
    delete process.env.OPENAI_COMPATIBLE_BASE_URL;
    expect((await freshImport()).platformDefault()).toBeNull();
  });

  it('a request\'s fallbacks are INTERSECTED with AI_FAILOVER_PROVIDERS, never a replacement for the pin', async () => {
    // The operator pinned failover to the self-hosted model; a request listing
    // Bedrock must not route there on its own say-so.
    Object.assign(process.env, POD_IDENTITY, { AI_FAILOVER_PROVIDERS: 'openai-compatible' });
    let m = await freshImport();
    expect(() => m.resolveModelSelection({ provider: 'anthropic', fallbacks: ['amazon-bedrock'] })).toThrow('AI provider "anthropic" is not configured');
    expect(m.resolveModelSelection({ provider: 'anthropic', fallbacks: ['amazon-bedrock', 'openai-compatible'] }))
      .toMatchObject({ provider: 'openai-compatible', fallbackFrom: 'anthropic' });

    delete process.env.AI_FAILOVER_PROVIDERS;
    m = await freshImport();
    expect(m.resolveModelSelection({ provider: 'anthropic', fallbacks: ['amazon-bedrock'] })).toMatchObject({ provider: 'amazon-bedrock' });
  });

  it('applies only when no provider is named: an explicit provider still wins', async () => {
    Object.assign(process.env, POD_IDENTITY, { AI_DEFAULT_PROVIDER: 'openai-compatible' });
    const { resolveModelSelection } = await freshImport();
    expect(resolveModelSelection({ provider: 'amazon-bedrock' })).toMatchObject({
      provider: 'amazon-bedrock', modelId: 'us.anthropic.claude-haiku-5-5',
    });
  });

  it('leaves today\'s behaviour unchanged when unset (first configured provider)', async () => {
    const { resolveModelSelection } = await freshImport();
    expect(resolveModelSelection({}).provider).toBe('openai-compatible');
  });
});
