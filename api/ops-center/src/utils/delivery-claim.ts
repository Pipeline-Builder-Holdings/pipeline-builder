// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * At-most-once claims for alert deliveries, shared across replicas.
 *
 * Alertmanager retries a webhook it got no 2xx for, and its retries and repeats
 * land on any ops-center replica. A delivery is claimed under a key naming the
 * alert episode and the destination before it is sent, kept when the send
 * succeeds and given back when it fails, so a retry sends only what is still
 * missing.
 *
 * One Redis `SET key NX PX ttl`. With no Redis, or a Redis that errors, the
 * claim falls back to an in-process Map: duplicates across replicas are then
 * possible, but never a dropped alert. This is the opposite of `cooldown.ts`,
 * which fails closed because it guards a mutation; a lost page is worse than a
 * repeated one.
 */

import { createLogger, errorMessage } from '@pipeline-builder/api-core';
import { getRedisClient } from './redis-client.js';

const logger = createLogger('delivery-claim');

const PREFIX = 'ops-center:alert-claim:';

/** Bound on the fallback Map, so a long Redis outage cannot grow it without limit. */
const LOCAL_MAX = 10_000;
const local = new Map<string, number>(); // key -> expiry (epoch ms)

function claimLocally(key: string, ttlMs: number, now: number): boolean {
  const exp = local.get(key);
  if (exp !== undefined && exp > now) return false;
  if (local.size >= LOCAL_MAX) {
    for (const [k, e] of local) {
      if (e <= now) local.delete(k);
    }
    // Still full of live claims: drop the oldest insertion.
    if (local.size >= LOCAL_MAX) local.delete(local.keys().next().value as string);
  }
  local.set(key, now + ttlMs);
  return true;
}

/** Claim `key` for `ttlMs`: true when this caller now owns it, false when it is held. */
export async function claimDelivery(key: string, ttlMs: number, now: number = Date.now()): Promise<boolean> {
  const redis = await getRedisClient();
  if (redis) {
    try {
      return (await redis.set(PREFIX + key, String(now), 'PX', ttlMs, 'NX')) === 'OK';
    } catch (err) {
      logger.warn('Delivery claim failed in Redis; using the in-process window', { error: errorMessage(err) });
    }
  }
  return claimLocally(key, ttlMs, now);
}

/** Give a claim back (best-effort) so the next attempt, on any replica, delivers. */
export async function releaseDelivery(key: string): Promise<void> {
  local.delete(key);
  const redis = await getRedisClient();
  if (redis) await redis.del(PREFIX + key).catch(() => undefined);
}

/** Test seam: forget every in-process claim. */
export function resetLocalDeliveryClaims(): void {
  local.clear();
}
