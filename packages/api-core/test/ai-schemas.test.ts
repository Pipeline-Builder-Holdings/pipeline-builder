// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from '@jest/globals';

import { AIGenerateBodySchema, AIGenerateFromUrlBodySchema, AIGeneratePluginBodySchema, AnalyzeFromUrlBodySchema, PluginDeployGeneratedSchema } from '../src/validation/ai-schemas.js';

describe('AIGenerateBodySchema', () => {
  const validBody = {
    prompt: 'Build a Node.js pipeline with testing',
    provider: 'anthropic',
    model: 'claude-sonnet-5',
  };

  it('accepts a valid body', () => {
    const result = AIGenerateBodySchema.safeParse(validBody);
    expect(result.success).toBe(true);
  });

  it('accepts body with optional apiKey', () => {
    const result = AIGenerateBodySchema.safeParse({ ...validBody, apiKey: 'sk-123' });
    expect(result.success).toBe(true);
  });

  it('rejects empty prompt', () => {
    const result = AIGenerateBodySchema.safeParse({ ...validBody, prompt: '' });
    expect(result.success).toBe(false);
  });

  it('rejects prompt exceeding 5000 characters', () => {
    const result = AIGenerateBodySchema.safeParse({ ...validBody, prompt: 'x'.repeat(5001) });
    expect(result.success).toBe(false);
  });

  it('accepts prompt at exactly 5000 characters', () => {
    const result = AIGenerateBodySchema.safeParse({ ...validBody, prompt: 'x'.repeat(5000) });
    expect(result.success).toBe(true);
  });

  it('takes a body naming no provider or model: the default rule (Platform model, else 409) decides', () => {
    expect(AIGenerateBodySchema.safeParse({ prompt: 'test' }).success).toBe(true);
    expect(AIGenerateBodySchema.safeParse({ prompt: 'test', provider: 'openai' }).success).toBe(true);
    expect(AIGenerateFromUrlBodySchema.safeParse({ gitUrl: 'https://github.com/acme/app' }).success).toBe(true);
  });

  it('still refuses an empty provider or model', () => {
    expect(AIGenerateBodySchema.safeParse({ prompt: 'test', provider: '' }).success).toBe(false);
    expect(AIGenerateBodySchema.safeParse({ prompt: 'test', provider: 'openai', model: '' }).success).toBe(false);
  });

  it('rejects empty apiKey', () => {
    const result = AIGenerateBodySchema.safeParse({ ...validBody, apiKey: '' });
    expect(result.success).toBe(false);
  });

  it('bounds provider, model and apiKey (each reaches provider resolution or an outbound header)', () => {
    const ok = (extra: Record<string, unknown>) => AIGenerateBodySchema.safeParse({ ...validBody, ...extra }).success;
    expect(ok({ provider: 'p'.repeat(64), model: 'm'.repeat(256), apiKey: 'x'.repeat(1000) })).toBe(true);
    expect(ok({ provider: 'p'.repeat(65) })).toBe(false);
    expect(ok({ model: 'm'.repeat(257) })).toBe(false);
    expect(ok({ apiKey: 'x'.repeat(1001) })).toBe(false);
  });

  it('applies the same provider/model/apiKey bounds to the from-URL body', () => {
    const base = { gitUrl: 'https://github.com/acme/app', provider: 'anthropic', model: 'claude-sonnet-5-5' };
    expect(AIGenerateFromUrlBodySchema.safeParse(base).success).toBe(true);
    expect(AIGenerateFromUrlBodySchema.safeParse({ ...base, provider: 'p'.repeat(65) }).success).toBe(false);
    expect(AIGenerateFromUrlBodySchema.safeParse({ ...base, model: 'm'.repeat(257) }).success).toBe(false);
    expect(AIGenerateFromUrlBodySchema.safeParse({ ...base, apiKey: 'x'.repeat(1001) }).success).toBe(false);
  });
});

