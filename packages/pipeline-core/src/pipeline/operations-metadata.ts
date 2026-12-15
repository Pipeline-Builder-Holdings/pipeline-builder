// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { MetadataKeys } from '@pipeline-builder/api-core';
import { pipelineScopeMetadata, type ContractScopeProps } from '../core/plugin-contract.js';

/**
 * CDK-free checks of a pipeline's "operations" metadata — the schedule, the
 * notification topic and events, the artifact KMS key and retention, and the
 * CodePipeline V2 variables — so `POST /pipelines`, `PUT /pipelines/:id` and
 * `POST /pipelines/validate` refuse what CloudFormation would refuse only
 * after a stack update had started, and synth refuses it before building.
 *
 * Errors are values the deploy would fail on, or would silently ignore in a
 * way the user cannot see (`artifactretentiondays: "0"` kept artifacts
 * forever). Warnings are values that still deploy but probably not as meant
 * (an unknown notification event name is skipped).
 *
 * A value holding a `{{ … }}` template is skipped at save time: it resolves at
 * synth, where this runs again on the resolved props.
 */

/** The notification event names `aws:cdk:notifications:events` accepts (case-insensitive). */
export const NOTIFICATION_EVENT_NAMES = ['FAILED', 'SUCCEEDED', 'STARTED', 'CANCELED', 'SUPERSEDED'] as const;
/** CodePipeline V2: at most this many pipeline-level variables. */
export const MAX_PIPELINE_VARIABLES = 50;
/** CodePipeline V2's variable-name rule. */
const VARIABLE_NAME_RE = /^[A-Za-z0-9@\-_]{1,128}$/;
const KMS_ARN_RE = /^arn:aws[a-z-]*:kms:[a-z0-9-]+:\d{12}:(key|alias)\/.+$/;
const SNS_ARN_RE = /^arn:aws[a-z-]*:sns:[a-z0-9-]+:\d{12}:[A-Za-z0-9_-]{1,256}(\.fifo)?$/;

export interface OperationsMetadataIssue {
  /** The metadata key (or `schedule`) the issue is about. */
  key: string;
  message: string;
}

export interface OperationsMetadataReport {
  errors: OperationsMetadataIssue[];
  warnings: OperationsMetadataIssue[];
}

export interface OperationsMetadataInput extends ContractScopeProps {
  /** `BuilderProps.schedule`: the pipeline's schedule expression. */
  readonly schedule?: unknown;
}

const isTemplated = (v: unknown): boolean => typeof v === 'string' && v.includes('{{');
const present = (v: unknown): boolean => v !== undefined && v !== null && v !== '';

