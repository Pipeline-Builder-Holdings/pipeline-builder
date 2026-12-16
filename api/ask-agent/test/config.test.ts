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

describe('readEveryAskAgentSetting', () => {
  afterEach(() => { delete process.env.PLATFORM_MODEL_ENABLED; });

  it('reads every knob (ai-core\'s too), so a bad value of either refuses the boot', async () => {
    jest.resetModules();
    const { readEveryAskAgentSetting } = await import('../src/read-every-setting.js');
    const { envProblems, resetEnvProblems } = await import('@pipeline-builder/api-core');
    resetEnvProblems();
    process.env.PLATFORM_MODEL_ENABLED = 'perhaps';
    readEveryAskAgentSetting();
    expect([...envProblems().keys()]).toEqual(expect.arrayContaining(['PLATFORM_MODEL_ENABLED']));
    resetEnvProblems();
  });
});

describe('ASK_AGENT_ENABLED', () => {
  afterEach(() => { delete process.env.ASK_AGENT_ENABLED; });

  it('defaults to true, reads exactly true|false, and a bad value refuses the boot', async () => {
    jest.resetModules();
    const { readEveryAskAgentSetting } = await import('../src/read-every-setting.js');
    const { config } = await import('../src/config.js');
    const { envProblems, resetEnvProblems } = await import('@pipeline-builder/api-core');
    expect(config.enabled).toBe(true);
    process.env.ASK_AGENT_ENABLED = 'false';
    expect(config.enabled).toBe(false);
    resetEnvProblems();
    process.env.ASK_AGENT_ENABLED = 'off';
    readEveryAskAgentSetting();
    expect([...envProblems().keys()]).toContain('ASK_AGENT_ENABLED');
    resetEnvProblems();
  });
});

describe('the shutdown budget covers the longest Ask request', () => {
  it('is SSE_STREAM_TIMEOUT_MS + 10 s (an agent turn or how-to stream runs up to SSE_STREAM_TIMEOUT_MS)', async () => {
    jest.resetModules();
    const { askAgentShutdownTimeoutMs } = await import('../src/config.js');
    const { CoreConstants } = await import('@pipeline-builder/pipeline-core');
    expect(askAgentShutdownTimeoutMs()).toBe(CoreConstants.SSE_STREAM_TIMEOUT_MS + 10_000);
  });

  it('covers a proxied converse too when AI_REQUEST_TIMEOUT_MS is raised past the stream budget', async () => {
    process.env.AI_REQUEST_TIMEOUT_MS = '600000';
    try {
      jest.resetModules();
      const { askAgentShutdownTimeoutMs } = await import('../src/config.js');
      const { AI_ROUTE_TIMEOUT_MS } = await import('@pipeline-builder/ai-core');
      expect(AI_ROUTE_TIMEOUT_MS).toBe(615_000);
      expect(askAgentShutdownTimeoutMs()).toBe(625_000);
    } finally {
      delete process.env.AI_REQUEST_TIMEOUT_MS;
    }
  });

  it('index.ts hands it to runServer (not the fleet-wide 15 s SHUTDOWN_TIMEOUT_MS default)', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
    expect(src).toMatch(/runServer\(app, \{[^}]*shutdownTimeoutMs: askAgentShutdownTimeoutMs\(\)/);
  });
});

describe('BEDROCK_PROXY_MAX_IN_FLIGHT_PER_CALLER', () => {
  afterEach(() => { delete process.env.BEDROCK_PROXY_MAX_IN_FLIGHT_PER_CALLER; });

  it('defaults to 16, is read from the env and never drops below 1', async () => {
    expect((await freshConfig()).bedrockProxy.maxInFlightPerCaller).toBe(16);
    process.env.BEDROCK_PROXY_MAX_IN_FLIGHT_PER_CALLER = '4';
    expect((await freshConfig()).bedrockProxy.maxInFlightPerCaller).toBe(4);
    process.env.BEDROCK_PROXY_MAX_IN_FLIGHT_PER_CALLER = '0';
    expect((await freshConfig()).bedrockProxy.maxInFlightPerCaller).toBe(1);
  });
});
