// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Ask's two windows: its OWN schedule (`ASK_AGENT_SCHEDULE_*`, ai-core `askWindow`),
 * and, inside it, the Platform model's (`PLATFORM_MODEL_SCHEDULE_*`, ai-core
 * `platformModelWindow`).
 *
 * Outside Ask's window no question is taken at all, whatever the provider or
 * key: help topics stay (they use no model), the question box does not. Inside
 * it, a turn naming no provider runs on the Platform model while that is
 * available, and otherwise must name a provider and key (an org key is never
 * picked implicitly). Both windows are ai-core's readings, so the panel, the
 * pickers and the server's 409/503 cannot disagree.
 *
 * What stays here is Ask's own use of them:
 *  - {@link askModelAvailability}: `GET /ask-agent/availability` asks BEFORE a
 *    question is sent, so the panel can open on help topics with the reason:
 *    `ask-scheduled-off` (Ask's window is closed: `requiresProvider: false`, no
 *    provider would help), else `own-key-only` / `scheduled-off` for the
 *    Platform model (`requiresProvider: true`, since a turn naming no provider
 *    would be refused with 409 `AI_PROVIDER_REQUIRED`).
 *  - {@link assertAskOpen}: the question routes refuse outside Ask's window
 *    with 503 `ASK_SCHEDULED_OFF` before anything is resolved or reserved.
 *  - {@link failureKind}: whether a failed turn was one of the two windows, so
 *    it is metered apart from errors.
 */

import { askWindow, platformModelWindow } from '@pipeline-builder/ai-core';
import { AskScheduledOffError, ErrorCode } from '@pipeline-builder/api-core';

/** Why the assistant cannot answer, when it cannot. */
export type AskUnavailableReason =
  /** Ask is outside its own window (`ASK_AGENT_SCHEDULE_*`): no question is taken, whatever the provider. Comes back by itself (`resumesAt`). */
  | 'ask-scheduled-off'
  /** The Platform model is disabled: this deployment has no model of its own, so a turn must name a provider and key. */
  | 'own-key-only'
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
  }
  | {
    readonly available: false;
    readonly reason: AskUnavailableReason;
    /** A sentence for the user, already naming times in the schedule's zone. */
    readonly message: string;
    /** When the closed window reopens (ISO): Ask's for `ask-scheduled-off`, the Platform model's for `scheduled-off`. */
    readonly resumesAt?: string;
    /**
     * Whether naming an AI provider and key would let a turn through: true while
     * the Platform model is unavailable, false while Ask's own window is closed.
     */
    readonly requiresProvider?: boolean;
  };

/**
 * Whether a turn can be answered right now, in precedence order (the org's AI
 * switch is the route's, ahead of this): Ask's own window, then — for a turn
 * naming no provider — the Platform model's, each read in its schedule's zone.
 * A PREDICTION from configuration (it never opens a socket); a turn that still
 * fails explains itself through `handleAIError`.
 *
 * @param now - Injectable clock.
 */
export function askModelAvailability(now: Date = new Date()): AskAvailability {
  const ask = askWindow(now);
  if (ask.state === 'closed') {
    return {
      available: false,
      reason: 'ask-scheduled-off',
      message: ask.message ?? '',
      ...(ask.resumesAt ? { resumesAt: ask.resumesAt } : {}),
      requiresProvider: false,
    };
  }
  const window = platformModelWindow(now);
  if (window.state === 'disabled') {
    return { available: false, reason: 'own-key-only', message: window.message ?? '', requiresProvider: true };
  }
  if (window.state === 'closed') {
    return {
      available: false,
      reason: 'scheduled-off',
      message: window.message ?? '',
      ...(window.resumesAt ? { resumesAt: window.resumesAt } : {}),
      requiresProvider: true,
    };
  }
  return ask.closesAt ? { available: true, closesAt: ask.closesAt } : { available: true };
}

/**
 * Refuse a question outside Ask's own window: throws 503 `ASK_SCHEDULED_OFF`
 * (with `details.resumesAt`), whatever the provider or key. The question routes
 * call it before a model is resolved, so nothing is reserved or charged.
 *
 * @param now - Injectable clock.
 */
export function assertAskOpen(now: Date = new Date()): void {
  const ask = askWindow(now);
  if (ask.state === 'closed') throw new AskScheduledOffError(ask.message ?? '', ask.resumesAt);
}

/**
 * Which window, if either, a failed turn ran into: Ask's own (503
 * `ASK_SCHEDULED_OFF`) or the Platform model's (503 `PLATFORM_MODEL_SCHEDULED_OFF`).
 * Null for anything else.
 */
export function failureKind(error: unknown): 'ask_scheduled_off' | 'scheduled_off' | null {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === ErrorCode.ASK_SCHEDULED_OFF) return 'ask_scheduled_off';
  if (code === ErrorCode.PLATFORM_MODEL_SCHEDULED_OFF) return 'scheduled_off';
  return null;
}
