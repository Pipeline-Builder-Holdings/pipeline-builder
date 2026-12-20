// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The cross-account runner vocabulary — the platform-side error codes the API
 * answers with, the runner-side codes a runner answers with, and the timing
 * constants of the delivery protocol (docs: the runner v6 contract).
 */

import { createLogger, envParsed } from '@pipeline-builder/api-core';
import {
  PENDING_RUN_REQUEST_STATUSES, RUNNER_REPLY_ERROR_CODES, RUNNER_TUNABLE_DEFAULTS, runnerTunable, runnerTunableProblem, TERMINAL_RUN_REQUEST_STATUSES,
  type RunnerDeliveryFailureClass, type RunnerErrorCode, type RunRequestStatus, type RunnerTunableEnv,
} from '@pipeline-builder/api-core/pipeline-runners';

const logger = createLogger('runner-settings');
/** One stable sink, so api-core warns once per bad value however often the settings are read. */
const warnTunable = (message: string): void => { logger.warn(message); };

/**
 * One runner tunable from `env` (digits only, at least its minimum). From the
 * process environment a bad value is the default AND recorded, so the boot's
 * env check refuses it (index.ts reads every tunable before runServer); from an
 * injected env (the runner suites) it is the default, logged once.
 */
export function tunable(name: RunnerTunableEnv, env: Readonly<Record<string, string | undefined>> = process.env): number {
  if (env !== process.env) return runnerTunable(name, env, warnTunable);
  return envParsed(name, Number(RUNNER_TUNABLE_DEFAULTS[name]), (raw) => {
    const problem = runnerTunableProblem(name, raw);
    if (problem !== undefined) throw new Error(problem);
    return Number(raw);
  });
}

// The contract half (codes, statuses, outcomes, the request lifetime) is
// api-core's `pipeline-runners` catalog, shared with the runner Lambda, the CLI
// and the dashboard; re-exported here under the names this service uses.
export { RUNNER_OUTCOMES, RUN_REQUEST_TTL_MS, UNREACHABLE_AFTER_FAILURES, type RunnerOutcome } from '@pipeline-builder/api-core/pipeline-runners';

export const TERMINAL_STATUSES: readonly RunRequestStatus[] = TERMINAL_RUN_REQUEST_STATUSES;
export const PENDING_STATUSES: readonly RunRequestStatus[] = PENDING_RUN_REQUEST_STATUSES;

/** Is it a request with a deploy half (a deploy or an undeploy)? */
export const isDeployAction = (action: string): action is 'deploy' | 'undeploy' => action === 'deploy' || action === 'undeploy';

/** Error codes a RUNNER answers with (its 4xx/5xx `errorCode`). */
export const RUNNER_REPLY_ERRORS = RUNNER_REPLY_ERROR_CODES;

// Terminal codes the platform records on a request on its own.
/** Not delivered within the request's 10 minutes. */
export const RUN_REQUEST_EXPIRED = 'RUN_REQUEST_EXPIRED' satisfies RunnerErrorCode;
/** A discovery probe that found nothing (probe rows only). */
export const NO_MATCH = 'NO_MATCH' satisfies RunnerErrorCode;
/** The routed runner is no longer one the request's org may use (re-checked before delivery). */
export const RUNNER_NOT_ELIGIBLE = 'RUNNER_NOT_ELIGIBLE' satisfies RunnerErrorCode;

/** Push delivery's per-attempt timeout. */
export const DELIVERY_TIMEOUT_MS = 10_000;
/** Retry backoff cap (1, 2, 4, … 30 s). */
const MAX_BACKOFF_MS = 30_000;
/** NOT_YET_VISIBLE: retry this often … */
export const NOT_YET_VISIBLE_RETRY_MS = 15_000;
/** … for at most this long after the request was made. */
export const NOT_YET_VISIBLE_WINDOW_MS = 60_000;
/** Runners one org may register. */
export const MAX_RUNNERS_PER_ORG = 20;
/** A `pending` runner (registered, never given a URL) is deleted after this long. */
export const PENDING_RUNNER_TTL_MS = 24 * 60 * 60_000;
/** An execution's status is refreshed from the runner at most this often. */
export const STATUS_REFRESH_MS = 15_000;
/** The run-request status read is served from a cache this fresh. */
export const STATUS_READ_CACHE_MS = 2_000;