describe('PluginDeployGeneratedSchema', () => {
  const validBody = {
    name: 'python-linter',
    version: '1.0.0',
    commands: ['pylint src/'],
    dockerfile: 'FROM python:3.12\nRUN pip install pylint',
  };

  it.each([
    ['uppercase', 'Python-Linter'],
    ['a path separator', 'org/linter'],
    ['CR/LF injection', 'linter\r\nX-Injected: 1'],
    ['over 64 characters', 'a'.repeat(65)],
  ])('refuses a name with %s (PLUGIN_NAME_PATTERN, max 64)', (_label, name) => {
    expect(PluginDeployGeneratedSchema.safeParse({ ...validBody, name }).success).toBe(false);
  });

  // The ZIP upload and `PUT /plugins/:id` bound description and keywords
  // (PLUGIN_CATALOG_FIELD_SCHEMAS); this route stored them unbounded.
  it.each([
    ['a description over PLUGIN_DESCRIPTION_MAX', { description: 'd'.repeat(2001) }],
    ['more than PLUGIN_KEYWORDS_MAX keywords', { keywords: Array.from({ length: 11 }, (_, i) => `k${i}`) }],
    ['a keyword over PLUGIN_KEYWORD_MAX_LENGTH', { keywords: ['k'.repeat(33)] }],
  ])('refuses %s, as the catalog does', (_label, over) => {
    expect(PluginDeployGeneratedSchema.safeParse({ ...validBody, ...over }).success).toBe(false);
  });

  it('accepts a description and keywords at the catalog bounds', () => {
    expect(PluginDeployGeneratedSchema.safeParse({
      ...validBody, description: 'd'.repeat(2000), keywords: Array.from({ length: 10 }, () => 'k'.repeat(32)),
    }).success).toBe(true);
  });

  it('accepts a 64-character name', () => {
    expect(PluginDeployGeneratedSchema.safeParse({ ...validBody, name: 'a'.repeat(64) }).success).toBe(true);
  });

  it.each(['1.0', 'latest', '1.0.0\n', 'v1.0.0', `1.0.0-${'a'.repeat(50)}`])('refuses a non-semver (or over-long) version %j', (version) => {
    expect(PluginDeployGeneratedSchema.safeParse({ ...validBody, version }).success).toBe(false);
  });

  it('accepts a semver version with prerelease and build metadata', () => {
    expect(PluginDeployGeneratedSchema.safeParse({ ...validBody, version: '1.2.3-beta.1+build.5' }).success).toBe(true);
  });

  it('accepts a valid body', () => {
    const result = PluginDeployGeneratedSchema.safeParse(validBody);
    expect(result.success).toBe(true);
  });

  it('applies default pluginType', () => {
    const result = PluginDeployGeneratedSchema.parse(validBody);
    expect(result.pluginType).toBe('CodeBuildStep');
  });

  it('applies default computeType', () => {
    const result = PluginDeployGeneratedSchema.parse(validBody);
    expect(result.computeType).toBe('MEDIUM');
  });

  it('applies default visibility', () => {
    const result = PluginDeployGeneratedSchema.parse(validBody);
    expect(result.visibility).toBe('private');
  });

  it('requires at least one command', () => {
    const result = PluginDeployGeneratedSchema.safeParse({ ...validBody, commands: [] });
    expect(result.success).toBe(false);
  });

  it('rejects missing name', () => {
    const { name: _, ...rest } = validBody;
    const result = PluginDeployGeneratedSchema.safeParse(rest);
    expect(result.success).toBe(false);
  });

  it('rejects missing version', () => {
    const { version: _, ...rest } = validBody;
    const result = PluginDeployGeneratedSchema.safeParse(rest);
    expect(result.success).toBe(false);
  });

  it('rejects missing dockerfile', () => {
    const { dockerfile: _, ...rest } = validBody;
    const result = PluginDeployGeneratedSchema.safeParse(rest);
    expect(result.success).toBe(false);
  });

  it('accepts optional fields', () => {
    const result = PluginDeployGeneratedSchema.safeParse({
      ...validBody,
      description: 'A linter plugin',
      keywords: ['python', 'lint'],
      env: { PYTHON_VERSION: '3.12' },
      buildArgs: { PIP_NO_CACHE_DIR: '1' },
      primaryOutputDirectory: './reports',
      installCommands: ['pip install -r requirements.txt'],
    });
    expect(result.success).toBe(true);
  });
});

