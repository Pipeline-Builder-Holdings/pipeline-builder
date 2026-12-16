/**
 * Ask's two windows: its OWN schedule (`ASK_AGENT_SCHEDULE_*`) and the Platform
 * model's (`PLATFORM_MODEL_ENABLED` and `PLATFORM_MODEL_SCHEDULE_*`), joined by
 * ai-core `askAnswerWindow`: Ask answers ONLY with the Platform model — never
 * an organization's saved key, never a key the user types — so it can answer
 * only while BOTH are open, closes at the earlier close, and comes back at the
 * first instant both are open again.
 *
 * One precedence, for the availability probe and the question routes alike:
 *  1. the deployment: `ASK_AGENT_ENABLED=false` (`config.enabled`) or no
 *     Platform model — permanent settings only an operator changes
 *     (`disabled-by-deployment` / `platform-model-disabled`, 503 `ASK_DISABLED`);
 *  2. the org's AI switch (`disabled`, 403 `AI_DISABLED`);
 *  3. the joined window (`ask-scheduled-off` / `scheduled-off`, 503
 *     `ASK_SCHEDULED_OFF` with `details.resumesAt`).
 * Help topics stay in every case (they use no model).
 *
 *  - {@link askModelAvailability}: `GET /ask-agent/availability`, asked BEFORE a
 *    question is sent, so the panel can open on help topics with the reason.
 *  - {@link resolveAskModel}: the question routes refuse in the same order,
 *    before anything is reserved, then resolve the Platform model.
 *  - {@link failureOutcome}: whether a failed turn was one of those settings, so
 *    it is metered apart from errors.
 */

import { askAnswerWindow, resolveModelSelection, type AskAnswerWindow, type ResolvedModelSelection } from '@pipeline-builder/ai-core';
import { AskDisabledError, AskScheduledOffError, ErrorCode, assertOrgAISwitchOn, fetchOrgAISwitch } from '@pipeline-builder/api-core';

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
    /** When Ask stops answering (ISO): the earlier of Ask's close and the Platform model's. Absent when neither closes. */
    readonly closesAt?: string;
  }
  | {
    readonly available: false;
    readonly reason: AskUnavailableReason;
    /** A sentence for the user, already naming times in the schedule's zone. */
    readonly message: string;
    /** The first instant both windows are open again (ISO); absent when they do not overlap in the coming week. */
    readonly resumesAt?: string;
  };

/** What the panel and a refused question are told on a deployment with `ASK_AGENT_ENABLED=false`. */
const ASK_DISABLED_MESSAGE = 'The assistant is turned off on this deployment. The help topics cover the same material.';

/** What the panel and a refused question are told on a deployment with no Platform model. */
const NO_PLATFORM_MODEL_MESSAGE = 'The assistant answers only with the platform model, which this deployment does not have. The help topics cover the same material.';

/** What the panel and a refused question are told when the org's administrators switched AI off. */
const ORG_AI_OFF_MESSAGE = 'AI features are turned off for this organization. The help topics below cover the same material.';

/** The Platform model's own "off until …" sentence, as Ask says it. */
function platformModelOffMessage(sentence: string): string {
  return `${sentence.replace(/[.!?]$/, '')}. The assistant answers only with the platform model; the help topics cover the same material until then.`;
}

type Unavailable = Extract<AskAvailability, { available: false }>;

/**
 * Refused because THIS deployment has no Platform model. Its own class so the
 * turn is metered `ask_no_platform_model`, apart from an operator's
 * `ASK_AGENT_ENABLED=false`; the client sees the same 503 `ASK_DISABLED`.
 */
export class NoPlatformModelError extends AskDisabledError {}

/** Step 1: the deployment's settings (`ASK_AGENT_ENABLED`, a Platform model at all). */
function deploymentClosed(window: AskAnswerWindow): Unavailable | null {
  if (!config.enabled) return { available: false, reason: 'disabled-by-deployment', message: ASK_DISABLED_MESSAGE };
  if (window.state === 'platform-model-disabled') return { available: false, reason: 'platform-model-disabled', message: NO_PLATFORM_MODEL_MESSAGE };
  return null;
}

