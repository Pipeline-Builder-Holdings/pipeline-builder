// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from '@jest/globals';
import { isMarketplaceEvent, licenseIdOf, selectActiveEntitlement } from '../src/helpers/marketplace-license.js';

describe('marketplace license ids', () => {
  const ID = 'l-c650855e87734887b28b61decef25bef';

  it('reads the license id from both ARN forms AWS uses', () => {
    expect(licenseIdOf(`arn:aws:license-manager::111122223333:license:${ID}`)).toBe(ID);
    expect(licenseIdOf(`aws:license-manager:us-east-1:111122223333:${ID}`)).toBe(ID);
  });

  it('returns undefined for anything that is not a license-manager ARN', () => {
    expect(licenseIdOf('')).toBeUndefined();
    expect(licenseIdOf('cust-OPAQUE-xyz')).toBeUndefined();
    expect(licenseIdOf(ID)).toBeUndefined();
  });

  it('recognises only aws.agreement-marketplace events', () => {
    expect(isMarketplaceEvent({ 'source': 'aws.agreement-marketplace', 'detail-type': 'License Updated - Manufacturer' })).toBe(true);
    expect(isMarketplaceEvent({ 'source': 'aws.marketplacecatalog', 'detail-type': 'Offer Released' })).toBe(false);
    expect(isMarketplaceEvent({ 'detail-type': 'License Updated - Manufacturer' })).toBe(false);
    expect(isMarketplaceEvent(null)).toBe(false);
  });
});

describe('selectActiveEntitlement', () => {
  const now = new Date('2026-06-01T00:00:00Z');
  const future = new Date('2026-12-01T00:00:00Z');
  const past = new Date('2026-05-01T00:00:00Z');

  it('prefers a MAPPED dimension over an unmapped one listed first (order must not pick the tier)', () => {
    // An unmapped dimension resolves to developer; taking the first entitled one
    // downgraded a paying Team customer whenever AWS listed it ahead.
    const picked = selectActiveEntitlement([
      { isEntitled: true, mapped: false, planId: 'developer', dimension: 'Seats' },
      { isEntitled: true, mapped: true, planId: 'team', dimension: 'team' },
    ], now);
    expect(picked?.planId).toBe('team');
  });

  it('skips an entitlement whose term has already expired', () => {
    const picked = selectActiveEntitlement([
      { isEntitled: true, mapped: true, planId: 'pro', dimension: 'pro', expirationDate: past },
      { isEntitled: true, mapped: true, planId: 'team', dimension: 'team', expirationDate: future },
    ], now);
    expect(picked?.planId).toBe('team');
    expect(selectActiveEntitlement([{ isEntitled: true, mapped: true, planId: 'pro', dimension: 'pro', expirationDate: past }], now)).toBeUndefined();
  });

  it('falls back to an unmapped entitled dimension, and returns undefined when nothing is entitled', () => {
    expect(selectActiveEntitlement([{ isEntitled: true, mapped: false, planId: 'developer', dimension: 'x' }], now)?.dimension).toBe('x');
    expect(selectActiveEntitlement([{ isEntitled: false, mapped: true, planId: 'pro', dimension: 'pro' }], now)).toBeUndefined();
  });
});
