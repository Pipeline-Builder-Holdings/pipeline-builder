// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The service-key bundle is consulted on every bearer token (`isServiceKid`),
 * every service-token verification and the rate limiter's service skip. Each
 * consultation used to `statSync` the bundle file — two or three blocking
 * syscalls per request on the event loop. The mtime is now re-checked at most
 * once per short interval, which still picks a rotation up within a second.
 */

import * as realFs from 'fs';
import { jest, describe, it, expect, afterAll } from '@jest/globals';

const statSync = jest.fn((...args: Parameters<typeof realFs.statSync>) => realFs.statSync(...args));
jest.unstable_mockModule('fs', () => ({ ...realFs, default: realFs, statSync }));

const { isServiceKid, _resetServiceKeysForTests } = await import('../src/services/service-keys.js');
const { installTestServiceKeys } = await import('../src/testing/service-tokens.js');

const keys = installTestServiceKeys(['billing']);
afterAll(() => keys.uninstall());

describe('service-key bundle freshness check', () => {
  it('stats the bundle file at most once per check interval, not per lookup', () => {
    _resetServiceKeysForTests();
    statSync.mockClear();
    const kid = keys.keys.get('billing')!.kid;
    for (let i = 0; i < 50; i++) expect(isServiceKid(kid)).toBe(true);
    expect(statSync.mock.calls.length).toBeLessThanOrEqual(1);
  });

  it('still re-checks the file once the interval has passed', () => {
    const realNow = Date.now;
    let now = realNow();
    Date.now = () => now;
    try {
      _resetServiceKeysForTests();
      const kid = keys.keys.get('billing')!.kid;
      expect(isServiceKid(kid)).toBe(true);
      statSync.mockClear();
      now += 5_000;
      expect(isServiceKid(kid)).toBe(true);
      expect(statSync).toHaveBeenCalledTimes(1);
    } finally {
      Date.now = realNow;
    }
  });
});
