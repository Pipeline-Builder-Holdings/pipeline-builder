// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The pipeline service's own configuration, in one place.
 *
 * Every field is a GETTER that reads the environment on access, so each caller
 * keeps the read timing it had: a module-level `const X = config.foo` still
 * reads at import, and a per-call read still reads per call (which is what lets
 * a suite set `process.env` between cases). Every read is a LITERAL envInt /
 * envBool call so the env-documented guard sees it.
 *
 * A getter read only per call would record a bad value AFTER the boot's
 * `assertEnvValid` (a warning, then the fallback), so `index.ts` calls
 * {@link readEveryConfigValue} before `runServer`: a typo'd knob refuses the
 * boot like every other.
 *
 * Not here: the runner settings (`runners/vocabulary.ts` `runnerSettings`),
 * which take an injectable env object so the runner suites can drive them
 * without touching `process.env`.
 */

import { envBool, envInt, MAX_TIMER_MS } from '@pipeline-builder/api-core';

export interface PipelineServiceConfig {
  scorecard: {
    /** Cap on pipelines scored per org-wide roll-up. */
    readonly maxPipelines: number;
    /** Max concurrent per-pipeline computes in a roll-up. */
    readonly concurrency: number;
    /** How long (seconds) an org-wide roll-up is served from cache. */
    readonly cacheSeconds: number;
  };
  generate: {
    /** Per-org AI generation / repository analysis requests per minute. */
    readonly rateLimitPerMin: number;
    /** Most plugins the AI generation prompt lists (the best-ranked; the rest are counted, not shown). */
    readonly maxPromptPlugins: number;
    /** Most characters the prompt's plugin list may take. */
    readonly maxPromptPluginChars: number;
    /** Per-org placeholder-plugin confirmations (`POST /generate/missing-plugins`) per minute. */
    readonly placeholderConfirmsPerMin: number;
  };
  pluginService: {
    /** Timeout (ms) for this service's calls into the plugin service. */
    readonly timeoutMs: number;
  };
  gitAnalysis: {
    /** Per-attempt timeout (ms) of one Git provider API call. */
    readonly timeoutMs: number;
    /** Extra attempts after the first on a network error, timeout or 5xx. */
    readonly retries: number;
  };
  deploySession: {
    /** Calls one deploy's job may make per minute (a job makes a handful, plus one lookup per plugin). */
    readonly rateLimitPerMin: number;
    /** The per-IP backstop on deploy-job calls (CodeBuild shares AWS egress addresses). */
    readonly ipRateLimitPerMin: number;
  };
  execution: {
    /** Server-side double-submit window (seconds) for the CodePipeline trigger. */
    readonly idempotencyWindowSeconds: number;
  };
  remediation: {
    /** The deployment's plugin-remediation knob (a boolean: `false`/`0`/`no`/`off` turn it off). */
    readonly enabled: boolean;
    /** The leader-locked rollout worker. */
    rollout: {
      readonly intervalMs: number;
      readonly startupDelayMs: number;
      readonly lockTtlMs: number;
      /** Retry an unhealthy-runner skip at most this often. */
      readonly runnerRetryMs: number;
      /** Stop retrying unhealthy-runner skips after this long. */
      readonly runnerRetryMaxAgeMs: number;
      /** Retry a move's redeploy that did not start at most this often. */
      readonly redeployRetryMs: number;
      /** Redeploy attempts of one move (the move's own included) before it ends `failed`. */
      readonly redeployMaxAttempts: number;
    };
  };
}

