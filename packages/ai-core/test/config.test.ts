// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * ai-core's settings: strict Platform model values (the Platform model is
 * Amazon Bedrock on the deployment's IAM role), and the cross-setting rules a SERVICE's start-up enforces
 * (`readEveryAiCoreSetting`). The CLI never calls it, so its env-key behaviour
 * is unchanged.
 */

import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

const KEYS = [
  'PLATFORM_MODEL_ENABLED', 'AI_BEDROCK_PROFILES', 'AWS_REGION', 'AWS_DEFAULT_REGION',
  'PLATFORM_MODEL_SCHEDULE_ENABLED', 'PLATFORM_MODEL_SCHEDULE_TIMEZONE', 'PLATFORM_MODEL_SCHEDULE_UP', 'PLATFORM_MODEL_SCHEDULE_DOWN',
  'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY', 'XAI_API_KEY', 'AWS_BEARER_TOKEN_BEDROCK',
  'PLATFORM_MODEL_BEDROCK_PROXY_URL',
];

async function load() {
  jest.resetModules();
  const core = await import('@pipeline-builder/api-core');
  core.resetEnvProblems();
  const config = await import('../src/config.js');
  return { ...core, ...config };
}

/** The problems a service's start-up records, by variable name. */
async function startupProblems(): Promise<Map<string, string>> {
  const m = await load();
  m.readEveryAiCoreSetting();
  return new Map(m.envProblems());
}

const bedrock = (): void => {
  process.env.PLATFORM_MODEL_ENABLED = 'true';
  process.env.AWS_REGION = 'us-east-1';
  process.env.PLATFORM_MODEL_SCHEDULE_ENABLED = 'false';
};

beforeEach(() => { for (const k of KEYS) delete process.env[k]; });
afterEach(() => { for (const k of KEYS) delete process.env[k]; });

describe('Platform model settings: strict values', () => {
  it('defaults to disabled, schedule unset', async () => {
    const { aiCoreConfig } = await load();
    expect(aiCoreConfig.platformModel.enabled).toBe(false);
    expect(aiCoreConfig.platformModel.schedule.enabled).toBeNull();
    expect(aiCoreConfig.platformModel.schedule.timeZone).toBe('America/New_York');
  });

  it.each(['TRUE', 'yes', '1', 'on'])('PLATFORM_MODEL_ENABLED=%s is refused (exactly true|false)', async (raw) => {
    process.env.PLATFORM_MODEL_ENABLED = raw;
    const { aiCoreConfig, envProblems } = await load();
    expect(aiCoreConfig.platformModel.enabled).toBe(false);
    expect(envProblems().get('PLATFORM_MODEL_ENABLED')).toMatch(/must be exactly true or false/);
  });

  it('reads the exact values', async () => {
    process.env.PLATFORM_MODEL_ENABLED = 'true';
    process.env.PLATFORM_MODEL_SCHEDULE_ENABLED = 'false';
    const { aiCoreConfig, envProblems } = await load();
    expect(aiCoreConfig.platformModel.enabled).toBe(true);
    expect(aiCoreConfig.platformModel.schedule.enabled).toBe(false);
    expect(envProblems().size).toBe(0);
  });

  it('PLATFORM_MODEL_SCHEDULE_ENABLED is strict too', async () => {
    process.env.PLATFORM_MODEL_SCHEDULE_ENABLED = 'True';
    const { aiCoreConfig, envProblems } = await load();
    expect(aiCoreConfig.platformModel.schedule.enabled).toBeNull();
    expect(envProblems().get('PLATFORM_MODEL_SCHEDULE_ENABLED')).toMatch(/exactly true or false/);
  });

  it('an unusable PLATFORM_MODEL_SCHEDULE_TIMEZONE is refused', async () => {
    process.env.PLATFORM_MODEL_SCHEDULE_TIMEZONE = 'Mars/Olympus';
    const { aiCoreConfig, envProblems } = await load();
    expect(aiCoreConfig.platformModel.schedule.timeZone).toBe('America/New_York');
    expect(envProblems().get('PLATFORM_MODEL_SCHEDULE_TIMEZONE')).toMatch(/IANA/);
  });

  it('AI_BEDROCK_PROFILES: a trimmed list; a global. profile is refused', async () => {
    process.env.AI_BEDROCK_PROFILES = ' us.anthropic.claude-haiku-5-5 , ,us.anthropic.claude-sonnet-5-5';
    let m = await load();
    expect(m.aiCoreConfig.platformModel.bedrockProfiles).toEqual(['us.anthropic.claude-haiku-5-5', 'us.anthropic.claude-sonnet-5-5']);
    process.env.AI_BEDROCK_PROFILES = 'us.anthropic.claude-haiku-5-5,global.anthropic.claude-sonnet-5-5';
    m = await load();
    expect(m.aiCoreConfig.platformModel.bedrockProfiles).toEqual([]);
    expect(m.envProblems().get('AI_BEDROCK_PROFILES')).toMatch(/global\./);
  });

  it('empty AI_BEDROCK_PROFILES derives Haiku 5.5 + Sonnet 5.5 from the AWS_REGION geography', async () => {
    process.env.AWS_REGION = 'eu-west-1';
    const { platformBedrockProfiles } = await load();
    expect(platformBedrockProfiles()).toEqual(['eu.anthropic.claude-haiku-5-5', 'eu.anthropic.claude-sonnet-5-5']);
    process.env.AI_BEDROCK_PROFILES = 'eu.anthropic.claude-sonnet-5-5';
    expect(platformBedrockProfiles()).toEqual(['eu.anthropic.claude-sonnet-5-5']);
  });
});

