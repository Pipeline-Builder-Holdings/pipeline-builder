// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * AiGenerationRun — the one settle pipeline and plugin generations share:
 * the slot is consumed when the request is SENT, every settle reports its
 * token usage (failures and aborts included, from the tracked provider usage),
 * and one audit row and one request metric are written per run.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

const recordAudit = jest.fn<AnyFn>();
jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({ recordAudit }));
const incCounter = jest.fn<AnyFn>();
const observe = jest.fn<AnyFn>();

const { AiGenerationRun, AI_GENERATION_USAGE_WAIT_MS } = await import('../src/api/ai-generation-run.js');
const { createAiRequestMetrics } = await import('../src/api/ai-request-metrics.js');

const SELECTION = { provider: 'platform-bedrock', modelId: 'm-1', keySource: 'platform' as const };
const USAGE = { inputTokens: 1200, outputTokens: 4000, cachedInputTokens: 0 };

const auditDetails = jest.fn((served: unknown, extra: unknown) => ({ served, extra }));
function newRun(route = 'generate') {
  return new AiGenerationRun<string, typeof SELECTION>(
    { route, orgId: 'org-1', userId: 'u-1', tier: 'pro', promptLength: 12 },
    { action: 'pipeline.ai.generate', targetType: 'pipeline', promptVersion: 'p@1', resolveSelection: async () => SELECTION, auditDetails, metrics: createAiRequestMetrics({ incCounter, observe }) },
  );
}

function slot() {
  return {
    serviceAuth: 'Bearer x',
    reservation: { exceeded: false, quota: { type: 'aiCalls', limit: 10, used: 1, remaining: 9 } },
    amount: 1,
    attribution: {},
    markConsumed: jest.fn(),
    isConsumed: () => true,
    refund: jest.fn(),
    reportUsage: jest.fn<AnyFn>(),
  };
}

const tokenMetrics = () => incCounter.mock.calls.filter(([name]) => name === 'ai_tokens_total');

describe('AiGenerationRun', () => {
  beforeEach(() => { jest.clearAllMocks(); });

  it('a success reports its usage, the token metrics and one audit row under the given action', async () => {
    const run = newRun();
    const s = slot();
    run.bind(s as never);
    await run.run({}, async () => 'ok');
    expect(s.markConsumed).toHaveBeenCalledTimes(1);
    run.succeed(USAGE, { stageCount: 2 });
    expect(s.reportUsage).toHaveBeenCalledWith(USAGE);
    expect(tokenMetrics()).toHaveLength(2);
    expect(recordAudit).toHaveBeenCalledWith(expect.objectContaining({
      action: 'pipeline.ai.generate',
      targetType: 'pipeline',
      outcome: 'success',
      details: expect.objectContaining({ route: 'generate', stageCount: 2, quota: expect.objectContaining({ slot: 'kept' }) }),
    }));
    expect(auditDetails).toHaveBeenCalledWith(SELECTION, expect.objectContaining({ usage: USAGE, promptVersion: 'p@1' }));
  });

  it('a failure after the send reports the tracked provider usage (an output cut off at the cap spent its budget)', async () => {
    const run = newRun();
    const s = slot();
    run.bind(s as never);
    const error = Object.assign(new Error('cut off'), { code: 'AI_OUTPUT_INVALID' });
    await run.run({}, async () => {
      run.trackUsage(Promise.resolve(USAGE));
      throw error;
    }).catch(() => undefined);
    await run.fail({ error });
    expect(s.reportUsage).toHaveBeenCalledWith(USAGE);
    expect(tokenMetrics().map(([, , v]) => v)).toEqual([1200, 4000]);
    expect(recordAudit).toHaveBeenCalledWith(expect.objectContaining({
      outcome: 'failure', details: expect.objectContaining({ errorCode: 'AI_OUTPUT_INVALID' }),
    }));
  });

  it('an aborted stream reports the input tokens it spent', async () => {
    const run = newRun('generate-stream');
    const s = slot();
    run.bind(s as never);
    await run.run({}, async () => { run.trackUsage(Promise.resolve({ inputTokens: 900, outputTokens: 30, cachedInputTokens: 0 })); });
    await run.fail({ aborted: true });
    expect(s.reportUsage).toHaveBeenCalledWith({ inputTokens: 900, outputTokens: 30, cachedInputTokens: 0 });
    expect(incCounter).toHaveBeenCalledWith('ai_requests_total', expect.objectContaining({ outcome: 'aborted' }));
  });

  it('settles without usage when the provider never reports, after a bounded wait', async () => {
    jest.useFakeTimers();
    try {
      const run = newRun();
      const s = slot();
      run.bind(s as never);
      await run.run({}, async () => { run.trackUsage(new Promise(() => undefined)); });
      const settled = run.fail({ aborted: true });
      await jest.advanceTimersByTimeAsync(AI_GENERATION_USAGE_WAIT_MS);
      await settled;
      expect(s.reportUsage).toHaveBeenCalledWith(undefined);
      expect(recordAudit).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('a failure before the send refunds and writes no tokens', async () => {
    const run = newRun();
    const s = slot();
    run.bind(s as never);
    await run.fail({ analysisFailed: true });
    expect(s.reportUsage).toHaveBeenCalledWith(undefined);
    expect(recordAudit).toHaveBeenCalledWith(expect.objectContaining({ details: expect.objectContaining({ quota: expect.objectContaining({ slot: 'refunded' }) }) }));
  });

  it('labels ai_requests_total with a bounded error code, so a throttle, a timeout and a bad answer are told apart', async () => {
    const requests = () => incCounter.mock.calls.filter(([name]) => name === 'ai_requests_total').map(([, labels]) => (labels as { code?: string }).code);
    newRun().succeed(USAGE);
    await newRun().fail({ error: Object.assign(new Error('slow down'), { statusCode: 429 }) });
    await newRun().fail({ error: Object.assign(new Error('t'), { name: 'TimeoutError' }) });
    await newRun().fail({ aborted: true });
    expect(requests()).toEqual(['none', 'RATE_LIMIT_EXCEEDED', 'TIMEOUT', 'none']);
  });

  it('writes its metrics to the sink it was given (never the registry)', async () => {
    const sink = { incCounter: jest.fn<AnyFn>(), observe: jest.fn<AnyFn>() };
    const run = new AiGenerationRun<string, typeof SELECTION>(
      { route: 'generate', orgId: 'org-1', userId: 'u-1', tier: 'pro', promptLength: 1 },
      { action: 'pipeline.ai.generate', targetType: 'pipeline', promptVersion: 'p@1', resolveSelection: async () => SELECTION, auditDetails, metrics: createAiRequestMetrics(sink) },
    );
    run.succeed(USAGE);
    expect(sink.incCounter).toHaveBeenCalledWith('ai_requests_total', expect.objectContaining({ outcome: 'success' }));
    expect(incCounter).not.toHaveBeenCalledWith('ai_requests_total', expect.anything());
  });

  it('settles once: a second settle writes nothing', async () => {
    const run = newRun();
    run.succeed(USAGE);
    await run.fail({ error: new Error('late') });
    expect(recordAudit).toHaveBeenCalledTimes(1);
  });
});
