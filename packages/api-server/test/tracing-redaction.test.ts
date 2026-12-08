// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `withSpan` records a failing body's error on the span — and spans are exported
 * to the trace backend. A drizzle query error carries the failed SQL AND its
 * bound parameter values (real tenant data) in its message, and so in the first
 * line of its stack; the span must carry neither (the same rule `safeErrorForLog`
 * applies to logs and responses). `plugin.build` wraps tenant database work in a
 * span, so this is a live path.
 */
import { jest, describe, it, expect } from '@jest/globals';
import { apiCoreMock } from './helpers/mock-api-core.js';

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock());

interface RecordedSpan {
  exceptions: unknown[];
  statuses: Array<{ code: number; message?: string }>;
  ended: boolean;
}
const spans: RecordedSpan[] = [];
jest.unstable_mockModule('@opentelemetry/api', () => ({
  SpanStatusCode: { UNSET: 0, OK: 1, ERROR: 2 },
  trace: {
    getActiveSpan: () => undefined,
    getTracer: () => ({
      startActiveSpan: (_name: string, fn: (span: unknown) => unknown) => {
        const rec: RecordedSpan = { exceptions: [], statuses: [], ended: false };
        spans.push(rec);
        return fn({
          setAttributes: () => undefined,
          recordException: (e: unknown) => { rec.exceptions.push(e); },
          setStatus: (s: { code: number; message?: string }) => { rec.statuses.push(s); },
          end: () => { rec.ended = true; },
        });
      },
    }),
  },
}));

const { withSpan } = await import('../src/api/tracing.js');

describe('withSpan error recording', () => {
  it('REGRESSION: never exports a query error\'s SQL or bound parameters on the span', async () => {
    const err = new Error('Failed query: update orgs set name = $1 where id = $2\nparams: Secret Org,org-123');
    await expect(withSpan('db.work', async () => { throw err; })).rejects.toBe(err);

    const span = spans.at(-1)!;
    expect(span.ended).toBe(true);
    expect(span.statuses.at(-1)?.code).toBe(2);
    const exported = JSON.stringify({ exceptions: span.exceptions, statuses: span.statuses }, (_k, v: unknown) =>
      v instanceof Error ? { name: v.name, message: v.message, stack: v.stack } : v);
    expect(exported).not.toMatch(/Failed query|Secret Org|org-123|params:/);
    expect(exported).toContain('database query failed');
  });

  it('records an ordinary error as-is (message and stack)', async () => {
    const err = new Error('upstream refused');
    await expect(withSpan('call', async () => { throw err; })).rejects.toBe(err);
    const span = spans.at(-1)!;
    expect(span.exceptions[0]).toBe(err);
    expect(span.statuses.at(-1)).toEqual({ code: 2, message: 'upstream refused' });
  });
});
