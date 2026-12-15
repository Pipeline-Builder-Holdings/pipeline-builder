// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * ai-core's configuration, in one typed object.
 *
 * The limits are read ONCE when this module is first evaluated (`AI_REQUEST_TIMEOUT_MS`,
 * `AI_MAX_OUTPUT_TOKENS` and `AI_MAX_RETRIES` remain exported as aliases). The getters
 * are read on every access: tests change them between cases, and the schedule window
 * is evaluated per request.
 *
 * TWO MODES. A SERVICE calls {@link readEveryAiCoreSetting} at start-up: that switches
 * the gating on (only the Platform model is ever registered; no env key) and records
 * every cross-setting problem so `assertEnvValid` refuses the boot. The CLI
 * (pipeline-manager) never calls it, so its env-key behaviour is unchanged.
 */

import {
  PLATFORM_ENV_KEY_VARS, MAX_TIMER_MS,
  bedrockDefaultProfiles, envInt, envParsed, envStr, isUsableTimeZone, readConfigTree, recordEnvProblem,
} from '@pipeline-builder/api-core';
import { parsePlatformModelSchedule } from './platform-model-window.js';

/** The Platform model's backends (`PLATFORM_MODEL_BACKEND`). */
export const PLATFORM_MODEL_BACKENDS = ['bedrock', 'self-hosted'] as const;
export type PlatformModelBackend = (typeof PLATFORM_MODEL_BACKENDS)[number];

/** `true` | `false`, exactly; unset → `def`. */
function exactBool<T extends boolean | null>(name: string, def: T): boolean | T {
  return envParsed<boolean | T>(name, def, (raw) => {
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    throw new Error('must be exactly true or false');
  });
}

/** Bedrock inference profile ids; a `global.` profile is refused (it may route data to any region). */
function parseProfiles(raw: string): string[] {
  const list = raw.split(',').map((s) => s.trim()).filter(Boolean);
  const global = list.find((p) => p.startsWith('global.'));
  if (global) throw new Error(`names a global. profile (${global}), which may send data to any region; use a us., eu. or apac. profile`);
  return list;
}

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
  /** `PLATFORM_MODEL_ENABLED`, exactly true|false; unset = false. */
  readonly enabled: boolean;
  /** `PLATFORM_MODEL_BACKEND`, exactly bedrock|self-hosted; null = unset. */
  readonly backend: PlatformModelBackend | null;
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
   * Only with `PLATFORM_MODEL_BACKEND=bedrock`.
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
  /** Base URL of the self-hosted OpenAI-compatible endpoint; `''` = not configured (`OPENAI_COMPATIBLE_BASE_URL`). */
  readonly openAiCompatibleBaseUrl: string;
  /** Key sent to that endpoint; `''` sends a placeholder (`OPENAI_COMPATIBLE_API_KEY`). Secret. */
  readonly openAiCompatibleApiKey: string;
  /** The self-hosted model's context window in tokens; 0 = not declared (`OPENAI_COMPATIBLE_CONTEXT_TOKENS`). */
  readonly openAiCompatibleContextTokens: number;
  /** The Platform model: the deployment's ONE model, of one backend, metered as the platform's. */
  readonly platformModel: PlatformModelConfig;
}

