// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Billing writes are money: a double click must reach the provider ONCE.
 *
 * The loading flags these hooks used were React state, which does not exist
 * until the next render — so two clicks in the same frame each started a
 * request (two subscriptions, two Checkout sessions, two add-on purchases).
 * `useMutation`'s synchronous lock is what closes that.
 */

import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { act, renderHook } from '@testing-library/react';
import type { AnyFn } from './helpers/mock-fn';
import type { Subscription } from '../src/types';
import { useBillingActions } from '../src/components/billing/useBillingActions';
import { useAddonChange } from '../src/components/billing/useAddonChange';

jest.mock('@/components/ui/Toast', () => require('./helpers/pageMocks').toastModule());
const mockRouter = { query: {} as Record<string, string>, pathname: '/dashboard/billing', isReady: true, replace: jest.fn<AnyFn>(), push: jest.fn<AnyFn>() };
jest.mock('next/router', () => require('./helpers/pageMocks').routerModule(() => mockRouter));
jest.mock('@/lib/api-cache', () => ({
  __esModule: true,
  invalidate: { subscription: jest.fn() },
  queries: { subscription: jest.fn() },
}));

const createSubscription = jest.fn<AnyFn>();
const changeSubscription = jest.fn<AnyFn>();
const reactivateSubscription = jest.fn<AnyFn>();
const cancelSubscription = jest.fn<AnyFn>();
const createBillingPortalSession = jest.fn<AnyFn>();
const addAddon = jest.fn<AnyFn>();
const previewAddon = jest.fn<AnyFn>();
jest.mock('@/lib/api', () => {
  const actual = jest.requireActual<typeof import('../src/lib/api')>('../src/lib/api');
  return {
    __esModule: true,
    ApiError: actual.ApiError,
    default: {
      createSubscription: (...a: unknown[]) => createSubscription(...a),
      changeSubscription: (...a: unknown[]) => changeSubscription(...a),
      reactivateSubscription: (...a: unknown[]) => reactivateSubscription(...a),
      cancelSubscription: (...a: unknown[]) => cancelSubscription(...a),
      createBillingPortalSession: (...a: unknown[]) => createBillingPortalSession(...a),
      addAddon: (...a: unknown[]) => addAddon(...a),
      previewAddon: (...a: unknown[]) => previewAddon(...a),
    },
  };
});

const SUB = { id: 's1', addons: [] } as unknown as Subscription;
const FREE_PLAN = { id: 'free', prices: { monthly: 0, annual: 0 } };