/** Each cron field's numeric bounds: minutes, hours, day-of-month, month, day-of-week, year. */
const CRON_BOUNDS: ReadonlyArray<readonly [number, number]> = [[0, 59], [0, 23], [1, 31], [1, 12], [1, 7], [1970, 2199]];
const CRON_FIELD_RE = /^[0-9A-Za-z,\-*/?#LW]+$/;

/**
 * Why an EventBridge schedule expression is invalid, or null when it is valid:
 * `rate(<n> <unit>)` (singular unit for 1, plural otherwise) or a six-field
 * `cron(min hour dom month dow year)` with `?` in day-of-month or day-of-week.
 */
export function scheduleExpressionProblem(expr: string): string | null {
  const s = expr.trim();
  const rate = /^rate\((.*)\)$/.exec(s);
  if (rate) {
    const m = /^(\d+)\s+(minute|minutes|hour|hours|day|days)$/.exec(rate[1]!.trim());
    if (!m) return `"${s}" is not a rate: use rate(<n> minute|minutes|hour|hours|day|days)`;
    const n = Number(m[1]);
    if (!Number.isInteger(n) || n < 1) return `"${s}": the rate must be a whole number of at least 1`;
    const plural = m[2]!.endsWith('s');
    if (n === 1 && plural) return `"${s}": a rate of 1 takes the singular unit (rate(1 ${m[2]!.slice(0, -1)}))`;
    if (n > 1 && !plural) return `"${s}": a rate above 1 takes the plural unit (rate(${n} ${m[2]}s))`;
    return null;
  }
  const cron = /^cron\((.*)\)$/.exec(s);
  if (cron) {
    const fields = cron[1]!.trim().split(/\s+/);
    if (fields.length !== 6) return `"${s}" has ${fields.length} fields: an AWS cron takes 6 (minutes hours day-of-month month day-of-week year)`;
    for (const [i, f] of fields.entries()) {
      if (!CRON_FIELD_RE.test(f)) return `"${s}": field ${i + 1} ("${f}") holds a character cron does not accept`;
      const [lo, hi] = CRON_BOUNDS[i]!;
      // Plain numbers in the field (a list, a range, an increment's start): within the field's bounds.
      for (const num of f.split(/[,\-/#]/).filter((t) => /^\d+$/.test(t))) {
        const n = Number(num);
        const isIncrement = f.includes('/') && f.split('/')[1] === num;
        if (!isIncrement && (n < lo || n > hi)) return `"${s}": field ${i + 1} value ${n} is outside ${lo}-${hi}`;
      }
    }
    if (fields[2] !== '?' && fields[4] !== '?') return `"${s}": either day-of-month or day-of-week must be "?"`;
    if (fields[2] === '?' && fields[4] === '?') return `"${s}": only one of day-of-month and day-of-week may be "?"`;
    return null;
  }
  return `"${s}" is not a schedule expression: use rate(...) or cron(...)`;
}

/** The pipeline's schedule expression, as the builder chooses it. */
function scheduleOf(props: OperationsMetadataInput): unknown {
  if (present(props.schedule)) return props.schedule;
  const options = (props.synth as { source?: { options?: { trigger?: unknown; schedule?: unknown } } } | undefined)?.source?.options;
  return options?.trigger === 'SCHEDULE' && present(options.schedule) ? options.schedule : undefined;
}

function checkVariables(value: unknown, errors: OperationsMetadataIssue[]): void {
  const key = MetadataKeys.PIPELINE_VARIABLES;
  let parsed: unknown = value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        errors.push({ key, message: `${key} looks like JSON but does not parse: give a JSON array of {"name","default","description"} or a name=default,… list` });
        return;
      }
    }
  }
  let names: string[];
  if (Array.isArray(parsed)) {
    names = [];
    for (const [i, entry] of parsed.entries()) {
      const name = entry && typeof entry === 'object' ? (entry as { name?: unknown }).name : undefined;
      if (typeof name !== 'string' || name.trim() === '') {
        errors.push({ key, message: `${key} entry ${i + 1} has no name` });
        continue;
      }
      names.push(name.trim());
    }
  } else if (typeof parsed === 'string') {
    names = parsed.split(',').map((pair) => (pair.includes('=') ? pair.slice(0, pair.indexOf('=')) : pair).trim()).filter(Boolean);
  } else {
    errors.push({ key, message: `${key} must be a JSON array of variables or a name=default,… list` });
    return;
  }
  if (names.length > MAX_PIPELINE_VARIABLES) {
    errors.push({ key, message: `${key} declares ${names.length} variables: CodePipeline allows at most ${MAX_PIPELINE_VARIABLES}` });
  }
  const seen = new Set<string>();
  for (const name of names) {
    if (!VARIABLE_NAME_RE.test(name)) {
      errors.push({ key, message: `${key}: "${name}" is not a valid variable name (1-128 of A-Z a-z 0-9 @ - _)` });
    }
    if (seen.has(name)) errors.push({ key, message: `${key}: the variable "${name}" is declared twice` });
    seen.add(name);
  }
}

