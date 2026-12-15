// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { CloudFormationClient, DescribeStacksCommand, ListStacksCommand } from '@aws-sdk/client-cloudformation';
import {
  SQSClient,
  GetQueueAttributesCommand,
  ListMessageMoveTasksCommand,
  ReceiveMessageCommand,
  StartMessageMoveTaskCommand,
} from '@aws-sdk/client-sqs';
import { REPORTING_STACK_PREFIX, RUNNER_STACK_PREFIX } from '@pipeline-builder/api-core/pipeline-runners';
import { Command, InvalidArgumentError } from 'commander';
import { applyAwsProfile, resolveAwsRegion } from '../utils/aws-env.js';
import { printCommandHeader, withProfileOption, withRegionOption } from '../utils/command-utils.js';
import { ERROR_CODES, handleError, ValidationError } from '../utils/error-handler.js';
import { printInfo, printKeyValue, printSection, printSuccess, printWarning } from '../utils/output-utils.js';

/**
 * The events Lambda's redrive ceiling (`EVENT_DLQ_REDRIVE_MAX_AGE_SEC`, 6 h): it
 * leaves a DLQ whose oldest message is older than this for manual attention, and
 * the connector's `EventDlqAgeAlarm` fires above it. Kept equal to the Lambda's
 * default by a test.
 */
export const REDRIVE_AGE_CEILING_SEC = 6 * 60 * 60;

/** The most messages `--peek` shows (one ReceiveMessage call). */
export const REDRIVE_PEEK_MAX = 10;

/** The AWS calls the redrive makes; injectable for tests. */
export interface RedriveDeps {
  cfn: { send: (command: DescribeStacksCommand | ListStacksCommand) => Promise<unknown> };
  sqs: { send: (command: GetQueueAttributesCommand | ListMessageMoveTasksCommand | ReceiveMessageCommand | StartMessageMoveTaskCommand) => Promise<unknown> };
  /** Age in seconds of the DLQ's oldest message, from CloudWatch; undefined when unknown. */
  oldestAgeSec: (dlqName: string) => Promise<number | undefined>;
}

/** One dead-lettered event, as `--peek` shows it. */
export interface PeekedMessage {
  messageId: string;
  detailType?: string;
  pipeline?: string;
  ageSec?: number;
}

/** What {@link runRedrive} found and did; also the `--json` output. */
export interface RedriveResult {
  stack: string;
  dlqArn: string;
  depth: number;
  oldestAgeSec: number | null;
  /** The started move task; null when none was started. */
  taskHandle: string | null;
  /** Why no task was started, when none was. */
  skipped?: 'empty' | 'active-task' | 'peek';
  /** The running task's handle, when one blocked a new start. */
  activeTaskHandle?: string;
  messages?: PeekedMessage[];
}

async function stackOutputs(cfn: RedriveDeps['cfn'], stackName: string): Promise<Record<string, string>> {
  const res = await cfn.send(new DescribeStacksCommand({ StackName: stackName })) as {
    Stacks?: Array<{ Outputs?: Array<{ OutputKey?: string; OutputValue?: string }> }>;
  };
  return Object.fromEntries((res.Stacks?.[0]?.Outputs ?? []).map((o) => [o.OutputKey ?? '', o.OutputValue ?? '']));
}

/**
 * The account connector stacks in a region that hold reporting queues
 * (`setup-account` without --no-reporting): their EventDeadLetterQueueUrl output.
 */
async function reportingStacks(cfn: RedriveDeps['cfn']): Promise<string[]> {
  const names: string[] = [];
  let next: string | undefined;
  do {
    const page = await cfn.send(new ListStacksCommand({
      StackStatusFilter: ['CREATE_COMPLETE', 'UPDATE_COMPLETE', 'UPDATE_ROLLBACK_COMPLETE'],
      ...(next ? { NextToken: next } : {}),
    })) as { StackSummaries?: Array<{ StackName?: string }>; NextToken?: string };
    for (const s of page.StackSummaries ?? []) {
      if (s.StackName && (s.StackName.startsWith(RUNNER_STACK_PREFIX) || s.StackName.startsWith(REPORTING_STACK_PREFIX))) names.push(s.StackName);
    }
    next = page.NextToken;
  } while (next);
  const withQueues = await Promise.all(names.map(async (name) => ((await stackOutputs(cfn, name)).EventDeadLetterQueueUrl ? name : undefined)));
  return withQueues.filter((n): n is string => !!n);
}

