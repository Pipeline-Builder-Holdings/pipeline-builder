// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The cross-replica cooldown the mutating Alertmanager webhooks (PVC and
 * node-disk expansion, the Postgres rung) take before acting: one Redis
 * `SET key NX EX seconds`, which is both the cooldown and the mutual exclusion
 * between replicas receiving the same fan-out.
 *
 * Fails CLOSED: no Redis — or a Redis that errors on the claim — answers
 * `unavailable`, and the caller refuses to act. Never throws, so a Redis outage
 * is the caller's `error` OUTCOME rather than a 500 that abandons the rest of a
 * batch.
 */

import { createLogger, errorMessage } from '@pipeline-builder/api-core';
import { getRedisClient } from './redis-client.js';

const logger = createLogger('cooldown');

export type CooldownClaim =
  /** This replica owns the window. `release` gives it back (best-effort) when nothing was changed. */
  | { status: 'won'; release: () => Promise<void> }
  /** Another decision is inside the window. */
  | { status: 'held' }
  /** No Redis, or Redis failed — no cooldown and no lock, so do not act. */
  | { status: 'unavailable' };

/** Detail every caller reports for an `unavailable` claim. */
export const COOLDOWN_UNAVAILABLE = 'Redis unavailable; refusing to act without a cooldown';

export async function claimCooldown(key: string, seconds: number): Promise<CooldownClaim> {
  const redis = await getRedisClient();
  if (!redis) return { status: 'unavailable' };
  let won: unknown;
  try {
    won = await redis.set(key, String(Date.now()), 'EX', seconds, 'NX');
  } catch (err) {
    logger.error('Cooldown claim failed; refusing to act', { key, error: errorMessage(err) });
    return { status: 'unavailable' };
  }
  if (won !== 'OK') return { status: 'held' };
  return { status: 'won', release: async () => { await redis.del(key).catch(() => undefined); } };
}
