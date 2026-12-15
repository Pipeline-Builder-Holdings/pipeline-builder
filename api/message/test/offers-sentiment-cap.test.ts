// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The offers-sentiment hourly cap (`OFFERS_SENTIMENT_MAX_PER_HOUR`): fleet-wide in
 * Redis when message has Redis, in-process per replica otherwise, and the local
 * count while Redis errors — never unbounded.
 */

import { describe, it, expect, jest } from '@jest/globals';
import { createSentimentRateCap } from '../src/helpers/offers-sentiment-cap.js';

const HOUR = 3_600_000;
const T0 = Date.parse('2026-12-14T10:00:00Z');

describe('createSentimentRateCap', () => {
  it('in-process: admits up to the cap per clock hour, then refuses until the next hour', async () => {
    let now = T0 + 5 * 60_000;
    const cap = createSentimentRateCap({ redis: null, max: () => 2, now: () => now });
    expect([await cap.take(), await cap.take(), await cap.take()]).toEqual([true, true, false]);
    now = T0 + HOUR;
    expect(await cap.take()).toBe(true);
  });

  it('Redis: one fleet-wide counter per clock hour, with an hour TTL', async () => {
    const counts = new Map<string, number>();
    const evalFn = jest.fn(async (_script: string, _n: number, key: string | number, _ttl: string | number) => {
      const next = (counts.get(String(key)) ?? 0) + 1;
      counts.set(String(key), next);
      return next;
    });
    const cap = createSentimentRateCap({ redis: { eval: evalFn as never }, max: () => 2, now: () => T0 + 1 });
    expect([await cap.take(), await cap.take(), await cap.take()]).toEqual([true, true, false]);
    expect(evalFn.mock.calls[0]![2]).toBe(`offers-sentiment:cap:${Math.floor(T0 / HOUR)}`);
    expect(evalFn.mock.calls[0]![3]).toBe(HOUR);
  });

  it('Redis erroring: falls back to the per-replica count, never unbounded', async () => {
    const cap = createSentimentRateCap({ redis: { eval: async () => { throw new Error('down'); } }, max: () => 1, now: () => T0 });
    expect([await cap.take(), await cap.take()]).toEqual([true, false]);
  });
});
