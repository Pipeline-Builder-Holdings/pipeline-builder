// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Ask's plain config values resolve once, at import: each case sets the env and
 * imports a fresh copy of the module.
 */

import { afterEach, describe, expect, it, jest } from '@jest/globals';

async function freshConfig() {
  jest.resetModules();
  return (await import('../src/config.js')).config;
}

afterEach(() => {
  delete process.env.ASK_DRAFT_OUTCOME_TIMEOUT_MS;
  delete process.env.ASK_AGENT_MAX_STEPS;
});

describe('ASK_DRAFT_OUTCOME_TIMEOUT_MS', () => {
  it('defaults to 3 s', async () => {
    expect((await freshConfig()).http.draftOutcomeTimeoutMs).toBe(3000);
  });

  it('is read from the env', async () => {
    process.env.ASK_DRAFT_OUTCOME_TIMEOUT_MS = '1500';
    expect((await freshConfig()).http.draftOutcomeTimeoutMs).toBe(1500);
  });

  it('ignores garbage and never drops below 100 ms', async () => {
    process.env.ASK_DRAFT_OUTCOME_TIMEOUT_MS = 'soon';
    expect((await freshConfig()).http.draftOutcomeTimeoutMs).toBe(3000);
    process.env.ASK_DRAFT_OUTCOME_TIMEOUT_MS = '0';
    expect((await freshConfig()).http.draftOutcomeTimeoutMs).toBe(100);
  });
});

describe('ASK_AGENT_MAX_STEPS', () => {
  it('defaults to 6 steps', async () => {
    expect((await freshConfig()).model.maxAgentSteps).toBe(6);
  });

  it('is read from the env and clamped to 1-20', async () => {
    process.env.ASK_AGENT_MAX_STEPS = '4';
    expect((await freshConfig()).model.maxAgentSteps).toBe(4);
    process.env.ASK_AGENT_MAX_STEPS = '0';
    expect((await freshConfig()).model.maxAgentSteps).toBe(1);
    process.env.ASK_AGENT_MAX_STEPS = '99';
    expect((await freshConfig()).model.maxAgentSteps).toBe(20);
  });
});

describe('ASK_SCHEDULE_ENABLED', () => {
  afterEach(() => { delete process.env.ASK_SCHEDULE_ENABLED; });

  it('reads any spelling of a boolean, not only the exact lowercase `true`', async () => {
    const config = await freshConfig();
    for (const on of ['true', 'TRUE', 'True', '1', 'yes']) {
      process.env.ASK_SCHEDULE_ENABLED = on;
      expect([on, config.schedule.enabled]).toEqual([on, true]);
    }
    for (const off of ['false', 'FALSE', '0', 'no', '']) {
      process.env.ASK_SCHEDULE_ENABLED = off;
      expect([off, config.schedule.enabled]).toEqual([off, false]);
    }
  });
});

describe('readEveryAskAgentSetting', () => {
  afterEach(() => { delete process.env.ASK_SCHEDULE_ENABLED; delete process.env.BEDROCK_ENABLED; });

  it('reads every knob (ai-core\'s too), so a bad value of one read per call refuses the boot', async () => {
    jest.resetModules();
    const { readEveryAskAgentSetting } = await import('../src/read-every-setting.js');
    const { envProblems, resetEnvProblems } = await import('@pipeline-builder/api-core');
    resetEnvProblems();
    process.env.ASK_SCHEDULE_ENABLED = 'sometimes';
    process.env.BEDROCK_ENABLED = 'perhaps';
    readEveryAskAgentSetting();
    expect([...envProblems().keys()]).toEqual(expect.arrayContaining(['ASK_SCHEDULE_ENABLED', 'BEDROCK_ENABLED']));
    resetEnvProblems();
  });
});