/** Delivery failure classes recorded in `last_delivery_error` (the shared catalog's). */
export type FailureClass = RunnerDeliveryFailureClass;


/**
 * Each deployment knob's default, as the env string a deploy target declares.
 * The ONE copy: the deploy-contracts suite reads this literal to check every
 * target's `.env.example` and the compose file declare the same values.
 */
const RUNNER_SETTING_DEFAULTS = {
  RUNNER_DISPATCH_CONCURRENCY: '16',
  RUNNER_PLATFORM_EGRESS_IPS: '',
  RUNNER_REQUEST_RETENTION_DAYS: '90',
  RUNNER_FAILED_REQUEST_RETENTION_DAYS: '30',
} as const;
const DEFAULTS = RUNNER_SETTING_DEFAULTS;

/** The whole-number deployment knobs (each at least 1). */
type WholeSetting = 'RUNNER_DISPATCH_CONCURRENCY' | 'RUNNER_REQUEST_RETENTION_DAYS' | 'RUNNER_FAILED_REQUEST_RETENTION_DAYS';

/**
 * A whole-number deployment knob, digits only and at least 1 — a fraction is
 * the default, never a truncation. From the process environment a bad value is
 * also recorded, so the boot's env check refuses it; from an injected env it is
 * the default, logged.
 */
function wholeSetting(name: WholeSetting, env: Readonly<Record<string, string | undefined>>): number {
  const fallback = Number(DEFAULTS[name]);
  const check = (raw: string): number => {
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)) || Number(raw) < 1) throw new Error('is not a whole number of at least 1 (digits only)');
    return Number(raw);
  };
  if (env === process.env) return envParsed(name, fallback, check);
  const raw = (env[name] ?? '').trim();
  if (raw === '') return fallback;
  try {
    return check(raw);
  } catch (err) {
    warnTunable(`${name}=${JSON.stringify(raw)} ${(err as Error).message}; using the default ${fallback}.`);
    return fallback;
  }
}

/** Deployment knobs (all optional, safe defaults). */
export interface RunnerSettings {
  /** RUNNER_DISPATCH_CONCURRENCY (16) — the dispatcher's global worker concurrency. */
  dispatchConcurrency: number;
  /** RUNNER_PLATFORM_EGRESS_IPS (csv) — shown to admins for an API Gateway IP allowlist. */
  platformEgressIps: string[] | null;
  /** RUNNER_REQUEST_RETENTION_DAYS (90) — started/stopped requests are deleted after this. */
  retentionDays: number;
  /** RUNNER_FAILED_REQUEST_RETENTION_DAYS (30) — failed/expired requests are deleted after this. */
  failedRetentionDays: number;
  /** RUN_REQUESTS_PER_MINUTE (6) — user start/stop requests per (org, pipeline) per minute. */
  runRequestsPerMinute: number;
  /** MAX_PENDING_PER_ORG (500) — pending user-initiated start/stop requests per org (system-initiated runs queue past it). */
  maxPendingPerOrg: number;
  /** MAX_IN_FLIGHT_PER_RUNNER (8) — deliveries in flight to one runner at a time. */
  maxInFlightPerRunner: number;
  /** RUNNER_HEALTH_PING_INTERVAL_SECONDS (60), in ms — every active runner gets a signed ping this often. */
  healthPingIntervalMs: number;
  /** RUNNER_UNHEALTHY_AFTER_PINGS (2) — consecutive failed health pings that mark a runner unreachable. */
  unhealthyAfterPings: number;
  /** DEPLOY_REQUESTS_PER_HOUR (20) — deploys through a runner per org per hour. */
  deployRequestsPerHour: number;
  /** MAX_ACTIVE_DEPLOYS_PER_RUNNER (2) — queued|delivering|deploying deploys on one runner. */
  maxActiveDeploysPerRunner: number;
  /** RUNNER_DEPLOY_DEADLINE_MINUTES (120), in ms — an accepted deploy past this is cancelled (DEPLOY_TIMED_OUT). */
  deployDeadlineMs: number;
  /** RUNNER_DEPLOY_STATUS_POLL_SECONDS (30), in ms — each running deploy's build is polled this often. */
  deployStatusPollMs: number;
}

