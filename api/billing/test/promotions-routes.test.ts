// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Tests for routes/promotions — the admin promotion surface. Exercises mint
 * (+ validation), the feature-flag 404, and that grant/activate delegate to the
 * engine. Handlers are extracted from the router; the engine + models are mocked.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { stubModule } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

const mockSendSuccess = jest.fn();
const mockSendError = jest.fn();
const mockAuditRecord = jest.fn();

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  recordAudit: mockAuditRecord,
  sendSuccess: mockSendSuccess,
  sendError: mockSendError,
  requireAuth: (_opts?: unknown) => (_req: unknown, _res: unknown, next: () => void) => next(),
  requireSystemAdmin: (_req: unknown, _res: unknown, next: () => void) => next(),
  getParam: (params: Record<string, string>, key: string) => params[key],
  parseQueryString: (v: unknown) => (typeof v === 'string' ? v : undefined),
  validateBody: (req: { body?: unknown }, schema: { safeParse: (b: unknown) => { success: boolean; data?: unknown; error?: { message: string } } }) => {
    const r = schema.safeParse(req.body ?? {});
    return r.success ? { ok: true, value: r.data } : { ok: false, error: r.error?.message };
  },
}));

jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', {
  withRoute: (routeFn: (c: unknown) => Promise<unknown>) => async (req: { user?: { sub?: string; organizationId?: string } }, res: unknown) =>
    routeFn({ req, res, ctx: { log: jest.fn() }, orgId: req.user?.organizationId || '', userId: req.user?.sub || '' }),
}));


// Engine — fully mocked; the route is what's under test here.
let promoEnabled = true;
const mockGrant = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockBatch = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockPreview = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockLoadSub = jest.fn<(...a: unknown[]) => Promise<unknown>>();
jest.unstable_mockModule('../src/helpers/promotion-engine.js', () => ({
  promotionsEnabled: () => promoEnabled,
  grantPromotionToOrg: mockGrant,
  batchEvaluatePromotion: mockBatch,
  previewPromotion: mockPreview,
  loadManageableSubscription: mockLoadSub,
  aggregatePromotionLedgerSpend: async () => ({ cents: 0, grants: 0 }),
}));

// The mint ceilings (helpers/discount-helpers.ts `withinCeiling`, exercised by
// the discount mint in discounts.test.ts) at their documented defaults: 50% /
// 2,000,000 cents. The real module pulls in the env-validated config.
jest.unstable_mockModule('../src/helpers/discount-helpers.js', () => ({
  withinCeiling: (spec: { value: number; unit: string }) => (spec.unit === 'percent' ? spec.value <= 50 : spec.value <= 2_000_000),
}));

// Models.
const promoStore = new Map<string, Record<string, unknown>>();
const mockPromoCreate = jest.fn(async (doc: Record<string, unknown>) => { promoStore.set(doc._id as string, { ...doc, createdAt: new Date(), updatedAt: new Date() }); return promoStore.get(doc._id as string); });
const mockPromoFindById = jest.fn(async (id: string) => promoStore.get(id) ?? null);
const mockPromoFindOneAndUpdate = jest.fn(async (filter: { _id: string; spentCents?: { $lte: number }; grantsCount?: { $lte: number } }, u: { $set: Record<string, unknown> }, _opts?: unknown) => {
  const row = promoStore.get(filter._id);
  if (!row) return null;
  // The commitments ride the write: honoured, or the mock hides the race.
  if (filter.spentCents && !((row.spentCents as number) <= filter.spentCents.$lte)) return null;
  if (filter.grantsCount && !((row.grantsCount as number) <= filter.grantsCount.$lte)) return null;
  Object.assign(row, u.$set);
  return row;
});
const mockPromoFind = jest.fn(() => ({ sort: () => ({ limit: async () => [...promoStore.values()] }) }));
jest.unstable_mockModule('../src/models/promotion.js', () => ({
  Promotion: { create: mockPromoCreate, findById: mockPromoFindById, find: mockPromoFind, findOneAndUpdate: mockPromoFindOneAndUpdate },
}));
jest.unstable_mockModule('../src/models/plan.js', () => ({
  Plan: { findById: (_id: string) => ({ lean: async () => ({ tier: 'pro', prices: { monthly: 4900, annual: 49000 } }) }) },
}));
jest.unstable_mockModule('../src/models/subscription.js', () => ({
  Subscription: { aggregate: jest.fn(async () => [{ cents: 0, grants: 0 }]) },
}));

