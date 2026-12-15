// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The offer SURFACES.
 *
 * The assertions here are the ones a typecheck cannot make:
 *
 *  - a manual trigger is RECORDED as manual. "Mixing them silently corrupts the
 *    only measurement that matters", and an earlier version of this passed
 *    `'agent'` while its own doc comment claimed otherwise — a defect no test or
 *    typecheck would ever have caught, and one that quietly poisons the lift
 *    number rather than breaking anything;
 *  - the trigger does NOT force an offer: it runs the same decision the cycle
 *    runs and reports the refusal;
 *  - declining and dismissing hit different writes on the SAME account's rows;
 *  - an exclusion needs a reason, because a bare list of org ids cannot tell an
 *    expired negotiation from a permanent one.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { stubModule } from '@pipeline-builder/api-core/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

// Before any import of `src/config.js`, which throws without it when billing is
// enabled — and the enabled shape is the only one that serves these routes.
process.env.MONGODB_URI ||= 'mongodb://127.0.0.1:27017/billing-offers-routes';

const mockSendSuccess = jest.fn();
const mockSendError = jest.fn();
const mockSendBadRequest = jest.fn();
const mockAuditRecord = jest.fn();

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  recordAudit: mockAuditRecord,
  sendSuccess: mockSendSuccess,
  sendError: mockSendError,
  sendBadRequest: mockSendBadRequest,
  requireAuth: (_opts?: unknown) => (_req: unknown, _res: unknown, next: () => void) => next(),
  requireSystemOrgPermission: () => [(_req: unknown, _res: unknown, next: () => void) => next()],
  getParam: (params: Record<string, string>, key: string) => params[key],
  actorId: (a: { userId?: string }) => a.userId ?? 'anon',
  parsePage: () => ({ limit: 50, offset: 0 }),
  OFFERS_AGENT_ACTOR_ID: 'offers-agent',
}));

jest.unstable_mockModule('@pipeline-builder/api-server', () => stubModule('@pipeline-builder/api-server', {
  withRoute: (routeFn: (c: unknown) => Promise<unknown>) => async (req: { user?: { sub?: string; organizationId?: string } }, res: unknown) =>
    routeFn({ req, res, ctx: { log: jest.fn() }, orgId: req.user?.organizationId || '', userId: req.user?.sub || '' }),
}));

const mockRunForAccount = jest.fn<(...a: unknown[]) => Promise<unknown>>();
jest.unstable_mockModule('../src/helpers/offers-run.js', () => ({
  runForAccount: mockRunForAccount,
}));

jest.unstable_mockModule('../src/helpers/offers-outcome.js', () => ({
  measureLift: async () => (mockMeasureLift(), {
    offered: { accounts: 10, sent: 10, conversions: 2, conversionRate: 0.2 },
    holdout: { accounts: 2, sent: 0, conversions: 0, conversionRate: 0 },
    lift: 0.2,
    skuMatch: {},
    timeToConversion: {},
  }),
}));

