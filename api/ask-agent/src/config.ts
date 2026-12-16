// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { join } from 'node:path';
import { envBoolExact, envInt, MAX_TIMER_MS, envStr } from '@pipeline-builder/api-core';

/** This service's identity: its service tokens, its quota reservations and its `wireServiceSecurity` name. */
export const SERVICE_NAME = 'ask-agent';

/**
 * The Ask service's env-tunable settings, in one place.
 *
 * Every value is read through api-core's `envInt` / `envStr` / `envBoolExact` so the docs-drift
 * guard (`packages/api-core/test/env-documented.test.ts`) sees it. Values
 * resolve once at import time. The Platform model's schedule is ai-core's
 * (`PLATFORM_MODEL_SCHEDULE_*`).
 */
interface AppConfig {
  /**
   * `ASK_AGENT_ENABLED` (exactly true|false, default true), the same setting
   * platform serves the dashboard. False: every question route refuses with 503
   * `ASK_DISABLED` before anything is resolved or reserved, and availability says
   * `disabled-by-deployment`. Help topics, `/feedback`, the Bedrock proxy and
   * `/internal/*` are unaffected. Read per access, like ai-core's switches.
   */
  readonly enabled: boolean;
  rateLimits: {
    /** Ask QUESTIONS per org per minute (`POST /ask-agent`, `/stream`, `/agent/stream`). */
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
  /** Directory the how-to grounding corpus is loaded from. */
  docsDir: string;
}

export const config: AppConfig = {
  get enabled() {
    return envBoolExact('ASK_AGENT_ENABLED', true);
  },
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
  docsDir: envStr('ASK_DOCS_DIR', join(process.cwd(), 'docs')),
};
