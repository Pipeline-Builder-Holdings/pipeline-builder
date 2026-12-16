// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useCallback, useEffect, useState } from 'react';
import api from '@/lib/api';
import type { AskAvailability } from '@pipeline-builder/api-core/ai-catalog';
import { DAY_MS } from '@/lib/relative-time';

/** A re-read lands just after the edge, not on it, so the server already sees the new side. */
const EDGE_SLACK_MS = 250;
/** An edge already past (a client clock ahead of the server's): retry soon, never in a tight loop. */
const PAST_EDGE_RETRY_MS = 5_000;
/** setTimeout overflows past ~24.8 days; a day is far enough ahead to re-plan from. */
const MAX_EDGE_WAIT_MS = DAY_MS;

/**
 * How long until the next window edge this answer names — `resumesAt` while
 * closed, `closesAt` while open (each already the joint edge of Ask's window
 * and the Platform model's) — or null when it names none.
 */
function msUntilAskEdge(availability: AskAvailability, now: number): number | null {
  const at = availability.available ? availability.closesAt : availability.resumesAt;
  const target = at ? Date.parse(at) : NaN;
  if (!Number.isFinite(target)) return null;
  const wait = target - now;
  return wait <= 0 ? PAST_EDGE_RETRY_MS : Math.min(wait + EDGE_SLACK_MS, MAX_EDGE_WAIT_MS);
}

/** What {@link useAskAvailability} returns. */
interface AskAvailabilityState {
  availability: AskAvailability | null;
  /** Re-read now (e.g. after a turn was refused with `ASK_SCHEDULED_OFF` or `ASK_DISABLED`). */
  refresh: () => void;
}

/**
 * Whether the Ask agent can answer right now (`GET /ask-agent/availability`),
 * or null until (or unless) the probe says.
 *
 * Which surface this drawer is: the agent, or help topics.
 *
 * Two independent reasons to show topics instead of the question box, and the
 * user should not have to discover either by asking a question that fails:
 *   * the deployment never offers the agent — ASK_AGENT_ENABLED=false or no
 *     Platform model (`/config`'s `askAgentEnabled`, or a probe answering
 *     `platform-model-disabled`, which the panel treats the same way);
 *   * the agent is on but cannot answer — Ask itself is outside its own window
 *     (`ask-scheduled-off`), the Platform model is outside its window
 *     (`scheduled-off`), or the org turned AI off. Ask answers only with the
 *     Platform model, so no provider or key gets around any of them: help
 *     topics are what the drawer offers until the reason passes.
 *
 * While the drawer is open the answer is re-read at the next window edge it
 * names (see {@link msUntilAskEdge}), so Ask closing (or reopening) mid-session
 * shows without a reload.
 *
 * The panel swaps to topics only for an empty conversation; once the reader has
 * started, the reason is shown above the conversation instead.
 *
 * The probe is skipped entirely while the agent is off: nothing would act on the
 * answer, and the route is gated on an entitlement this surface does not need.
 *
 * FAILS OPEN. A probe that errors (a boot-window 502, a nginx hiccup) leaves
 * the agent on offer rather than hiding it — the assistant may well work, and
 * if the turn does fail the server's own 503 explains why. The opposite
 * default would let one transient error silently replace the product.
 */
export function useAskAvailability(askAgentEnabled: boolean): AskAvailabilityState {
  const [availability, setAvailability] = useState<AskAvailability | null>(null);
  // Bumped to re-read: at a window edge, or on request.
  const [generation, setGeneration] = useState(0);
  const refresh = useCallback(() => setGeneration((g) => g + 1), []);

  useEffect(() => {
    if (!askAgentEnabled) return;
    let alive = true;
    // Inside an async IIFE so a SYNCHRONOUS throw is caught too, not just a
    // rejected promise: a client missing this method would otherwise throw
    // straight out of the effect and take the whole panel down with it.
    void (async () => {
      try {
        const res = await api.getAskAvailability();
        if (alive) setAvailability(res.success && res.data ? res.data : null);
      } catch {
        // Fail open — see above. A failed RE-read too: keeping the last answer
        // would leave a closed window shown as closed after it reopened.
        if (alive) setAvailability(null);
      }
    })();
    return () => { alive = false; };
  }, [askAgentEnabled, generation]);

  // While the drawer is open, follow the schedule: re-read just after the next
  // edge the answer names, so the panel closes (and reopens) on time.
  useEffect(() => {
    if (!availability) return;
    const wait = msUntilAskEdge(availability, Date.now());
    if (wait === null) return;
    const timer = setTimeout(refresh, wait);
    return () => clearTimeout(timer);
  }, [availability, refresh]);

  return { availability, refresh };
}
