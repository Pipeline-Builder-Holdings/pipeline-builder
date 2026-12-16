// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The CDK-free operations-metadata check: values CloudFormation refuses only
 * after a stack update started (a bad cron, a malformed ARN, a bad variable
 * name), and values synth used to ignore silently (`artifactretentiondays: "0"`
 * kept artifacts forever; a typo'd notification event sent nothing).
 */

import { describe, expect, it } from '@jest/globals';
import { MetadataKeys } from '@pipeline-builder/api-core';
import { describeOperationsMetadata, scheduleExpressionProblem } from '../src/pipeline/operations-metadata.js';

const check = (global: Record<string, unknown>, extra: Record<string, unknown> = {}) => describeOperationsMetadata({ global, ...extra });
const errorKeys = (global: Record<string, unknown>, extra?: Record<string, unknown>) => check(global, extra).errors.map((e) => e.key);

describe('scheduleExpressionProblem', () => {
  it.each(['rate(1 day)', 'rate(5 minutes)', 'rate(2 hours)', 'cron(0 12 * * ? *)', 'cron(0/15 * ? * MON-FRI *)', 'cron(0 0 1 * ? 2030)'])('accepts %s', (e) => {
    expect(scheduleExpressionProblem(e)).toBeNull();
  });
  it.each([
    ['rate(1 days)', /singular/],
    ['rate(5 minute)', /plural/],
    ['rate(0 minutes)', /at least 1/],
    ['rate(fast)', /not a rate/],
    ['cron(0 12 * * *)', /6/],
    ['cron(0 12 * * * *)', /"\?"/],
    ['cron(0 12 ? * ? *)', /only one/],
    ['cron(61 12 * * ? *)', /outside 0-59/],
    ['cron(70/70 * * * ? *)', /outside 0-59/],
    ['cron(5/5 25 * * ? *)', /outside 0-23/],
    ['0 12 * * ?', /not a schedule expression/],
  ])('refuses %s', (e, why) => {
    expect(scheduleExpressionProblem(e)).toMatch(why);
  });
});

describe('describeOperationsMetadata', () => {
  it('passes an empty or valid config with nothing to say', () => {
    expect(check({})).toEqual({ errors: [], warnings: [] });
    expect(check({
      [MetadataKeys.NOTIFICATION_TOPIC_ARN]: 'arn:aws:sns:us-east-1:123456789012:pipe-topic',
      [MetadataKeys.NOTIFICATION_EVENTS]: 'failed, Succeeded',
      [MetadataKeys.KMS_KEY_ARN]: 'arn:aws:kms:us-east-1:123456789012:alias/artifacts',
      [MetadataKeys.ARTIFACT_RETENTION_DAYS]: '30',
      [MetadataKeys.PIPELINE_VARIABLES]: '[{"name":"ENV","default":"prod"}]',
    }, { schedule: 'rate(1 day)' })).toEqual({ errors: [], warnings: [] });
  });

  it('refuses an invalid schedule, from props.schedule or a SCHEDULE source trigger', () => {
    expect(errorKeys({}, { schedule: 'cron(0 12 * * *)' })).toEqual(['schedule']);
    expect(errorKeys({}, { synth: { source: { type: 's3', options: { trigger: 'SCHEDULE', schedule: 'every day' } } } })).toEqual(['schedule']);
  });

  it('refuses a malformed KMS or SNS ARN', () => {
    expect(errorKeys({ [MetadataKeys.KMS_KEY_ARN]: 'my-key' })).toEqual([MetadataKeys.KMS_KEY_ARN]);
    expect(errorKeys({ [MetadataKeys.NOTIFICATION_TOPIC_ARN]: 'arn:aws:sqs:us-east-1:123456789012:q' })).toEqual([MetadataKeys.NOTIFICATION_TOPIC_ARN]);
  });

  it.each(['0', '-5', '30d', 1.5])('refuses artifact retention %p (it used to mean "keep forever")', (v) => {
    expect(errorKeys({ [MetadataKeys.ARTIFACT_RETENTION_DAYS]: v })).toEqual([MetadataKeys.ARTIFACT_RETENTION_DAYS]);
  });

  it('refuses malformed JSON variables instead of naming a variable `[{"name":"a"`', () => {
    expect(check({ [MetadataKeys.PIPELINE_VARIABLES]: '[{"name":"a"' }).errors[0]!.message).toMatch(/does not parse/);
  });

  it('refuses a bad variable name, a duplicate, an unnamed entry and more than 50 variables', () => {
    const msgs = (v: unknown) => check({ [MetadataKeys.PIPELINE_VARIABLES]: v }).errors.map((e) => e.message).join('\n');
    expect(msgs('ENV=prod,bad name=1')).toMatch(/"bad name" is not a valid variable name/);
    expect(msgs('ENV=a,ENV=b')).toMatch(/declared twice/);
    expect(msgs('[{"default":"x"}]')).toMatch(/entry 1 has no name/);
    expect(msgs(Array.from({ length: 51 }, (_, i) => `V${i}=1`).join(','))).toMatch(/at most 50/);
  });

  it('warns on unknown notification events, saying when that leaves no notification at all', () => {
    const topic = { [MetadataKeys.NOTIFICATION_TOPIC_ARN]: 'arn:aws:sns:us-east-1:123456789012:t' };
    expect(check({ ...topic, [MetadataKeys.NOTIFICATION_EVENTS]: 'FAILURE' }).warnings[0]!.message).toMatch(/"FAILURE" is not an event name.*no notification is sent at all/);
    expect(check({ ...topic, [MetadataKeys.NOTIFICATION_EVENTS]: 'FAILED,bogus' }).warnings[0]!.message).toMatch(/will be skipped/);
    expect(check({ ...topic, [MetadataKeys.NOTIFICATION_EVENTS]: 'FAILED,bogus' }).errors).toEqual([]);
  });

  it('warns when the metrics alarm or events have no topic to notify', () => {
    expect(check({ [MetadataKeys.ENABLE_METRICS]: 'true' }).warnings.map((w) => w.key)).toEqual([MetadataKeys.ENABLE_METRICS]);
    expect(check({ [MetadataKeys.NOTIFICATION_EVENTS]: 'FAILED' }).warnings[0]!.message).toMatch(/nothing is notified/);
  });

  it('skips a templated value: it resolves at synth, where the check runs again', () => {
    expect(check({ [MetadataKeys.KMS_KEY_ARN]: '{{ pipeline.vars.kms }}' }, { schedule: '{{ pipeline.vars.cron }}' }).errors).toEqual([]);
  });

  it('reads the merged metadata: synth.metadata over defaults over global', () => {
    expect(describeOperationsMetadata({
      global: { [MetadataKeys.ARTIFACT_RETENTION_DAYS]: '0' },
      synth: { metadata: { [MetadataKeys.ARTIFACT_RETENTION_DAYS]: '7' } },
    }).errors).toEqual([]);
  });
});