describe('readEveryAiCoreSetting: a service\'s start-up', () => {
  it('a fresh import is ALREADY service mode: a service that forgets its start-up read still never serves on env keys', async () => {
    const m = await load();
    expect(m.aiCoreServiceMode()).toBe(true);
    m.readEveryAiCoreSetting();
    expect(m.aiCoreServiceMode()).toBe(true);
  });

  it('only the CLI\'s explicit enableCliEnvKeys() turns it off, and a service start-up turns it back on', async () => {
    const m = await load();
    m.enableCliEnvKeys();
    expect(m.aiCoreServiceMode()).toBe(false);
    m.readEveryAiCoreSetting();
    expect(m.aiCoreServiceMode()).toBe(true);
  });

  it.each(['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY', 'XAI_API_KEY', 'AWS_BEARER_TOKEN_BEDROCK'])(
    'refuses %s in a service whether the Platform model is enabled or not, never echoing it',
    async (name) => {
      process.env[name] = 'x'.repeat(24);
      const disabled = await startupProblems();
      expect(disabled.get(name)).toMatch(/never reads a platform cloud key/);
      expect(disabled.get(name)).not.toContain('x'.repeat(24));
      bedrock();
      expect((await startupProblems()).get(name)).toMatch(/never reads a platform cloud key/);
    },
  );

  it('a valid bedrock configuration starts', async () => {
    bedrock();
    expect([...(await startupProblems()).keys()]).toEqual([]);
  });

  it('PLATFORM_MODEL_ENABLED=true is Bedrock: it needs AWS_REGION, and profiles when the region has no geography default', async () => {
    bedrock();
    delete process.env.AWS_REGION;
    expect((await startupProblems()).get('AWS_REGION')).toMatch(/required/);
    process.env.AWS_REGION = 'ca-central-1';
    expect((await startupProblems()).get('AI_BEDROCK_PROFILES')).toMatch(/ca-central-1/);
    process.env.AI_BEDROCK_PROFILES = 'us.anthropic.claude-haiku-5-5';
    expect((await startupProblems()).has('AI_BEDROCK_PROFILES')).toBe(false);
  });

  it('an enabled Platform model refuses a missing PLATFORM_MODEL_SCHEDULE_ENABLED (the deploy resolves it)', async () => {
    bedrock();
    delete process.env.PLATFORM_MODEL_SCHEDULE_ENABLED;
    expect((await startupProblems()).get('PLATFORM_MODEL_SCHEDULE_ENABLED')).toMatch(/must be set/);
  });

  it('a disabled Platform model refuses only SCHEDULE_ENABLED=true; TZ/UP/DOWN are ignored', async () => {
    process.env.PLATFORM_MODEL_SCHEDULE_ENABLED = 'true';
    expect((await startupProblems()).get('PLATFORM_MODEL_SCHEDULE_ENABLED')).toMatch(/disabled/);
    process.env.PLATFORM_MODEL_SCHEDULE_ENABLED = 'false';
    process.env.PLATFORM_MODEL_SCHEDULE_UP = 'garbage';
    process.env.PLATFORM_MODEL_SCHEDULE_DOWN = 'garbage';
    expect((await startupProblems()).size).toBe(0);
  });

  describe('PLATFORM_MODEL_BEDROCK_PROXY_URL', () => {
    it('accepts an http(s) URL with the Platform model enabled', async () => {
      bedrock();
      process.env.PLATFORM_MODEL_BEDROCK_PROXY_URL = 'http://ask-agent:3000/internal/bedrock';
      expect((await startupProblems()).size).toBe(0);
      const { aiCoreConfig } = await load();
      expect(aiCoreConfig.platformModel.bedrockProxyUrl).toBe('http://ask-agent:3000/internal/bedrock');
    });

    it.each(['not a url', 'ftp://ask-agent/bedrock', 'file:///etc/passwd'])('refuses %j (not an http(s) URL)', async (raw) => {
      bedrock();
      process.env.PLATFORM_MODEL_BEDROCK_PROXY_URL = raw;
      expect((await startupProblems()).get('PLATFORM_MODEL_BEDROCK_PROXY_URL')).toMatch(/http\(s\) URL/);
    });

    it.each(['http://ask-agent:3000', 'http://ask-agent:3000/internal/platform-model/bedrock', 'http://ask-agent:3000/internal/bedrock/model'])(
      'refuses %j: its path must be the proxy\'s mount, /internal/bedrock', async (raw) => {
        bedrock();
        process.env.PLATFORM_MODEL_BEDROCK_PROXY_URL = raw;
        expect((await startupProblems()).get('PLATFORM_MODEL_BEDROCK_PROXY_URL')).toMatch(/\/internal\/bedrock/);
      },
    );

    it('accepts a trailing slash on the proxy path', async () => {
      bedrock();
      process.env.PLATFORM_MODEL_BEDROCK_PROXY_URL = 'http://ask-agent:3000/internal/bedrock/';
      expect((await startupProblems()).size).toBe(0);
    });

    it('refuses it with the Platform model disabled', async () => {
      process.env.PLATFORM_MODEL_BEDROCK_PROXY_URL = 'http://ask-agent:3000/internal/bedrock';
      const problem = (await startupProblems()).get('PLATFORM_MODEL_BEDROCK_PROXY_URL');
      expect(problem).toBe('PLATFORM_MODEL_BEDROCK_PROXY_URL applies only with PLATFORM_MODEL_ENABLED=true');
    });
  });

  describe('the cron-shape rule (schedule on)', () => {
    const withSchedule = (up: string, down: string): void => {
      bedrock();
      process.env.PLATFORM_MODEL_SCHEDULE_ENABLED = 'true';
      process.env.PLATFORM_MODEL_SCHEDULE_UP = up;
      process.env.PLATFORM_MODEL_SCHEDULE_DOWN = down;
    };

    it('accepts M H * * <dow> with the same days, DOWN later than UP (names and numbers alike)', async () => {
      withSchedule('45 7 * * MON-FRI', '0 17 * * 1-5');
      expect((await startupProblems()).size).toBe(0);
      withSchedule('0 8 * * *', '0 18 * * *');
      expect((await startupProblems()).size).toBe(0);
    });

    it.each([
      ['*/5 7 * * 1-5', '0 17 * * 1-5', 'PLATFORM_MODEL_SCHEDULE_UP'],
      ['45 7-8 * * 1-5', '0 17 * * 1-5', 'PLATFORM_MODEL_SCHEDULE_UP'],
      ['45 7 1 * *', '0 17 1 * *', 'PLATFORM_MODEL_SCHEDULE_UP'],
      ['45 7 * * 1-5', '0 17 * 6 1-5', 'PLATFORM_MODEL_SCHEDULE_DOWN'],
      ['45 7 * * 1-5', 'not a cron', 'PLATFORM_MODEL_SCHEDULE_DOWN'],
      ['45 7 * * 1-5', '0 17 * * *', 'PLATFORM_MODEL_SCHEDULE_DOWN'],
      ['0 17 * * 1-5', '45 7 * * 1-5', 'PLATFORM_MODEL_SCHEDULE_DOWN'],
      ['', '0 17 * * 1-5', 'PLATFORM_MODEL_SCHEDULE_UP'],
    ])('refuses UP=%j DOWN=%j (%s)', async (up, down, name) => {
      withSchedule(up, down);
      expect((await startupProblems()).has(name)).toBe(true);
    });
  });
});

describe('CLI (no service start-up)', () => {
  it('records no cross-setting problem: env keys beside an enabled Platform model stay allowed', async () => {
    bedrock();
    process.env.ANTHROPIC_API_KEY = 'x'.repeat(24);
    const { aiCoreConfig, envProblems, aiCoreServiceMode, enableCliEnvKeys } = await load();
    enableCliEnvKeys();
    expect(aiCoreConfig.platformModel.enabled).toBe(true);
    expect(aiCoreServiceMode()).toBe(false);
    expect(envProblems().size).toBe(0);
  });
});

describe('the other settings', () => {
  it('reads every per-call getter at start-up, so a bad value refuses the boot', async () => {
    process.env.PLATFORM_MODEL_SCHEDULE_TIMEZONE = 'Mars/Olympus';
    process.env.PLATFORM_MODEL_ENABLED = 'yes';
    const m = await load();
    expect(m.envProblems().size).toBe(0);
    m.readEveryAiCoreSetting();
    expect([...m.envProblems().keys()].sort()).toEqual(['PLATFORM_MODEL_ENABLED', 'PLATFORM_MODEL_SCHEDULE_TIMEZONE']);
    expect(() => m.assertEnvValid()).toThrow(/Invalid environment configuration/);
  });
});
