// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';

import {
  AI_KEY_PROVIDER_IDS,
  AI_PROVIDER_CATALOG,
  AI_PROVIDER_ENV_VARS,
  AMAZON_BEDROCK_PROVIDER_ID,
  BEDROCK_BYOK_REGIONS,
  PLATFORM_BEDROCK_PROVIDER_ID,
  PLATFORM_ENV_KEY_VARS,
  PLATFORM_PROVIDER_IDS,
  BEDROCK_LONG_TERM_KEY_PATTERN,
  bedrockDefaultProfiles,
  bedrockKeyProblem,
  bedrockProfileFor,
  bedrockModelRegions,
  isPlatformProviderId,
  OPENAI_COMPATIBLE_PROVIDER_ID,
  getAIProviderModels,
  getOpenAICompatibleProvider,
  type AIProviderInfo,
  type AIModelInfo,
} from '../src/constants/ai-providers.js';

// Catalog Structure

describe('AI_PROVIDER_CATALOG', () => {
  it('contains all supported providers', () => {
    expect(AI_PROVIDER_CATALOG).toHaveProperty('anthropic');
    expect(AI_PROVIDER_CATALOG).toHaveProperty('openai');
    expect(AI_PROVIDER_CATALOG).toHaveProperty('google');
    expect(AI_PROVIDER_CATALOG).toHaveProperty('xai');
    expect(AI_PROVIDER_CATALOG).toHaveProperty('amazon-bedrock');
  });

  it('lists the current Anthropic models, with no dated snapshot ids', () => {
    expect(AI_PROVIDER_CATALOG.anthropic.models.map((m) => m.id)).toEqual([
      'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-fable-5-2', 'claude-fable-5-1', 'claude-haiku-5-5',
    ]);
  });

  it('has exactly 5 providers', () => {
    expect(Object.keys(AI_PROVIDER_CATALOG)).toHaveLength(5);
  });

  it.each(Object.entries(AI_PROVIDER_CATALOG))(
    '%s has valid structure',
    (id, info: AIProviderInfo) => {
      expect(info.id).toBe(id);
      expect(typeof info.name).toBe('string');
      expect(info.name.length).toBeGreaterThan(0);
      expect(Array.isArray(info.models)).toBe(true);
      expect(info.models.length).toBeGreaterThan(0);
    },
  );

  it.each(Object.values(AI_PROVIDER_CATALOG).flatMap((p) => p.models))(
    'model "$id" has non-empty id and name',
    (model: AIModelInfo) => {
      expect(typeof model.id).toBe('string');
      expect(model.id.length).toBeGreaterThan(0);
      expect(typeof model.name).toBe('string');
      expect(model.name.length).toBeGreaterThan(0);
    },
  );

  it('provider IDs are lowercase', () => {
    for (const id of Object.keys(AI_PROVIDER_CATALOG)) {
      expect(id).toBe(id.toLowerCase());
    }
  });
});

// Environment Variable Mapping

describe('AI_PROVIDER_ENV_VARS', () => {
  it('has entries for every catalog provider except BYOK-only Amazon Bedrock', () => {
    expect(AI_PROVIDER_ENV_VARS).not.toHaveProperty('amazon-bedrock');
    for (const id of Object.keys(AI_PROVIDER_CATALOG).filter((p) => p !== 'amazon-bedrock')) {
      expect(AI_PROVIDER_ENV_VARS).toHaveProperty(id);
      expect(typeof AI_PROVIDER_ENV_VARS[id]).toBe('string');
      expect(AI_PROVIDER_ENV_VARS[id].length).toBeGreaterThan(0);
    }
  });

  it('maps to expected env var names', () => {
    expect(AI_PROVIDER_ENV_VARS.anthropic).toBe('ANTHROPIC_API_KEY');
    expect(AI_PROVIDER_ENV_VARS.openai).toBe('OPENAI_API_KEY');
    expect(AI_PROVIDER_ENV_VARS.google).toBe('GOOGLE_GENERATIVE_AI_API_KEY');
    expect(AI_PROVIDER_ENV_VARS.xai).toBe('XAI_API_KEY');
  });

  it('PLATFORM_ENV_KEY_VARS lists every platform cloud key a service refuses beside the Platform model', () => {
    expect([...PLATFORM_ENV_KEY_VARS].sort()).toEqual([
      'ANTHROPIC_API_KEY', 'AWS_BEARER_TOKEN_BEDROCK', 'GOOGLE_GENERATIVE_AI_API_KEY', 'OPENAI_API_KEY', 'XAI_API_KEY',
    ]);
  });
});

