// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Ask's own schedule (`ASK_AGENT_SCHEDULE_*`), separate from the Platform model's: unset
 * or false is always on; when on, the same cron-shape rule and the same window code.
 * Only ask-agent reads it, and it records the problems through
 * `recordAskScheduleProblems` in its own start-up.
 */

import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

const KEYS = [
  'ASK_AGENT_SCHEDULE_ENABLED', 'ASK_AGENT_SCHEDULE_TIMEZONE', 'ASK_AGENT_SCHEDULE_UP', 'ASK_AGENT_SCHEDULE_DOWN',
  'PLATFORM_MODEL_ENABLED', 'PLATFORM_MODEL_SCHEDULE_ENABLED', 'PLATFORM_MODEL_SCHEDULE_TIMEZONE', 'PLATFORM_MODEL_SCHEDULE_UP', 'PLATFORM_MODEL_SCHEDULE_DOWN',
  'AWS_REGION',
];

// 2026-12-14 is a Monday; New York is on EST (UTC-5).
const MON_1000_EST = new Date('2026-12-14T15:00:00Z');
const WED_1000_EST = new Date('2026-12-16T15:00:00Z');

async function load() {
  jest.resetModules();
  const core = await import('@pipeline-builder/api-core');
  core.resetEnvProblems();
  const ask = await import('../src/ask-window.js');
  const config = await import('../src/config.js');
  return { ...core, ...ask, ...config };
}

function wedFri(): void {
  process.env.ASK_AGENT_SCHEDULE_ENABLED = 'true';
  process.env.ASK_AGENT_SCHEDULE_TIMEZONE = 'America/New_York';
  process.env.ASK_AGENT_SCHEDULE_UP = '0 8 * * 3,5';
  process.env.ASK_AGENT_SCHEDULE_DOWN = '0 17 * * 3,5';
}

beforeEach(() => { for (const k of KEYS) delete process.env[k]; });
afterEach(() => { for (const k of KEYS) delete process.env[k]; });

describe('askScheduleConfig', () => {
  it('defaults to off (Ask always available), America/New_York', async () => {
    const { askScheduleConfig } = await load();
    expect(askScheduleConfig.enabled).toBe(false);
    expect(askScheduleConfig.timeZone).toBe('America/New_York');
    expect(askScheduleConfig.up).toBe('');
    expect(askScheduleConfig.down).toBe('');
  });

  it('reads the exact values', async () => {
    wedFri();
    const { askScheduleConfig } = await load();
    expect(askScheduleConfig).toMatchObject({ enabled: true, timeZone: 'America/New_York', up: '0 8 * * 3,5', down: '0 17 * * 3,5' });
  });

  it('is not part of aiCoreConfig: services other than ask-agent never read it', async () => {
    const { aiCoreConfig } = await load();
    expect(JSON.stringify(Object.keys(aiCoreConfig))).not.toContain('ask');
  });
});

