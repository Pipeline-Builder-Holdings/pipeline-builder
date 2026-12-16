// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * ai-core's configuration, in one typed object.
 *
 * The limits are read ONCE when this module is first evaluated (ai-call exports them
 * as `AI_REQUEST_TIMEOUT_MS`, `AI_MAX_OUTPUT_TOKENS` and `AI_MAX_RETRIES`). The getters
 * are read on every access: tests change them between cases, and the schedule window
 * is evaluated per request.
 *
 * TWO MODES. A SERVICE calls {@link readEveryAiCoreSetting} at start-up: that switches
 * the gating on (only the Platform model is ever registered; no env key) and records
 * every cross-setting problem so `assertEnvValid` refuses the boot. The CLI
 * (pipeline-manager) never calls it; it opts into env keys with `enableCliEnvKeys`.
 */

import {
  PLATFORM_ENV_KEY_VARS, MAX_TIMER_MS,
  bedrockDefaultProfiles, envBoolExact, envInt, envParsed, envStr, isUsableTimeZone, readConfigTree, recordEnvProblem,
} from '@pipeline-builder/api-core';
import { parseSchedule } from './schedule-window.js';

/**
 * Where ask-agent mounts its Bedrock proxy, and so the path
 * `PLATFORM_MODEL_BEDROCK_PROXY_URL` must have. Shared by both sides.
 */
export const BEDROCK_PROXY_PREFIX = '/internal/bedrock';

/** Bedrock inference profile ids; a `global.` profile is refused (it may route data to any region). */
function parseProfiles(raw: string): string[] {
  const list = raw.split(',').map((s) => s.trim()).filter(Boolean);
  const global = list.find((p) => p.startsWith('global.'));
  if (global) throw new Error(`names a global. profile (${global}), which may send data to any region; use a us., eu. or apac. profile`);
  return list;
}

/** The prefix of the Platform model's schedule settings (`PLATFORM_MODEL_SCHEDULE_UP`, …), named in their problems. */
export const PLATFORM_MODEL_SCHEDULE_PREFIX = 'PLATFORM_MODEL_SCHEDULE';

export interface PlatformModelScheduleConfig {
  /** `PLATFORM_MODEL_SCHEDULE_ENABLED`, exactly true|false; null = unset (a service with the model enabled refuses that). */
  readonly enabled: boolean | null;
  /** `PLATFORM_MODEL_SCHEDULE_TIMEZONE` (IANA), default America/New_York. */
  readonly timeZone: string;
  /** `PLATFORM_MODEL_SCHEDULE_UP`, `M H * * <dow>`. */
  readonly up: string;
  /** `PLATFORM_MODEL_SCHEDULE_DOWN`, `M H * * <dow>`. */
  readonly down: string;
}

export interface PlatformModelConfig {
  /** `PLATFORM_MODEL_ENABLED`, exactly true|false; unset = false. True = Amazon Bedrock on the deployment's IAM role. */
  readonly enabled: boolean;
  /** `AI_BEDROCK_PROFILES` as set (empty = derived, see {@link platformBedrockProfiles}). */
  readonly bedrockProfiles: readonly string[];
  /** `AWS_REGION` (else `AWS_DEFAULT_REGION`); '' = unset. */
  readonly awsRegion: string;
  /**
   * `PLATFORM_MODEL_BEDROCK_PROXY_URL`: an http(s) URL; '' = call Bedrock directly.
   * For a pod with no AWS credentials of its own (plugin on aws/ec2, which never
   * gets IMDS because it shares a network namespace with buildkitd running tenant
   * RUN steps): platform-bedrock then calls this authenticated proxy (in
   * ask-agent) with this service's own token, and never signs anything itself.
   * Only with `PLATFORM_MODEL_ENABLED=true`.
   */
  readonly bedrockProxyUrl: string;
  readonly schedule: PlatformModelScheduleConfig;
}

export interface AiCoreConfig {
  /** Wall-clock bound on one AI call, retries included, ms (`AI_REQUEST_TIMEOUT_MS`). */
  readonly requestTimeoutMs: number;
  /** Platform-wide output-token ceiling per model call (`AI_MAX_OUTPUT_TOKENS`). */
  readonly maxOutputTokens: number;
  /** SDK-level retries on the same provider (`AI_MAX_RETRIES`). */
  readonly maxRetries: number;
  /** The Platform model: the deployment's own model on Amazon Bedrock, metered as the platform's. */
  readonly platformModel: PlatformModelConfig;
}