// getAIProviderModels

describe('getAIProviderModels', () => {
  it('returns models for a valid provider', () => {
    const models = getAIProviderModels('anthropic');
    expect(models.length).toBeGreaterThan(0);
    expect(models[0]).toHaveProperty('id');
    expect(models[0]).toHaveProperty('name');
  });

  it('returns empty array for unknown provider', () => {
    expect(getAIProviderModels('nonexistent')).toEqual([]);
  });

  it('returns the same models as the catalog', () => {
    for (const [id, info] of Object.entries(AI_PROVIDER_CATALOG)) {
      expect(getAIProviderModels(id)).toEqual(info.models);
    }
  });
});

// getOpenAICompatibleProvider (deployment-defined local endpoint)

describe('getOpenAICompatibleProvider', () => {
  const keys = [
    'OPENAI_COMPATIBLE_BASE_URL',
    'OPENAI_COMPATIBLE_MODELS',
    'OPENAI_COMPATIBLE_NAME',
  ] as const;
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const k of keys) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
  });
  afterEach(() => {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it('returns null when no base URL is configured', () => {
    expect(getOpenAICompatibleProvider()).toBeNull();
    expect(getAIProviderModels(OPENAI_COMPATIBLE_PROVIDER_ID)).toEqual([]);
  });

  it('is NOT part of the static catalog', () => {
    expect(AI_PROVIDER_CATALOG).not.toHaveProperty(OPENAI_COMPATIBLE_PROVIDER_ID);
  });

  it('parses id[|name] model entries and honors the name override', () => {
    process.env.OPENAI_COMPATIBLE_BASE_URL = 'http://platform-model:12434/v1';
    process.env.OPENAI_COMPATIBLE_MODELS = 'qwen2.5-coder|Qwen 2.5 Coder, llama3.3';
    process.env.OPENAI_COMPATIBLE_NAME = 'On-prem model';

    const provider = getOpenAICompatibleProvider();
    expect(provider).toEqual({
      id: OPENAI_COMPATIBLE_PROVIDER_ID,
      name: 'On-prem model',
      models: [
        { id: 'qwen2.5-coder', name: 'Qwen 2.5 Coder' },
        { id: 'llama3.3', name: 'llama3.3' },
      ],
    });
    // getAIProviderModels routes through the dynamic resolver for this provider id
    expect(getAIProviderModels(OPENAI_COMPATIBLE_PROVIDER_ID)).toEqual(provider!.models);
  });

  it('defaults to a single "local" model when only a base URL is set', () => {
    process.env.OPENAI_COMPATIBLE_BASE_URL = 'http://platform-model:12434/v1';
    expect(getOpenAICompatibleProvider()!.models).toEqual([{ id: 'local', name: 'Platform model' }]);
    expect(getOpenAICompatibleProvider()!.name).toBe('Platform model (self-hosted)');
  });
});

// BYOK providers and the Platform model ids

describe('AI_KEY_PROVIDER_IDS', () => {
  it('is every catalog provider: Amazon Bedrock included, the Platform model ids never', () => {
    expect([...AI_KEY_PROVIDER_IDS]).toEqual(Object.keys(AI_PROVIDER_CATALOG));
    expect(AI_KEY_PROVIDER_IDS).toContain(AMAZON_BEDROCK_PROVIDER_ID);
    for (const id of PLATFORM_PROVIDER_IDS) expect(AI_KEY_PROVIDER_IDS).not.toContain(id);
  });
});

describe('Platform model provider ids', () => {
  it('are platform-bedrock and openai-compatible, never a catalog (BYOK) id', () => {
    expect([...PLATFORM_PROVIDER_IDS]).toEqual([PLATFORM_BEDROCK_PROVIDER_ID, OPENAI_COMPATIBLE_PROVIDER_ID]);
    expect(PLATFORM_BEDROCK_PROVIDER_ID).toBe('platform-bedrock');
    expect(isPlatformProviderId('platform-bedrock')).toBe(true);
    expect(isPlatformProviderId('openai-compatible')).toBe(true);
    expect(isPlatformProviderId('amazon-bedrock')).toBe(false);
    expect(AI_PROVIDER_CATALOG).not.toHaveProperty('platform-bedrock');
  });
});