describe('AIGeneratePluginBodySchema: plugin generation has no refinement', () => {
  it('accepts a prompt with the model fields', () => {
    expect(AIGeneratePluginBodySchema.safeParse({ prompt: 'a linter', provider: 'anthropic', model: 'm' }).success).toBe(true);
  });

  it('refuses previousConfig instead of silently drafting afresh', () => {
    expect(AIGeneratePluginBodySchema.safeParse({ prompt: 'a linter', previousConfig: { name: 'x' } }).success).toBe(false);
  });
});

describe('PluginDeployGeneratedSchema field caps', () => {
  const body = { name: 'python-linter', version: '1.0.0', commands: ['pylint src/'], dockerfile: 'FROM plugin-base:1\n' };

  it.each([
    ['51 commands', { commands: Array.from({ length: 51 }, () => 'true') }],
    ['a 4097-character command', { commands: ['x'.repeat(4097)] }],
    ['51 install commands', { installCommands: Array.from({ length: 51 }, () => 'true') }],
    ['51 environment variables', { env: Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`K${i}`, 'v'])) }],
    ['a lowercase environment variable name', { env: { lower: 'v' } }],
    ['a 129-character environment variable name', { env: { ['K'.repeat(129)]: 'v' } }],
    ['a 4097-character environment variable value', { env: { K: 'v'.repeat(4097) } }],
    ['a Dockerfile over 256 KiB', { dockerfile: 'F'.repeat(256 * 1024 + 1) }],
  ])('refuses %s', (_label, over) => {
    expect(PluginDeployGeneratedSchema.safeParse({ ...body, ...over }).success).toBe(false);
  });

  it('accepts a body at the caps', () => {
    expect(PluginDeployGeneratedSchema.safeParse({
      ...body,
      commands: Array.from({ length: 50 }, () => 'x'.repeat(4096)),
      env: Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`K_${i}`, 'v'.repeat(4096)])),
    }).success).toBe(true);
  });
});

describe('from-URL bodies: branch, subdirectory, runOnPush, connectionArn', () => {
  const base = { gitUrl: 'https://github.com/acme/app', provider: 'anthropic', model: 'm' };
  const ARN = 'arn:aws:codeconnections:us-east-1:123456789012:connection/abc-123';

  it('accepts a safe branch, a relative subdirectory, runOnPush and a connection ARN', () => {
    const parsed = AIGenerateFromUrlBodySchema.parse({ ...base, branch: 'release/1.2', subdirectory: 'services/api', runOnPush: false, connectionArn: ARN });
    expect(parsed).toEqual(expect.objectContaining({ branch: 'release/1.2', subdirectory: 'services/api', runOnPush: false, connectionArn: ARN }));
    expect(AnalyzeFromUrlBodySchema.parse({ gitUrl: base.gitUrl, branch: 'main', subdirectory: '' })).toEqual(expect.objectContaining({ branch: 'main', subdirectory: '' }));
  });

  it('refuses a traversal subdirectory, an unsafe branch and a non-connection ARN', () => {
    expect(AIGenerateFromUrlBodySchema.safeParse({ ...base, subdirectory: '../etc' }).success).toBe(false);
    expect(AIGenerateFromUrlBodySchema.safeParse({ ...base, branch: 'a..b' }).success).toBe(false);
    expect(AIGenerateFromUrlBodySchema.safeParse({ ...base, connectionArn: 'arn:aws:iam::123456789012:role/x' }).success).toBe(false);
    expect(AnalyzeFromUrlBodySchema.safeParse({ gitUrl: base.gitUrl, subdirectory: '/abs' }).success).toBe(false);
  });
});

