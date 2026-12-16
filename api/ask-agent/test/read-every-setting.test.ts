// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * readEveryAskAgentSetting reads Ask's own schedule (`ASK_AGENT_SCHEDULE_*`, through
 * ai-core's `askWindow`) as well as the service's and ai-core's settings, so a
 * bad schedule is recorded before runServer's `assertEnvValid` and refuses the
 * boot instead of failing on the first question.
 */

import { afterEach, describe, expect, it, jest } from '@jest/globals';

const KEYS = ['ASK_AGENT_ENABLED', 'PLATFORM_MODEL_ENABLED', 'ASK_AGENT_SCHEDULE_ENABLED', 'ASK_AGENT_SCHEDULE_TIMEZONE', 'ASK_AGENT_SCHEDULE_UP', 'ASK_AGENT_SCHEDULE_DOWN'];

afterEach(() => { for (const name of KEYS) delete process.env[name]; });

async function problemsAfterRead(): Promise<string[]> {
  jest.resetModules();
  const { envProblems, resetEnvProblems } = await import('@pipeline-builder/api-core');
  resetEnvProblems();
  const { readEveryAskAgentSetting } = await import('../src/read-every-setting.js');
  readEveryAskAgentSetting();
  return [...envProblems().keys()].filter((name) => name.startsWith('ASK_AGENT_SCHEDULE_'));
}

describe('readEveryAskAgentSetting: the Ask schedule', () => {
  it('records nothing while the schedule is off (the default), whatever the other three say', async () => {
    process.env.ASK_AGENT_SCHEDULE_UP = 'not a cron';
    expect(await problemsAfterRead()).toEqual([]);
  });

  it('records a valid enabled schedule as no problem', async () => {
    Object.assign(process.env, {
      PLATFORM_MODEL_ENABLED: 'true',
      ASK_AGENT_SCHEDULE_ENABLED: 'true',
      ASK_AGENT_SCHEDULE_TIMEZONE: 'America/New_York',
      ASK_AGENT_SCHEDULE_UP: '0 8 * * 3,5',
      ASK_AGENT_SCHEDULE_DOWN: '0 17 * * 3,5',
    });
    expect(await problemsAfterRead()).toEqual([]);
  });

  it.each([
    ['a malformed UP cron', { ASK_AGENT_SCHEDULE_UP: 'every morning' }],
    ['UP and DOWN on different days', { ASK_AGENT_SCHEDULE_DOWN: '0 17 * * 4' }],
    ['DOWN before UP', { ASK_AGENT_SCHEDULE_UP: '0 17 * * 3,5', ASK_AGENT_SCHEDULE_DOWN: '0 8 * * 3,5' }],
    ['an unknown zone', { ASK_AGENT_SCHEDULE_TIMEZONE: 'Mars/Olympus' }],
    ['a missing DOWN', { ASK_AGENT_SCHEDULE_DOWN: undefined }],
  ])('records %s when the schedule is enabled', async (_label, override) => {
    Object.assign(process.env, {
      ASK_AGENT_SCHEDULE_ENABLED: 'true',
      ASK_AGENT_SCHEDULE_TIMEZONE: 'America/New_York',
      ASK_AGENT_SCHEDULE_UP: '0 8 * * 3,5',
      ASK_AGENT_SCHEDULE_DOWN: '0 17 * * 3,5',
    });
    for (const [name, value] of Object.entries(override)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    expect((await problemsAfterRead()).length).toBeGreaterThan(0);
  });
});

describe('readEveryAskAgentSetting: the Ask schedule needs an Ask that can answer', () => {
  const SCHEDULE = {
    ASK_AGENT_SCHEDULE_ENABLED: 'true',
    ASK_AGENT_SCHEDULE_TIMEZONE: 'America/New_York',
    ASK_AGENT_SCHEDULE_UP: '0 8 * * 3,5',
    ASK_AGENT_SCHEDULE_DOWN: '0 17 * * 3,5',
  };

  it.each([
    ['the Platform model is disabled', { PLATFORM_MODEL_ENABLED: 'false' }, 'PLATFORM_MODEL_ENABLED'],
    ['the Platform model is unset (off)', {}, 'PLATFORM_MODEL_ENABLED'],
    ['Ask is turned off', { PLATFORM_MODEL_ENABLED: 'true', ASK_AGENT_ENABLED: 'false' }, 'ASK_AGENT_ENABLED'],
  ])('records ASK_AGENT_SCHEDULE_ENABLED when %s', async (_label, env, named) => {
    Object.assign(process.env, SCHEDULE, env);
    jest.resetModules();
    const { envProblems, resetEnvProblems } = await import('@pipeline-builder/api-core');
    resetEnvProblems();
    const { readEveryAskAgentSetting } = await import('../src/read-every-setting.js');
    readEveryAskAgentSetting();
    expect(envProblems().get('ASK_AGENT_SCHEDULE_ENABLED')).toEqual(expect.stringContaining(named));
  });

  it('records nothing for the schedule left off while either is off', async () => {
    Object.assign(process.env, { PLATFORM_MODEL_ENABLED: 'false', ASK_AGENT_ENABLED: 'false' });
    expect(await problemsAfterRead()).toEqual([]);
  });
});

describe('readEveryAskAgentSetting: ask-agent never routes through its own Bedrock proxy', () => {
  afterEach(() => { delete process.env.PLATFORM_MODEL_BEDROCK_PROXY_URL; });

  it('records PLATFORM_MODEL_BEDROCK_PROXY_URL set on ask-agent (the proxy refuses caller ask-agent, so every Ask would fail)', async () => {
    Object.assign(process.env, { PLATFORM_MODEL_ENABLED: 'true', PLATFORM_MODEL_BEDROCK_PROXY_URL: 'http://ask-agent:3000/internal/bedrock' });
    jest.resetModules();
    const { envProblems, resetEnvProblems } = await import('@pipeline-builder/api-core');
    resetEnvProblems();
    const { readEveryAskAgentSetting } = await import('../src/read-every-setting.js');
    readEveryAskAgentSetting();
    expect(envProblems().get('PLATFORM_MODEL_BEDROCK_PROXY_URL')).toEqual(expect.stringContaining('ask-agent'));
    resetEnvProblems();
  });

  it('records nothing while it is unset', async () => {
    process.env.PLATFORM_MODEL_ENABLED = 'true';
    jest.resetModules();
    const { envProblems, resetEnvProblems } = await import('@pipeline-builder/api-core');
    resetEnvProblems();
    const { readEveryAskAgentSetting } = await import('../src/read-every-setting.js');
    readEveryAskAgentSetting();
    expect(envProblems().has('PLATFORM_MODEL_BEDROCK_PROXY_URL')).toBe(false);
  });
});