export const aiCoreConfig: AiCoreConfig = {
  requestTimeoutMs: envInt('AI_REQUEST_TIMEOUT_MS', 120_000, { min: 1_000, max: MAX_TIMER_MS }),
  maxOutputTokens: envInt('AI_MAX_OUTPUT_TOKENS', 8192, { min: 64 }),
  maxRetries: envInt('AI_MAX_RETRIES', 2, { min: 0, max: 5 }),
  platformModel: {
    get enabled() { return envBoolExact('PLATFORM_MODEL_ENABLED', false); },
    get bedrockProfiles() { return envParsed<string[]>('AI_BEDROCK_PROFILES', [], parseProfiles); },
    get awsRegion() { return envStr('AWS_REGION', envStr('AWS_DEFAULT_REGION', '')).trim(); },
    get bedrockProxyUrl() {
      return envParsed('PLATFORM_MODEL_BEDROCK_PROXY_URL', '', (raw) => {
        let url: URL;
        try {
          url = new URL(raw);
        } catch {
          throw new Error('must be an http(s) URL');
        }
        if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('must be an http(s) URL');
        // A wrong path boots cleanly and then turns every Platform model call
        // into a 404 that reads as an AI failure: refuse it here instead.
        if (url.pathname.replace(/\/+$/, '') !== BEDROCK_PROXY_PREFIX) {
          throw new Error(`must be ask-agent's Bedrock proxy, whose path is ${BEDROCK_PROXY_PREFIX} (e.g. http://ask-agent:3000${BEDROCK_PROXY_PREFIX})`);
        }
        return raw.replace(/\/+$/, '');
      });
    },
    schedule: {
      get enabled() { return envBoolExact('PLATFORM_MODEL_SCHEDULE_ENABLED', null); },
      get timeZone() { return timeZoneSetting('PLATFORM_MODEL_SCHEDULE_TIMEZONE'); },
      get up() { return envStr('PLATFORM_MODEL_SCHEDULE_UP', '').trim(); },
      get down() { return envStr('PLATFORM_MODEL_SCHEDULE_DOWN', '').trim(); },
    },
  },
};

/** An IANA zone setting; default America/New_York. */
function timeZoneSetting(name: string): string {
  return envParsed(name, 'America/New_York', (raw) => {
    if (!isUsableTimeZone(raw)) throw new Error('must be an IANA time zone (e.g. America/New_York)');
    return raw;
  });
}

export interface AskScheduleConfig {
  /** `ASK_AGENT_SCHEDULE_ENABLED`, exactly true|false; unset = false (Ask available at all times). */
  readonly enabled: boolean;
  /** `ASK_AGENT_SCHEDULE_TIMEZONE` (IANA), default America/New_York. */
  readonly timeZone: string;
  /** `ASK_AGENT_SCHEDULE_UP`, `M H * * <dow>`. */
  readonly up: string;
  /** `ASK_AGENT_SCHEDULE_DOWN`, `M H * * <dow>`. */
  readonly down: string;
}

/**
 * Ask's own schedule (`ASK_AGENT_SCHEDULE_*`), separate from the Platform model's. Only
 * ask-agent reads it, so it is NOT part of {@link aiCoreConfig}: another service's
 * {@link readEveryAiCoreSetting} never reads it. ask-agent records its problems
 * with `recordAskScheduleProblems`.
 */
export const askScheduleConfig: AskScheduleConfig = {
  get enabled() { return envBoolExact('ASK_AGENT_SCHEDULE_ENABLED', false); },
  get timeZone() { return timeZoneSetting('ASK_AGENT_SCHEDULE_TIMEZONE'); },
  get up() { return envStr('ASK_AGENT_SCHEDULE_UP', '').trim(); },
  get down() { return envStr('ASK_AGENT_SCHEDULE_DOWN', '').trim(); },
};

/**
 * The Platform model's Bedrock profiles: `AI_BEDROCK_PROFILES` when set, else Haiku 5.5
 * and Sonnet 5.5 of the `AWS_REGION` geography; empty when neither applies. The first
 * is the default model.
 */
export function platformBedrockProfiles(): string[] {
  const explicit = aiCoreConfig.platformModel.bedrockProfiles;
  if (explicit.length > 0) return [...new Set(explicit)];
  return bedrockDefaultProfiles(aiCoreConfig.platformModel.awsRegion) ?? [];
}

