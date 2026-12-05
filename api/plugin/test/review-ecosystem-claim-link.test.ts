// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `linkClaimedSubmissions` reports — and announces (N5) — only the
 * submissions it actually linked. A row whose `approved → claimed` transition
 * lost (another claim linked it first) used to be counted and announced anyway.
 */

import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';

import { setupEcosystemHarness, wireEcosystemHarness } from './helpers/ecosystem-harness.js';

const h = setupEcosystemHarness();
const moderation = await import('../src/services/ecosystem/submission-moderation.js');
const subStore = await import('../src/services/ecosystem/submissions-store.js');
await wireEcosystemHarness(h);

const { db } = h;

beforeEach(() => {
  db.reset();
  h.notify.mockClear();
  h.audit.mockClear();
});

afterEach(() => {
  jest.restoreAllMocks();
});

function seed() {
  const listing = db.seed('plugin_listings', { publisherId: 'p-community', name: 'my-linter' });
  const sub = db.seed('plugin_submissions', {
    status: 'approved', emailHash: 'h-1', name: 'my-linter', version: '1.0.0', listingId: listing.id, artifactKey: 'k', statusTokenHash: 's',
  });
  return { listing, sub };
}

const link = (listing: Record<string, unknown>) => moderation.linkClaimedSubmissions({
  listing: listing as any, claimantEmailHash: 'h-1', userId: 'u-1', orgId: 'org-1', actor: 'user:u-mod', publisherHandle: 'acme',
});

describe('linkClaimedSubmissions', () => {
  it('links a matching approved submission and tells the claimer (N5)', async () => {
    const { listing, sub } = seed();
    expect(await link(listing)).toBe(1);
    expect(sub.status).toBe('claimed');
    expect(h.notify.mock.calls.filter((c) => c[0] === 'N5')).toHaveLength(1);
  });

  it('counts and announces nothing when every transition lost the race', async () => {
    const { listing } = seed();
    jest.spyOn(subStore.submissions, 'transition').mockResolvedValue(null);
    expect(await link(listing)).toBe(0);
    expect(h.notify.mock.calls.filter((c) => c[0] === 'N5')).toHaveLength(0);
  });
});
