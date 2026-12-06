// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The passkey ceremony knobs have floors. `WEBAUTHN_CHALLENGE_TTL_MS=0` made
 * every enrolment, step-up and autofill ceremony expire the instant it was
 * stored (and sent the browser `timeout: 0`); `WEBAUTHN_MAX_PENDING_CEREMONIES=0`
 * refused every ceremony on a Redis-less deployment with 503 WEBAUTHN_BUSY.
 * Out-of-range values are clamped AND recorded, so boot names them.
 */

import { describe, it, expect } from '@jest/globals';

process.env.SECRET_ENCRYPTION_KEY ||= '0'.repeat(64);
process.env.MONGODB_URI ||= 'mongodb://stub:27017/test';
process.env.WEBAUTHN_CHALLENGE_TTL_MS = '0';
process.env.WEBAUTHN_MAX_PENDING_CEREMONIES = '0';

const { config } = await import('../src/config/index.js');

describe('passkey ceremony limits', () => {
  it('clamps the challenge lifetime to at least one second', () => {
    expect(config.auth.webauthn.challengeTtlMs).toBe(1000);
  });

  it('clamps the in-memory ceremony cap to at least one', () => {
    expect(config.auth.webauthn.maxPendingCeremonies).toBe(1);
  });
});