/** Whether this deployment has the Platform model (`PLATFORM_MODEL_ENABLED`, exactly true|false; unset = false). */
export function platformModelEnabled(): boolean {
  return aiCoreConfig.platformModel.enabled;
}

/** The Platform model's AWS region (`AWS_REGION`, else `AWS_DEFAULT_REGION`); '' = unset. */
export function platformBedrockRegion(): string {
  return aiCoreConfig.platformModel.awsRegion;
}

// Service mode by DEFAULT: a service (or a script building the registry) that
// forgot its start-up read must still never serve tenants on an env cloud key.
// Only the CLI opts out, explicitly ({@link enableCliEnvKeys}).
let serviceMode = true;

/**
 * True unless the CLI called {@link enableCliEnvKeys}: only the Platform model is
 * registered (never an env key), and a request naming no provider while it is
 * unavailable is a 409.
 */
export function aiCoreServiceMode(): boolean {
  return serviceMode;
}

/**
 * The CLI's opt-out of service mode: registers the env-key providers
 * (`ANTHROPIC_API_KEY`, …) and lets a request with no provider fall back to them.
 * Called by `pipeline-manager` before it resolves a model; never by a service.
 */
export function enableCliEnvKeys(): void {
  serviceMode = false;
}

/** The cross-setting problems a service refuses to start with. */
function recordPlatformModelProblems(): void {
  // A service serves only the Platform model and BYOK keys (the request's or the
  // org's): a platform cloud key would serve tenants on a provider nobody chose,
  // unmetered. Refused whether or not the Platform model is enabled; the CLI keeps them.
  for (const name of PLATFORM_ENV_KEY_VARS) {
    if (envStr(name, '').trim() !== '') {
      recordEnvProblem(name, `${name} is set, but a service never reads a platform cloud key: it serves only the Platform model and the keys tenants bring (their request's or their organization's). Remove it`);
    }
  }
  const pm = aiCoreConfig.platformModel;
  const schedule = pm.schedule.enabled;
  if (pm.bedrockProxyUrl && !pm.enabled) {
    recordEnvProblem('PLATFORM_MODEL_BEDROCK_PROXY_URL', 'PLATFORM_MODEL_BEDROCK_PROXY_URL applies only with PLATFORM_MODEL_ENABLED=true');
  }
  if (!pm.enabled) {
    if (schedule === true) {
      recordEnvProblem('PLATFORM_MODEL_SCHEDULE_ENABLED', 'PLATFORM_MODEL_SCHEDULE_ENABLED=true while the Platform model is disabled (PLATFORM_MODEL_ENABLED is not true)');
    }
    return;
  }
  if (!pm.awsRegion) {
    recordEnvProblem('AWS_REGION', 'AWS_REGION is required when PLATFORM_MODEL_ENABLED=true (the Platform model runs on Amazon Bedrock in it)');
  } else if (platformBedrockProfiles().length === 0) {
    recordEnvProblem('AI_BEDROCK_PROFILES', `AI_BEDROCK_PROFILES is required: AWS_REGION=${pm.awsRegion} is outside the us/eu/apac geographies, so no default profiles can be derived`);
  }
  if (schedule === null) {
    if (envStr('PLATFORM_MODEL_SCHEDULE_ENABLED', '').trim() === '') {
      recordEnvProblem('PLATFORM_MODEL_SCHEDULE_ENABLED', 'PLATFORM_MODEL_SCHEDULE_ENABLED must be set (true or false) when PLATFORM_MODEL_ENABLED=true');
    }
  } else if (schedule) {
    const parsed = parseSchedule(pm.schedule.up, pm.schedule.down, PLATFORM_MODEL_SCHEDULE_PREFIX);
    if (!parsed.ok) recordEnvProblem(parsed.setting, parsed.problem);
  }
}

/**
 * A SERVICE's start-up read of every ai-core setting: switches the service gating on
 * ({@link aiCoreServiceMode}), reads every getter so a malformed value is recorded,
 * and records every cross-setting problem — all before the service's
 * `assertEnvValid`, which then refuses the boot. Never called by the CLI.
 */
export function readEveryAiCoreSetting(): void {
  serviceMode = true;
  readConfigTree(aiCoreConfig);
  recordPlatformModelProblems();
}
