// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The alerted compensation-failure counters are created at 0 at boot. Prometheus'
 * `increase()` cannot see a series' FIRST sample as an increase, so a counter
 * created by its first failure (usually its only one: these are rare) would never
 * fire its alert.
 */

import { jest, describe, it, expect } from '@jest/globals';
import { stubModule } from '@pipeline-builder/api-core/testing';

type AnyFn = (...args: unknown[]) => unknown;
const mockIncCounter = jest.fn<AnyFn>();

jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', {
  incCounter: mockIncCounter,
}));

const { seedBillingFailureMetrics } = await import('../src/helpers/failure-metrics.js');

describe('seedBillingFailureMetrics', () => {
  it('creates every alerted compensation-failure series at 0', () => {
    seedBillingFailureMetrics();
    expect(mockIncCounter.mock.calls).toEqual(expect.arrayContaining([
      ['billing_campaign_budget_release_failed_total', {}, 0],
      ['billing_credit_reversal_failed_total', {}, 0],
      ['billing_discount_reservation_release_failed_total', {}, 0],
      ['billing_marketplace_period_claim_undo_failed_total', {}, 0],
      ['billing_webhook_claim_release_failed_total', { provider: 'sns' }, 0],
      ['billing_webhook_claim_release_failed_total', { provider: 'stripe' }, 0],
    ]));
    // Only ever a zero-increment: seeding must not count a failure.
    expect(mockIncCounter.mock.calls.every((c) => c[2] === 0)).toBe(true);
  });
});