export const aiCoreConfig: AiCoreConfig = {
  requestTimeoutMs: envInt('AI_REQUEST_TIMEOUT_MS', 120_000, { min: 1_000, max: MAX_TIMER_MS }),
  maxOutputTokens: envInt('AI_MAX_OUTPUT_TOKENS', 8192, { min: 64 }),
  maxRetries: envInt('AI_MAX_RETRIES', 2, { min: 0, max: 5 }),
  get openAiCompatibleBaseUrl() { return envStr('OPENAI_COMPATIBLE_BASE_URL', '').trim(); },
  get openAiCompatibleApiKey() { return envStr('OPENAI_COMPATIBLE_API_KEY', ''); },
  get openAiCompatibleContextTokens() { return envInt('OPENAI_COMPATIBLE_CONTEXT_TOKENS', 0, { min: 0 }); },
  platformModel: {
    get enabled() { return exactBool('PLATFORM_MODEL_ENABLED', false); },
    get backend() {
      return envParsed<PlatformModelBackend | null>('PLATFORM_MODEL_BACKEND', null, (raw) => {
        if ((PLATFORM_MODEL_BACKENDS as readonly string[]).includes(raw)) return raw as PlatformModelBackend;
        throw new Error(`must be exactly one of ${PLATFORM_MODEL_BACKENDS.join(', ')}`);
      });
    },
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
        return raw.replace(/\/+$/, '');
      });
    },
    schedule: {
      get enabled() { return exactBool('PLATFORM_MODEL_SCHEDULE_ENABLED', null); },
      get timeZone() {
        return envParsed('PLATFORM_MODEL_SCHEDULE_TIMEZONE', 'America/New_York', (raw) => {
          if (!isUsableTimeZone(raw)) throw new Error('must be an IANA time zone (e.g. America/New_York)');
          return raw;
        });
      },
      get up() { return envStr('PLATFORM_MODEL_SCHEDULE_UP', '').trim(); },
      get down() { return envStr('PLATFORM_MODEL_SCHEDULE_DOWN', '').trim(); },
    },
  },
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

let serviceMode = false;

/**
 * True once a service's start-up ran {@link readEveryAiCoreSetting}: only the Platform
 * model is registered (never an env key), and a request naming no provider while it
 * is unavailable is a 409. False in the CLI.
 */
export function aiCoreServiceMode(): boolean {
  return serviceMode;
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
  if (pm.bedrockProxyUrl && (!pm.enabled || pm.backend !== 'bedrock')) {
    recordEnvProblem('PLATFORM_MODEL_BEDROCK_PROXY_URL', 'PLATFORM_MODEL_BEDROCK_PROXY_URL applies only with PLATFORM_MODEL_ENABLED=true and PLATFORM_MODEL_BACKEND=bedrock');
  }
  if (!pm.enabled) {
    if (schedule === true) {
      recordEnvProblem('PLATFORM_MODEL_SCHEDULE_ENABLED', 'PLATFORM_MODEL_SCHEDULE_ENABLED=true while the Platform model is disabled (PLATFORM_MODEL_ENABLED is not true)');
    }
    return;
  }
  if (pm.backend === null) {
    if (envStr('PLATFORM_MODEL_BACKEND', '').trim() === '') {
      recordEnvProblem('PLATFORM_MODEL_BACKEND', 'PLATFORM_MODEL_BACKEND is required (bedrock or self-hosted) when PLATFORM_MODEL_ENABLED=true');
    }
  } else if (pm.backend === 'bedrock') {
    if (!pm.awsRegion) {recordEnvProblem('AWS_REGION', 'AWS_REGION is required for PLATFORM_MODEL_BACKEND=bedrock');} else if (platformBedrockProfiles().length === 0) {
      recordEnvProblem('AI_BEDROCK_PROFILES', `AI_BEDROCK_PROFILES is required: AWS_REGION=${pm.awsRegion} is outside the us/eu/apac geographies, so no default profiles can be derived`);
    }
  } else if (!aiCoreConfig.openAiCompatibleBaseUrl) {
    recordEnvProblem('OPENAI_COMPATIBLE_BASE_URL', 'OPENAI_COMPATIBLE_BASE_URL is required for PLATFORM_MODEL_BACKEND=self-hosted');
  }
  if (schedule === null) {
    if (envStr('PLATFORM_MODEL_SCHEDULE_ENABLED', '').trim() === '') {
      recordEnvProblem('PLATFORM_MODEL_SCHEDULE_ENABLED', 'PLATFORM_MODEL_SCHEDULE_ENABLED must be set (true or false) when PLATFORM_MODEL_ENABLED=true; the deploy resolves the backend default');
    }
  } else if (schedule) {
    const parsed = parsePlatformModelSchedule(pm.schedule.up, pm.schedule.down);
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
