// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * src/lib/telemetry/passkey.ts — passkey ceremony outcomes that die in the
 * browser (a prompt that never opened, a dismissed sheet, the page's own
 * watchdog), posted to ops-center's ANONYMOUS
 * `POST /api/observability/client-vitals/passkey` and counted on
 * `client_passkey_ceremonies_total{mode,outcome,browser}`.
 *
 * Pinned: the browser label is a coarse ENGINE family, never the user agent;
 * samples are batched, sent without credentials (no cookie, no bearer — a
 * failed sign-in has no session, and nothing should tie a sample to a person)
 * with `keepalive`, flushed when the page is hidden; and reporting never
 * throws, whatever the transport does.
 */
import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import {
  browserFamily,
  reportPasskeyOutcome,
  flushPasskeyTelemetry,
  PASSKEY_TELEMETRY_PATH,
  __resetPasskeyTelemetryForTests,
} from '../src/lib/telemetry/passkey';
import { at } from './helpers/at';

const fetchMock = jest.fn<(url: string, init: RequestInit) => Promise<Response>>();
const sent = () => fetchMock.mock.calls.map(([url, init]) => ({ url, init, body: JSON.parse(String(init.body)) as { samples: unknown[] } }));

const UA = {
  iosSafari: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
  iosChrome: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/124.0.6367.88 Mobile/15E148 Safari/604.1',
  iosFirefox: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/125.0 Mobile/15E148 Safari/605.1.15',
  macSafari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15',
  chrome: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  edge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 Edg/124.0.2478.80',
  androidChrome: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.6367.82 Mobile Safari/537.36',
  firefox: 'Mozilla/5.0 (X11; Linux x86_64; rv:125.0) Gecko/20100101 Firefox/125.0',
  curl: 'curl/8.4.0',
};

beforeEach(() => {
  jest.useFakeTimers();
  __resetPasskeyTelemetryForTests();
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ ok: true, status: 204 } as unknown as Response);
  (globalThis as { fetch?: unknown }).fetch = fetchMock;
});
afterEach(() => {
  jest.useRealTimers();
});

describe('browserFamily', () => {
  it('names the ENGINE: every iOS browser is WebKit, so it is safari', () => {
    expect(browserFamily(UA.iosSafari)).toBe('safari');
    expect(browserFamily(UA.iosChrome)).toBe('safari');
    expect(browserFamily(UA.iosFirefox)).toBe('safari');
    expect(browserFamily(UA.macSafari)).toBe('safari');
  });

  it('folds Chromium browsers into chrome, Gecko into firefox, and anything else into other', () => {
    expect(browserFamily(UA.chrome)).toBe('chrome');
    expect(browserFamily(UA.edge)).toBe('chrome');
    expect(browserFamily(UA.androidChrome)).toBe('chrome');
    expect(browserFamily(UA.firefox)).toBe('firefox');
    expect(browserFamily(UA.curl)).toBe('other');
    expect(browserFamily('')).toBe('other');
  });
});

describe('reportPasskeyOutcome', () => {
  it('batches outcomes and posts them anonymously, with keepalive, to the passkey path', async () => {
    reportPasskeyOutcome('button', 'started');
    reportPasskeyOutcome('button', 'not_allowed_fast');
    expect(fetchMock).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1_000);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const { url, init, body } = at(sent(), 0);
    expect(url).toBe(PASSKEY_TELEMETRY_PATH);
    expect(PASSKEY_TELEMETRY_PATH).toBe('/api/observability/client-vitals/passkey');
    expect(init).toMatchObject({ method: 'POST', keepalive: true, credentials: 'omit' });
    expect(init.headers).toEqual({ 'Content-Type': 'application/json' });
    const family = browserFamily(navigator.userAgent);
    expect(body).toEqual({
      samples: [
        { kind: 'passkey', mode: 'button', outcome: 'started', browser: family },
        { kind: 'passkey', mode: 'button', outcome: 'not_allowed_fast', browser: family },
      ],
    });
    // Nothing but the three labels: no user agent, no route, no identity.
    expect(String(init.body)).not.toContain(navigator.userAgent);
  });

  it('flushes at once when the page is hidden', () => {
    reportPasskeyOutcome('autofill', 'aborted_superseded');
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  });

  it('never throws, whether fetch throws synchronously, rejects, or is missing', async () => {
    fetchMock.mockImplementation(() => { throw new Error('boom'); });
    reportPasskeyOutcome('button', 'started');
    expect(() => flushPasskeyTelemetry()).not.toThrow();

    fetchMock.mockRejectedValue(new Error('offline'));
    reportPasskeyOutcome('button', 'started');
    expect(() => flushPasskeyTelemetry()).not.toThrow();
    await jest.advanceTimersByTimeAsync(0);

    (globalThis as { fetch?: unknown }).fetch = undefined;
    expect(() => reportPasskeyOutcome('stepup', 'started')).not.toThrow();
    expect(() => flushPasskeyTelemetry()).not.toThrow();
  });

  it('keeps no more than one batch while it cannot send', async () => {
    (globalThis as { fetch?: unknown }).fetch = undefined;
    for (let i = 0; i < 100; i += 1) reportPasskeyOutcome('autofill', 'started');
    (globalThis as { fetch?: unknown }).fetch = fetchMock;
    reportPasskeyOutcome('autofill', 'started');
    flushPasskeyTelemetry();
    const batches = sent();
    expect(batches.flatMap((b) => b.body.samples).length).toBeLessThanOrEqual(20);
  });
});
