// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Review moderation is check-then-act: each decision reads the review, checks
 * its status, then writes. The write must be guarded on the status it read, or
 * a decision taken meanwhile is silently overwritten — a release racing a
 * remove re-published the removed review, and a report's auto-hold turned a
 * removed review back into a held one. Each case here hands the service a
 * STALE read (the status before a concurrent decision) and checks the stored
 * decision survives.
 */

import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';

import { moderator, seedPublishers, setupEcosystemHarness, tenant, wireEcosystemHarness } from './helpers/ecosystem-harness.js';

const h = setupEcosystemHarness();
const reviewsSvc = await import('../src/services/ecosystem/reviews.js');
const moderation = await import('../src/services/ecosystem/review-moderation.js');
const store = await import('../src/services/ecosystem/reviews-store.js');
await wireEcosystemHarness(h);

const { db } = h;

beforeEach(() => {
  db.reset();
  reviewsSvc.setVerifiedUseProbeForTests(async () => false);
});

afterEach(() => {
  jest.restoreAllMocks();
  delete process.env.REVIEW_AUTO_HOLD_REPORTS;
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const MOD = () => moderator() as any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const REVIEWER = (over: Record<string, unknown> = {}) => tenant({ userId: 'u-bob', orgId: 'org-b', name: 'bob', permissions: ['plugins:read'], ...over }) as any;

function seedReview(status: string) {
  const pubs = seedPublishers(db, { tenantTier: 'verified' });
  const listing = db.seed('plugin_listings', { publisherId: pubs.acme.id, name: 'lint', category: 'quality', latestVersion: '1.2.0' });
  db.seed('plugin_listing_versions', { listingId: listing.id, version: '1.2.0', publishedBy: 'system' });
  return db.seed('plugin_reviews', {
    listingId: listing.id,
    version: '1.2.0',
    rating: 4,
    title: 'Good',
    bodyMd: 'ok',
    bodyHtml: '<p>ok</p>',
    authorUserId: 'u-bob',
    authorOrgId: 'org-b',
    authorDisplayName: 'bob',
    status,
    holdReason: status === 'held' ? 'burst' : null,
  });
}

/** The next `reviews.byId` returns the row as it was BEFORE a concurrent decision moved it to its stored status. */
function staleRead(review: Record<string, unknown>, statusAsRead: string): void {
  const real = store.reviews.byId;
  jest.spyOn(store.reviews, 'byId').mockImplementationOnce(async (id: string) => {
    const row = await real(id);
    return row ? { ...row, status: statusAsRead } as typeof row : row;
  });
  expect(review.status).not.toBe(statusAsRead);
}

async function code(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
    return undefined;
  } catch (err) {
    return (err as { code?: string }).code;
  }
}

describe('review moderation races', () => {
  it('a release that read "held" does not re-publish a review another moderator removed meanwhile', async () => {
    const review = seedReview('removed');
    staleRead(review, 'held');
    expect(await code(moderation.releaseReview(MOD(), review.id as string, {}))).toBe('CONFLICT');
    expect(review.status).toBe('removed');
  });

  it('a hold that read "published" does not overwrite a removal made meanwhile', async () => {
    const review = seedReview('removed');
    staleRead(review, 'published');
    expect(await code(moderation.holdReview(MOD(), review.id as string, { reason: 'look' }))).toBe('CONFLICT');
    expect(review.status).toBe('removed');
  });

  it('a removal that read "held" does not overwrite a release made meanwhile with a stale decision', async () => {
    const review = seedReview('published');
    staleRead(review, 'held');
    expect(await code(moderation.removeReview(MOD(), review.id as string, { reason: 'spam' }))).toBe('CONFLICT');
    expect(review.status).toBe('published');
  });

  it('a security report that read "published" does not turn a removed review back into a held one', async () => {
    const review = seedReview('removed');
    staleRead(review, 'published');
    await reviewsSvc.reportReview(REVIEWER({ userId: 'u-sec', orgId: 'org-s' }), review.id as string, { category: 'security' });
    expect(review.status).toBe('removed');
  });

  it('a security report on an automatically held (burst) review upgrades the hold, so the author cannot delete the report away', async () => {
    const review = seedReview('held');
    await reviewsSvc.reportReview(REVIEWER({ userId: 'u-sec', orgId: 'org-s' }), review.id as string, { category: 'security' });
    expect(review).toMatchObject({ status: 'held', holdReason: 'security' });
    expect(await code(reviewsSvc.deleteReview(REVIEWER(), review.id as string))).toBe('CONFLICT');
  });

  it('an author delete that read an automatic hold loses to a security report that upgraded it meanwhile', async () => {
    const review = seedReview('held');
    const real = store.reviews.byId;
    jest.spyOn(store.reviews, 'byId').mockImplementationOnce(async (id: string) => {
      const row = await real(id);
      return row ? { ...row, holdReason: 'burst' } as typeof row : row;
    });
    review.holdReason = 'security';
    expect(await code(reviewsSvc.deleteReview(REVIEWER(), review.id as string))).toBe('CONFLICT');
    expect(await store.reviews.byId(review.id as string)).not.toBeNull();
  });

  it('an author edit that read "published" does not rewrite (or re-hold) a review removed meanwhile', async () => {
    const review = seedReview('removed');
    staleRead(review, 'published');
    expect(await code(reviewsSvc.updateReview(REVIEWER(), review.id as string, { rating: 1, body: 'see https://a https://b https://c https://d' }))).toBe('CONFLICT');
    expect(review).toMatchObject({ status: 'removed', rating: 4 });
    // The edit never landed, so it leaves no history entry either.
    expect(db.tables.plugin_review_history ?? []).toEqual([]);
  });

  it('a publisher reply that loses the first-reply insert race becomes an edit, not a 500', async () => {
    const review = seedReview('published');
    db.seed('plugin_review_replies', { reviewId: review.id, publisherId: 'p', bodyMd: 'first', bodyHtml: '<p>first</p>', authorUserId: 'u-acme' });
    // The read saw no reply yet; the concurrent one committed before this insert.
    jest.spyOn(store.replies, 'byReview').mockResolvedValueOnce(null);
    db.failNextInsert('plugin_review_replies', Object.assign(new Error('duplicate key'), { code: '23505' }));
    const manager = tenant({ userId: 'u-acme', orgId: 'org-acme', permissions: ['plugins:read', 'publishers:manage'] }) as any;
    const out = await reviewsSvc.putReply(manager, review.id as string, { body: 'second' });
    expect(out.reply.bodyMd).toBe('second');
    expect(h.audit).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'plugin.review.reply.update' }));
  });

  it('editing a publisher reply that was deleted meanwhile writes it again, not a 500', async () => {
    const review = seedReview('published');
    // The read saw the reply; its delete committed before this update.
    jest.spyOn(store.replies, 'byReview').mockResolvedValueOnce({ reviewId: review.id, publisherId: 'p', bodyMd: 'first', bodyHtml: '<p>first</p>', authorUserId: 'u-acme' } as any);
    const manager = tenant({ userId: 'u-acme', orgId: 'org-acme', permissions: ['plugins:read', 'publishers:manage'] }) as any;
    const out = await reviewsSvc.putReply(manager, review.id as string, { body: 'second' });
    expect(out.reply.bodyMd).toBe('second');
    expect(h.audit).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'plugin.review.reply.create' }));
  });

  it('an uncontended decision still goes through', async () => {
    const review = seedReview('held');
    await moderation.releaseReview(MOD(), review.id as string, {});
    expect(review.status).toBe('published');
  });
});
