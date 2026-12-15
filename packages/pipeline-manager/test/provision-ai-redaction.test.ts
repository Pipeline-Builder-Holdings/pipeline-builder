// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { jest, describe, it, expect, beforeEach, afterAll } from '@jest/globals';
import { stubModule, type AnyFn } from '@pipeline-builder/api-core/testing';

// Stand in for ai-core so the prompt diagnoseFailure would send is observable.
// No `await import()` inside the factory (that deadlocks ESM mocks).
const generateText = jest.fn<AnyFn>();
const resolveModel = jest.fn<AnyFn>((provider: string, id: string) => ({ provider, id }));
const getProviderModels = jest.fn<AnyFn>(() => [{ id: 'catalog-first' }]);
const enableCliEnvKeys = jest.fn<AnyFn>();
jest.unstable_mockModule('@pipeline-builder/ai-core', () => stubModule('@pipeline-builder/ai-core', {
  enableCliEnvKeys,
  generateText,
  resolveModel,
  getProviderModels,
  Output: { object: (spec: unknown) => spec },
}));

const { aiProviderProblem, diagnoseFailure, parseGoal, redactForAi } = await import('../src/agent/ai.js');

describe('redactForAi', () => {
  it('empties the account field of an ARN, keeping its segment count', () => {
    expect(redactForAi('Role arn:aws:iam::123456789012:role/deploy is invalid'))
      .toBe('Role arn:aws:iam:::role/deploy is invalid');
    expect(redactForAi('arn:aws:kms:us-east-1:123456789012:key/abc'))
      .toBe('arn:aws:kms:us-east-1::key/abc');
    expect(redactForAi('arn:aws-us-gov:sts::123456789012:assumed-role/x'))
      .toBe('arn:aws-us-gov:sts:::assumed-role/x');
  });

  it('masks a bare 12-digit account id', () => {
    expect(redactForAi('account 123456789012 lacks permission')).toBe('account [REDACTED] lacks permission');
    expect(redactForAi('(123456789012)')).toBe('([REDACTED])');
  });

  it('leaves UUIDs, timestamps and longer numbers intact', () => {
    const uuid = 'stack/pb/1a2b3c4d-1111-2222-3333-123456789012';
    expect(redactForAi(uuid)).toBe(uuid);
    expect(redactForAi('at 1730505600123 (ms) / 20261102120000')).toBe('at 1730505600123 (ms) / 20261102120000');
    expect(redactForAi('id i-0123456789012abcd')).toBe('id i-0123456789012abcd');
  });

  it('masks secret-shaped values via the shared api-core patterns', () => {
    const out = redactForAi('key AKIAIOSFODNN7EXAMPLE password=hunter22 token ghp_abcdefghijklmnopqrstuvwxyz0123');
    expect(out).not.toContain('AKIAIOSFODNN7EXAMPLE');
    expect(out).not.toContain('hunter22');
    expect(out).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz0123');
  });

  it('passes empty input through', () => {
    expect(redactForAi('')).toBe('');
  });
});

