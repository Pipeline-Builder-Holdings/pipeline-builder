// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The offers-sentiment answer cache.
 *
 * A daily cycle (and every manual trigger) asks about the same accounts again,
 * and most of them have not written a word since the last read. A model call
 * on unchanged text buys the same answer and spends one of the hour's
 * `OFFERS_SENTIMENT_MAX_PER_HOUR` slots, which pushes a LATER account into
 * `rate_capped` (no signal). So a real reading is kept for
 * {@link SENTIMENT_CACHE_TTL_MS}, keyed on what it was read from:
 * `(orgId, SENTIMENT_PROMPT_VERSION, newest updatedAt of the cases and messages
 * read)`. New support text, an edited message or a prompt bump is a new key,
 * so a stale answer is never served for changed evidence.
 *
 * Only the boolean and the confidence are stored, never text. Held in Redis
 * when message has Redis (one cache for every replica), else in-process per
 * replica, and in-process while Redis errors, like the hourly cap.
 */

import { createEnvRedisClient } from '@pipeline-builder/api-core';

/** One day: the cycle is daily, so a reading is reused by the next cycle at most. */
export const SENTIMENT_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const KEY_PREFIX = 'offers-sentiment:answer:';
/** In-process entries kept at most; the oldest are evicted first. */
const LOCAL_MAX_ENTRIES = 10_000;

export interface CachedReading {
  frustrated: boolean;
  confidence: number;
}

export interface SentimentCache {
  get(key: string): Promise<CachedReading | null>;
  set(key: string, value: CachedReading): Promise<void>;
}

/** The slice of an ioredis client the cache uses. */
export interface SentimentCacheRedis {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: 'PX', ttlMs: number): Promise<unknown>;
}

/** The cache key for one org's evidence as of `freshness` (epoch ms). */
export function sentimentCacheKey(orgId: string, promptVersion: string, freshness: number): string {
  return `${KEY_PREFIX}${orgId}:${promptVersion}:${freshness}`;
}

function parse(raw: string | null): CachedReading | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<CachedReading>;
    if (typeof v.frustrated !== 'boolean' || typeof v.confidence !== 'number' || v.confidence < 0 || v.confidence > 1) return null;
    return { frustrated: v.frustrated, confidence: v.confidence };
  } catch {
    return null;
  }
}

export function createSentimentCache(deps: { redis: SentimentCacheRedis | null; now?: () => number }): SentimentCache {
  const now = deps.now ?? Date.now;
  const local = new Map<string, { value: CachedReading; expiresAt: number }>();
  const getLocal = (key: string): CachedReading | null => {
    const hit = local.get(key);
    if (!hit) return null;
    if (hit.expiresAt > now()) return hit.value;
    local.delete(key);
    return null;
  };
  const setLocal = (key: string, value: CachedReading): void => {
    if (local.size >= LOCAL_MAX_ENTRIES) {
      const oldest = local.keys().next().value;
      if (oldest !== undefined) local.delete(oldest);
    }
    local.set(key, { value, expiresAt: now() + SENTIMENT_CACHE_TTL_MS });
  };

  return {
    async get(key) {
      if (deps.redis) {
        try {
          return parse(await deps.redis.get(key));
        } catch {
          return getLocal(key);
        }
      }
      return getLocal(key);
    },
    async set(key, value) {
      if (deps.redis) {
        try {
          await deps.redis.set(key, JSON.stringify(value), 'PX', SENTIMENT_CACHE_TTL_MS);
          return;
        } catch {
          setLocal(key, value);
          return;
        }
      }
      setLocal(key, value);
    },
  };
}

let shared: SentimentCache | undefined;

/** The process's cache, built on first use from message's Redis connection, if any. */
export function sentimentCache(): SentimentCache {
  shared ??= createSentimentCache({ redis: createEnvRedisClient<SentimentCacheRedis>('offers-sentiment-cache') });
  return shared;
}

/** Drop the process's cache (tests: one test's reading must not be another's hit). */
export function resetSentimentCache(): void {
  shared = undefined;
}
