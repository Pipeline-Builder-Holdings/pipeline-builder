// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Which pending-state stores REFUSE when their in-memory fallback is full
 * (helpers/pending-state-store.ts `whenFull`), instead of evicting the oldest.
 *
 * Evicting is right for a CSRF `state` — the oldest entries are abandoned
 * flows. It is wrong where an entry is a ceremony someone is completing (a
 * passkey) or a replay record (a spent SAML assertion or LogoutRequest id): an
 * evicted replay record lets the same assertion sign in twice. Pinned here by
 * prefix, so a new store of either kind has to choose.
 */

import { jest, describe, it, expect } from '@jest/globals';

process.env.SECRET_ENCRYPTION_KEY ||= '0'.repeat(64);
process.env.MONGODB_URI ||= 'mongodb://stub:27017/test';

const created: Array<{ prefix: string; whenFull?: string }> = [];
jest.unstable_mockModule('../src/helpers/pending-state-store.js', () => ({
  createPendingStateStore: (opts: { prefix: string; whenFull?: string }) => {
    created.push({ prefix: opts.prefix, whenFull: opts.whenFull });
    return {};
  },
  _resetAllPendingStoresForTests: () => undefined,
}));

await import('../src/services/webauthn-service.js');
await import('../src/services/saml-service.js');

const policy = (prefix: string) => created.find((c) => c.prefix === prefix)?.whenFull ?? 'evict';

describe('pending-state stores that must not evict live entries', () => {
  it.each(['webauthn:reg:', 'webauthn:login:', 'webauthn:stepup:', 'saml:assertion:', 'saml:logoutreq:'])('%s refuses when full', (prefix) => {
    expect(created.some((c) => c.prefix === prefix)).toBe(true);
    expect(policy(prefix)).toBe('refuse');
  });

  it.each(['saml:req:', 'saml:testreq:'])('%s (a request id awaiting its response) still evicts', (prefix) => {
    expect(policy(prefix)).toBe('evict');
  });
});