/** Step 3: the joined window, closed. */
function windowClosed(window: AskAnswerWindow): Unavailable | null {
  if (window.state !== 'closed') return null;
  const resumesAt = window.resumesAt ? { resumesAt: window.resumesAt } : {};
  return window.closed === 'ask'
    ? { available: false, reason: 'ask-scheduled-off', message: window.message, ...resumesAt }
    : { available: false, reason: 'scheduled-off', message: platformModelOffMessage(window.message), ...resumesAt };
}

/**
 * Whether a turn can be answered right now, in the module's precedence. A
 * PREDICTION from configuration (it never opens a socket); a turn that still
 * fails explains itself through `handleAIError`. An org switch platform cannot
 * confirm reads as on: the turn's own check then refuses with the reason. Only
 * the switch is read (`fetchOrgAISwitch`, platform's switch-only read): ask-agent never learns which providers an org holds keys for.
 *
 * @param now - Injectable clock.
 */
export async function askModelAvailability(orgId: string, now: Date = new Date()): Promise<AskAvailability> {
  const window = askAnswerWindow(now);
  const deployment = deploymentClosed(window);
  if (deployment) return deployment;
  let aiEnabled = true;
  try {
    aiEnabled = await fetchOrgAISwitch(orgId);
  } catch {
    // Unconfirmed: predicted on (see above).
  }
  if (!aiEnabled) return { available: false, reason: 'disabled', message: ORG_AI_OFF_MESSAGE };
  const closed = windowClosed(window);
  if (closed) return closed;
  return window.state === 'open' && window.closesAt ? { available: true, closesAt: window.closesAt } : { available: true };
}

/**
 * The model a question is answered with: the Platform model, and nothing else.
 * Refuses in the module's precedence, before anything is reserved: 503
 * `ASK_DISABLED` (Ask off, or no Platform model), 403 `AI_DISABLED` (the org's
 * switch; 503 when platform cannot confirm it), 503 `ASK_SCHEDULED_OFF` with
 * `details.resumesAt`. Never through the org-key resolver: no provider is named
 * and no org key can be reached from here. The windows and the resolution read
 * the SAME instant, so a window edge between them cannot turn into a "choose a
 * provider" 409.
 *
 * @param now - Injectable clock.
 */
export async function resolveAskModel(orgId: string, now: Date = new Date()): Promise<ResolvedModelSelection> {
  const window = askAnswerWindow(now);
  const deployment = deploymentClosed(window);
  if (deployment) {
    throw deployment.reason === 'platform-model-disabled' ? new NoPlatformModelError(deployment.message) : new AskDisabledError(deployment.message);
  }
  await assertOrgAISwitchOn(orgId);
  const closed = windowClosed(window);
  if (closed) throw new AskScheduledOffError(closed.message, closed.resumesAt ?? null);
  return resolveModelSelection({}, now);
}

/**
 * The deliberate settings a turn can run into, by the ErrorCode its refusal
 * carries: Ask off on this deployment (503 `ASK_DISABLED`; no Platform model is
 * told apart by {@link NoPlatformModelError}), the org's AI switch (403
 * `AI_DISABLED`, including one switched off mid-turn), outside Ask's or the
 * Platform model's window (503 `ASK_SCHEDULED_OFF`), and the Platform model's
 * window closing at a delegated generator (503 `PLATFORM_MODEL_SCHEDULED_OFF`).
 * Metered apart from `error`.
 */
const SETTING_OUTCOMES = {
  [ErrorCode.ASK_DISABLED]: 'ask_disabled',
  [ErrorCode.AI_DISABLED]: 'ai_disabled',
  [ErrorCode.ASK_SCHEDULED_OFF]: 'ask_scheduled_off',
  [ErrorCode.PLATFORM_MODEL_SCHEDULED_OFF]: 'scheduled_off',
} as const satisfies Partial<Record<ErrorCode, AiOutcome>>;

/** How a failed turn is metered: the setting that explains it (see {@link SETTING_OUTCOMES}), else `error`. */
export function failureOutcome(error: unknown): AiOutcome {
  if (error instanceof NoPlatformModelError) return 'ask_no_platform_model';
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && Object.hasOwn(SETTING_OUTCOMES, code)
    ? SETTING_OUTCOMES[code as keyof typeof SETTING_OUTCOMES]
    : 'error';
}
