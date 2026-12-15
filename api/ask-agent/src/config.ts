// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { join } from 'node:path';
import { envInt, MAX_TIMER_MS, envStr } from '@pipeline-builder/api-core';

/**
 * The Ask service's env-tunable settings, in one place.
 *
 * Every value is read through api-core's `envInt` / `envStr` / `envBool` so the docs-drift
 * guard (`packages/api-core/test/env-documented.test.ts`) sees it. Plain values
 * resolve once at import time. The members declared as getters re-read the
 * environment on every access, deliberately: the self-hosted Platform model's
 * address is read per call (and its tests change it between cases). The Platform
 * model's schedule is ai-core's (`PLATFORM_MODEL_SCHEDULE_*`).
 */
interface AppConfig {
  rateLimits: {
    /** Ask requests per org per minute (every `/ask-agent` route). */
    askPerMin: number;
    /** `GET /ask-agent/availability` checks per user per minute. */
    availabilityPerMin: number;
    /** Draft-outcome reports per user per minute. */
    draftOutcomePerMin: number;
  };
  http: {
    /** Per-call timeout (ms) for a tool's call to a peer service. */
    timeoutMs: number;
    /** Cap (bytes) on a peer's response body. */
    maxResponseBytes: number;
    /** Timeout (ms) of the one quota write a draft outcome makes (the user's flow never waits on it for long). */
    draftOutcomeTimeoutMs: number;
  };
  model: {
    /** Per-model-call output-token cap for every generation Ask pays for. */
    maxOutputTokens: number;
    /** Charged generations one agent turn may start. */
    maxTurnGenerations: number;
    /** Model steps (tool-calling rounds) one agent turn may take. */
    maxAgentSteps: number;
  };
  modelProbe: {
    /** Upper bound (ms) on one live probe of the self-hosted Platform model. */
    timeoutMs: number;
    /** How long (ms) one probe answer is reused. */
    cacheMs: number;
    /** `OPENAI_COMPATIBLE_BASE_URL` ('' when unset). Read per call. */
    readonly baseUrl: string;
    /** `OPENAI_COMPATIBLE_API_KEY` ('' when unset). Read per call. */
    readonly apiKey: string;
  };
  /** Directory the how-to grounding corpus is loaded from. */
  docsDir: string;
}

export const config: AppConfig = {
  rateLimits: {
    askPerMin: envInt('ASK_RATE_LIMIT_PER_MIN', 30, { min: 1 }),
    availabilityPerMin: envInt('ASK_AVAILABILITY_RATE_LIMIT_PER_MIN', 30, { min: 1 }),
    draftOutcomePerMin: envInt('ASK_DRAFT_OUTCOME_RATE_LIMIT_PER_MIN', 20, { min: 1 }),
  },
  http: {
    timeoutMs: envInt('ASK_HTTP_TIMEOUT_MS', 30000, { min: 1, max: MAX_TIMER_MS }),
    maxResponseBytes: envInt('ASK_HTTP_MAX_RESPONSE_BYTES', 4 * 1024 * 1024, { min: 1024 }),
    draftOutcomeTimeoutMs: envInt('ASK_DRAFT_OUTCOME_TIMEOUT_MS', 3000, { min: 100, max: MAX_TIMER_MS }),
  },
  model: {
    maxOutputTokens: envInt('ASK_MAX_OUTPUT_TOKENS', 2048, { min: 64 }),
    maxTurnGenerations: envInt('ASK_MAX_TURN_GENERATIONS', 2, { min: 1, max: 10 }),
    maxAgentSteps: envInt('ASK_AGENT_MAX_STEPS', 6, { min: 1, max: 20 }),
  },
  modelProbe: {
    timeoutMs: envInt('PLATFORM_MODEL_PROBE_TIMEOUT_MS', 2500, { min: 200, max: MAX_TIMER_MS }),
    cacheMs: envInt('PLATFORM_MODEL_PROBE_CACHE_MS', 15_000, { min: 0, max: MAX_TIMER_MS }),
    get baseUrl() {
      return envStr('OPENAI_COMPATIBLE_BASE_URL', '');
    },
    get apiKey() {
      return envStr('OPENAI_COMPATIBLE_API_KEY', '');
    },
  },
  docsDir: envStr('ASK_DOCS_DIR', join(process.cwd(), 'docs')),
};
