// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The offer email's one-click unsubscribe token: random, stored hashed,
 * expiring, and redeemed into quota's `offersEnabled: false`.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

process.env.MONGODB_URI ||= 'mongodb://127.0.0.1:27017/billing-offers-unsubscribe';
process.env.PLATFORM_FRONTEND_URL = 'https://pb.example/';

const mockCounter = jest.fn<AnyFn>();
jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  emitCounter: mockCounter,
  getServiceAuthHeader: () => 'Bearer svc',
}));
const mockFindOne = jest.fn<AnyFn>();
jest.unstable_mockModule('../src/models/offer.js', () => ({
  Offer: { findOne: (...a: unknown[]) => ({ select: () => ({ lean: async () => mockFindOne(...a) }) }) },
}));
const mockOptOut = jest.fn<AnyFn>(async () => true);
jest.unstable_mockModule('../src/helpers/downstream-client.js', () => ({ optOutOfOffers: mockOptOut }));

const { mintUnsubscribeToken, offerUnsubscribeUrl, redeemUnsubscribeToken } = await import('../src/helpers/offers-unsubscribe.js');
const { HASHED_TOKEN_PATTERN, hashToken } = await import('@pipeline-builder/api-core');

const NOW = new Date('2026-12-01T00:00:00Z');

beforeEach(() => { jest.clearAllMocks(); });

describe('minting', () => {
  it('is random, matches the route\'s shape check, stores only a hash, and expires in 90 days', () => {
    const a = mintUnsubscribeToken(NOW);
    const b = mintUnsubscribeToken(NOW);
    expect(a.token).not.toBe(b.token);
    expect(a.token).toMatch(HASHED_TOKEN_PATTERN);
    expect(a.hash).toBe(hashToken(a.token));
    expect(a.hash).not.toContain(a.token);
    expect(a.expiresAt.getTime() - NOW.getTime()).toBe(90 * 24 * 60 * 60 * 1000);
  });

  it('points the link at the public billing route under the deployment URL', () => {
    expect(offerUnsubscribeUrl('t k')).toBe('https://pb.example/api/billing/offers/unsubscribe?token=t%20k');
  });
});

describe('redeeming', () => {
  it('looks the token up by hash among unexpired rows and switches that account\'s offers off', async () => {
    mockFindOne.mockResolvedValue({ orgId: 'acct-1' });
    await expect(redeemUnsubscribeToken('tok', NOW)).resolves.toBe('done');
    expect(mockFindOne).toHaveBeenCalledWith({ unsubscribeTokenHash: hashToken('tok'), unsubscribeExpiresAt: { $gt: NOW } });
    expect(mockOptOut).toHaveBeenCalledWith('acct-1', 'Bearer svc');
  });

  it('an unknown or expired token changes nothing', async () => {
    mockFindOne.mockResolvedValue(null);
    await expect(redeemUnsubscribeToken('tok', NOW)).resolves.toBe('unknown');
    expect(mockOptOut).not.toHaveBeenCalled();
  });

  it('reports failure when quota could not be told, and never throws', async () => {
    mockFindOne.mockResolvedValue({ orgId: 'acct-1' });
    mockOptOut.mockResolvedValueOnce(false);
    await expect(redeemUnsubscribeToken('tok', NOW)).resolves.toBe('failed');
    mockFindOne.mockRejectedValueOnce(new Error('mongo down'));
    await expect(redeemUnsubscribeToken('tok', NOW)).resolves.toBe('failed');
  });
});