// A dollar promotion's value, budget and cap are in the billing currency.
const priorCurrency = process.env.BILLING_CURRENCY;
process.env.BILLING_CURRENCY = 'CAD';
const { createPromotionRoutes } = await import('../src/routes/promotions.js');
// Read once at import; restored so no later suite in this worker inherits it.
if (priorCurrency === undefined) delete process.env.BILLING_CURRENCY; else process.env.BILLING_CURRENCY = priorCurrency;

/* eslint-disable @typescript-eslint/no-explicit-any */
const router: any = createPromotionRoutes();
function handler(method: string, routePath: string) {
  const layer = router.stack.find((l: any) => l.route?.path === routePath && l.route?.methods?.[method]);
  if (!layer) throw new Error(`no route ${method} ${routePath}`);
  const stack = layer.route.stack;
  return stack[stack.length - 1].handle;
}
const call = (h: Function, req: any) => h({ ...req, params: req.params || {}, query: req.query || {}, user: req.user || { sub: 'admin-1', organizationId: 'org-admin' } }, {});
const adminReq = (over: any = {}) => ({ user: { sub: 'admin-1', organizationId: 'org-admin' }, ...over });
/* eslint-enable @typescript-eslint/no-explicit-any */

beforeEach(() => {
  jest.clearAllMocks();
  promoEnabled = true;
  promoStore.clear();
});

describe('POST /admin/promotions (mint)', () => {
  it('mints a valid promotion (201) + audits', async () => {
    await call(handler('post', '/admin/promotions'), adminReq({
      body: { name: 'Signup credit', value: 5000, unit: 'dollar', budgetCents: 50000, trigger: { event: 'subscription_created' } },
    }));
    expect(mockPromoCreate).toHaveBeenCalledTimes(1);
    expect(mockSendSuccess).toHaveBeenCalledWith({}, 201, expect.objectContaining({
      promotion: expect.objectContaining({ name: 'Signup credit', value: 5000, unit: 'dollar', currency: 'cad' }),
    }));
    expect(mockAuditRecord).toHaveBeenCalledWith(expect.objectContaining({ action: 'billing.promotion.create' }));
  });

  it('rejects an invalid body (missing name) with 400', async () => {
    await call(handler('post', '/admin/promotions'), adminReq({
      body: { value: 5000, unit: 'dollar', budgetCents: 50000, trigger: { event: 'subscription_created' } },
    }));
    expect(mockSendError).toHaveBeenCalledWith({}, 400, expect.any(String), 'VALIDATION_ERROR');
    expect(mockPromoCreate).not.toHaveBeenCalled();
  });

  it('rejects a percent value over 100 with 400', async () => {
    await call(handler('post', '/admin/promotions'), adminReq({
      body: { name: 'x', value: 150, unit: 'percent', budgetCents: 50000, trigger: { event: 'subscription_created' } },
    }));
    expect(mockSendError).toHaveBeenCalledWith({}, 400, expect.any(String), 'VALIDATION_ERROR');
  });
});

describe('POST /admin/promotions — mint ceilings', () => {
  // The same per-grant ceilings a discount code is minted under
  // (BILLING_DISCOUNT_MAX_PERCENT 50 / BILLING_DISCOUNT_MAX_CENTS $20,000): a
  // promotion grants the same usage credit, automatically, so it must not be the
  // way round them.
  it.each([
    ['a percent value over the ceiling', { value: 80, unit: 'percent' }],
    ['a dollar value over the ceiling', { value: 2_000_001, unit: 'dollar' }],
    ['a referrer value over the ceiling', { value: 10, referrerValue: 90, unit: 'percent' }],
  ])('refuses %s (400 DISCOUNT_CEILING_EXCEEDED), minting nothing', async (_label, over) => {
    await call(handler('post', '/admin/promotions'), adminReq({
      body: { name: 'Too generous', budgetCents: 50_000_000, trigger: { event: 'subscription_created' }, ...over },
    }));
    expect(mockSendError).toHaveBeenCalledWith({}, 400, expect.stringContaining('ceiling'), 'DISCOUNT_CEILING_EXCEEDED');
    expect(mockPromoCreate).not.toHaveBeenCalled();
  });
});

describe('POST /admin/promotions — window', () => {
  it('rejects an inverted window (a promotion no instant could be inside)', async () => {
    await call(handler('post', '/admin/promotions'), adminReq({
      body: {
        name: 'x',
        value: 500,
        unit: 'dollar',
        budgetCents: 50000,
        trigger: { event: 'manual' },
        startsAt: '2026-12-01T00:00:00Z',
        endsAt: '2026-11-01T00:00:00Z',
      },
    }));
    expect(mockSendError).toHaveBeenCalledWith({}, 400, expect.stringContaining('startsAt must be before endsAt'), 'VALIDATION_ERROR');
    expect(mockPromoCreate).not.toHaveBeenCalled();
  });
});