describe('BYOK Amazon Bedrock catalog', () => {
  const bedrock = AI_PROVIDER_CATALOG['amazon-bedrock']!;

  it('lists base model ids, each with explicit per-region inference profiles', () => {
    for (const m of bedrock.models) {
      expect(m.id).not.toMatch(/^(?:us|eu|apac|global)\./);
      expect(Object.keys(m.profiles ?? {}).length).toBeGreaterThan(0);
    }
  });

  it('never offers a global. profile', () => {
    for (const m of bedrock.models) {
      for (const profile of Object.values(m.profiles ?? {})) expect(profile).not.toMatch(/^global\./);
    }
  });

  it('applies the profile of the region: eu-west-1 → the eu. profile', () => {
    expect(bedrockProfileFor('anthropic.claude-haiku-5-5', 'eu-west-1')).toBe('eu.anthropic.claude-haiku-5-5');
    expect(bedrockProfileFor('anthropic.claude-haiku-5-5', 'us-east-1')).toBe('us.anthropic.claude-haiku-5-5');
    expect(bedrockProfileFor('anthropic.claude-haiku-5-5', 'mars-north-1')).toBeUndefined();
    expect(bedrockProfileFor('no-such-model', 'us-east-1')).toBeUndefined();
  });

  it('derives the BYOK region list from the catalog, sorted and unique', () => {
    const fromCatalog = [...new Set(bedrock.models.flatMap((m) => Object.keys(m.profiles ?? {})))].sort();
    expect([...BEDROCK_BYOK_REGIONS]).toEqual(fromCatalog);
    expect(BEDROCK_BYOK_REGIONS).toContain('eu-west-1');
    expect(bedrockModelRegions('anthropic.claude-sonnet-5-5')).toContain('eu-west-1');
    expect(bedrockModelRegions('no-such-model')).toEqual([]);
  });

  it('derives the Platform model default profiles (Haiku 5.5, Sonnet 5.5) from the region geography', () => {
    expect(bedrockDefaultProfiles('us-west-2')).toEqual(['us.anthropic.claude-haiku-5-5', 'us.anthropic.claude-sonnet-5-5']);
    expect(bedrockDefaultProfiles('eu-central-1')).toEqual(['eu.anthropic.claude-haiku-5-5', 'eu.anthropic.claude-sonnet-5-5']);
    expect(bedrockDefaultProfiles('ap-southeast-2')).toEqual(['apac.anthropic.claude-haiku-5-5', 'apac.anthropic.claude-sonnet-5-5']);
    expect(bedrockDefaultProfiles('us-gov-west-1')).toBeNull();
    expect(bedrockDefaultProfiles('ca-central-1')).toBeNull();
    expect(bedrockDefaultProfiles('')).toBeNull();
  });
});

describe('bedrockKeyProblem', () => {
  const longTerm = `ABSK${'QmVk'.repeat(20)}`;

  it('accepts a long-term ABSK key', () => {
    expect(bedrockKeyProblem(longTerm)).toBeNull();
  });

  it.each(['', '   ', '\t\n'])('refuses a blank or whitespace key %j', (key) => {
    expect(bedrockKeyProblem(key)).toMatch(/required/);
  });

  it('is the ONE check platform\'s save and ai-core\'s request share: ABSK + 20 or more base64 characters', () => {
    expect(BEDROCK_LONG_TERM_KEY_PATTERN.source).toBe('^ABSK[A-Za-z0-9+/=]{20,}$');
    expect(bedrockKeyProblem(`ABSK${'Q'.repeat(19)}`)).toMatch(/ABSK/);
    expect(bedrockKeyProblem(`ABSK${'Q'.repeat(20)}`)).toBeNull();
    expect(bedrockKeyProblem(`bedrock-api-key-${'Q'.repeat(30)}`)).toBe(
      'Short-term Amazon Bedrock API keys (bedrock-api-key-…) expire within hours and are not accepted; create a long-term Bedrock API key (it starts with ABSK).',
    );
  });

  it('refuses a short-term key with an explicit message', () => {
    expect(bedrockKeyProblem(`bedrock-api-key-${'QmVk'.repeat(20)}`)).toMatch(/short-term/i);
  });

  it('refuses anything that is not a long-term key (another provider\'s, padded, too short)', () => {
    expect(bedrockKeyProblem(`sk-ant-${'x'.repeat(30)}`)).toMatch(/ABSK/);
    expect(bedrockKeyProblem(` ${longTerm}`)).toMatch(/ABSK/);
    expect(bedrockKeyProblem('ABSK')).toMatch(/ABSK/);
  });
});