/** The queue name is the URL's last path segment (CloudWatch's QueueName dimension). */
function queueNameFromUrl(url: string): string {
  return url.replace(/\/+$/, '').split('/').pop() ?? url;
}

/** An EventBridge CodePipeline event's detail-type and pipeline, when the body is one. */
function describeBody(body: string | undefined): Pick<PeekedMessage, 'detailType' | 'pipeline'> {
  try {
    const parsed = JSON.parse(body ?? '') as { 'detail-type'?: unknown; 'detail'?: { pipeline?: unknown } };
    return {
      ...(typeof parsed['detail-type'] === 'string' ? { detailType: parsed['detail-type'] } : {}),
      ...(typeof parsed.detail?.pipeline === 'string' ? { pipeline: parsed.detail.pipeline } : {}),
    };
  } catch {
    return {};
  }
}

/**
 * Resolve the connector's queues, read the DLQ's depth and oldest-message age,
 * then either peek at messages (`peek`, which moves nothing) or start a
 * DLQ → queue move task. Never starts a task for an empty DLQ, and never a
 * second one while one is running.
 */
export async function runRedrive(
  deps: RedriveDeps,
  opts: { region: string; stack?: string; peek?: number; now?: () => number },
): Promise<RedriveResult> {
  const now = opts.now ?? Date.now;
  let stack = opts.stack;
  if (!stack) {
    const found = await reportingStacks(deps.cfn);
    if (found.length !== 1) {
      throw new ValidationError(found.length === 0
        ? `No account connector stack with reporting in ${opts.region}: run \`pipeline-manager infra setup-account\` first.`
        : `Several account connector stacks with reporting in ${opts.region} (${found.join(', ')}): pass --stack <name>.`);
    }
    stack = found[0]!;
  }

  // The queue URLs come from the stack outputs (no hardcoded queue names).
  const outputs = await stackOutputs(deps.cfn, stack);
  const eventQueueUrl = outputs.EventQueueUrl;
  const dlqUrl = outputs.EventDeadLetterQueueUrl;
  if (!eventQueueUrl || !dlqUrl) {
    throw new ValidationError(`Stack ${stack} has no EventQueueUrl / EventDeadLetterQueueUrl outputs: set it up with reporting (\`pipeline-manager infra setup-account\`).`);
  }

  // StartMessageMoveTask needs ARNs; the stack exposes URLs.
  const eventQueueArn = (await deps.sqs.send(new GetQueueAttributesCommand({ QueueUrl: eventQueueUrl, AttributeNames: ['QueueArn'] })) as {
    Attributes?: Record<string, string>;
  }).Attributes?.QueueArn;
  if (!eventQueueArn) throw new Error(`Could not resolve the event queue ARN from ${eventQueueUrl}`);
  const dlqAttrs = (await deps.sqs.send(new GetQueueAttributesCommand({
    QueueUrl: dlqUrl,
    AttributeNames: ['QueueArn', 'ApproximateNumberOfMessages'],
  })) as { Attributes?: Record<string, string> }).Attributes;
  const dlqArn = dlqAttrs?.QueueArn;
  if (!dlqArn) throw new Error(`Could not resolve the DLQ ARN from ${dlqUrl}`);
  const depth = Number(dlqAttrs?.ApproximateNumberOfMessages ?? '0') || 0;
  const oldestAgeSec = depth > 0 ? (await deps.oldestAgeSec(queueNameFromUrl(dlqUrl))) ?? null : null;
  const base: RedriveResult = { stack, dlqArn, depth, oldestAgeSec, taskHandle: null };

  if (opts.peek !== undefined) {
    // VisibilityTimeout 0: the messages stay visible, so peeking moves nothing.
    const res = await deps.sqs.send(new ReceiveMessageCommand({
      QueueUrl: dlqUrl,
      MaxNumberOfMessages: Math.min(Math.max(opts.peek, 1), REDRIVE_PEEK_MAX),
      VisibilityTimeout: 0,
      WaitTimeSeconds: 0,
      MessageSystemAttributeNames: ['SentTimestamp'],
    })) as { Messages?: Array<{ MessageId?: string; Body?: string; Attributes?: Record<string, string> }> };
    const messages = (res.Messages ?? []).map((m): PeekedMessage => {
      const sent = Number(m.Attributes?.SentTimestamp);
      return {
        messageId: m.MessageId ?? '',
        ...describeBody(m.Body),
        ...(Number.isFinite(sent) && sent > 0 ? { ageSec: Math.max(0, Math.round((now() - sent) / 1000)) } : {}),
      };
    });
    return { ...base, skipped: 'peek', messages };
  }

  if (depth === 0) return { ...base, skipped: 'empty' };

  // SQS allows one in-flight move task per source queue: report a running one.
  const active = await deps.sqs.send(new ListMessageMoveTasksCommand({ SourceArn: dlqArn })) as {
    Results?: Array<{ Status?: string; TaskHandle?: string }>;
  };
  const running = (active.Results ?? []).find((t) => t.Status === 'RUNNING');
  if (running) return { ...base, skipped: 'active-task', ...(running.TaskHandle ? { activeTaskHandle: running.TaskHandle } : {}) };

  // DestinationArn is explicit even though SQS defaults to the original source queue.
  const start = await deps.sqs.send(new StartMessageMoveTaskCommand({ SourceArn: dlqArn, DestinationArn: eventQueueArn })) as { TaskHandle?: string };
  return { ...base, taskHandle: start.TaskHandle ?? null };
}