/** Check a pipeline's operations metadata (see the module comment). */
export function describeOperationsMetadata(props: OperationsMetadataInput): OperationsMetadataReport {
  const meta = pipelineScopeMetadata(props) as Record<string, unknown>;
  const errors: OperationsMetadataIssue[] = [];
  const warnings: OperationsMetadataIssue[] = [];

  const schedule = scheduleOf(props);
  if (present(schedule) && !isTemplated(schedule)) {
    const problem = typeof schedule === 'string' ? scheduleExpressionProblem(schedule) : 'the schedule must be a string';
    if (problem) errors.push({ key: 'schedule', message: `Invalid schedule: ${problem}` });
  }

  const kms = meta[MetadataKeys.KMS_KEY_ARN];
  if (present(kms) && !isTemplated(kms) && (typeof kms !== 'string' || !KMS_ARN_RE.test(kms.trim()))) {
    errors.push({ key: MetadataKeys.KMS_KEY_ARN, message: `${MetadataKeys.KMS_KEY_ARN} "${String(kms)}" is not a KMS key or alias ARN (arn:aws:kms:<region>:<account>:key/<id> or …:alias/<name>)` });
  }

  const topic = meta[MetadataKeys.NOTIFICATION_TOPIC_ARN];
  if (present(topic) && !isTemplated(topic) && (typeof topic !== 'string' || !SNS_ARN_RE.test(topic.trim()))) {
    errors.push({ key: MetadataKeys.NOTIFICATION_TOPIC_ARN, message: `${MetadataKeys.NOTIFICATION_TOPIC_ARN} "${String(topic)}" is not an SNS topic ARN (arn:aws:sns:<region>:<account>:<name>)` });
  }

  const retention = meta[MetadataKeys.ARTIFACT_RETENTION_DAYS];
  if (present(retention) && !isTemplated(retention)) {
    const n = typeof retention === 'number' ? retention : Number(String(retention).trim());
    if (!/^\s*\d+\s*$/.test(String(retention)) || !Number.isInteger(n) || n < 1) {
      errors.push({ key: MetadataKeys.ARTIFACT_RETENTION_DAYS, message: `${MetadataKeys.ARTIFACT_RETENTION_DAYS} "${String(retention)}" must be a whole number of days, at least 1` });
    }
  }

  const variables = meta[MetadataKeys.PIPELINE_VARIABLES];
  if (present(variables) && !isTemplated(variables)) checkVariables(variables, errors);

  const events = meta[MetadataKeys.NOTIFICATION_EVENTS];
  if (present(events) && !isTemplated(events)) {
    const names = Array.isArray(events) ? events.map(String) : String(events).split(',').map((s) => s.trim()).filter(Boolean);
    const unknown = names.filter((n) => !(NOTIFICATION_EVENT_NAMES as readonly string[]).includes(n.toUpperCase()));
    if (unknown.length > 0) {
      const none = unknown.length === names.length;
      warnings.push({
        key: MetadataKeys.NOTIFICATION_EVENTS,
        message: `${MetadataKeys.NOTIFICATION_EVENTS}: ${unknown.map((u) => `"${u}"`).join(', ')} ${unknown.length === 1 ? 'is not an event name' : 'are not event names'} `
          + `(use ${NOTIFICATION_EVENT_NAMES.join(', ')})${none ? ': no notification is sent at all' : ' and will be skipped'}`,
      });
    }
    if (!present(topic)) {
      warnings.push({ key: MetadataKeys.NOTIFICATION_EVENTS, message: `${MetadataKeys.NOTIFICATION_EVENTS} is set without ${MetadataKeys.NOTIFICATION_TOPIC_ARN}: nothing is notified` });
    }
  }

  const executionEvents = meta[MetadataKeys.ENABLE_EXECUTION_EVENTS];
  if ((executionEvents === true || String(executionEvents).toLowerCase() === 'true') && !present(topic)) {
    warnings.push({ key: MetadataKeys.ENABLE_EXECUTION_EVENTS, message: `${MetadataKeys.ENABLE_EXECUTION_EVENTS} needs ${MetadataKeys.NOTIFICATION_TOPIC_ARN}: without a topic no execution events are forwarded` });
  }
  const metrics = meta[MetadataKeys.ENABLE_METRICS];
  if ((metrics === true || String(metrics).toLowerCase() === 'true') && !present(topic)) {
    warnings.push({ key: MetadataKeys.ENABLE_METRICS, message: `${MetadataKeys.ENABLE_METRICS}: the failure alarm has no ${MetadataKeys.NOTIFICATION_TOPIC_ARN} to notify, so it only changes state in the CloudWatch console` });
  }

  return { errors, warnings };
}