export function runnerSettings(env: NodeJS.ProcessEnv = process.env): RunnerSettings {
  const ips = (env.RUNNER_PLATFORM_EGRESS_IPS ?? DEFAULTS.RUNNER_PLATFORM_EGRESS_IPS).split(',').map((s) => s.trim()).filter(Boolean);
  return {
    dispatchConcurrency: wholeSetting('RUNNER_DISPATCH_CONCURRENCY', env),
    platformEgressIps: ips.length > 0 ? ips : null,
    retentionDays: wholeSetting('RUNNER_REQUEST_RETENTION_DAYS', env),
    failedRetentionDays: wholeSetting('RUNNER_FAILED_REQUEST_RETENTION_DAYS', env),
    runRequestsPerMinute: tunable('RUN_REQUESTS_PER_MINUTE', env),
    maxPendingPerOrg: tunable('MAX_PENDING_PER_ORG', env),
    maxInFlightPerRunner: tunable('MAX_IN_FLIGHT_PER_RUNNER', env),
    healthPingIntervalMs: tunable('RUNNER_HEALTH_PING_INTERVAL_SECONDS', env) * 1000,
    unhealthyAfterPings: tunable('RUNNER_UNHEALTHY_AFTER_PINGS', env),
    deployRequestsPerHour: tunable('DEPLOY_REQUESTS_PER_HOUR', env),
    maxActiveDeploysPerRunner: tunable('MAX_ACTIVE_DEPLOYS_PER_RUNNER', env),
    deployDeadlineMs: tunable('RUNNER_DEPLOY_DEADLINE_MINUTES', env) * 60_000,
    deployStatusPollMs: tunable('RUNNER_DEPLOY_STATUS_POLL_SECONDS', env) * 1000,
  };
}

/** Read every runner setting and tunable from the process environment, so each bad value is recorded before the boot's env check. */
export function readEveryRunnerSetting(): void {
  runnerSettings();
  for (const name of Object.keys(RUNNER_TUNABLE_DEFAULTS) as RunnerTunableEnv[]) tunable(name);
}

/** The `requestedBy` of system-initiated requests. */
export const SYSTEM_PLUGIN_UPGRADE = 'system:plugin-upgrade';
export const SYSTEM_RUNNER_PING = 'system:runner-ping';
/** The background runner-link probe at pipeline registration. */
export const SYSTEM_RUNNER_LINK = 'system:runner-link';
/** The sweep's signed deploy_status / deploy_cancel reads of a running deploy. */
export const SYSTEM_DEPLOY_STATUS = 'system:deploy-status';
/** The undeploy a purge sends for a pipeline linked to a deploy-capable runner. */
export const SYSTEM_UNDEPLOY = 'system:undeploy';
/** The sweep's signed upgrade_status reads of a running connector upgrade (and its re-deliveries' test ping). */
export const SYSTEM_RUNNER_UPGRADE = 'system:runner-upgrade';

/**
 * A system-initiated request (a plugin-upgrade redeploy): it waits in the queue
 * past the org's pending cap instead of being refused 429 TOO_MANY_PENDING.
 */
export function isSystemRequester(requestedBy: string): boolean {
  return requestedBy.startsWith('system:');
}

/** Retry delay after the Nth (1-based) failed delivery attempt: 1, 2, 4, …, capped at 30 s. */
export function backoffMs(attempt: number): number {
  const n = Math.max(1, Math.floor(attempt));
  return Math.min(MAX_BACKOFF_MS, 1000 * 2 ** (n - 1));
}
