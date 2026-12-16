// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Ask's two windows: its OWN schedule (`ASK_AGENT_SCHEDULE_*`, ai-core `askWindow`),
 * and, inside it, the Platform model's (`PLATFORM_MODEL_ENABLED` and
 * `PLATFORM_MODEL_SCHEDULE_*`, ai-core `platformModelWindow`).
 *
 * Ask answers ONLY with the Platform model: never an organization's saved key,
 * never a key the user types. So outside EITHER window no question is taken:
 * help topics stay (they use no model), the question box does not. Both windows
 * are ai-core's readings, so the panel and the server's 503s cannot disagree.
 *
 * Ahead of both windows sits the deployment's own switch, `ASK_AGENT_ENABLED`
 * (`config.enabled`): false turns Ask off outright, whatever the windows say.
 *
 * What stays here is Ask's own use of them:
 *  - {@link askModelAvailability}: `GET /ask-agent/availability` asks BEFORE a
 *    question is sent, so the panel can open on help topics with the reason:
 *    `disabled-by-deployment`, `ask-scheduled-off`, `platform-model-disabled` or
 *    `scheduled-off` (the Platform model's window).
 *  - {@link resolveAskModel}: the question routes refuse, before anything is
 *    resolved or reserved, on a deployment that turned Ask off or has no
 *    Platform model (503 `ASK_DISABLED`) and outside either window (503
 *    `ASK_SCHEDULED_OFF` with `details.resumesAt`), then resolve the Platform model.
 *  - {@link failureOutcome}: whether a failed turn was one of those settings, so
 *    it is metered apart from errors.
 */

import { askWindow, platformModelWindow, resolveOrgModelSelection, type ResolvedModelSelection } from '@pipeline-builder/ai-core';
import { AskDisabledError, AskScheduledOffError, ErrorCode } from '@pipeline-builder/api-core';

import { config } from '../config.js';
import type { AiOutcome } from './ai-metrics.js';

/** Why the assistant cannot answer, when it cannot. Help topics stay in every case. */
export type AskUnavailableReason =
  /** This deployment turned Ask off (`ASK_AGENT_ENABLED=false`): nothing brings it back but the operator. */
  | 'disabled-by-deployment'
  /** Ask is outside its own window (`ASK_AGENT_SCHEDULE_*`). Comes back by itself (`resumesAt`). */
  | 'ask-scheduled-off'
  /** This deployment has no Platform model (`PLATFORM_MODEL_ENABLED` is not true), the only model Ask answers with. */
  | 'platform-model-disabled'
  /** The Platform model is outside its window. Comes back by itself (`resumesAt`). */
  | 'scheduled-off'
  /** The organization's administrators switched AI features off. */
  | 'disabled';

/** The answer `GET /ask-agent/availability` serves. */
export type AskAvailability =
  | {
    readonly available: true;
    /** When Ask's own window closes (ISO). Present only while a scheduled window is open. */
    readonly closesAt?: string;
    /** The org's `aiCalls` are spent: a question would 429 (set by the route). */
    readonly aiCallsExhausted?: boolean;
  }
  | {
    readonly available: false;
    readonly reason: AskUnavailableReason;
    /** A sentence for the user, already naming times in the schedule's zone. */
    readonly message: string;
    /** When the closed window reopens (ISO): Ask's for `ask-scheduled-off`, the Platform model's for `scheduled-off`. */
    readonly resumesAt?: string;
  };

/** What the panel and a refused question are told on a deployment with `ASK_AGENT_ENABLED=false`. */
const ASK_DISABLED_MESSAGE = 'The assistant is turned off on this deployment. The help topics cover the same material.';

/** What the panel and a refused question are told on a deployment with no Platform model. */
const NO_PLATFORM_MODEL_MESSAGE = 'The assistant answers only with the platform model, which this deployment does not have. The help topics cover the same material.';

/** The Platform model's own "off until …" sentence, as Ask says it. */
function platformModelOffMessage(sentence: string | null | undefined): string {
  const off = sentence ? `${sentence.replace(/[.!?]$/, '')}.` : 'The platform model is off right now.';
  return `${off} The assistant answers only with the platform model; the help topics cover the same material until then.`;
}

/** Why Ask cannot take a question at `now`, or null when it can (the org's AI switch is the caller's). */
function askClosed(now: Date): Extract<AskAvailability, { available: false }> | null {
  if (!config.enabled) return { available: false, reason: 'disabled-by-deployment', message: ASK_DISABLED_MESSAGE };
  const ask = askWindow(now);
  if (ask.state === 'closed') {
    return { available: false, reason: 'ask-scheduled-off', message: ask.message ?? '', ...(ask.resumesAt ? { resumesAt: ask.resumesAt } : {}) };
  }
  const window = platformModelWindow(now);
  if (window.state === 'disabled') return { available: false, reason: 'platform-model-disabled', message: NO_PLATFORM_MODEL_MESSAGE };
  if (window.state === 'closed') {
    return { available: false, reason: 'scheduled-off', message: platformModelOffMessage(window.message), ...(window.resumesAt ? { resumesAt: window.resumesAt } : {}) };
  }
  return null;
}

/**
 * Whether a turn can be answered right now, in precedence order (the org's AI
 * switch is the route's, ahead of this): the deployment's switch, Ask's own
 * window, then the Platform model's, each read in its schedule's zone. A
 * PREDICTION from configuration (it never opens a socket); a turn that still
 * fails explains itself through `handleAIError`.
 *
 * @param now - Injectable clock.
 */
export function askModelAvailability(now: Date = new Date()): AskAvailability {
  const closed = askClosed(now);
  if (closed) return closed;
  const ask = askWindow(now);
  return ask.closesAt ? { available: true, closesAt: ask.closesAt } : { available: true };
}

/**
 * The model a question is answered with: the Platform model, and nothing else.
 *
 * Refuses first, before anything is resolved or reserved: 503 `ASK_DISABLED`
 * when the deployment turned Ask off or has no Platform model; 503
 * `ASK_SCHEDULED_OFF` (with `details.resumesAt`) outside Ask's own window or
 * the Platform model's. Every refusal says the help topics remain. Then the
 * org's AI switch (`resolveOrgModelSelection`, 403 `AI_DISABLED`) and the
 * Platform model itself, read at the SAME instant, so a window edge between the
 * check and the resolution cannot turn into a "choose a provider" 409.
 *
 * @param now - Injectable clock.
 */
export async function resolveAskModel(orgId: string, now: Date = new Date()): Promise<ResolvedModelSelection> {
  const closed = askClosed(now);
  if (closed) {
    if (closed.reason === 'disabled-by-deployment' || closed.reason === 'platform-model-disabled') throw new AskDisabledError(closed.message);
    throw new AskScheduledOffError(closed.message, closed.resumesAt ?? null);
  }
  // No provider named: the Platform model — an org key is never picked.
  return resolveOrgModelSelection({ orgId }, {}, now);
}

/**
 * The deliberate settings a turn can run into, by the ErrorCode its refusal
 * carries: Ask off on this deployment or no Platform model (503
 * `ASK_DISABLED`), outside Ask's or the Platform model's window (503
 * `ASK_SCHEDULED_OFF`), and the Platform model's window closing at a delegated
 * generator (503 `PLATFORM_MODEL_SCHEDULED_OFF`). Metered apart from `error`.
 */
const SETTING_OUTCOMES = {
  [ErrorCode.ASK_DISABLED]: 'ask_disabled',
  [ErrorCode.ASK_SCHEDULED_OFF]: 'ask_scheduled_off',
  [ErrorCode.PLATFORM_MODEL_SCHEDULED_OFF]: 'scheduled_off',
} as const satisfies Partial<Record<ErrorCode, AiOutcome>>;

/** How a failed turn is metered: the setting that explains it (see {@link SETTING_OUTCOMES}), else `error`. */
export function failureOutcome(error: unknown): AiOutcome {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && Object.hasOwn(SETTING_OUTCOMES, code)
    ? SETTING_OUTCOMES[code as keyof typeof SETTING_OUTCOMES]
    : 'error';
}
