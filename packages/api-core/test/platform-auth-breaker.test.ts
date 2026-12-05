// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The two auth reads from platform (JWKS fetch, access-key exchange) run on
 * their OWN circuit-breaker class. On the default class they shared one breaker
 * with every other platform caller, so five 5xx from an unrelated platform route
 * (an org's AI key read, a notification) opened it and every access-key request
 * and every cold-cache token verification on the pod answered 503.
 */

import { jest, describe, it, expect } from '@jest/globals';

const ctor = jest.fn<(...a: any[]) => any>();
const get = jest.fn<(...a: any[]) => any>();
const post = jest.fn<(...a: any[]) => any>();

jest.unstable_mockModule('../src/services/http-client.js', () => ({
  InternalHttpClient: jest.fn((config: unknown, opts: unknown) => { ctor(config, opts); return { get, post }; }),
}));
jest.unstable_mockModule('../src/middleware/service-tokens.js', () => ({
  getServiceAuthHeader: () => 'Bearer svc',
}));

const { JwksCache, platformJwksCache, setPlatformJwksCache } = await import('../src/services/jwks-cache.js');
const { exchangeApiKey, resetApiKeyExchangeCache } = await import('../src/services/api-key-exchange.js');
const { PLATFORM_AUTH_BREAKER_CLASS } = await import('../src/services/circuit-breaker.js');

describe('platform auth reads use their own breaker class', () => {
  it('is a non-default class', () => {
    expect(PLATFORM_AUTH_BREAKER_CLASS).toBe('auth');
  });

  it('the JWKS fetch', async () => {
    setPlatformJwksCache(undefined);
    ctor.mockClear();
    get.mockResolvedValue({ statusCode: 500, body: null, headers: {} });
    expect(platformJwksCache()).toBeInstanceOf(JwksCache);
    await expect(platformJwksCache().getKey('kid-1')).rejects.toThrow();
    expect(ctor).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ breakerClass: PLATFORM_AUTH_BREAKER_CLASS }));
  });

  it('the access-key exchange', async () => {
    resetApiKeyExchangeCache();
    ctor.mockClear();
    post.mockResolvedValue({ statusCode: 200, body: { success: true, data: { accessToken: 't', expiresIn: 300 } }, headers: {} });
    await exchangeApiKey('pb_pat_0123456789abcdef0123456789abcdef0123456789a');
    expect(ctor).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ breakerClass: PLATFORM_AUTH_BREAKER_CLASS }));
  });
});