/**
 * The DLQ's oldest-message age from the CloudWatch AWS/SQS
 * `ApproximateAgeOfOldestMessage` metric (latest 1-minute Maximum in the last
 * 15 minutes), the reading the events Lambda takes. Undefined when there is no
 * datapoint yet, or when `@aws-sdk/client-cloudwatch` is not installed.
 */
async function cloudWatchOldestAgeSec(region: string, dlqName: string): Promise<number | undefined> {
  type CwModule = {
    CloudWatchClient: new (cfg: { region: string }) => { send: (c: unknown) => Promise<unknown> };
    GetMetricStatisticsCommand: new (input: unknown) => unknown;
  };
  let mod: CwModule;
  try {
    const specifier = '@aws-sdk/client-cloudwatch';
    mod = await import(specifier) as CwModule;
  } catch {
    return undefined;
  }
  const end = new Date();
  const out = await new mod.CloudWatchClient({ region }).send(new mod.GetMetricStatisticsCommand({
    Namespace: 'AWS/SQS',
    MetricName: 'ApproximateAgeOfOldestMessage',
    Dimensions: [{ Name: 'QueueName', Value: dlqName }],
    StartTime: new Date(end.getTime() - 15 * 60 * 1000),
    EndTime: end,
    Period: 60,
    Statistics: ['Maximum'],
  })) as { Datapoints?: Array<{ Timestamp?: Date | string; Maximum?: number }> };
  const latest = (out.Datapoints ?? [])
    .filter((d) => Number.isFinite(d.Maximum))
    .sort((a, b) => new Date(b.Timestamp ?? 0).getTime() - new Date(a.Timestamp ?? 0).getTime())[0];
  return latest?.Maximum;
}

/** `--peek <n>`: a whole number from 1 to {@link REDRIVE_PEEK_MAX}. */
export function parsePeek(value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > REDRIVE_PEEK_MAX) {
    throw new InvalidArgumentError(`--peek takes a whole number from 1 to ${REDRIVE_PEEK_MAX}.`);
  }
  return n;
}