describe('askWindow', () => {
  it('unset or false: always on, even when the Platform model is scheduled off', async () => {
    process.env.PLATFORM_MODEL_ENABLED = 'true';
    process.env.PLATFORM_MODEL_SCHEDULE_ENABLED = 'true';
    process.env.PLATFORM_MODEL_SCHEDULE_UP = '0 8 * * 3,5';
    process.env.PLATFORM_MODEL_SCHEDULE_DOWN = '0 17 * * 3,5';
    let { askWindow } = await load();
    expect(askWindow(MON_1000_EST)).toEqual({ state: 'always-on', message: null, resumesAt: null, closesAt: null });
    process.env.ASK_AGENT_SCHEDULE_ENABLED = 'false';
    ({ askWindow } = await load());
    expect(askWindow(MON_1000_EST).state).toBe('always-on');
  });

  it('inside its window: open, with the instant it closes', async () => {
    wedFri();
    const { askWindow } = await load();
    expect(askWindow(WED_1000_EST)).toEqual({ state: 'open', message: null, resumesAt: null, closesAt: '2026-12-16T22:00:00.000Z' });
  });

  it('outside it: closed with Ask\'s sentence, whether or not the Platform model is enabled', async () => {
    wedFri();
    const { askWindow, askScheduledOff } = await load();
    const closed = {
      state: 'closed',
      message: 'Ask runs 08:00-17:00 EST on Wednesday and Friday, and is off right now; back Wednesday at 08:00',
      resumesAt: '2026-12-16T13:00:00.000Z',
      closesAt: null,
    };
    expect(askWindow(MON_1000_EST)).toEqual(closed);
    expect(askScheduledOff(MON_1000_EST)).toEqual({ sentence: closed.message, resumesAt: closed.resumesAt });
    expect(askScheduledOff(WED_1000_EST)).toBeNull();
  });

  it('the Platform model\'s window is untouched by Ask\'s', async () => {
    wedFri();
    process.env.PLATFORM_MODEL_ENABLED = 'true';
    process.env.PLATFORM_MODEL_SCHEDULE_ENABLED = 'false';
    const { platformModelWindow } = await import('../src/platform-model-window.js');
    expect(platformModelWindow(MON_1000_EST).state).toBe('always-on');
  });
});

describe('recordAskScheduleProblems (ask-agent\'s start-up)', () => {
  async function problems(): Promise<Map<string, string>> {
    const m = await load();
    m.recordAskScheduleProblems();
    return new Map(m.envProblems());
  }

  it('nothing when unset, and TZ/UP/DOWN are ignored while it is off', async () => {
    expect((await problems()).size).toBe(0);
    process.env.ASK_AGENT_SCHEDULE_ENABLED = 'false';
    process.env.ASK_AGENT_SCHEDULE_UP = 'garbage';
    process.env.ASK_AGENT_SCHEDULE_DOWN = 'garbage';
    expect((await problems()).size).toBe(0);
  });

  it('a valid schedule starts', async () => {
    wedFri();
    expect((await problems()).size).toBe(0);
  });

  it.each(['TRUE', 'yes', '1'])('ASK_AGENT_SCHEDULE_ENABLED=%s is refused (exactly true|false)', async (raw) => {
    process.env.ASK_AGENT_SCHEDULE_ENABLED = raw;
    expect((await problems()).get('ASK_AGENT_SCHEDULE_ENABLED')).toMatch(/exactly true or false/);
  });

  it('an unusable ASK_AGENT_SCHEDULE_TIMEZONE is refused', async () => {
    wedFri();
    process.env.ASK_AGENT_SCHEDULE_TIMEZONE = 'Mars/Olympus';
    expect((await problems()).get('ASK_AGENT_SCHEDULE_TIMEZONE')).toMatch(/IANA/);
  });

  it.each([
    ['', '0 17 * * 3,5', 'ASK_AGENT_SCHEDULE_UP'],
    ['*/5 8 * * 3,5', '0 17 * * 3,5', 'ASK_AGENT_SCHEDULE_UP'],
    ['0 8 * * 3,5', '', 'ASK_AGENT_SCHEDULE_DOWN'],
    ['0 8 * * 3,5', '0 17 * * 3', 'ASK_AGENT_SCHEDULE_DOWN'],
    ['0 17 * * 3,5', '0 8 * * 3,5', 'ASK_AGENT_SCHEDULE_DOWN'],
  ])('with the schedule on, refuses UP=%j DOWN=%j (%s)', async (up, down, name) => {
    wedFri();
    process.env.ASK_AGENT_SCHEDULE_UP = up;
    process.env.ASK_AGENT_SCHEDULE_DOWN = down;
    expect((await problems()).has(name)).toBe(true);
  });

  it('readEveryAiCoreSetting never reads Ask\'s schedule (a service other than ask-agent ignores it)', async () => {
    process.env.ASK_AGENT_SCHEDULE_ENABLED = 'yes';
    const m = await load();
    m.readEveryAiCoreSetting();
    expect(m.envProblems().has('ASK_AGENT_SCHEDULE_ENABLED')).toBe(false);
  });
});