describe('from-URL bodies: a gitUrl never carries credentials', () => {
  const base = { provider: 'anthropic', model: 'm' };
  it.each([
    'https://user:ghp_secret@github.com/acme/app',
    'https://ghp_secret@github.com/acme/app',
    'ssh://user:pw@ghe.example.com/acme/app.git',
    'deploy:pw@ghe.example.com:acme/app.git',
  ])('refuses %s, naming the fix and never echoing the credential', (gitUrl) => {
    for (const result of [AIGenerateFromUrlBodySchema.safeParse({ ...base, gitUrl }), AnalyzeFromUrlBodySchema.safeParse({ gitUrl })]) {
      expect(result.success).toBe(false);
      const text = JSON.stringify(result.error?.issues);
      expect(text).toMatch(/Remove the credentials from the URL/);
      expect(text).not.toMatch(/ghp_secret|:pw@/);
    }
  });

  it.each(['git@github.com:acme/app.git', 'ssh://git@github.com/acme/app.git', 'https://github.com/acme/app'])('accepts %s (an SSH user is not a credential)', (gitUrl) => {
    expect(AIGenerateFromUrlBodySchema.safeParse({ ...base, gitUrl }).success).toBe(true);
    expect(AnalyzeFromUrlBodySchema.safeParse({ gitUrl }).success).toBe(true);
  });
});

describe('from-URL bodies: how a repository is read (repoRead, runnerId, region)', () => {
  const base = { gitUrl: 'https://github.com/acme/app', provider: 'anthropic', model: 'm' };
  const RUNNER = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

  it('accepts the stored token through a named runner and region, or skipping the read', () => {
    expect(AIGenerateFromUrlBodySchema.parse({ ...base, repoRead: 'stored_token', runnerId: RUNNER, region: 'eu-west-2' }))
      .toEqual(expect.objectContaining({ repoRead: 'stored_token', runnerId: RUNNER, region: 'eu-west-2' }));
    expect(AIGenerateFromUrlBodySchema.parse({ ...base, repoRead: 'skip' })).toEqual(expect.objectContaining({ repoRead: 'skip' }));
    expect(AnalyzeFromUrlBodySchema.parse({ gitUrl: base.gitUrl, repoRead: 'skip' })).toEqual(expect.objectContaining({ repoRead: 'skip' }));
  });

  it('refuses another read mode, a malformed runner or region, and a pasted token with another mode', () => {
    expect(AIGenerateFromUrlBodySchema.safeParse({ ...base, repoRead: 'anonymous' }).success).toBe(false);
    expect(AIGenerateFromUrlBodySchema.safeParse({ ...base, repoRead: 'stored_token', runnerId: 'r1' }).success).toBe(false);
    expect(AIGenerateFromUrlBodySchema.safeParse({ ...base, repoRead: 'stored_token', region: 'Mars' }).success).toBe(false);
    expect(AIGenerateFromUrlBodySchema.safeParse({ ...base, repoRead: 'skip', repoToken: 'ghp_x' }).success).toBe(false);
  });
});

describe('repoRead: connection', () => {
  const ARN = 'arn:aws:codeconnections:eu-west-2:123456789012:connection/0a1b2c3d-4e5f-6789-abcd-ef0123456789';
  const gen = (extra: Record<string, unknown>) => AIGenerateFromUrlBodySchema.safeParse({ gitUrl: 'https://gitlab.com/g/r', provider: 'p', model: 'm', ...extra });
  const analyze = (extra: Record<string, unknown>) => AnalyzeFromUrlBodySchema.safeParse({ gitUrl: 'https://gitlab.com/g/r', ...extra });

  it('reads through the named connection, on both from-URL bodies', () => {
    expect(gen({ repoRead: 'connection', connectionArn: ARN }).success).toBe(true);
    expect(analyze({ repoRead: 'connection', connectionArn: ARN }).success).toBe(true);
  });

  it('needs the connection to read through', () => {
    for (const r of [gen({ repoRead: 'connection' }), analyze({ repoRead: 'connection' })]) {
      expect(r.success).toBe(false);
      expect(JSON.stringify(r.error?.issues)).toMatch(/connectionArn/);
    }
  });

  it('is answered REPOSITORY_CONNECTION_READ_FAILED (409) when it can\'t', async () => {
    const { ErrorCode, ErrorCodeStatus } = await import('../src/types/error-codes.js');
    expect(ErrorCode.REPOSITORY_CONNECTION_READ_FAILED).toBe('REPOSITORY_CONNECTION_READ_FAILED');
    expect(ErrorCodeStatus[ErrorCode.REPOSITORY_CONNECTION_READ_FAILED]).toBe(409);
  });
});