describe('PUT /admin/promotions/:id', () => {
  const seedPromo = (over: Record<string, unknown> = {}) => {
    promoStore.set('promo_1', {
      _id: 'promo_1',
      name: 'p',
      value: 500,
      unit: 'dollar',
      kind: 'onetime',
      trigger: { event: 'manual' },
      budgetCents: 10_000,
      spentCents: 4_000,
      grantsCount: 8,
      isActive: true,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...over,
    });
  };

  it('refuses a budget below what was already granted', async () => {
    seedPromo();
    await call(handler('put', '/admin/promotions/:id'), adminReq({ params: { id: 'promo_1' }, body: { budgetCents: 3_000 } }));
    expect(mockSendError).toHaveBeenCalledWith({}, 400, expect.stringContaining('4000c already granted'), 'VALIDATION_ERROR');
    expect(mockPromoFindOneAndUpdate).not.toHaveBeenCalled();
    expect(mockAuditRecord).not.toHaveBeenCalled();
  });

  it('refuses a grant cap below the grants already made', async () => {
    seedPromo();
    await call(handler('put', '/admin/promotions/:id'), adminReq({ params: { id: 'promo_1' }, body: { maxGrants: 5 } }));
    expect(mockSendError).toHaveBeenCalledWith({}, 400, expect.stringContaining('8 grants already made'), 'VALIDATION_ERROR');
    expect(mockPromoFindOneAndUpdate).not.toHaveBeenCalled();
  });

  it('refuses an end before the stored start', async () => {
    seedPromo({ startsAt: new Date('2026-12-01T00:00:00Z') });
    await call(handler('put', '/admin/promotions/:id'), adminReq({ params: { id: 'promo_1' }, body: { endsAt: '2026-11-01T00:00:00Z' } }));
    expect(mockSendError).toHaveBeenCalledWith({}, 400, 'endsAt must be after startsAt', 'VALIDATION_ERROR');
  });

  it('refuses an empty update instead of auditing a no-op', async () => {
    seedPromo();
    await call(handler('put', '/admin/promotions/:id'), adminReq({ params: { id: 'promo_1' }, body: {} }));
    expect(mockSendError).toHaveBeenCalledWith({}, 400, 'No updatable fields provided', 'VALIDATION_ERROR');
    expect(mockAuditRecord).not.toHaveBeenCalled();
  });

  it('refuses (409) a budget that a concurrent grant overtook between the check and the write', async () => {
    seedPromo();
    // The check reads 4000c spent; a grant lands before the write and spends 6000c.
    mockPromoFindById.mockImplementationOnce(async (id: string) => {
      const row = promoStore.get(id)!;
      const snapshot = { ...row };
      row.spentCents = 6_000;
      return snapshot as never;
    });
    await call(handler('put', '/admin/promotions/:id'), adminReq({ params: { id: 'promo_1' }, body: { budgetCents: 5_000 } }));
    expect(mockSendError).toHaveBeenCalledWith({}, 409, expect.stringContaining('changed'), 'CONFLICT');
    expect(promoStore.get('promo_1')!.budgetCents).toBe(10_000);
    expect(mockAuditRecord).not.toHaveBeenCalled();
  });

  it('applies a valid edit and audits it', async () => {
    seedPromo();
    await call(handler('put', '/admin/promotions/:id'), adminReq({ params: { id: 'promo_1' }, body: { budgetCents: 20_000, maxGrants: 50 } }));
    expect(mockPromoFindOneAndUpdate).toHaveBeenCalledWith(expect.objectContaining({ _id: 'promo_1' }), { $set: { budgetCents: 20_000, maxGrants: 50 } }, { new: true });
    expect(mockAuditRecord).toHaveBeenCalledWith(expect.objectContaining({ action: 'billing.promotion.update' }));
  });
});

describe('feature flag', () => {
  // The flag is enforced by a single router-level middleware scoped to
  // /admin/promotions (not per-handler), so exercise that middleware layer directly.
  // test/billing-router-mount.test.ts covers the scoping against later routers.
  it('the gate middleware 404s promotion routes when promotions are disabled', () => {
    promoEnabled = false;
    const mw = router.stack.find((l: any) => !l.route && typeof l.handle === 'function')?.handle; // eslint-disable-line @typescript-eslint/no-explicit-any
    const next = jest.fn();
    mw({}, {}, next);
    expect(mockSendError).toHaveBeenCalledWith({}, 404, 'Promotions are not enabled', 'NOT_FOUND');
    expect(next).not.toHaveBeenCalled();
  });

  it('the gate middleware calls next() when promotions are enabled', () => {
    promoEnabled = true;
    const mw = router.stack.find((l: any) => !l.route && typeof l.handle === 'function')?.handle; // eslint-disable-line @typescript-eslint/no-explicit-any
    const next = jest.fn();
    mw({}, {}, next);
    expect(next).toHaveBeenCalled();
  });
});

