// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The usage-credit balance mirror against a REAL MongoDB: step 1 of
 * `reconcileDiscountsOnInvoice` sets the mirror from the invoice's ending
 * balance, ordered per invoice.
 *
 * Regression: the order guard was `lastBalanceInvoiceAt <= invoice.created`, so
 * a REDELIVERY of the same invoice (Stripe retries a `payment_succeeded` whose
 * handler threw after the reconcile, e.g. the support-floor charge) matched it
 * again and reset the mirror to the invoice's ending balance — erasing the
 * period credits the first attempt granted on top, which the retry then skipped
 * as already granted. Stripe kept the credit; the mirror read zero.
 *
 * Gated behind RUN_MONGO_INTEGRATION (skipped locally, REQUIRED on CI).
 */

import { jest, it, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import { stubModule } from '@pipeline-builder/api-core/testing';
import { integrationSuite, MONGOD_VERSION } from './helpers/integration-gate.js';
import { apiCoreMock } from './helpers/mock-api-core.js';
import { loadBillingConfig } from '../src/config/billing-config.js';

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({}));
jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', { incCounter: () => undefined }));
const createBillingEvent = jest.fn<(...a: unknown[]) => Promise<void>>(async () => undefined);
jest.unstable_mockModule('../src/helpers/billing-helpers.js', () => ({
  createBillingEvent: (...a: unknown[]) => createBillingEvent(...a),
  getBundleCatalog: () => loadBillingConfig().bundles,
}));
jest.unstable_mockModule('../src/providers/provider-factory.js', () => ({ getPaymentProvider: () => ({ usageCreditSupport: 'balance' }) }));

const suite = integrationSuite();

suite('Usage-credit balance mirror (real Mongo)', () => {
  let mongod: { getUri: () => string; stop: () => Promise<boolean> };
  /* eslint-disable @typescript-eslint/no-explicit-any */
  let mongoose: any, Subscription: any, Plan: any, reconcile: any;
  /* eslint-enable @typescript-eslint/no-explicit-any */

  beforeAll(async () => {
    const { MongoMemoryServer } = await import('mongodb-memory-server');
    mongoose = (await import('mongoose')).default;
    mongod = await MongoMemoryServer.create({ binary: { version: MONGOD_VERSION } });
    await mongoose.connect(mongod.getUri());
    // discount-helpers reads the service config, which requires a Mongo URI.
    process.env.MONGODB_URI ??= mongod.getUri();
    ({ Subscription } = await import('../src/models/subscription.js'));
    ({ Plan } = await import('../src/models/plan.js'));
    await Subscription.init();
    ({ reconcileDiscountsOnInvoice: reconcile } = await import('../src/helpers/discount-helpers.js'));
  }, 180_000);

  afterAll(async () => {
    if (mongoose) await mongoose.disconnect();
    if (mongod) await mongod.stop();
  });

  const CREATED = Math.floor(Date.UTC(2026, 10, 1) / 1000);
  const invoice = (over: Record<string, unknown> = {}) => ({ id: 'in_1', ending_balance: 0, created: CREATED, ...over });

  beforeEach(async () => {
    await Subscription.deleteMany({});
    await Plan.deleteMany({});
    await Plan.create({ _id: 'pro', name: 'Pro', tier: 'pro', prices: { monthly: 4900, annual: 49000 } });
    createBillingEvent.mockClear();
  });

  const seed = (over: Record<string, unknown> = {}) => Subscription.create({
    orgId: 'org-1',
    planId: 'pro',
    status: 'active',
    interval: 'monthly',
    currentPeriodStart: new Date('2026-11-01T00:00:00Z'),
    currentPeriodEnd: new Date('2026-12-01T00:00:00Z'),
    billingAnchorDay: 1,
    metadata: { provider: 'stripe' },
    ...over,
  });
  const balance = async (id: unknown) => (await Subscription.findById(id).lean()).creditBalanceCents;

  it('a redelivery of the invoice already mirrored keeps the credits granted after it', async () => {
    const sub = await seed({ creditBalanceCents: 0 });
    await reconcile(sub, invoice());
    // The first attempt's period re-grants landed on top of the mirrored balance.
    await Subscription.updateOne({ _id: sub._id }, { $inc: { creditBalanceCents: 1000 } });

    await reconcile(await Subscription.findById(sub._id), invoice());

    expect(await balance(sub._id)).toBe(1000);
    expect(createBillingEvent).not.toHaveBeenCalledWith('org-1', 'credit_exhausted', expect.anything(), expect.anything());
  });

  it('a NEWER invoice still draws the mirror down', async () => {
    const sub = await seed({ creditBalanceCents: 0 });
    await reconcile(sub, invoice());
    await Subscription.updateOne({ _id: sub._id }, { $inc: { creditBalanceCents: 1000 } });

    await reconcile(await Subscription.findById(sub._id), invoice({ id: 'in_2', ending_balance: -400, created: CREATED + 86_400 }));

    expect(await balance(sub._id)).toBe(400);
  });

  it('a DIFFERENT invoice created in the same second still mirrors', async () => {
    const sub = await seed({ creditBalanceCents: 0 });
    await reconcile(sub, invoice());

    await reconcile(await Subscription.findById(sub._id), invoice({ id: 'in_2', ending_balance: -250 }));

    expect(await balance(sub._id)).toBe(250);
  });

  it('an OLDER invoice never rolls the mirror back', async () => {
    const sub = await seed({ creditBalanceCents: 0 });
    await reconcile(sub, invoice({ ending_balance: -700 }));

    await reconcile(await Subscription.findById(sub._id), invoice({ id: 'in_0', ending_balance: 0, created: CREATED - 86_400 }));

    expect(await balance(sub._id)).toBe(700);
  });
});