/**
 * BYOK Amazon Bedrock: a long-term key plus the region it is called in. The region
 * is `providerRegion` (the from-URL body's `region` is the RUNNER's region for a
 * repository read, a different thing).
 */
describe.each([
  ['AIGenerateBodySchema', AIGenerateBodySchema, { prompt: 'Build a pipeline' }],
  ['AIGenerateFromUrlBodySchema', AIGenerateFromUrlBodySchema, { gitUrl: 'https://github.com/acme/app' }],
] as const)('%s: providerRegion for a Bedrock key', (_name, schema, base) => {
  const key = `ABSK${'QmVk'.repeat(20)}`;
  const bedrock = { ...base, provider: 'amazon-bedrock', model: 'anthropic.claude-haiku-5-5' };
  const issues = (body: Record<string, unknown>): string[] => {
    const r = (schema as typeof AIGenerateBodySchema).safeParse(body);
    return r.success ? [] : r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
  };

  it('accepts a Bedrock key with a catalog region', () => {
    expect(issues({ ...bedrock, apiKey: key, providerRegion: 'eu-west-1' })).toEqual([]);
  });

  it('requires providerRegion exactly when provider=amazon-bedrock carries an apiKey', () => {
    expect(issues({ ...bedrock, apiKey: key }).join()).toMatch(/providerRegion/);
    // An org key: the region comes from the org's settings, not the body.
    expect(issues({ ...bedrock })).toEqual([]);
  });

  it('refuses a region the catalog does not offer for that model', () => {
    expect(issues({ ...bedrock, apiKey: key, providerRegion: 'mars-north-1' }).join()).toMatch(/providerRegion/);
  });

  it('refuses providerRegion without an apiKey: the org\'s saved Bedrock key keeps its saved region', () => {
    expect(issues({ ...bedrock, providerRegion: 'us-east-1' }).join()).toMatch(/providerRegion applies to your own key/);
  });

  it('refuses a blank or whitespace apiKey (it must not quietly become the org\'s key)', () => {
    expect(issues({ ...base, provider: 'anthropic', apiKey: '' }).join()).toMatch(/apiKey/);
    expect(issues({ ...base, provider: 'anthropic', apiKey: '   ' }).join()).toMatch(/apiKey/);
  });

  it('refuses providerRegion for any other provider', () => {
    expect(issues({ ...base, provider: 'anthropic', model: 'claude-sonnet-5-5', providerRegion: 'us-east-1' }).join()).toMatch(/providerRegion/);
  });

  it('refuses model or apiKey without provider, on the field, with ai-core\'s message', () => {
    expect(issues({ ...base, model: 'claude-sonnet-5-5' })).toEqual(['model: A `model` was supplied without a `provider` — specify both, or neither.']);
    expect(issues({ ...base, apiKey: 'k'.repeat(24) })).toEqual(['apiKey: An `apiKey` was supplied without a `provider` — name the provider the key belongs to.']);
    // Neither, or both, is fine.
    expect(issues({ ...base })).toEqual([]);
    expect(issues({ ...base, provider: 'anthropic', model: 'claude-sonnet-5-5', apiKey: 'k'.repeat(24) })).toEqual([]);
  });

  it('refuses a short-term or blank Bedrock key before it reaches a model factory', () => {
    expect(issues({ ...bedrock, apiKey: `bedrock-api-key-${'QmVk'.repeat(20)}`, providerRegion: 'us-east-1' }).join()).toMatch(/short-term/i);
    expect(issues({ ...bedrock, apiKey: '   ', providerRegion: 'us-east-1' }).join()).toMatch(/apiKey/);
  });
});
