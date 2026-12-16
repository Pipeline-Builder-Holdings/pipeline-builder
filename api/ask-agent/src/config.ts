// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { join } from 'node:path';
import { AI_ROUTE_TIMEOUT_MS } from '@pipeline-builder/ai-core';
import { envBoolExact, envInt, MAX_TIMER_MS, envStr } from '@pipeline-builder/api-core';
import { CoreConstants } from '@pipeline-builder/pipeline-core';

/** This service's identity: its service tokens, its quota reservations and its `wireServiceSecurity` name. */
export const SERVICE_NAME = 'ask-agent';

/**
 * ask-agent's shutdown budget (runServer's force-exit), ms: its longest request
 * plus 10 s. An agent turn or a how-to stream runs up to SSE_STREAM_TIMEOUT_MS
 * and a proxied `converse` up to AI_ROUTE_TIMEOUT_MS (shorter by default; the
 * longer of the two once either is raised), so the fleet-wide 15 s
 * SHUTDOWN_TIMEOUT_MS would cut live answers on every rollout, scale-down and
 * node recycle, after their aiCalls slot was already spent. The pod's
 * terminationGracePeriodSeconds (and compose's stop_grace_period) sit above the
 * default (test/deploy-contracts holds the three in order).
 */
export function askAgentShutdownTimeoutMs(): number {
  return Math.max(CoreConstants.SSE_STREAM_TIMEOUT_MS, AI_ROUTE_TIMEOUT_MS) + 10_000;
}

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
  bedrockProxy: {
    /**
     * Proxied Bedrock calls one caller (message, plugin) may have in flight at
     * once; the next is answered 429 with `Retry-After: 1`. Bounds the spend and
     * the buffered request bodies a looping or compromised caller can push
     * through this pod, which also serves Ask.
     */
    maxInFlightPerCaller: number;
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
  bedrockProxy: {
    maxInFlightPerCaller: envInt('BEDROCK_PROXY_MAX_IN_FLIGHT_PER_CALLER', 16, { min: 1 }),
  },
  docsDir: envStr('ASK_DOCS_DIR', join(process.cwd(), 'docs')),
};
