// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A response whose headers arrive but whose BODY stalls.
 *
 * The request timeout and the caller's own abort have to cover the body too:
 * a stalled body otherwise leaves the page pending forever and — on
 * `/auth/refresh`, which is read inside the cross-tab refresh lock — keeps every
 * tab of this browser from renewing its session.
 */

import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { ApiCore } from '../src/lib/api/core';
import { ApiError } from '../src/lib/api/errors';
import { config } from '../src/lib/config';
import { REFRESH_REQUEST_TIMEOUT_MS } from '../src/lib/constants';

const realFetch = global.fetch;
const b64url = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const token = (sub: string) => `h.${b64url({ sub, organizationId: 'org-1', exp: Math.floor(Date.now() / 1000) + 3600 })}.s`;

/** Headers at once, then a body that only ends when the request is aborted. */
function stalledBody(status: number, init?: RequestInit) {
  const pending = <T>() => new Promise<T>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
  });
  return { status, ok: status < 400, headers: new Headers(), json: pending, blob: pending, text: pending } as unknown as Response;
}
const serve = (respond: (url: string, init?: RequestInit) => Response) => {
  global.fetch = jest.fn<AnyFn>(async (url: string, init?: RequestInit) => respond(url, init)) as unknown as typeof fetch;
};
/** What a promise settled to, or 'pending'. */
async function outcomeAfter(p: Promise<unknown>, ms: number): Promise<unknown> {
  let outcome: unknown = 'pending';
  p.then((v) => { outcome = { value: v }; }, (e) => { outcome = { error: e }; });
  await jest.advanceTimersByTimeAsync(ms);
  return outcome;
}

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => {
  jest.useRealTimers();
  global.fetch = realFetch;
  localStorage.clear();
  sessionStorage.clear();
});

function signedInCore(): ApiCore {
  const core = new ApiCore();
  core.setTokens({ accessToken: token('u1') });
  return core;
}

describe('a response body that stalls after its headers', () => {
  it('times out a JSON read', async () => {
    serve((_url, init) => stalledBody(200, init));
    const outcome = await outcomeAfter(signedInCore().request('/api/things'), config.apiRequestTimeoutMs + 1);
    expect(outcome).toHaveProperty('error');
  });

  it('times out an error body, still reporting the status it came with', async () => {
    serve((_url, init) => stalledBody(404, init));
    const outcome = await outcomeAfter(signedInCore().request('/api/things'), config.apiRequestTimeoutMs + 1) as { error?: unknown };
    expect(outcome.error).toBeInstanceOf(ApiError);
    expect((outcome.error as ApiError).statusCode).toBe(404);
  });

  it("a caller's abort cancels the body, and surfaces as the abort — not as a malformed response", async () => {
    serve((_url, init) => stalledBody(200, init));
    const controller = new AbortController();
    const read = signedInCore().request('/api/things', { signal: controller.signal });
    await jest.advanceTimersByTimeAsync(0);
    controller.abort();
    const outcome = await outcomeAfter(read, 1) as { error?: { name?: string } };
    expect(outcome.error?.name).toBe('AbortError');
  });

  it('never times out a file download, however long its body takes', async () => {
    serve((_url, init) => stalledBody(200, init));
    const outcome = await outcomeAfter(signedInCore().requestBlob('/api/file', 'f'), config.apiRequestTimeoutMs * 10);
    expect(outcome).toBe('pending');
  });

  it('a refresh gives up on it, as an outage: the session is kept', async () => {
    const core = signedInCore();
    serve((_url, init) => stalledBody(200, init));
    const refresh = (core as unknown as { refreshAccessToken(): Promise<boolean> }).refreshAccessToken();
    expect(await outcomeAfter(refresh, REFRESH_REQUEST_TIMEOUT_MS * 3 + 10_000)).toEqual({ value: false });
    // More than one attempt: a stall is transient, so it was retried.
    expect((global.fetch as unknown as jest.Mock).mock.calls.length).toBeGreaterThan(1);
    expect((core as unknown as { hasSessionMarker(): boolean }).hasSessionMarker()).toBe(true);
  });

  it('a refused stream whose error body stalls ends', async () => {
    serve((_url, init) => stalledBody(500, init));
    const first = signedInCore().streamRequest('/api/stream', {}).next();
    const outcome = await outcomeAfter(first, config.apiRequestTimeoutMs * 2 + 1);
    expect(outcome).toHaveProperty('error');
  });
});
