// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from '@jest/globals';
import { EVENTS_CONFIG_DEFAULTS } from '../../pipeline-events/lib/config.js';
import { REDRIVE_AGE_CEILING_SEC, parsePeek, runRedrive, type RedriveDeps } from '../src/commands/redrive-events.js';

const DLQ_URL = 'https://sqs.us-east-1.amazonaws.com/111111111111/pb-events-dlq';
const QUEUE_URL = 'https://sqs.us-east-1.amazonaws.com/111111111111/pb-events';
const DLQ_ARN = 'arn:aws:sqs:us-east-1:111111111111:pb-events-dlq';
const QUEUE_ARN = 'arn:aws:sqs:us-east-1:111111111111:pb-events';

type Sent = { name: string; input: Record<string, unknown> };

/** Fake CFN + SQS that answer by command name and record what was sent. */
function fakes(opts: {
  stacks?: string[];
  depth?: number;
  running?: boolean;
  messages?: Array<{ MessageId: string; Body: string; Attributes?: Record<string, string> }>;
  age?: number;
}): { deps: RedriveDeps; sent: Sent[]; ageAsked: string[] } {
  const sent: Sent[] = [];
  const ageAsked: string[] = [];
  const record = (c: unknown): Sent => {
    const s = { name: (c as object).constructor.name, input: (c as { input: Record<string, unknown> }).input };
    sent.push(s);
    return s;
  };
  const stacks = opts.stacks ?? ['pipeline-builder-runner-a'];
  const deps: RedriveDeps = {
    cfn: {
      send: async (c) => {
        const s = record(c);
        if (s.name === 'ListStacksCommand') return { StackSummaries: stacks.map((StackName) => ({ StackName })) };
        return { Stacks: [{ Outputs: [{ OutputKey: 'EventQueueUrl', OutputValue: QUEUE_URL }, { OutputKey: 'EventDeadLetterQueueUrl', OutputValue: DLQ_URL }] }] };
      },
    },
    sqs: {
      send: async (c) => {
        const s = record(c);
        if (s.name === 'GetQueueAttributesCommand') {
          return s.input.QueueUrl === DLQ_URL
            ? { Attributes: { QueueArn: DLQ_ARN, ApproximateNumberOfMessages: String(opts.depth ?? 0) } }
            : { Attributes: { QueueArn: QUEUE_ARN } };
        }
        if (s.name === 'ListMessageMoveTasksCommand') return { Results: opts.running ? [{ Status: 'RUNNING', TaskHandle: 'task-running' }] : [] };
        if (s.name === 'StartMessageMoveTaskCommand') return { TaskHandle: 'task-new' };
        if (s.name === 'ReceiveMessageCommand') return { Messages: opts.messages ?? [] };
        throw new Error(`unexpected ${s.name}`);
      },
    },
    oldestAgeSec: async (name) => {
      ageAsked.push(name);
      return opts.age;
    },
  };
  return { deps, sent, ageAsked };
}

const started = (sent: Sent[]) => sent.some((s) => s.name === 'StartMessageMoveTaskCommand');

describe('runRedrive', () => {
  it('does nothing for an empty DLQ', async () => {
    const { deps, sent } = fakes({ depth: 0 });
    await expect(runRedrive(deps, { region: 'us-east-1' })).resolves.toEqual({
      stack: 'pipeline-builder-runner-a', dlqArn: DLQ_ARN, depth: 0, oldestAgeSec: null, taskHandle: null, skipped: 'empty',
    });
    expect(started(sent)).toBe(false);
  });

  it('does not start a second task while one is running', async () => {
    const { deps, sent } = fakes({ depth: 4, running: true, age: 60 });
    const result = await runRedrive(deps, { region: 'us-east-1' });
    expect(result).toMatchObject({ depth: 4, oldestAgeSec: 60, taskHandle: null, skipped: 'active-task', activeTaskHandle: 'task-running' });
    expect(started(sent)).toBe(false);
  });

  it('starts the DLQ → queue move and reports the oldest age from the DLQ name', async () => {
    const { deps, sent, ageAsked } = fakes({ depth: 4, age: REDRIVE_AGE_CEILING_SEC + 1 });
    const result = await runRedrive(deps, { region: 'us-east-1' });
    expect(result).toEqual({ stack: 'pipeline-builder-runner-a', dlqArn: DLQ_ARN, depth: 4, oldestAgeSec: REDRIVE_AGE_CEILING_SEC + 1, taskHandle: 'task-new' });
    expect(ageAsked).toEqual(['pb-events-dlq']);
    expect(sent.find((s) => s.name === 'StartMessageMoveTaskCommand')?.input).toEqual({ SourceArn: DLQ_ARN, DestinationArn: QUEUE_ARN });
  });

  it('refuses when the region holds no connector stack, or several', async () => {
    await expect(runRedrive(fakes({ stacks: [] }).deps, { region: 'us-east-1' })).rejects.toThrow(/No account connector stack/);
    await expect(runRedrive(fakes({ stacks: ['pipeline-builder-runner-a', 'pipeline-builder-runner-b'] }).deps, { region: 'us-east-1' }))
      .rejects.toThrow(/Several account connector stacks.*--stack/);
  });

  it('--peek shows messages without moving them', async () => {
    const now = 1_800_000_000_000;
    const { deps, sent } = fakes({
      depth: 2,
      messages: [
        { MessageId: 'm-1', Body: JSON.stringify({ 'detail-type': 'CodePipeline Pipeline Execution State Change', 'detail': { pipeline: 'acme-app' } }), Attributes: { SentTimestamp: String(now - 90_000) } },
        { MessageId: 'm-2', Body: 'not json' },
      ],
    });
    const result = await runRedrive(deps, { region: 'us-east-1', stack: 'explicit', peek: 2, now: () => now });
    expect(result.skipped).toBe('peek');
    expect(result.messages).toEqual([
      { messageId: 'm-1', detailType: 'CodePipeline Pipeline Execution State Change', pipeline: 'acme-app', ageSec: 90 },
      { messageId: 'm-2' },
    ]);
    expect(sent.find((s) => s.name === 'ReceiveMessageCommand')?.input).toMatchObject({ QueueUrl: DLQ_URL, MaxNumberOfMessages: 2, VisibilityTimeout: 0 });
    expect(started(sent)).toBe(false);
    expect(sent.some((s) => s.name === 'ListStacksCommand')).toBe(false);
  });
});

describe('redrive-events settings', () => {
  it('keeps its age ceiling equal to the events Lambda default', () => {
    expect(REDRIVE_AGE_CEILING_SEC).toBe(EVENTS_CONFIG_DEFAULTS.redriveMaxAgeSec);
  });

  it('--peek takes 1 to 10', () => {
    expect(parsePeek('3')).toBe(3);
    expect(() => parsePeek('0')).toThrow(/1 to 10/);
    expect(() => parsePeek('11')).toThrow(/1 to 10/);
    expect(() => parsePeek('x')).toThrow(/1 to 10/);
  });
});
