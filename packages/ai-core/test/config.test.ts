// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/** `aiCoreConfig`'s per-access knobs: read from env, defaulted, validated. */

import { afterEach, describe, expect, it } from '@jest/globals';
import { assertEnvValid, envProblems, resetEnvProblems } from '@pipeline-builder/api-core';
import { aiCoreConfig, readEveryAiCoreSetting } from '../src/config.js';
import { modelContextWindow } from '../src/provider-registry.js';

const KEYS = ['AI_FAILOVER_PROVIDERS', 'OPENAI_COMPATIBLE_BASE_URL', 'OPENAI_COMPATIBLE_API_KEY', 'BEDROCK_ENABLED', 'OPENAI_COMPATIBLE_CONTEXT_TOKENS', 'AI_DEFAULT_PROVIDER', 'AI_DEFAULT_MODEL', 'AI_BEDROCK_PROFILES'];
afterEach(() => {
  for (const k of KEYS) delete process.env[k];
  resetEnvProblems();
});

describe('aiCoreConfig', () => {
  it('defaults when unset', () => {
    expect(aiCoreConfig.failoverProviders).toEqual([]);
    expect(aiCoreConfig.openAiCompatibleBaseUrl).toBe('');
    expect(aiCoreConfig.openAiCompatibleApiKey).toBe('');
    expect(aiCoreConfig.bedrockEnabled).toBe(false);
  });

  it('reads each env var', () => {
    process.env.AI_FAILOVER_PROVIDERS = ' xai, ,openai ';
    process.env.OPENAI_COMPATIBLE_BASE_URL = ' http://model:8080/v1 ';
    process.env.OPENAI_COMPATIBLE_API_KEY = 'k';
    process.env.BEDROCK_ENABLED = 'true';
    expect(aiCoreConfig.failoverProviders).toEqual(['xai', 'openai']);
    expect(aiCoreConfig.openAiCompatibleBaseUrl).toBe('http://model:8080/v1');
    expect(aiCoreConfig.openAiCompatibleApiKey).toBe('k');
    expect(aiCoreConfig.bedrockEnabled).toBe(true);
  });

  it('records an unrecognised BEDROCK_ENABLED for the start-up check', () => {
    process.env.BEDROCK_ENABLED = 'yes please';
    expect(aiCoreConfig.bedrockEnabled).toBe(false);
    expect(envProblems().get('BEDROCK_ENABLED')).toMatch(/not a boolean/);
  });

  it('reads the default provider and model, with "" meaning none configured', () => {
    expect(aiCoreConfig.defaultProvider).toBe('');
    expect(aiCoreConfig.defaultModel).toBe('');
    process.env.AI_DEFAULT_PROVIDER = 'amazon-bedrock';
    process.env.AI_DEFAULT_MODEL = ' us.anthropic.claude-haiku-5-5 ';
    expect(aiCoreConfig.defaultProvider).toBe('amazon-bedrock');
    expect(aiCoreConfig.defaultModel).toBe('us.anthropic.claude-haiku-5-5');
  });

  it('records an unknown AI_DEFAULT_PROVIDER for the start-up check instead of running without a default', () => {
    process.env.AI_DEFAULT_PROVIDER = 'bedrok';
    expect(aiCoreConfig.defaultProvider).toBe('');
    expect(envProblems().get('AI_DEFAULT_PROVIDER')).toMatch(/must be one of anthropic, .*amazon-bedrock.*openai-compatible$/);
  });

  it('REGRESSION: AI_DEFAULT_MODEL without AI_DEFAULT_PROVIDER is ignored, never a boot refusal', () => {
    // .env reaches every pod via app-env but the provider pin sits on three manifests:
    // refusing the boot crash-looped reporting and message, which have no pin.
    process.env.AI_DEFAULT_MODEL = 'us.anthropic.claude-haiku-5-5';
    expect(aiCoreConfig.defaultModel).toBe('us.anthropic.claude-haiku-5-5');
    expect(envProblems().has('AI_DEFAULT_MODEL')).toBe(false);
  });

  it('reads the granted Bedrock profiles as a trimmed list', () => {
    expect(aiCoreConfig.bedrockProfiles).toEqual([]);
    process.env.AI_BEDROCK_PROFILES = ' us.anthropic.claude-haiku-5-5 , ,us.anthropic.claude-sonnet-5-5';
    expect(aiCoreConfig.bedrockProfiles).toEqual(['us.anthropic.claude-haiku-5-5', 'us.anthropic.claude-sonnet-5-5']);
  });

  it('REGRESSION: a blank-entries chain means "every configured provider", not "none"', () => {
    process.env.AI_FAILOVER_PROVIDERS = ' , ';
    expect(aiCoreConfig.failoverProviders).toEqual([]);
  });
});

describe('modelContextWindow', () => {
  it('is unknown until the deployment declares the self-hosted window', () => {
    expect(aiCoreConfig.openAiCompatibleContextTokens).toBe(0);
    expect(modelContextWindow('openai-compatible')).toBeUndefined();
  });

  it('reads OPENAI_COMPATIBLE_CONTEXT_TOKENS for the self-hosted provider only', () => {
    process.env.OPENAI_COMPATIBLE_CONTEXT_TOKENS = '8192';
    expect(modelContextWindow('openai-compatible')).toBe(8192);
    // A hosted provider's window is far beyond any prompt this platform builds.
    expect(modelContextWindow('anthropic')).toBeUndefined();
  });
});

describe('readEveryAiCoreSetting', () => {
  it('reads every per-call getter, so a bad value refuses the boot instead of warning on first use', () => {
    process.env.BEDROCK_ENABLED = 'yes please';
    process.env.OPENAI_COMPATIBLE_CONTEXT_TOKENS = '32k';
    process.env.AI_DEFAULT_PROVIDER = 'bedrok';
    expect(envProblems().size).toBe(0);
    readEveryAiCoreSetting();
    expect([...envProblems().keys()].sort()).toEqual(['AI_DEFAULT_PROVIDER', 'BEDROCK_ENABLED', 'OPENAI_COMPATIBLE_CONTEXT_TOKENS']);
    expect(() => assertEnvValid()).toThrow(/Invalid environment configuration/);
  });
});
