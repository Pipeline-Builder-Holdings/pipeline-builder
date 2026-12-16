// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A draft outcome ask-agent could not record is sent again.
 *
 * When the forward to the quota service fails, `POST /api/ask-agent/draft-outcome`
 * gives the draft id back and answers 503 with `Retry-After`. The request client
 * never retries a POST on its own (a mutation could apply twice), so the hook
 * does: the server counts an outcome once however many times it lands, and the
 * draft id is unspent until one does. Any other refusal (409 reused, 400
 * unknown/expired, 403) is final and never retried.
 */

import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import { act, renderHook } from '@testing-library/react';
import { ApiError } from '../src/lib/api/errors';
import { useAiDraftOutcome, useAiDraftOutcomes } from '../src/hooks/useAiDraftOutcome';

jest.mock('@/lib/api', () => require('./helpers/apiMock').apiMockModule());
// eslint-disable-next-line import/order
import { apiFn, resetApiMock } from './helpers/apiMock';

const unavailable = (retryAfter?: number) => {
  const e = new ApiError('The draft outcome could not be recorded right now; send it again', 503, 'SERVICE_UNAVAILABLE');
  if (retryAfter !== undefined) e.retryAfter = retryAfter;
  return e;
};

/** Let the hook's promise chain settle (no timers advance). */
const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

beforeEach(() => { jest.useFakeTimers(); resetApiMock(); });
afterEach(() => { jest.useRealTimers(); });

describe('draft outcome: a 503 is sent again after Retry-After', () => {
  it('retries the same outcome under the same draft id, waiting Retry-After seconds', async () => {
    const record = apiFn('recordAiDraftOutcome');
    record.mockRejectedValueOnce(unavailable(5)).mockResolvedValueOnce({ success: true, data: { recorded: true } });
    const { result } = renderHook(() => useAiDraftOutcomes());
    act(() => { result.current.offered('agent', { name: 'p' }, 'draft-1'); });
    act(() => { result.current.accepted('draft-1'); });
    await flush();
    expect(record).toHaveBeenCalledTimes(1);
    await act(async () => { jest.advanceTimersByTime(4_900); await flush(); });
    expect(record).toHaveBeenCalledTimes(1);
    await act(async () => { jest.advanceTimersByTime(200); await flush(); });
    expect(record).toHaveBeenCalledTimes(2);
    expect(record.mock.calls).toEqual([['agent', 'accepted', 'draft-1'], ['agent', 'accepted', 'draft-1']]);
  });

  it('gives up after three retries', async () => {
    const record = apiFn('recordAiDraftOutcome');
    record.mockRejectedValue(unavailable(1));
    const { result } = renderHook(() => useAiDraftOutcome());
    act(() => { result.current.offered('pipeline-generate', { a: 1 }, 'draft-2'); });
    act(() => { result.current.accepted(); });
    for (let i = 0; i < 10; i++) await act(async () => { jest.advanceTimersByTime(60_000); await flush(); });
    expect(record).toHaveBeenCalledTimes(4);
  });

  it('waits 5 seconds when the 503 named no Retry-After, and never more than 30', async () => {
    const record = apiFn('recordAiDraftOutcome');
    record.mockRejectedValueOnce(unavailable()).mockRejectedValueOnce(unavailable(3600)).mockResolvedValue({ success: true });
    const { result } = renderHook(() => useAiDraftOutcome());
    act(() => { result.current.offered('plugin-generate', { a: 1 }, 'draft-3'); });
    act(() => { result.current.discarded(); });
    await flush();
    await act(async () => { jest.advanceTimersByTime(5_000); await flush(); });
    expect(record).toHaveBeenCalledTimes(2);
    await act(async () => { jest.advanceTimersByTime(30_000); await flush(); });
    expect(record).toHaveBeenCalledTimes(3);
  });

  it.each([409, 400, 403, 429])('never retries a %i', async (status) => {
    const record = apiFn('recordAiDraftOutcome');
    record.mockRejectedValue(new ApiError('no', status, 'X'));
    const { result } = renderHook(() => useAiDraftOutcomes());
    act(() => { result.current.offered('agent', {}, 'draft-4'); });
    act(() => { result.current.discarded('draft-4'); });
    for (let i = 0; i < 5; i++) await act(async () => { jest.advanceTimersByTime(60_000); await flush(); });
    expect(record).toHaveBeenCalledTimes(1);
  });
});