describe('diagnoseFailure', () => {
  const saved = { ...process.env };
  beforeEach(() => {
    generateText.mockReset();
    generateText.mockResolvedValue({ text: ' the role is missing ' } as never);
    resolveModel.mockClear();
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    delete process.env.AI_PROVIDER;
    delete process.env.AI_MODEL;
  });
  afterAll(() => {
    process.env = saved;
  });

  it('sends redacted failure text to the provider', async () => {
    await expect(diagnoseFailure(
      'CREATE_FAILED Role arn:aws:iam::123456789012:role/x in 123456789012 secret=abc123',
    )).resolves.toBe('the role is missing');
    const prompt = (generateText.mock.calls[0]?.[0] as { prompt: string }).prompt;
    expect(prompt).not.toMatch(/123456789012/);
    expect(prompt).not.toContain('abc123');
    expect(prompt).toContain('arn:aws:iam:::role/x');
  });

  it('opts the CLI out of ai-core\'s service mode (env keys) BEFORE it resolves a model', async () => {
    enableCliEnvKeys.mockClear();
    await diagnoseFailure('CREATE_FAILED');
    expect(enableCliEnvKeys).toHaveBeenCalled();
    expect(enableCliEnvKeys.mock.invocationCallOrder[0]).toBeLessThan(resolveModel.mock.invocationCallOrder[0]!);
  });

  it('defaults Anthropic to the current Sonnet rather than the catalog head', async () => {
    await diagnoseFailure('CREATE_FAILED');
    expect(resolveModel).toHaveBeenCalledWith('anthropic', 'claude-sonnet-5-5');
  });

  it('an explicit model still wins', async () => {
    await diagnoseFailure('CREATE_FAILED', { model: 'claude-opus-5-5' });
    expect(resolveModel).toHaveBeenCalledWith('anthropic', 'claude-opus-5-5');
  });

  it('other providers fall back to their catalog head', async () => {
    process.env.OPENAI_API_KEY = 'sk-test';
    await diagnoseFailure('CREATE_FAILED', { provider: 'openai' });
    expect(resolveModel).toHaveBeenCalledWith('openai', 'catalog-first');
  });
});

describe('--ai-provider bedrock runs the Platform model on Amazon Bedrock (the deployment\'s AWS role)', () => {
  const saved = { ...process.env };
  beforeEach(() => {
    generateText.mockReset();
    generateText.mockResolvedValue({ text: 'cause' } as never);
    resolveModel.mockReset();
    resolveModel.mockImplementation((provider: string, id: string) => ({ provider, id }));
    getProviderModels.mockReset();
    // The granted profiles (Haiku 5.5 leads them): the CLI must not follow that order.
    getProviderModels.mockImplementation(() => [{ id: 'us.anthropic.claude-haiku-5-5' }, { id: 'us.anthropic.claude-sonnet-5-5' }]);
    for (const k of ['PLATFORM_MODEL_ENABLED', 'AI_BEDROCK_PROFILES', 'AI_PROVIDER', 'AI_MODEL', 'AWS_DEFAULT_REGION', 'CDK_DEFAULT_REGION']) delete process.env[k];
    process.env.AWS_REGION = 'us-east-1';
  });
  afterAll(() => {
    process.env = saved;
  });

  it('turns the Platform model on for this process, and keeps Sonnet 5.5', async () => {
    let atResolve: string | undefined;
    resolveModel.mockImplementation((provider: string, id: string) => {
      atResolve = process.env.PLATFORM_MODEL_ENABLED;
      return { provider, id };
    });
    await expect(diagnoseFailure('CREATE_FAILED', { provider: 'bedrock' })).resolves.toBe('cause');
    expect(atResolve).toBe('true');
    expect(getProviderModels).toHaveBeenCalledWith('platform-bedrock');
    expect(resolveModel).toHaveBeenCalledWith('platform-bedrock', 'us.anthropic.claude-sonnet-5-5');
  });

  it('uses the first granted profile when Sonnet 5.5 is not granted', async () => {
    process.env.AI_BEDROCK_PROFILES = 'us.anthropic.claude-haiku-5-5';
    getProviderModels.mockImplementation(() => [{ id: 'us.anthropic.claude-haiku-5-5' }]);
    await diagnoseFailure('CREATE_FAILED', { provider: 'bedrock' });
    expect(resolveModel).toHaveBeenCalledWith('platform-bedrock', 'us.anthropic.claude-haiku-5-5');
  });

  it('leaves a Platform model setting the environment already states', async () => {
    process.env.PLATFORM_MODEL_ENABLED = 'false';
    await diagnoseFailure('CREATE_FAILED', { provider: 'bedrock' });
    expect(process.env.PLATFORM_MODEL_ENABLED).toBe('false');
  });

  it('hands the CLI\'s CDK_DEFAULT_REGION to ai-core as AWS_REGION', async () => {
    delete process.env.AWS_REGION;
    process.env.CDK_DEFAULT_REGION = 'eu-west-1';
    await diagnoseFailure('CREATE_FAILED', { provider: 'bedrock' });
    expect(process.env.AWS_REGION).toBe('eu-west-1');
  });

  it('says WHY when the chosen provider still cannot be resolved, instead of degrading silently', async () => {
    resolveModel.mockImplementation(() => { throw new Error('AI provider "platform-bedrock" is not configured here.'); });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await expect(diagnoseFailure('CREATE_FAILED', { provider: 'bedrock' })).resolves.toBeNull();
      const printed = warn.mock.calls.map((c) => String(c[0])).join('\n');
      expect(printed).toMatch(/platform-bedrock/);
      expect(printed).toMatch(/AWS_REGION/);
      expect(printed).toMatch(/AI_BEDROCK_PROFILES/);
      // The provision flag is `--model`; there is no `--ai-model`.
      expect(printed).toMatch(/--model\b/);
      expect(printed).not.toMatch(/--ai-model/);
    } finally {
      warn.mockRestore();
    }
  });
});

