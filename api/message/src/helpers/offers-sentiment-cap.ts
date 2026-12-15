// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The fleet-wide hourly cap on offers-sentiment model calls
 * (`OFFERS_SENTIMENT_MAX_PER_HOUR`).
 *
 * The read runs on the Platform model, which is the platform's own spend, so a
 * sales cycle over many accounts must not turn into an unbounded bill. One
 * counter per clock hour:
 *
 *  - **in Redis** when message has Redis (`REDIS_URL` / `REDIS_SENTINELS`, the
 *    same connection its SSE tickets use): one count shared by every replica;
 *  - **in-process, per replica** otherwise (a single-replica target), and while
 *    Redis errors: the cap then holds per replica rather than lifting.
 *
 * Over the cap the signal degrades (`rate_capped`), which the rules read as
 * "no signal".
 */

import { createEnvRedisClient, incrWindow, type RedisEvalClient } from '@pipeline-builder/api-core';
import { config } from '../config.js';

const HOUR_MS = 3_600_000;
const KEY_PREFIX = 'offers-sentiment:cap:';

export interface SentimentRateCap {
  /** Take one call's slot; false when this hour's cap is spent. */
  take(): Promise<boolean>;
}

export interface SentimentRateCapDeps {
  /** null → in-process only. */
  readonly redis: RedisEvalClient | null;
  readonly max: () => number;
  readonly now?: () => number;
}

export function createSentimentRateCap(deps: SentimentRateCapDeps): SentimentRateCap {
  const now = deps.now ?? Date.now;
  let localHour = -1;
  let localCount = 0;
  const takeLocal = (hour: number): boolean => {
    if (hour !== localHour) {
      localHour = hour;
      localCount = 0;
    }
    localCount += 1;
    return localCount <= deps.max();
  };

  return {
    async take() {
      const hour = Math.floor(now() / HOUR_MS);
      if (deps.redis) {
        try {
          return (await incrWindow(deps.redis, `${KEY_PREFIX}${hour}`, HOUR_MS)) <= deps.max();
        } catch {
          return takeLocal(hour);
        }
      }
      return takeLocal(hour);
    },
  };
}

let shared: SentimentRateCap | undefined;

/** The process's cap, built on first use from message's Redis connection, if any. */
export function sentimentRateCap(): SentimentRateCap {
  shared ??= createSentimentRateCap({
    redis: createEnvRedisClient<RedisEvalClient>('offers-sentiment-cap'),
    max: () => config.offersSentiment.maxPerHour,
  });
  return shared;
}
