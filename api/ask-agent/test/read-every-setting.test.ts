// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * readEveryAskAgentSetting reads Ask's own schedule (`ASK_AGENT_SCHEDULE_*`, through
 * ai-core's `askWindow`) as well as the service's and ai-core's settings, so a
 * bad schedule is recorded before runServer's `assertEnvValid` and refuses the
 * boot instead of failing on the first question.
 */

import { afterEach, describe, expect, it, jest } from '@jest/globals';

const KEYS = ['ASK_AGENT_SCHEDULE_ENABLED', 'ASK_AGENT_SCHEDULE_TIMEZONE', 'ASK_AGENT_SCHEDULE_UP', 'ASK_AGENT_SCHEDULE_DOWN'];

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