describe('the Platform model default outside the US', () => {
  const saved = { ...process.env };
  afterAll(() => {
    process.env = saved;
  });

  it('keeps Sonnet 5.5 in the region\'s own geography, not the first profile', async () => {
    for (const k of ['PLATFORM_MODEL_ENABLED', 'AI_BEDROCK_PROFILES', 'AI_PROVIDER', 'AI_MODEL', 'AWS_DEFAULT_REGION', 'CDK_DEFAULT_REGION']) delete process.env[k];
    process.env.AWS_REGION = 'eu-west-1';
    generateText.mockReset();
    generateText.mockResolvedValue({ text: 'cause' } as never);
    resolveModel.mockReset();
    resolveModel.mockImplementation((provider: string, id: string) => ({ provider, id }));
    getProviderModels.mockReset();
    getProviderModels.mockImplementation(() => [{ id: 'eu.anthropic.claude-haiku-5-5' }, { id: 'eu.anthropic.claude-sonnet-5-5' }]);
    await diagnoseFailure('CREATE_FAILED', { provider: 'bedrock' });
    expect(resolveModel).toHaveBeenCalledWith('platform-bedrock', 'eu.anthropic.claude-sonnet-5-5');
  });

  it('treats an empty PLATFORM_MODEL_ENABLED as unset', async () => {
    for (const k of ['AI_BEDROCK_PROFILES', 'AI_PROVIDER', 'AI_MODEL']) delete process.env[k];
    process.env.AWS_REGION = 'eu-west-1';
    process.env.PLATFORM_MODEL_ENABLED = '';
    resolveModel.mockReset();
    let atResolve: string | undefined;
    resolveModel.mockImplementation((provider: string, id: string) => {
      atResolve = process.env.PLATFORM_MODEL_ENABLED;
      return { provider, id };
    });
    await diagnoseFailure('CREATE_FAILED', { provider: 'bedrock' });
    expect(atResolve).toBe('true');
  });

  it('names PLATFORM_MODEL_ENABLED when the environment turned the Platform model off', async () => {
    process.env.PLATFORM_MODEL_ENABLED = 'false';
    resolveModel.mockReset();
    resolveModel.mockImplementation(() => { throw new Error('AI provider "platform-bedrock" is not configured (disabled).'); });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await diagnoseFailure('CREATE_FAILED', { provider: 'bedrock' });
      const printed = warn.mock.calls.map((c) => String(c[0])).join('\n');
      expect(printed).toMatch(/PLATFORM_MODEL_ENABLED=false/);
    } finally {
      warn.mockRestore();
    }
  });
});

