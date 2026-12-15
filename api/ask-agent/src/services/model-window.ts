// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The Ask panel's reading of the Platform model's window: with no provider
 * named, a turn runs on the Platform model while it is available, and otherwise
 * must name a provider and key (an org key is never picked implicitly).
 *
 * The window itself — the schedule, where `now` sits in it, the sentence a user
 * reads and the instants it opens and closes — is ai-core's
 * (`platformModelWindow`), the one reading pipeline, plugin and ask-agent share,
 * so the panel, the pickers and the server's 409/503 cannot disagree.
 *
 * What stays here is Ask's own use of it:
 *  - {@link askModelAvailability}: `GET /ask-agent/availability` asks BEFORE a
 *    question is sent, so the panel can open on help topics with the reason and
 *    "Use an AI provider" while the Platform model is disabled (`own-key-only`) or
 *    outside its window (`scheduled-off`) — both `requiresProvider: true`, since a
 *    turn naming no provider would be refused with 409 `AI_PROVIDER_REQUIRED`.
 *  - {@link isScheduledOff}: whether a failed turn was the server's own 503
 *    `PLATFORM_MODEL_SCHEDULED_OFF`, so it is metered apart from errors.
 */

import { platformModelWindow } from '@pipeline-builder/ai-core';
import { ErrorCode } from '@pipeline-builder/api-core';

/** Why the assistant cannot answer, when it cannot. */
export type AskUnavailableReason =
  /** The Platform model is disabled: this deployment has no model of its own, so a turn must name a provider and key. */
  | 'own-key-only'
  /** The Platform model is outside its window. Comes back by itself (`resumesAt`). */
  | 'scheduled-off'
  /** The organization's administrators switched AI features off. */
  | 'disabled';

/** The answer `GET /ask-agent/availability` serves. */
export type AskAvailability =
  | { readonly available: true }
  | {
    readonly available: false;
    readonly reason: AskUnavailableReason;
    /** A sentence for the user, already naming times in the schedule's zone. */
    readonly message: string;
    /** When the Platform model's window reopens (ISO). Present for `scheduled-off` only. */
    readonly resumesAt?: string;
    /** True when a turn must name an AI provider and key (no Platform model right now). */
    readonly requiresProvider?: true;
  };

/**
 * Whether a turn naming NO provider can be answered right now — the Platform
 * model's window, read in `PLATFORM_MODEL_SCHEDULE_TIMEZONE`. A PREDICTION from
 * configuration (it never opens a socket); a turn that still fails explains
 * itself through `handleAIError`.
 *
 * @param now - Injectable clock.
 */
export function askModelAvailability(now: Date = new Date()): AskAvailability {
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
  return { available: true };
}

/**
 * True when a failed turn is the Platform model's window, not a fault: the
 * server's own 503 `PLATFORM_MODEL_SCHEDULED_OFF`.
 */
export function isScheduledOff(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === ErrorCode.PLATFORM_MODEL_SCHEDULED_OFF;
}
