// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Who serves a turn, and which `aiCalls` slot pays for it, across a platform
 * failover.
 *
 * `withAiCallReservation` reserves ONE slot, on the model the turn resolved. A
 * failover (`runWithFailover`) then sends the request to a second provider —
 * a second AI call, whose request the first slot never covered: the first
 * provider's request was already sent, so its slot is spent. Each attempt after
 * the first therefore reserves its own slot at ITS model's weight
 * (`reserveFailoverAiCallSlot`), the turn's usage is reported on the slot of the
 * model that actually answered, and the audit row records every slot.
 *
 * A failover the org cannot pay for fails the turn as a quota refusal (429 /
 * 503), never serves it unbilled, and is never itself "failed over" past.
 */

import type { ResolvedModelSelection } from '@pipeline-builder/ai-core';
import { reserveFailoverAiCallSlot, type AiCallReservationOptions, type AiCallSlot } from '@pipeline-builder/api-server';

export interface TurnBilling {
  /** The selection serving the turn NOW (the resolved one until a failover). */
  readonly current: ResolvedModelSelection;
  /** The slot paying for {@link current}. */
  readonly slot: AiCallSlot;
  /** Slots reserved for failover attempts, in order. */
  readonly failoverSlots: readonly AiCallSlot[];
  /** True once a failover's reservation was refused — the turn must not fail over again. */
  readonly quotaRefused: boolean;
  /**
   * Enter an attempt on `sel`: for a failover, reserve its slot (rejects with
   * `AiCallQuotaDeniedError` when refused). The caller marks {@link slot}
   * consumed just before it sends.
   */
  enter(sel: ResolvedModelSelection): Promise<void>;
  /** Refund every slot whose request was never sent (a no-op for the rest). */
  refundUnsent(): void;
  /** Report the turn's tokens on the serving slot; the others settle with none. */
  reportUsage(tokens: { inputTokens: number; outputTokens: number } | undefined): void;
}

/** Billing for one turn that started on `slot` / `selection`. */
export function turnBilling(opts: AiCallReservationOptions, slot: AiCallSlot, selection: ResolvedModelSelection): TurnBilling {
  let current = selection;
  let currentSlot = slot;
  let quotaRefused = false;
  const failoverSlots: AiCallSlot[] = [];
  const all = () => [slot, ...failoverSlots];
  return {
    get current() { return current; },
    get slot() { return currentSlot; },
    get failoverSlots() { return failoverSlots; },
    get quotaRefused() { return quotaRefused; },
    async enter(sel) {
      if (sel !== current) {
        try {
          currentSlot = await reserveFailoverAiCallSlot(opts, sel);
        } catch (error) {
          quotaRefused = true;
          throw error;
        }
        failoverSlots.push(currentSlot);
      }
      current = sel;
    },
    refundUnsent() {
      for (const s of all()) s.refund();
    },
    reportUsage(tokens) {
      for (const s of all()) s.reportUsage(s === currentSlot ? tokens : undefined);
    },
  };
}
