// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A GET that answers 503 is retried automatically, twice — but only when the
 * server's own answer says that can help, and never past the caller giving up.
 */

import { describe, it, expect, jest, afterEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { ApiCore } from '../src/lib/api/core';
import { ApiError } from '../src/lib/api/errors';

function res(status: number, body: unknown = {}, headers: Record<string, string> = {}) {
  return { status, ok: status < 400, body: null, headers: new Headers(headers), json: async () => body } as unknown as Response;
}

const realFetch = global.fetch;
afterEach(() => {
  global.fetch = realFetch;
  jest.useRealTimers();
});

/** A fetch that answers each call with the next response, the last one repeating. */
function serveSequence(...responses: Response[]): jest.Mock<AnyFn> {
  let i = 0;
  const fetch = jest.fn<AnyFn>(async () => responses[Math.min(i++, responses.length - 1)]);
  global.fetch = fetch as unknown as typeof globalThis.fetch;
  return fetch;
}

describe('503 auto-retry', () => {
  it('fails at once, with the wait, when Retry-After is long', async () => {
    const fetch = serveSequence(res(503, { message: 'Provider busy', code: 'AI_BUSY' }, { 'Retry-After': '30' }));
    const err = await new ApiCore().request('/api/things').catch((e: unknown) => e) as ApiError;
    expect(err).toBeInstanceOf(ApiError);
    expect(err.retryAfter).toBe(30);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('fails at once on a scheduled-off 503 (details.resumesAt)', async () => {
    const fetch = serveSequence(res(503, {
      message: 'Off right now', code: 'ASK_SCHEDULED_OFF', details: { resumesAt: '2099-01-01T07:45:00.000Z' },
    }));
    const err = await new ApiCore().request('/api/things').catch((e: unknown) => e) as ApiError;
    expect(err.code).toBe('ASK_SCHEDULED_OFF');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('honours a short Retry-After: waits it out instead of the 1 s backoff', async () => {
    jest.useFakeTimers();
    const fetch = serveSequence(res(503, {}, { 'Retry-After': '3' }), res(200, { success: true, data: { ok: 1 } }));
    const pending = new ApiCore().request('/api/things');
    await jest.advanceTimersByTimeAsync(2_000);
    expect(fetch).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1_500);
    expect(fetch).toHaveBeenCalledTimes(2);
    await expect(pending).resolves.toMatchObject({ success: true });
  });

  it('still retries a plain 503 with the backoff', async () => {
    jest.useFakeTimers();
    const fetch = serveSequence(res(503), res(200, { success: true }));
    const pending = new ApiCore().request('/api/things');
    await jest.advanceTimersByTimeAsync(1_100);
    expect(fetch).toHaveBeenCalledTimes(2);
    await expect(pending).resolves.toMatchObject({ success: true });
  });

  it('a caller abort during the backoff rejects at once and sends no second request', async () => {
    jest.useFakeTimers();
    const fetch = serveSequence(res(503), res(200, { success: true }));
    const caller = new AbortController();
    const pending = new ApiCore().request('/api/things', { signal: caller.signal }).catch((e: unknown) => e);
    await jest.advanceTimersByTimeAsync(100);
    caller.abort();
    expect(await pending).toMatchObject({ name: 'AbortError' });
    await jest.advanceTimersByTimeAsync(5_000);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
