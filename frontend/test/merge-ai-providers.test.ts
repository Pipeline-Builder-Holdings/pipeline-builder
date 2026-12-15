// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * mergeAIProviders / pickDefaultProvider: the AI picker's entries and its default
 * (plan v4 §4b, §5).
 *
 *  - ONE "Platform model" entry (the deployment's own backend: Amazon Bedrock on
 *    the deployment's role, or the self-hosted model), then every BYOK provider
 *    in CATALOG order — Anthropic, OpenAI, Google, xAI, Amazon Bedrock — each
 *    marked by whether the organization saved a key for it.
 *  - The Platform model is THE default while it is available (`default` on
 *    `GET …/providers` is non-null), even when the organization saved keys.
 *  - Otherwise there is NO default: nothing is preselected and the user picks.
 *  - Outside its window the entry is listed but disabled with the window's
 *    message; with the platform model disabled it is not listed at all.
 */

import { describe, it, expect } from '@jest/globals';
import { mergeAIProviders, pickDefaultModel, pickDefaultProvider } from '@/hooks/useAIProviders';
import type { PlatformDefault, PlatformModelWindow } from '@/lib/ai-constants';

const OPEN: PlatformModelWindow = { state: 'always-on', message: null, resumesAt: null, closesAt: null };
const CLOSED: PlatformModelWindow = {
  state: 'closed',
  message: 'The platform model runs 07:45-17:00 EST and is off right now; back at 07:45',
  resumesAt: '2026-12-15T12:45:00.000Z',
  closesAt: null,
};
const DISABLED: PlatformModelWindow = { state: 'disabled', message: null, resumesAt: null, closesAt: null };

const bedrockPlatform = { id: 'platform-bedrock', name: 'Platform model (Amazon Bedrock)', models: [
  { id: 'us.anthropic.claude-haiku-5-5', name: 'Claude Haiku 5.5' },
  { id: 'us.anthropic.claude-sonnet-5-5', name: 'Claude Sonnet 5.5' },
] };
const selfHosted = { id: 'openai-compatible', name: 'Platform model (self-hosted)', models: [{ id: 'qwen', name: 'Qwen' }] };

const bedrockDefault: PlatformDefault = { provider: 'platform-bedrock', model: 'us.anthropic.claude-sonnet-5-5', backend: 'bedrock', window: OPEN };

const providersRes = (providers: unknown[], d: PlatformDefault | null, window: PlatformModelWindow) =>
  ({ data: { providers, default: d, window } }) as never;
const orgRes = (providers: Record<string, unknown>) => ({ success: true, statusCode: 200, data: { providers, aiEnabled: true } }) as never;

const BYOK_ORDER = ['anthropic', 'openai', 'google', 'xai', 'amazon-bedrock'];

describe('mergeAIProviders', () => {
  it('lists the available Platform model first, then the org-key providers, then the rest — each group in catalog order', () => {
    const merged = mergeAIProviders(providersRes([bedrockPlatform], bedrockDefault, OPEN), orgRes({ openai: { configured: true }, 'amazon-bedrock': { configured: true, region: 'us-east-1' } }));
    expect(merged.map((p) => `${p.id}:${p.source}`)).toEqual([
      'platform-bedrock:platform',
      'openai:org',
      'amazon-bedrock:org',
      'anthropic:none',
      'google:none',
      'xai:none',
    ]);
    expect(merged[0]).toMatchObject({ name: 'Platform model', backend: 'bedrock', models: bedrockPlatform.models });
  });

  it('labels an org-saved Amazon Bedrock key `org` and carries its saved region', () => {
    const merged = mergeAIProviders(null, orgRes({ 'amazon-bedrock': { configured: true, region: 'eu-west-1' } }));
    expect(merged.find((p) => p.id === 'amazon-bedrock')).toMatchObject({ source: 'org', orgRegion: 'eu-west-1' });
  });

  it('lists only the BYOK catalog when every source failed', () => {
    const merged = mergeAIProviders(null, null);
    expect(merged.map((p) => p.id)).toEqual(BYOK_ORDER);
    expect(merged.every((p) => p.source === 'none')).toBe(true);
  });

  it('shows the Platform model disabled, with the window message, outside its window', () => {
    const merged = mergeAIProviders(providersRes([bedrockPlatform], null, CLOSED), null);
    expect(merged[0]).toMatchObject({ id: 'platform-bedrock', source: 'platform', unavailable: CLOSED.message });
  });

  it('puts the org-key providers above an unavailable Platform model', () => {
    const merged = mergeAIProviders(providersRes([bedrockPlatform], null, CLOSED), orgRes({ xai: { configured: true } }));
    expect(merged.map((p) => p.id)).toEqual(['xai', 'platform-bedrock', 'anthropic', 'openai', 'google', 'amazon-bedrock']);
  });

  it('hides the Platform model when it is disabled', () => {
    const merged = mergeAIProviders(providersRes([bedrockPlatform], null, DISABLED), null);
    expect(merged.some((p) => p.source === 'platform')).toBe(false);
    expect(merged.map((p) => p.id)).toEqual(BYOK_ORDER);
  });

  it('keeps the Platform model and BYOK Amazon Bedrock as two separate entries', () => {
    const merged = mergeAIProviders(providersRes([bedrockPlatform], bedrockDefault, OPEN), null);
    expect(merged.filter((p) => /bedrock/.test(p.id)).map((p) => p.id)).toEqual(['platform-bedrock', 'amazon-bedrock']);
  });

  it('routes the Platform model via the Ask agent (composite ids) when the agent serves it and answers', () => {
    const agent = providersRes([bedrockPlatform], bedrockDefault, OPEN);
    const merged = mergeAIProviders(providersRes([bedrockPlatform], bedrockDefault, OPEN), null, { agent, agentAnswering: true });
    expect(merged[0]).toMatchObject({ id: 'ask-agent', name: 'Platform model', source: 'platform' });
    expect(merged[0]!.models.map((m) => m.id)).toEqual(['platform-bedrock|us.anthropic.claude-haiku-5-5', 'platform-bedrock|us.anthropic.claude-sonnet-5-5']);
  });

  it('goes straight to the service\'s Platform model when the agent is not answering', () => {
    const agent = providersRes([selfHosted], { provider: 'openai-compatible', model: 'qwen', backend: 'self-hosted', window: OPEN }, OPEN);
    const merged = mergeAIProviders(providersRes([selfHosted], null, OPEN), null, { agent, agentAnswering: false });
    expect(merged[0]).toMatchObject({ id: 'openai-compatible', name: 'Platform model', backend: 'self-hosted', models: selfHosted.models });
  });

  it('never lists a cloud provider the service registered as a Platform entry', () => {
    const merged = mergeAIProviders(providersRes([{ id: 'anthropic', name: 'Anthropic', models: [{ id: 'x', name: 'X' }] }], null, DISABLED), null);
    expect(merged.some((p) => p.source === 'platform')).toBe(false);
    expect(merged.find((p) => p.id === 'anthropic')!.source).toBe('none');
  });
});

describe('pickDefaultProvider (§4b)', () => {
  it('preselects the Platform model while it is available, even when the organization saved keys', () => {
    const merged = mergeAIProviders(providersRes([bedrockPlatform], bedrockDefault, OPEN), orgRes({ anthropic: { configured: true } }));
    const picked = pickDefaultProvider(merged, bedrockDefault)!;
    expect(picked).toMatchObject({ id: 'platform-bedrock', source: 'platform' });
    expect(pickDefaultModel(picked, bedrockDefault)).toBe('us.anthropic.claude-sonnet-5-5');
  });

  it('preselects NOTHING when the platform model is disabled — org keys are never picked implicitly', () => {
    const merged = mergeAIProviders(providersRes([], null, DISABLED), orgRes({ anthropic: { configured: true } }));
    expect(pickDefaultProvider(merged, null)).toBeUndefined();
  });

  it('preselects NOTHING outside the window, even with the org-key providers listed first', () => {
    const merged = mergeAIProviders(providersRes([bedrockPlatform], null, CLOSED), orgRes({ openai: { configured: true } }));
    expect(pickDefaultProvider(merged, null)).toBeUndefined();
  });

  it('selects the default\'s model through the Ask agent\'s composite ids', () => {
    const agent = providersRes([bedrockPlatform], bedrockDefault, OPEN);
    const merged = mergeAIProviders(providersRes([bedrockPlatform], bedrockDefault, OPEN), null, { agent, agentAnswering: true });
    const picked = pickDefaultProvider(merged, bedrockDefault)!;
    expect(picked.id).toBe('ask-agent');
    expect(pickDefaultModel(picked, bedrockDefault)).toBe('platform-bedrock|us.anthropic.claude-sonnet-5-5');
  });
});