export const config: PipelineServiceConfig = {
  scorecard: {
    get maxPipelines() { return envInt('ORG_SCORECARD_MAX_PIPELINES', 50, { min: 1 }); },
    get concurrency() { return envInt('ORG_SCORECARD_CONCURRENCY', 4, { min: 1 }); },
    get cacheSeconds() { return envInt('ORG_SCORECARD_CACHE_SECONDS', 300, { min: 1 }); },
  },
  generate: {
    get rateLimitPerMin() { return envInt('PIPELINE_GENERATE_RATE_LIMIT_PER_MIN', 20, { min: 1 }); },
    get maxPromptPlugins() { return envInt('PIPELINE_AI_MAX_PROMPT_PLUGINS', 80, { min: 1, max: 1000 }); },
    get maxPromptPluginChars() { return envInt('PIPELINE_AI_MAX_PROMPT_PLUGIN_CHARS', 24_000, { min: 2_000, max: 200_000 }); },
    get placeholderConfirmsPerMin() { return envInt('PIPELINE_PLACEHOLDER_CONFIRMS_PER_MIN', 5, { min: 1, max: 100 }); },
  },
  pluginService: {
    // 30s: these calls are sometimes slow because plugin upload responses
    // include build queue results.
    get timeoutMs() { return envInt('PIPELINE_PLUGIN_SERVICE_TIMEOUT_MS', 30000, { min: 1, max: MAX_TIMER_MS }); },
  },
  gitAnalysis: {
    get timeoutMs() { return envInt('PIPELINE_GIT_HTTP_TIMEOUT_MS', 5000, { min: 500, max: MAX_TIMER_MS }); },
    get retries() { return envInt('PIPELINE_GIT_HTTP_RETRIES', 2, { min: 0, max: 5 }); },
  },
  deploySession: {
    get rateLimitPerMin() { return envInt('DEPLOY_SESSION_RATE_LIMIT_PER_MIN', 120, { min: 1 }); },
    get ipRateLimitPerMin() { return envInt('DEPLOY_SESSION_IP_RATE_LIMIT_PER_MIN', 1200, { min: 1 }); },
  },
  execution: {
    // A window below 1 s is a typo: recorded, so it refuses the boot (read there by readEveryConfigValue).
    get idempotencyWindowSeconds() { return envInt('PIPELINE_EXEC_IDEMPOTENCY_WINDOW_SECONDS', 10, { min: 1 }); },
  },
  remediation: {
    get enabled() { return envBool('PLUGIN_REMEDIATION_ENABLED', true); },
    rollout: {
      get intervalMs() { return envInt('PLUGIN_REMEDIATION_ROLLOUT_INTERVAL_MS', 60_000, { min: 1_000, max: MAX_TIMER_MS }); },
      get startupDelayMs() { return envInt('PLUGIN_REMEDIATION_ROLLOUT_STARTUP_DELAY_MS', 15_000, { min: 0, max: MAX_TIMER_MS }); },
      // A CRASH-RECOVERY window: withLeaderLock heartbeats while a tick runs.
      get lockTtlMs() { return envInt('PLUGIN_REMEDIATION_ROLLOUT_LOCK_TTL_MS', 5 * 60_000, { min: 1_000, max: MAX_TIMER_MS }); },
      get runnerRetryMs() { return envInt('PLUGIN_REMEDIATION_RUNNER_RETRY_MS', 3_600_000, { min: 60_000, max: MAX_TIMER_MS }); },
      get runnerRetryMaxAgeMs() { return envInt('PLUGIN_REMEDIATION_RUNNER_RETRY_MAX_AGE_MS', 7 * 86_400_000, { min: 3_600_000 }); },
      // At least a minute: past the start path's duplicate window, so a retry is never deduplicated away.
      get redeployRetryMs() { return envInt('PLUGIN_REMEDIATION_REDEPLOY_RETRY_MS', 10 * 60_000, { min: 60_000, max: MAX_TIMER_MS }); },
      get redeployMaxAttempts() { return envInt('PLUGIN_REMEDIATION_REDEPLOY_MAX_ATTEMPTS', 6, { min: 1, max: 50 }); },
    },
  },
};

/**
 * Read every value of {@link config} once, so each bad env value is recorded
 * before the boot's `assertEnvValid` (see the module doc).
 */
export function readEveryConfigValue(node: object = config): void {
  for (const key of Object.keys(node)) {
    const value: unknown = (node as Record<string, unknown>)[key];
    if (value && typeof value === 'object') readEveryConfigValue(value);
  }
}
