// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * mergeAIProviders / pickDefaultProvider: the AI picker's entries and its default.
 *
 *  - The BYOK providers the organization saved a key for, then ONE "Platform
 *    model" entry (Amazon Bedrock on the deployment's role), then the rest —
 *    each group in CATALOG order (Anthropic, OpenAI, Google, xAI, Amazon
 *    Bedrock). With no saved key an available Platform model is first.
 *  - A saved key is the default; with none, the Platform model while it is
 *    available (`default` on `GET …/providers` is non-null).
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

const bedrockDefault: PlatformDefault = { provider: 'platform-bedrock', model: 'us.anthropic.claude-sonnet-5-5', window: OPEN };

const providersRes = (providers: unknown[], d: PlatformDefault | null, window: PlatformModelWindow) =>
  ({ data: { providers, default: d, window } }) as never;
const orgRes = (providers: Record<string, unknown>) => ({ success: true, statusCode: 200, data: { providers, aiEnabled: true } }) as never;

const BYOK_ORDER = ['anthropic', 'openai', 'google', 'xai', 'amazon-bedrock'];

describe('mergeAIProviders', () => {
  it('lists the org-key providers first, then the Platform model, then the rest — each group in catalog order', () => {
    const merged = mergeAIProviders(providersRes([bedrockPlatform], bedrockDefault, OPEN), orgRes({ openai: { configured: true }, 'amazon-bedrock': { configured: true, region: 'us-east-1' } }));
    expect(merged.map((p) => `${p.id}:${p.source}`)).toEqual([
      'openai:org',
      'amazon-bedrock:org',
      'platform-bedrock:platform',
      'anthropic:none',
      'google:none',
      'xai:none',
    ]);
    expect(merged[2]).toMatchObject({ name: 'Platform model', models: bedrockPlatform.models });
  });

  it('lists an available Platform model first when the organization saved no key', () => {
    const merged = mergeAIProviders(providersRes([bedrockPlatform], bedrockDefault, OPEN), orgRes({}));
    expect(merged.map((p) => p.id)).toEqual(['platform-bedrock', ...BYOK_ORDER]);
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

  it('never lists a cloud provider the service registered as a Platform entry', () => {
    const merged = mergeAIProviders(providersRes([{ id: 'anthropic', name: 'Anthropic', models: [{ id: 'x', name: 'X' }] }], null, DISABLED), null);
    expect(merged.some((p) => p.source === 'platform')).toBe(false);
    expect(merged.find((p) => p.id === 'anthropic')!.source).toBe('none');
  });
});

describe('pickDefaultProvider', () => {
  it('preselects the organization\'s saved key over an available Platform model', () => {
    const merged = mergeAIProviders(providersRes([bedrockPlatform], bedrockDefault, OPEN), orgRes({ anthropic: { configured: true } }));
    expect(pickDefaultProvider(merged, bedrockDefault)).toMatchObject({ id: 'anthropic', source: 'org' });
  });

  it('with no saved key, preselects the Platform model while it is available', () => {
    const merged = mergeAIProviders(providersRes([bedrockPlatform], bedrockDefault, OPEN), orgRes({}));
    const picked = pickDefaultProvider(merged, bedrockDefault)!;
    expect(picked).toMatchObject({ id: 'platform-bedrock', source: 'platform' });
    expect(pickDefaultModel(picked, bedrockDefault)).toBe('us.anthropic.claude-sonnet-5-5');
  });

  it('with no saved key, preselects NOTHING when the platform model is disabled or outside its window', () => {
    expect(pickDefaultProvider(mergeAIProviders(providersRes([], null, DISABLED), orgRes({})), null)).toBeUndefined();
    expect(pickDefaultProvider(mergeAIProviders(providersRes([bedrockPlatform], null, CLOSED), orgRes({})), null)).toBeUndefined();
  });
});

describe('mergeAIProviders inside a team', () => {
  it('lists a key the team inherits from its parent as an org key, with its region', () => {
    const team = { success: true, statusCode: 200, data: {
      providers: {}, aiEnabled: true,
      inherited: { providers: { openai: { fromOrgId: 'p1' }, 'amazon-bedrock': { fromOrgId: 'p1', region: 'eu-west-1' } } },
    } } as never;
    const merged = mergeAIProviders(null, team);
    expect(merged.find((p) => p.id === 'openai')).toMatchObject({ source: 'org' });
    expect(merged.find((p) => p.id === 'amazon-bedrock')).toMatchObject({ source: 'org', orgRegion: 'eu-west-1' });
  });
});
