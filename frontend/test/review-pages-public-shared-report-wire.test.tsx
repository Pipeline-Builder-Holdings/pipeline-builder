// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `/reports/shared` against the REAL client: `fetch` is the only thing stubbed.
 *
 * The reporting service answers `{ success, statusCode, data: { report, expiresAt } }`
 * and `anonymousRequest` unwraps that envelope to `{ report, expiresAt }`. The page
 * once checked `res.success && res.data` — fields the unwrapped payload never has — so
 * every working share link rendered "This link no longer works". The page-level tests
 * missed it because they mocked `getSharedReport` with the wrapped shape.
 */
import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import { render, screen } from '@testing-library/react';
import type { AnyFn } from './helpers/mock-fn';

const mockRouter = { isReady: true, query: { token: 't'.repeat(40) } as Record<string, unknown> };
jest.mock('next/router', () => ({ __esModule: true, useRouter: () => mockRouter }));
jest.mock('@/hooks/useAuth', () => require('./helpers/pageMocks').authModule(() => ({
  user: null, isAuthenticated: false, loading: false,
})));

import SharedReportPage from '../pages/reports/shared';
import { getSharedReport, type SharedReport } from '../src/lib/api/domains/stakeholder-reports-public';

const realFetch = global.fetch;

function respond(status: number, body: unknown) {
  global.fetch = jest.fn<AnyFn>().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    json: async () => body,
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: (query: string) => ({
      matches: false, media: query, onchange: null,
      addEventListener: jest.fn<AnyFn>(), removeEventListener: jest.fn<AnyFn>(),
      addListener: jest.fn<AnyFn>(), removeListener: jest.fn<AnyFn>(), dispatchEvent: jest.fn<AnyFn>(),
    }),
  });
});

afterEach(() => { global.fetch = realFetch; mockRouter.query = { token: 't'.repeat(40) }; });

describe('getSharedReport', () => {
  it('resolves to the UNWRAPPED payload, and is typed as one', async () => {
    const report = {
      periodLabel: '2026-W38', periodStart: '2026-09-14T00:00:00Z', periodEnd: '2026-09-21T00:00:00Z',
      version: 1, publishedAt: null, leadNotes: null, snapshot: null, namesRedacted: true,
    };
    respond(200, { success: true, statusCode: 200, data: { report, expiresAt: '2026-10-21T00:00:00Z' } });
    // The annotation is the type half of the test: the client used to declare the
    // wrapped `{ success, data }` envelope, which is what sent the page wrong.
    const payload: { report: SharedReport; expiresAt: string } = await getSharedReport('t'.repeat(40));
    expect(payload).toEqual({ report, expiresAt: '2026-10-21T00:00:00Z' });
  });
});

describe('shared report page over the wire', () => {
  it('renders a report the server returned in its standard envelope', async () => {
    respond(200, {
      success: true,
      statusCode: 200,
      data: {
        report: {
          periodLabel: '2026-W38',
          periodStart: '2026-09-14T00:00:00Z',
          periodEnd: '2026-09-21T00:00:00Z',
          version: 1,
          publishedAt: '2026-09-21T08:00:00Z',
          leadNotes: 'Deploys paused Tuesday.',
          snapshot: { sections: [] },
          namesRedacted: false,
        },
        expiresAt: '2026-10-21T00:00:00Z',
      },
    });
    render(<SharedReportPage />);
    expect((await screen.findByTestId('shared-report-notes')).textContent).toBe('Deploys paused Tuesday.');
    expect(screen.queryByTestId('shared-report-gone')).toBeNull();
  });

  it('says the link no longer works on the server\'s 404', async () => {
    respond(404, { success: false, statusCode: 404, message: 'Not found' });
    render(<SharedReportPage />);
    expect(await screen.findByTestId('shared-report-gone')).toBeTruthy();
  });

  it('does not blame the link when the server itself failed', async () => {
    respond(503, { success: false, statusCode: 503, message: 'Unavailable' });
    render(<SharedReportPage />);
    expect(await screen.findByTestId('shared-report-error')).toBeTruthy();
    expect(screen.queryByTestId('shared-report-gone')).toBeNull();
  });

  it("drops the previous link's report while a different link loads", async () => {
    const report = {
      periodLabel: '2026-W38', periodStart: '2026-09-14T00:00:00Z', periodEnd: '2026-09-21T00:00:00Z',
      version: 1, publishedAt: null, leadNotes: 'First link.', snapshot: { sections: [] }, namesRedacted: false,
    };
    respond(200, { success: true, statusCode: 200, data: { report, expiresAt: '2026-10-21T00:00:00Z' } });
    const { rerender } = render(<SharedReportPage />);
    expect((await screen.findByTestId('shared-report-notes')).textContent).toBe('First link.');

    // The next link's answer never arrives: the old report must not stand in for it.
    global.fetch = jest.fn<AnyFn>(() => new Promise(() => {})) as unknown as typeof fetch;
    mockRouter.query = { token: 'u'.repeat(40) };
    rerender(<SharedReportPage />);
    expect(screen.queryByTestId('shared-report-notes')).toBeNull();
    expect(screen.getByTestId('shared-report-loading')).toBeTruthy();
  });
});