describe('POST /admin/promotions/:id/grant', () => {
  it('delegates to the engine and returns the result', async () => {
    promoStore.set('promo_1', { _id: 'promo_1', isActive: true, name: 'P' });
    mockLoadSub.mockResolvedValue({ _id: 'sub_1', planId: 'pro', interval: 'monthly', externalCustomerId: 'cus' } as never);
    mockGrant.mockResolvedValue({ promotionId: 'promo_1', granted: true, cents: 5000 } as never);

    await call(handler('post', '/admin/promotions/:id/grant'), adminReq({ params: { id: 'promo_1' }, body: { targetOrgId: 'org-cust' } }));

    expect(mockGrant).toHaveBeenCalledTimes(1);
    expect(mockSendSuccess).toHaveBeenCalledWith({}, 200, { result: { promotionId: 'promo_1', granted: true, cents: 5000 } });
    expect(mockAuditRecord).toHaveBeenCalledWith(expect.objectContaining({ action: 'billing.promotion.grant' }));
  });

  it('404s when the target org has no subscription', async () => {
    promoStore.set('promo_1', { _id: 'promo_1', isActive: true });
    mockLoadSub.mockResolvedValue(null as never);
    await call(handler('post', '/admin/promotions/:id/grant'), adminReq({ params: { id: 'promo_1' }, body: { targetOrgId: 'org-cust' } }));
    expect(mockSendError).toHaveBeenCalledWith({}, 404, 'Target org has no active subscription', 'NOT_FOUND');
    expect(mockGrant).not.toHaveBeenCalled();
  });

  it('refuses a RECURRING promotion — only the per-period pass may grant it, or that period pays twice', async () => {
    promoStore.set('promo_r', { _id: 'promo_r', isActive: true, kind: 'recurring' });
    mockLoadSub.mockResolvedValue({ _id: 'sub_1', planId: 'pro', interval: 'monthly' } as never);
    await call(handler('post', '/admin/promotions/:id/grant'), adminReq({ params: { id: 'promo_r' }, body: { targetOrgId: 'org-cust' } }));
    expect(mockSendError).toHaveBeenCalledWith({}, 409, expect.stringContaining('recurring'), 'CONFLICT');
    expect(mockGrant).not.toHaveBeenCalled();
  });
});

describe('POST /admin/promotions/:id/activate', () => {
  it('delegates to batchEvaluatePromotion and audits', async () => {
    promoStore.set('promo_1', { _id: 'promo_1', isActive: true });
    mockBatch.mockResolvedValue({ total: 10, matched: 3, granted: 2, alreadyGranted: 1, skippedBudget: 0, spentCents: 10000 } as never);

    await call(handler('post', '/admin/promotions/:id/activate'), adminReq({ params: { id: 'promo_1' } }));

    expect(mockBatch).toHaveBeenCalledTimes(1);
    expect(mockSendSuccess).toHaveBeenCalledWith({}, 200, expect.objectContaining({ result: expect.objectContaining({ granted: 2 }) }));
    expect(mockAuditRecord).toHaveBeenCalledWith(expect.objectContaining({ action: 'billing.promotion.activate' }));
  });

  // A referral promotion is granted only on a QUALIFIED referral; batch
  // activation never grants it, so answering 200 with an all-zero tally read as
  // "activated, nobody eligible" rather than "not activatable".
  it('409s for a referral promotion, which is granted on qualification', async () => {
    promoStore.set('promo_1', { _id: 'promo_1', isActive: true, trigger: { event: 'referral' } });
    await call(handler('post', '/admin/promotions/:id/activate'), adminReq({ params: { id: 'promo_1' } }));
    expect(mockSendError).toHaveBeenCalledWith({}, 409, expect.stringContaining('granted on qualification'), 'CONFLICT');
    expect(mockBatch).not.toHaveBeenCalled();
  });

  it('409s when the promotion is inactive', async () => {
    promoStore.set('promo_1', { _id: 'promo_1', isActive: false });
    await call(handler('post', '/admin/promotions/:id/activate'), adminReq({ params: { id: 'promo_1' } }));
    expect(mockSendError).toHaveBeenCalledWith({}, 409, 'Promotion is not active', 'CONFLICT');
    expect(mockBatch).not.toHaveBeenCalled();
  });
});