describe('a model call that fails says so', () => {
  const saved = { ...process.env };
  afterAll(() => {
    process.env = saved;
  });

  it('diagnoseFailure warns with the (redacted) reason instead of returning null silently', async () => {
    process.env.XAI_API_KEY = 'x'.repeat(24);
    delete process.env.AI_MODEL;
    resolveModel.mockReset();
    resolveModel.mockImplementation((provider: string, id: string) => ({ provider, id }));
    generateText.mockReset();
    generateText.mockRejectedValue(new Error('AccessDeniedException: arn:aws:iam::123456789012:role/x is not authorized') as never);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await expect(diagnoseFailure('CREATE_FAILED', { provider: 'xai' })).resolves.toBeNull();
      const printed = warn.mock.calls.map((c) => String(c[0])).join('\n');
      expect(printed).toMatch(/AccessDeniedException/);
      expect(printed).toMatch(/xai/);
      expect(printed).not.toMatch(/123456789012/);
    } finally {
      warn.mockRestore();
    }
  });

  it('parseGoal warns too', async () => {
    process.env.GOOGLE_GENERATIVE_AI_API_KEY = 'g'.repeat(24);
    generateText.mockReset();
    generateText.mockRejectedValue(new Error('API key not valid') as never);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await expect(parseGoal('deploy to eks', { provider: 'google' })).resolves.toBeNull();
      const printed = warn.mock.calls.map((c) => String(c[0])).join('\n');
      expect(printed).toMatch(/API key not valid/);
    } finally {
      warn.mockRestore();
    }
  });
});

describe('aiProviderProblem', () => {
  it('accepts every key provider and the bedrock alias', () => {
    for (const p of ['anthropic', 'openai', 'google', 'xai', 'bedrock', 'platform-bedrock', undefined]) {
      expect(aiProviderProblem({ provider: p })).toBeNull();
    }
  });

  it('refuses amazon-bedrock (a customer key the CLI never reads) and points at bedrock', () => {
    expect(aiProviderProblem({ provider: 'amazon-bedrock' })).toMatch(/--ai-provider bedrock/);
  });

  it('refuses an unknown provider, listing the supported ones', () => {
    const problem = aiProviderProblem({ provider: 'antrhopic' });
    expect(problem).toMatch(/antrhopic/);
    expect(problem).toMatch(/anthropic\|openai\|google\|xai\|bedrock/);
  });
});

describe('a stalled provider is bounded', () => {
  const saved = { ...process.env };
  beforeEach(() => {
    generateText.mockReset();
    resolveModel.mockReset();
    resolveModel.mockImplementation((provider: string, id: string) => ({ provider, id }));
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    delete process.env.AI_PROVIDER;
    delete process.env.AI_MODEL;
    process.env.AI_TIMEOUT_MS = '20';
  });
  afterAll(() => {
    process.env = saved;
  });

  it('diagnoseFailure gives up after AI_TIMEOUT_MS, with one retry and an output cap', async () => {
    // A provider that never answers and ignores the abort signal.
    generateText.mockImplementation(() => new Promise(() => undefined));
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const err = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await expect(diagnoseFailure('CREATE_FAILED stalled')).resolves.toBeNull();
      const args = generateText.mock.calls[0]?.[0] as { maxRetries?: number; maxOutputTokens?: number; abortSignal?: AbortSignal };
      expect(args.maxRetries).toBe(1);
      expect(args.maxOutputTokens).toBe(600);
      expect(args.abortSignal).toBeInstanceOf(AbortSignal);
      const printed = [...warn.mock.calls, ...log.mock.calls, ...err.mock.calls].flat().join(' ');
      expect(printed).toMatch(/did not answer within 20 ms/);
    } finally {
      warn.mockRestore();
      log.mockRestore();
      err.mockRestore();
    }
  });

  it('parseGoal gives up too, with a smaller output cap', async () => {
    generateText.mockImplementation(() => new Promise(() => undefined));
    await expect(parseGoal('docker on my laptop')).resolves.toBeNull();
    const args = generateText.mock.calls[0]?.[0] as { maxRetries?: number; maxOutputTokens?: number };
    expect(args.maxRetries).toBe(1);
    expect(args.maxOutputTokens).toBe(300);
  });
});