jest.unstable_mockModule('../src/helpers/root-org-guard.js', () => ({
  refuseTeamBilling: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

const mockOfferUpdate = jest.fn<(...a: unknown[]) => unknown>();
const mockOfferFindOne = jest.fn<(...a: unknown[]) => unknown>();
const mockUpdateMany = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockOfferFind = jest.fn<(...a: unknown[]) => void>();
const mockOfferCount = jest.fn<(...a: unknown[]) => void>();
const mockOfferAggregate = jest.fn<(...a: unknown[]) => void>();
const mockMeasureLift = jest.fn<() => void>();
/** The withdrawn offers' notices, as the recall's read returns them. */
let noticeRows: Array<{ orgId: string; inboxMessageId: string }> = [];
const mockRecallNotices = jest.fn<(...a: unknown[]) => Promise<number>>(async () => 0);
jest.unstable_mockModule('../src/helpers/offers-notify.js', () => ({ recallOfferNotices: mockRecallNotices }));
const mockFetchUsageProfile = jest.fn<(...a: unknown[]) => Promise<unknown>>(async () => ({ offersEnabled: true }));
jest.unstable_mockModule('../src/helpers/downstream-client.js', () => ({ fetchUsageProfile: mockFetchUsageProfile }));
jest.unstable_mockModule('../src/models/offer.js', () => ({
  Offer: {
    findOneAndUpdate: mockOfferUpdate,
    findOne: mockOfferFindOne,
    updateMany: mockUpdateMany,
    find: (...a: unknown[]) => {
      mockOfferFind(...a);
      return {
        sort: () => ({ skip: () => ({ limit: () => ({ lean: async () => [] }) }) }),
        select: () => ({ lean: async () => noticeRows }),
      };
    },
    countDocuments: async (...a: unknown[]) => { mockOfferCount(...a); return 0; },
    aggregate: async (...a: unknown[]) => { mockOfferAggregate(...a); return []; },
  },
}));

// Promise-returning, or `mockResolvedValue` infers `never` and only
// `typecheck:tests` says so.
const mockExclusionUpsert = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockExclusionDelete = jest.fn<(...a: unknown[]) => unknown>();
const mockExclusionSkip = jest.fn<(n: number) => void>();
const mockExclusionLimit = jest.fn<(n: number) => void>();
const mockExclusionCount = jest.fn<() => number>(() => 0);
const mockExclusionFind = jest.fn((..._a: unknown[]) => ({
  sort: () => ({
    skip: (n: number) => {
      mockExclusionSkip(n);
      return {
        limit: (l: number) => {
          mockExclusionLimit(l);
          return { lean: async () => [{ orgId: 'acct-9', reason: 'negotiating', actorId: 'u-1', createdAt: new Date('2026-11-01T00:00:00Z') }] };
        },
      };
    },
  }),
}));
jest.unstable_mockModule('../src/models/offer-exclusion.js', () => ({
  OfferExclusion: {
    find: (...a: unknown[]) => mockExclusionFind(...a),
    countDocuments: async () => mockExclusionCount(),
    findOneAndUpdate: mockExclusionUpsert,
    findOneAndDelete: mockExclusionDelete,
  },
}));

const mockSubFindOne = jest.fn((_filter: unknown) => ({ lean: async () => ({ orgId: 'acct-1', planId: 'pro', interval: 'monthly', addons: [] }) }));
jest.unstable_mockModule('../src/models/subscription.js', () => ({
  Subscription: { findOne: mockSubFindOne },
}));

const mockRedeem = jest.fn<(...a: unknown[]) => Promise<string>>(async () => 'done');
jest.unstable_mockModule('../src/helpers/offers-unsubscribe.js', () => ({
  redeemUnsubscribeToken: mockRedeem,
  UNSUBSCRIBE_TOKEN_PATTERN: /^[A-Za-z0-9_-]{43}$/,
}));

const { createOfferRoutes } = await import('../src/routes/offers.js');
const { config: billingConfig } = await import('../src/config.js');

/* eslint-disable @typescript-eslint/no-explicit-any */
const router: any = createOfferRoutes();
function handler(method: string, routePath: string) {
  const layer = router.stack.find((l: any) => l.route?.path === routePath && l.route?.methods?.[method]);
  if (!layer) throw new Error(`no route ${method} ${routePath}`);
  const stack = layer.route.stack;
  return stack[stack.length - 1].handle;
}
const call = (h: Function, req: any) => h({ ...req, params: req.params || {}, query: req.query || {}, user: req.user || { sub: 'u-1', organizationId: 'acct-1' } }, {});
/* eslint-enable @typescript-eslint/no-explicit-any */

/** A well-formed ObjectId: offer `_id`s are ObjectIds, and a malformed one is refused before the query. */
const OFFER_ID = '64b0c0ffee0000000000a001';

const OPEN_OFFER = {
  _id: { toString: () => 'offer-1' },
  orgId: 'acct-1',
  offerType: 'pack',
  targetBundles: [],
  rationale: ['sustained_pressure'],
  status: 'sent',
  subject: 's',
  body: 'b',
  sentAt: new Date('2026-11-01T00:00:00Z'),
};

beforeEach(() => {
  jest.clearAllMocks();
  mockOfferUpdate.mockReturnValue({ lean: async () => ({ ...OPEN_OFFER }) });
  mockOfferFindOne.mockReturnValue({ sort: () => ({ lean: async () => null }) });
  mockUpdateMany.mockResolvedValue({ modifiedCount: 3 });
});

describe('the actor recall', () => {
  it('withdraws the AGENT\'s unanswered offers in the window by default', async () => {
    await call(handler('post', '/admin/offers/withdraw'), { body: { sinceMinutes: 60 } });
    const [filter, update] = mockUpdateMany.mock.calls[0] as [Record<string, unknown>, Record<string, Record<string, unknown>>];
    expect(filter).toMatchObject({ actorId: 'offers-agent', status: 'sent' });
    expect(update.$set).toMatchObject({ status: 'withdrawn' });
    // `sentAt` is deliberately untouched: an operator's mistake must not become
    // a licence to contact the account again immediately.
    expect(update.$set).not.toHaveProperty('sentAt');
    expect(mockSendSuccess).toHaveBeenCalledWith({}, 200, { withdrawn: 3, actor: 'offers-agent', sinceMinutes: 60 });
  });

  it('touches only UNANSWERED offers — a purchase is not ours to unwind', async () => {
    await call(handler('post', '/admin/offers/withdraw'), { body: { sinceMinutes: 60 } });
    const [filter] = mockUpdateMany.mock.calls[0] as [Record<string, unknown>];
    expect(filter.status).toBe('sent');
  });

  it('bounds the window, so a recall cannot rewrite months of outcome history', async () => {
    await call(handler('post', '/admin/offers/withdraw'), { body: { sinceMinutes: 7 * 24 * 60 + 1 } });
    expect(mockSendBadRequest).toHaveBeenCalled();
    expect(mockUpdateMany).not.toHaveBeenCalled();
  });

  it('requires a window at all', async () => {
    for (const body of [{}, { sinceMinutes: 0 }, { sinceMinutes: -5 }, { sinceMinutes: 'all' }]) {
      mockSendBadRequest.mockClear();
      mockUpdateMany.mockClear();
      await call(handler('post', '/admin/offers/withdraw'), { body });
      expect(mockSendBadRequest).toHaveBeenCalled();
      expect(mockUpdateMany).not.toHaveBeenCalled();
    }
  });

  it('refuses an unknown field instead of ignoring it, and accepts a numeric string window', async () => {
    await call(handler('post', '/admin/offers/withdraw'), { body: { sinceMinutes: 60, scope: 'all' } });
    expect(mockSendBadRequest).toHaveBeenCalledWith({}, expect.stringMatching(/Unrecognized key/), 'VALIDATION_ERROR');
    expect(mockUpdateMany).not.toHaveBeenCalled();
    await call(handler('post', '/admin/offers/withdraw'), { body: { sinceMinutes: '60' } });
    expect(mockSendSuccess).toHaveBeenCalledWith({}, 200, expect.objectContaining({ sinceMinutes: 60 }));
  });

  it('can recall a NAMED actor instead of the agent', async () => {
    await call(handler('post', '/admin/offers/withdraw'), { body: { sinceMinutes: 30, actor: 'user-42' } });
    const [filter] = mockUpdateMany.mock.calls[0] as [Record<string, unknown>];
    expect(filter.actorId).toBe('user-42');
  });

  it('audits the recall by WINDOW and actor, under the operator who did it', async () => {
    await call(handler('post', '/admin/offers/withdraw'), { body: { sinceMinutes: 60 } });
    expect(mockAuditRecord).toHaveBeenCalledWith(expect.objectContaining({
      action: 'billing.offer.withdrawn',
      actorId: 'u-1',
      details: { recalledActor: 'offers-agent', sinceMinutes: 60, withdrawn: 3 },
    }));
  });

  it('reports zero rather than failing when the window is empty', async () => {
    mockUpdateMany.mockResolvedValue({ modifiedCount: 0 });
    await call(handler('post', '/admin/offers/withdraw'), { body: { sinceMinutes: 5 } });
    expect(mockSendSuccess).toHaveBeenCalledWith({}, 200, expect.objectContaining({ withdrawn: 0 }));
  });
});

describe('the manual trigger', () => {
  it('records the decision as MANUAL, never as the agent\'s', async () => {
    mockRunForAccount.mockResolvedValue({
      decision: { orgId: 'acct-1', chosen: { offerType: 'pack', rationale: [] }, status: 'sent', holdout: false },
      recorded: true,
      delivered: true,
    });
    await call(handler('post', '/admin/offers/trigger/:orgId'), { params: { orgId: 'acct-1' } });
    expect(mockRunForAccount).toHaveBeenCalledWith(
      expect.objectContaining({ orgId: 'acct-1' }),
      expect.any(Date),
      'manual',
      // …and attributed to the operator who asked, not to the agent.
      'u-1',
    );
  });

  it('reports a SUPPRESSION as the answer rather than forcing an offer', async () => {
    mockRunForAccount.mockResolvedValue({
      decision: { orgId: 'acct-1', chosen: null, status: 'suppressed', reason: 'quiet_period', holdout: false },
      recorded: true,
    });
    await call(handler('post', '/admin/offers/trigger/:orgId'), { params: { orgId: 'acct-1' } });
    expect(mockSendSuccess).toHaveBeenCalledWith({}, 200, expect.objectContaining({
      decision: expect.objectContaining({ status: 'suppressed', reason: 'quiet_period' }),
    }));
    expect(mockAuditRecord).toHaveBeenCalledWith(expect.objectContaining({
      action: 'billing.offer.trigger',
      details: expect.objectContaining({ status: 'suppressed', reason: 'quiet_period' }),
    }));
  });

  it('evaluates the LIVE subscription, never a canceled history row', async () => {
    mockRunForAccount.mockResolvedValue(null);
    await call(handler('post', '/admin/offers/trigger/:orgId'), { params: { orgId: 'acct-1' } });
    expect(mockSubFindOne).toHaveBeenCalledWith({ orgId: 'acct-1', status: { $in: ['active', 'trialing', 'past_due'] } });
  });

  it('reads the account by its CANONICAL org id, as the exclusion routes store it', async () => {
    mockRunForAccount.mockResolvedValue(null);
    await call(handler('post', '/admin/offers/trigger/:orgId'), { params: { orgId: ' ACCT-1 ' } });
    expect(mockSubFindOne).toHaveBeenCalledWith({ orgId: 'acct-1', status: { $in: ['active', 'trialing', 'past_due'] } });
  });

  it('answers 503 SERVICE_UNAVAILABLE while offers are switched off, as billing-off does', async () => {
    // The code is SERVICE_UNAVAILABLE, so the status must be the one it means:
    // a 409 would read as a conflict the operator could resolve by retrying.
    const was = billingConfig.offersEnabled;
    (billingConfig as { offersEnabled: boolean }).offersEnabled = false;
    try {
      await call(handler('post', '/admin/offers/trigger/:orgId'), { params: { orgId: 'acct-1' } });
    } finally {
      (billingConfig as { offersEnabled: boolean }).offersEnabled = was;
    }
    expect(mockSendError).toHaveBeenCalledWith({}, 503, 'Offers are disabled on this deployment', 'SERVICE_UNAVAILABLE');
    expect(mockRunForAccount).not.toHaveBeenCalled();
  });

  it('distinguishes "could not be evaluated" from "refused"', async () => {
    // No plan, no profile: deliberately NOT a suppression, which would mean the
    // rules had considered it and inflate the metric that says they are too tight.
    mockRunForAccount.mockResolvedValue(null);
    await call(handler('post', '/admin/offers/trigger/:orgId'), { params: { orgId: 'acct-1' } });
    expect(mockSendSuccess).toHaveBeenCalledWith({}, 200, { decision: null });
    expect(mockAuditRecord).toHaveBeenCalledWith(expect.objectContaining({
      details: expect.objectContaining({ status: 'not_evaluated' }),
    }));
  });
});

describe('decline and dismiss are different writes', () => {
  it('decline resolves the offer and records the reason', async () => {
    await call(handler('post', '/offers/:id/decline'), { params: { id: OFFER_ID }, body: { reason: 'too expensive' } });
    const [filter, update] = mockOfferUpdate.mock.calls[0] as [Record<string, unknown>, Record<string, Record<string, unknown>>];
    // Scoped to the caller's own account AND to a still-OPEN offer: declining a
    // redeemed one would rewrite a conversion as a refusal.
    expect(filter).toMatchObject({ _id: OFFER_ID, orgId: 'acct-1', status: 'sent' });
    expect(update.$set).toMatchObject({ status: 'declined', declineReason: 'too expensive' });
    expect(mockAuditRecord).toHaveBeenCalledWith(expect.objectContaining({ action: 'billing.offer.declined' }));
  });

  it('a malformed offer id is a 404, never a CastError 500', async () => {
    for (const path of ['/offers/:id/decline', '/offers/:id/dismiss']) {
      await call(handler('post', path), { params: { id: 'not-an-object-id' }, body: {} });
    }
    expect(mockOfferUpdate).not.toHaveBeenCalled();
    expect(mockSendError).toHaveBeenCalledTimes(2);
    expect(mockSendError).toHaveBeenCalledWith({}, 404, 'No open offer with that id', expect.anything());
  });

  it('dismiss hides it WITHOUT resolving it', async () => {
    await call(handler('post', '/offers/:id/dismiss'), { params: { id: OFFER_ID } });
    const [, update] = mockOfferUpdate.mock.calls[0] as [unknown, Record<string, Record<string, unknown>>];
    expect(Object.keys(update.$set!)).toEqual(['dismissedAt']);
    expect(update.$set).not.toHaveProperty('status');
    expect(mockAuditRecord).toHaveBeenCalledWith(expect.objectContaining({ action: 'billing.offer.dismissed' }));
  });

  it('declining accepts no reason at all — requiring one would push accounts to dismiss instead', async () => {
    await call(handler('post', '/offers/:id/decline'), { params: { id: OFFER_ID }, body: {} });
    const [, update] = mockOfferUpdate.mock.calls[0] as [unknown, Record<string, Record<string, unknown>>];
    expect(update.$set).not.toHaveProperty('declineReason');
  });

  it('404s rather than creating anything when the offer is not open', async () => {
    mockOfferUpdate.mockReturnValue({ lean: async () => null });
    await call(handler('post', '/offers/:id/decline'), { params: { id: 'gone' }, body: {} });
    expect(mockSendError).toHaveBeenCalledWith({}, 404, expect.any(String), 'NOT_FOUND');
    expect(mockAuditRecord).not.toHaveBeenCalled();
  });
});

describe('the account\'s own read', () => {
  it('answers offer: null rather than 404 — no offer is the NORMAL state', async () => {
    await call(handler('get', '/offers'), {});
    expect(mockSendSuccess).toHaveBeenCalledWith({}, 200, expect.objectContaining({ offer: null }));
    expect(mockSendError).not.toHaveBeenCalled();
  });

  it('reports no quiet period when nothing is holding the account back', async () => {
    await call(handler('get', '/offers'), {});
    const body = mockSendSuccess.mock.calls[0]![2] as { quietUntil: unknown };
    expect(body.quietUntil).toBeNull();
  });
});

describe('withdraw and opt-out leave nothing visible (BILL-9)', () => {
  it('takes back the inbox notices of the offers it withdrew', async () => {
    noticeRows = [{ orgId: 'acct-1', inboxMessageId: 'm-1' }];
    await call(handler('post', '/admin/offers/withdraw'), { body: { sinceMinutes: 60 } });
    expect(mockOfferFind).toHaveBeenCalledWith(expect.objectContaining({ actorId: 'offers-agent', status: 'sent', inboxMessageId: { $exists: true } }));
    expect(mockRecallNotices).toHaveBeenCalledWith(noticeRows);
    noticeRows = [];
  });

  it('hides the live offer once the account has turned offers off', async () => {
    mockOfferFindOne.mockReturnValue({ sort: () => ({ lean: async () => ({ ...OPEN_OFFER }) }) });
    mockFetchUsageProfile.mockResolvedValueOnce({ offersEnabled: false });
    await call(handler('get', '/offers'), {});
    expect(mockSendSuccess).toHaveBeenCalledWith({}, 200, expect.objectContaining({ offer: null }));
  });

  it('hides it too when consent cannot be read (fails closed, like the cycle)', async () => {
    mockOfferFindOne.mockReturnValue({ sort: () => ({ lean: async () => ({ ...OPEN_OFFER }) }) });
    mockFetchUsageProfile.mockRejectedValueOnce(new Error('quota down'));
    await call(handler('get', '/offers'), {});
    expect(mockSendSuccess).toHaveBeenCalledWith({}, 200, expect.objectContaining({ offer: null }));
  });

  it('shows it while the account still consents', async () => {
    mockOfferFindOne.mockReturnValue({ sort: () => ({ lean: async () => ({ ...OPEN_OFFER }) }) });
    await call(handler('get', '/offers'), {});
    expect(mockSendSuccess).toHaveBeenCalledWith({}, 200, expect.objectContaining({ offer: expect.objectContaining({ id: 'offer-1' }) }));
  });
});

describe('the do-not-offer veto', () => {
  it('lists the veto list one bounded page at a time, with the total', async () => {
    mockExclusionCount.mockReturnValueOnce(731);
    await call(handler('get', '/admin/offers/exclusions'), { query: { limit: '50' } });
    expect(mockExclusionSkip).toHaveBeenCalledWith(0);
    expect(mockExclusionLimit).toHaveBeenCalledWith(50);
    expect(mockSendSuccess).toHaveBeenCalledWith(expect.anything(), 200, expect.objectContaining({
      exclusions: [expect.objectContaining({ orgId: 'acct-9', reason: 'negotiating', createdAt: '2026-11-01T00:00:00.000Z' })],
      total: 731,
      limit: 50,
      offset: 0,
    }));
  });

  it('refuses an exclusion with no reason', async () => {
    await call(handler('put', '/admin/offers/exclusions/:orgId'), { params: { orgId: 'acct-9' }, body: {} });
    expect(mockSendBadRequest).toHaveBeenCalled();
    expect(mockExclusionUpsert).not.toHaveBeenCalled();
  });

  it('answers a missing or blank exclusion reason with MISSING_REQUIRED_FIELD, an unknown field with VALIDATION_ERROR', async () => {
    for (const body of [{}, { reason: '   ' }, { reason: 7 }]) {
      mockSendBadRequest.mockClear();
      await call(handler('put', '/admin/offers/exclusions/:orgId'), { params: { orgId: 'acct-9' }, body });
      expect(mockSendBadRequest).toHaveBeenCalledWith({}, 'A reason is required to exclude an account', 'MISSING_REQUIRED_FIELD');
    }
    mockSendBadRequest.mockClear();
    await call(handler('put', '/admin/offers/exclusions/:orgId'), { params: { orgId: 'acct-9' }, body: { reason: 'x', until: 'never' } });
    expect(mockSendBadRequest).toHaveBeenCalledWith({}, expect.stringMatching(/Unrecognized key/), 'VALIDATION_ERROR');
    expect(mockExclusionUpsert).not.toHaveBeenCalled();
  });

  it('records who vetoed and why', async () => {
    mockExclusionUpsert.mockResolvedValue({});
    await call(handler('put', '/admin/offers/exclusions/:orgId'), {
      params: { orgId: 'acct-9' }, body: { reason: 'in contract negotiation' },
    });
    expect(mockExclusionUpsert).toHaveBeenCalledWith(
      { orgId: 'acct-9' },
      { $set: { reason: 'in contract negotiation', actorId: 'u-1' } },
      { upsert: true },
    );
    expect(mockAuditRecord).toHaveBeenCalledWith(expect.objectContaining({
      action: 'billing.offer.exclusion.set',
      affectedOrgId: 'acct-9',
    }));
  });

  it('stores the veto under the CANONICAL org id the offers run looks it up by', async () => {
    mockExclusionUpsert.mockResolvedValue({});
    await call(handler('put', '/admin/offers/exclusions/:orgId'), {
      params: { orgId: ' ACCT-9 ' }, body: { reason: 'strategic' },
    });
    expect(mockExclusionUpsert).toHaveBeenCalledWith({ orgId: 'acct-9' }, expect.any(Object), { upsert: true });
    expect(mockAuditRecord).toHaveBeenCalledWith(expect.objectContaining({ affectedOrgId: 'acct-9', targetId: 'acct-9' }));
  });

  it('lifts a veto by its canonical id, whatever the URL casing', async () => {
    mockExclusionDelete.mockReturnValue({ lean: async () => ({ reason: 'old' }) });
    await call(handler('delete', '/admin/offers/exclusions/:orgId'), { params: { orgId: ' ACCT-9 ' } });
    expect(mockExclusionDelete).toHaveBeenCalledWith({ orgId: 'acct-9' });
  });

  it('404s when lifting a veto that is not there, rather than reporting success', async () => {
    mockExclusionDelete.mockReturnValue({ lean: async () => null });
    await call(handler('delete', '/admin/offers/exclusions/:orgId'), { params: { orgId: 'acct-9' } });
    expect(mockSendError).toHaveBeenCalledWith({}, 404, expect.any(String), 'NOT_FOUND');
  });
});

describe('GET /admin/offers — filtered, and the totals fetched once (BILL-10)', () => {
  it('filters by org, status, reason, source and a date range', async () => {
    await call(handler('get', '/admin/offers'), {
      query: { orgId: ' ACCT-7 ', status: 'suppressed', reason: 'quiet_period', source: 'manual', from: '2026-11-01T00:00:00Z', to: '2026-11-30T00:00:00Z' },
    });
    expect(mockOfferFind).toHaveBeenCalledWith({
      orgId: 'acct-7',
      status: 'suppressed',
      suppressedReason: 'quiet_period',
      source: 'manual',
      createdAt: { $gte: new Date('2026-11-01T00:00:00Z'), $lte: new Date('2026-11-30T00:00:00Z') },
    });
  });

  it('refuses an unknown filter or a bad value', async () => {
    await call(handler('get', '/admin/offers'), { query: { status: 'nope' } });
    expect(mockSendBadRequest).toHaveBeenCalled();
    mockSendBadRequest.mockClear();
    await call(handler('get', '/admin/offers'), { query: { colour: 'red' } });
    expect(mockSendBadRequest).toHaveBeenCalled();
  });

  it('does not recompute the counts or the lift on every page', async () => {
    await call(handler('get', '/admin/offers'), { query: {} });
    expect(mockOfferAggregate).not.toHaveBeenCalled();
    expect(mockMeasureLift).not.toHaveBeenCalled();
  });

  it('serves the counts and the lift from /admin/offers/summary, with sends on a degraded signal counted', async () => {
    await call(handler('get', '/admin/offers/summary'), { query: {} });
    expect(mockMeasureLift).toHaveBeenCalledTimes(1);
    expect(mockOfferCount).toHaveBeenCalledWith({ 'sentAt': { $exists: true, $ne: null }, 'signal.consulted': true, 'signal.degraded': true });
    const body = mockSendSuccess.mock.calls[0]![2] as { counts: Record<string, unknown>; lift: unknown };
    expect(body.counts).toMatchObject({ sentWithDegradedSignal: 0, holdout: 0 });
    expect(body.lift).toBeDefined();
  });
});

describe('POST /offers/unsubscribe — the offer email\'s one-click unsubscribe (BILL-12)', () => {
  const TOKEN = 'a'.repeat(43);

  it('redeems the token from the query string (RFC 8058 fixes the body) and answers success', async () => {
    await call(handler('post', '/offers/unsubscribe'), { query: { token: TOKEN }, body: { 'List-Unsubscribe': 'One-Click' }, user: {} });
    expect(mockRedeem).toHaveBeenCalledWith(TOKEN);
    expect(mockSendSuccess).toHaveBeenCalledWith({}, 200, { unsubscribed: true });
  });

  it('answers the same for an unknown token: no oracle, and a second click is still "done"', async () => {
    mockRedeem.mockResolvedValueOnce('unknown');
    await call(handler('post', '/offers/unsubscribe'), { query: { token: TOKEN }, user: {} });
    expect(mockSendSuccess).toHaveBeenCalledWith({}, 200, { unsubscribed: true });
  });

  it('400s a missing or malformed token without a lookup', async () => {
    await call(handler('post', '/offers/unsubscribe'), { query: { token: 'short' }, user: {} });
    expect(mockSendError).toHaveBeenCalledWith({}, 400, expect.any(String), 'VALIDATION_ERROR');
    expect(mockRedeem).not.toHaveBeenCalled();
  });

  it('503s when quota could not be told, so a person retrying from the page can', async () => {
    mockRedeem.mockResolvedValueOnce('failed');
    await call(handler('post', '/offers/unsubscribe'), { query: { token: TOKEN }, user: {} });
    expect(mockSendError).toHaveBeenCalledWith({}, 503, expect.any(String), 'SERVICE_UNAVAILABLE');
  });
});
