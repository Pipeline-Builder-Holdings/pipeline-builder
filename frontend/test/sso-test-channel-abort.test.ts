// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The SSO test connection's Cancel button is live from the moment the test
 * starts, while `startSsoTest` is still on the wire. Pressed then, the abort
 * fires before `awaitSsoTestResult` is listening — an `abort` listener added to
 * an already-aborted signal never runs — so the test kept "running" (and the
 * popup stayed open at the IdP) until the 10-minute timeout. An aborted signal
 * must end the wait at once.
 */

import { describe, it, expect } from '@jest/globals';
import { awaitSsoTestResult } from '../src/components/sso/test-channel';

describe('awaitSsoTestResult', () => {
  it('rejects at once when the signal was aborted before the wait began', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(awaitSsoTestResult('state-1', controller.signal, 50_000)).rejects.toThrow('Test cancelled');
  });

  it('still rejects when aborted while waiting', async () => {
    const controller = new AbortController();
    const wait = awaitSsoTestResult('state-1', controller.signal, 50_000);
    controller.abort();
    await expect(wait).rejects.toThrow('Test cancelled');
  });
});