/** A promise the test settles by hand, so both clicks land while it is open. */
function deferred() {
  let resolve!: (v: unknown) => void;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

function renderActions(subscription: Subscription | null) {
  return renderHook(() => useBillingActions({
    subscription,
    plans: [FREE_PLAN] as never,
    bundles: [],
    billingInterval: 'monthly',
    billingProvider: 'stripe',
    onReload: jest.fn(),
    changeTab: jest.fn(),
  }));
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('billing writes are single-flight', () => {
  it('subscribing twice in one frame creates one subscription', async () => {
    const d = deferred();
    createSubscription.mockReturnValue(d.promise);
    const { result } = renderActions(null);
    let a!: Promise<unknown>;
    let b!: Promise<unknown>;
    act(() => { a = result.current.doSubscribe('free'); b = result.current.doSubscribe('free'); });
    expect(result.current.actionLoading).toBe(true);
    await act(async () => { d.resolve({ success: true }); await a; await b; });
    expect(createSubscription).toHaveBeenCalledTimes(1);
    expect(result.current.actionLoading).toBe(false);
  });

  it('reactivating twice in one frame sends one request', async () => {
    const d = deferred();
    reactivateSubscription.mockReturnValue(d.promise);
    const { result } = renderActions(SUB);
    let a!: Promise<unknown>;
    let b!: Promise<unknown>;
    act(() => { a = result.current.handleReactivate(); b = result.current.handleReactivate(); });
    await act(async () => { d.resolve({ success: true }); await a; await b; });
    expect(reactivateSubscription).toHaveBeenCalledTimes(1);
  });

  it('opening the payment portal twice starts one session', async () => {
    const d = deferred();
    createBillingPortalSession.mockReturnValue(d.promise);
    const { result } = renderActions(SUB);
    act(() => { void result.current.openBillingPortal(); void result.current.openBillingPortal(); });
    expect(result.current.portalLoading).toBe(true);
    await act(async () => { d.resolve({ success: false }); await Promise.resolve(); });
    expect(createBillingPortalSession).toHaveBeenCalledTimes(1);
  });

  it('confirming an add-on twice in one frame buys it once', async () => {
    previewAddon.mockResolvedValue({ success: true, data: {} });
    const d = deferred();
    addAddon.mockReturnValue(d.promise);
    const { result } = renderHook(() => useAddonChange(SUB, jest.fn<() => void>()));
    await act(async () => { await result.current.requestAddonChange('b1', 'Pack', 2); });
    let a!: Promise<unknown>;
    let b!: Promise<unknown>;
    act(() => { a = result.current.confirmAddonChange(); b = result.current.confirmAddonChange(); });
    expect(result.current.committing).toBe(true);
    await act(async () => { d.resolve({ success: true }); await a; await b; });
    expect(addAddon).toHaveBeenCalledTimes(1);
    expect(result.current.committing).toBe(false);
  });
});

describe('cancel — step-up replay', () => {
  it('a cancel the global step-up dialog replays reloads the page when it lands, rather than showing the plan still active', async () => {
    // The StepUpModal's token raced its expiry: the server refused again, the
    // global dialog took over and REPLAYED the cancel. The plan was cancelled,
    // but the page never reloaded and kept showing it active.
    const { StepUpRequiredError } = jest.requireActual<typeof import('../src/lib/api/errors')>('../src/lib/api/errors');
    const err = new StepUpRequiredError('Confirm it is you', 'STEP_UP_REQUIRED');
    err.attachResume(Promise.resolve({ success: true }));
    cancelSubscription.mockRejectedValue(err);
    const onReload = jest.fn();
    const { result } = renderHook(() => useBillingActions({
      subscription: SUB,
      plans: [FREE_PLAN] as never,
      bundles: [],
      billingInterval: 'monthly',
      billingProvider: 'stripe',
      onReload,
      changeTab: jest.fn(),
    }));
    act(() => { result.current.setConfirmCancel(true); });
    await act(async () => { await result.current.handleCancel('tok'); await Promise.resolve(); await Promise.resolve(); });
    expect(onReload).toHaveBeenCalledTimes(1);
    expect(result.current.confirmCancel).toBe(false);
  });
});

describe('add-on preview — a stale price never lands on a newer change', () => {
  it('an earlier preview that answers late does not replace the price of the change now staged', async () => {
    const first = deferred();
    const second = deferred();
    previewAddon.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { result } = renderHook(() => useAddonChange(SUB, jest.fn<() => void>()));
    let a!: Promise<unknown>;
    let b!: Promise<unknown>;
    act(() => { a = result.current.requestAddonChange('b1', 'Seat Pack', 2); });
    // The buyer backs out and stages a different change before the first price arrives.
    act(() => { result.current.cancelAddonChange(); });
    act(() => { b = result.current.requestAddonChange('b2', 'Storage Pack', 5); });
    await act(async () => { second.resolve({ success: true, data: { tag: 'storage x5' } }); await b; });
    await act(async () => { first.resolve({ success: true, data: { tag: 'seats x2' } }); await a; });
    expect(result.current.pendingAddon).toEqual({ bundleId: 'b2', name: 'Storage Pack', quantity: 5 });
    expect(result.current.addonPreview).toEqual({ tag: 'storage x5' });
    expect(result.current.previewLoading).toBe(false);
  });

  it('an earlier preview that FAILS late does not close the change now staged', async () => {
    const first = deferred();
    let rejectFirst!: (e: unknown) => void;
    const failing = new Promise((_r, rej) => { rejectFirst = rej; });
    previewAddon.mockReturnValueOnce(failing).mockReturnValueOnce(first.promise);
    const { result } = renderHook(() => useAddonChange(SUB, jest.fn<() => void>()));
    let a!: Promise<unknown>;
    let b!: Promise<unknown>;
    act(() => { a = result.current.requestAddonChange('b1', 'Seat Pack', 2); });
    act(() => { result.current.cancelAddonChange(); });
    act(() => { b = result.current.requestAddonChange('b2', 'Storage Pack', 5); });
    await act(async () => { rejectFirst(new Error('boom')); await a; });
    // Still waiting on its own price: the stale failure must not clear it or end its spinner.
    expect(result.current.pendingAddon).toEqual({ bundleId: 'b2', name: 'Storage Pack', quantity: 5 });
    expect(result.current.previewLoading).toBe(true);
    await act(async () => { first.resolve({ success: true, data: { tag: 'storage x5' } }); await b; });
    expect(result.current.addonPreview).toEqual({ tag: 'storage x5' });
  });

  it('closing the modal mid-preview frees the add-on controls at once, and the late price is dropped', async () => {
    const first = deferred();
    previewAddon.mockReturnValueOnce(first.promise);
    const { result } = renderHook(() => useAddonChange(SUB, jest.fn<() => void>()));
    let a!: Promise<unknown>;
    act(() => { a = result.current.requestAddonChange('b1', 'Seat Pack', 2); });
    expect(result.current.previewLoading).toBe(true);
    act(() => { result.current.closeAddonChange(); });
    expect(result.current.previewLoading).toBe(false);
    await act(async () => { first.resolve({ success: true, data: { tag: 'seats x2' } }); await a; });
    expect(result.current.addonPreview).toBeNull();
    expect(result.current.previewLoading).toBe(false);
  });

  it('a preview answered without a price is an error, not an endless "Calculating"', async () => {
    previewAddon.mockResolvedValue({ success: true, data: null });
    const { result } = renderHook(() => useAddonChange(SUB, jest.fn<() => void>()));
    await act(async () => { await result.current.requestAddonChange('b1', 'Seat Pack', 2); });
    expect(result.current.pendingAddon).toBeNull();
    expect(result.current.previewLoading).toBe(false);
  });
});

describe('interval-only switch', () => {
  it('says the BILLING changed, not the plan, when the same plan is re-chosen at the other interval', async () => {
    const { pageToast } = jest.requireActual<typeof import('./helpers/pageMocks')>('./helpers/pageMocks');
    changeSubscription.mockResolvedValue({ success: true });
    const monthlyPro = { id: 's1', planId: 'pro', interval: 'monthly', addons: [] } as unknown as Subscription;
    const { result } = renderHook(() => useBillingActions({
      subscription: monthlyPro,
      plans: [{ id: 'pro', prices: { monthly: 10, annual: 100 } }] as never,
      bundles: [],
      billingInterval: 'annual',
      billingProvider: 'stripe',
      onReload: jest.fn(),
      changeTab: jest.fn(),
    }));
    await act(async () => { await result.current.doSubscribe('pro'); });
    expect(changeSubscription).toHaveBeenCalledWith('s1', { planId: 'pro', interval: 'annual' });
    expect(pageToast.success).toHaveBeenCalledWith('Switched to annual billing');
  });
});
