// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Model-class weighting of `aiCalls` (AI_MODEL_WEIGHTS): OFF by default (every
 * model weighs 1).
 */

import { describe, it, expect, afterEach } from '@jest/globals';
import { aiCallWeight, parseAiModelWeights } from '../src/services/ai-call-weight.js';

afterEach(() => {
  delete process.env.AI_MODEL_WEIGHTS;
});

describe('aiCallWeight', () => {
  it('weighs every model 1 when AI_MODEL_WEIGHTS is unset, the Platform model included', () => {
    expect(aiCallWeight({ provider: 'anthropic', modelId: 'claude-opus-4-1' })).toBe(1);
    expect(aiCallWeight({ provider: 'openai', modelId: 'gpt-5' })).toBe(1);
    expect(aiCallWeight({ provider: 'platform-bedrock', modelId: 'us.anthropic.claude-haiku-5-5' })).toBe(1);
  });

  it('matches the longest key contained in the model id, and a provider key first', () => {
    process.env.AI_MODEL_WEIGHTS = JSON.stringify({ 'opus': 3, 'sonnet': 1, 'haiku': 1, 'opus-mini': 2, 'bedrock': 5 });
    expect(aiCallWeight({ provider: 'anthropic', modelId: 'claude-opus-4-1' })).toBe(3);
    expect(aiCallWeight({ provider: 'anthropic', modelId: 'claude-opus-mini-1' })).toBe(2);
    expect(aiCallWeight({ provider: 'anthropic', modelId: 'claude-haiku-4-5' })).toBe(1);
    expect(aiCallWeight({ provider: 'bedrock', modelId: 'anthropic.claude-opus' })).toBe(5);
    expect(aiCallWeight({ provider: 'google', modelId: 'gemini-pro' })).toBe(1);
  });

  it('the shipped {"sonnet":3}: Platform-model Sonnet weighs 3, Haiku 1', () => {
    process.env.AI_MODEL_WEIGHTS = '{"sonnet":3}';
    expect(aiCallWeight({ provider: 'platform-bedrock', modelId: 'us.anthropic.claude-sonnet-5-5' })).toBe(3);
    expect(aiCallWeight({ provider: 'platform-bedrock', modelId: 'eu.anthropic.claude-haiku-5-5' })).toBe(1);
  });

  it('a weight of 0 for a provider makes its calls reserve nothing', () => {
    process.env.AI_MODEL_WEIGHTS = '{"platform-bedrock": 0}';
    expect(aiCallWeight({ provider: 'platform-bedrock', modelId: 'us.anthropic.claude-sonnet-5-5' })).toBe(0);
  });
});

describe('parseAiModelWeights', () => {
  it('ignores malformed JSON, non-objects and out-of-range entries (never fatal)', () => {
    expect(parseAiModelWeights('not json')).toEqual({});
    expect(parseAiModelWeights('[1,2]')).toEqual({});
    expect(parseAiModelWeights('{"opus": 3, "bad": -1, "big": 1000, "frac": 1.5, "str": "2"}')).toEqual({ opus: 3 });
  });
});
