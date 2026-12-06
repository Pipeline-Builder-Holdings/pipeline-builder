// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A listing state change is decided on a read and must be written only while
 * the listing is still in the state that was read. Unguarded, a moderator who
 * read `listed` and marked it `unmaintained` silently overwrote a suspension
 * another moderator committed meanwhile — lifting the suspension without the
 * two-person relist.
 */

import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';

import { moderator, seedPublishers, setupEcosystemHarness, wireEcosystemHarness } from './helpers/ecosystem-harness.js';

const h = setupEcosystemHarness();
const consoleSvc = await import('../src/services/ecosystem/console.js');
const store = await import('../src/services/ecosystem/store.js');
await wireEcosystemHarness(h);

const { db } = h;

beforeEach(() => {
  db.reset();
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('setListingState race', () => {
  it('refuses a change decided on a stale read, leaving the concurrent suspension in place', async () => {
    const { acme } = seedPublishers(db);
    const listing = db.seed('plugin_listings', { publisherId: acme.id, name: 'lint', state: 'suspended' });
    const real = store.listings.byId;
    jest.spyOn(store.listings, 'byId').mockImplementationOnce(async (id: string) => {
      const row = await real(id);
      return row ? { ...row, state: 'listed' } as typeof row : row;
    });
    await expect(consoleSvc.setListingState(moderator('mod-a') as any, listing.id as string, { state: 'unmaintained', reason: 'stale' }))
      .rejects.toMatchObject({ code: 'CONFLICT' });
    expect(listing.state).toBe('suspended');
  });
});