function printResult(result: RedriveResult): void {
  printKeyValue({
    'Stack': result.stack,
    'Source (DLQ)': result.dlqArn,
    'DLQ depth (approx)': String(result.depth),
    'Oldest message age': result.oldestAgeSec === null ? '(unknown)' : `${result.oldestAgeSec} s`,
  });
  if (result.oldestAgeSec !== null && result.oldestAgeSec > REDRIVE_AGE_CEILING_SEC) {
    printWarning(`The oldest dead-lettered event is older than the events Lambda's redrive ceiling (${REDRIVE_AGE_CEILING_SEC} s). `
      + 'An old event is often poison: redriven, it takes three more receives and lands here again. Inspect with --peek first.');
  }
  if (result.skipped === 'peek') {
    printSection('Dead-lettered events (peek: nothing moved)');
    if (!result.messages?.length) printInfo('No messages were returned');
    for (const m of result.messages ?? []) {
      printKeyValue({
        'Message': m.messageId,
        'Detail type': m.detailType ?? '(not an EventBridge event)',
        'Pipeline': m.pipeline ?? '(none)',
        'Age': m.ageSec === undefined ? '(unknown)' : `${m.ageSec} s`,
      });
    }
    return;
  }
  if (result.skipped === 'empty') {
    printSuccess('Dead-letter queue is empty — nothing to redrive.');
    return;
  }
  if (result.skipped === 'active-task') {
    printWarning('A message move task is already running for this DLQ — not starting another.', {
      taskHandle: result.activeTaskHandle ?? '(unknown)',
    });
    return;
  }
  printSection('Redrive Started');
  printKeyValue({ 'Task Handle': result.taskHandle ?? '(none returned)', 'Messages queued': String(result.depth) });
  printSuccess('Redrive task started. Messages will re-flow through the ingestion Lambda.');
  printInfo('Idempotent ingest dedupes on idempotencyKey, so re-driven events are not double-counted.');
}

/**
 * Registers the `redrive-events` command with the CLI program.
 *
 * Manual fallback for the events Lambda's self-healing redrive: calls
 * SQS `StartMessageMoveTask(DLQ → main queue)` for an account connector's
 * reporting queues (`--stack`, or the region's only connector stack with
 * reporting), moving messages that exhausted their receive count in the
 * dead-letter queue back onto the event queue so the events Lambda re-processes
 * them. Idempotent ingest (dedupe on `idempotencyKey`) prevents double-counting.
 *
 * It shows the DLQ's depth and oldest-message age first, and warns when that
 * age is above the Lambda's redrive ceiling. `--peek <n>` shows up to n
 * messages and moves nothing; `--json` prints {@link RedriveResult}. Like the
 * Lambda, it refuses to start a second move task while one is already active.
 *
 * @example
 * ```bash
 * pipeline-manager infra redrive-events --region us-east-1
 * pipeline-manager infra redrive-events --region us-east-1 --peek 5
 * pipeline-manager infra redrive-events --region us-east-1 --profile prod --json
 * ```
 */
export function redriveEvents(program: Command): void {
  withProfileOption(
    withRegionOption(program
      .command('redrive-events')
      .description('Redrive dead-lettered CodePipeline events back onto the ingestion queue (manual fallback for the Lambda self-healing redrive)')
      .option('--stack <name>', "The account connector stack (default: the region's only connector stack with reporting)")
      .option('--peek <n>', `Show up to n dead-lettered events (1-${REDRIVE_PEEK_MAX}: message id, detail type, pipeline, age) and move nothing`, parsePeek)
      .option('--json', 'Print {dlqArn, depth, oldestAgeSec, taskHandle} (and any peeked messages) as JSON', false)),
  )
    .action(async (options) => {
      const executionId = printCommandHeader('Redrive Events', undefined, { quiet: options.json });

      try {
        const region = resolveAwsRegion(options.region);
        // Honor --profile for the SDK clients below (mirrors setup-account).
        applyAwsProfile(options.profile);
        const result = await runRedrive({
          cfn: new CloudFormationClient({ region }) as unknown as RedriveDeps['cfn'],
          sqs: new SQSClient({ region }) as unknown as RedriveDeps['sqs'],
          oldestAgeSec: (name) => cloudWatchOldestAgeSec(region, name),
        }, {
          region,
          ...(options.stack ? { stack: options.stack as string } : {}),
          ...(options.peek !== undefined ? { peek: options.peek as number } : {}),
        });
        if (options.json) {
          console.log(JSON.stringify(result, null, 2));
          return;
        }
        printResult(result);
      } catch (error) {
        handleError(error, ERROR_CODES.API_REQUEST, {
          debug: program.opts().debug,
          exit: true,
          context: { command: 'redrive-events', executionId, stack: options.stack ?? '(discovered)' },
        });
      }
    });
}
