// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `METRICS_SCRAPE_TOKEN` gates "every service's /metrics" (docs/environment-
 * variables.md). `requireMetricsScrapeToken` is the one copy: `createApp`
 * mounts it, and so does platform, which builds its own Express app and used to
 * serve `/metrics` to anyone, token or not.
 */

import { describe, it, expect, jest, afterEach } from '@jest/globals';
import type { NextFunction, Request, Response } from 'express';

const { requireMetricsScrapeToken } = await import('../src/api/metrics-scrape-gate.js');

const saved = process.env.METRICS_SCRAPE_TOKEN;
afterEach(() => { if (saved === undefined) delete process.env.METRICS_SCRAPE_TOKEN; else process.env.METRICS_SCRAPE_TOKEN = saved; });

function run(authorization?: string): { next: jest.Mock; status?: number } {
  const req = { headers: authorization ? { authorization } : {} } as unknown as Request;
  const out: { next: jest.Mock; status?: number } = { next: jest.fn() };
  const res = {
    headersSent: false,
    status(code: number) { out.status = code; return this; },
    json() { return this; },
  } as unknown as Response;
  requireMetricsScrapeToken(req, res, out.next as unknown as NextFunction);
  return out;
}

describe('requireMetricsScrapeToken', () => {
  it('is open while METRICS_SCRAPE_TOKEN is unset (enabling it is a deliberate change)', () => {
    delete process.env.METRICS_SCRAPE_TOKEN;
    expect(run().next).toHaveBeenCalled();
  });

  it('404s a scrape without the token, or with the wrong one, once it is set', () => {
    process.env.METRICS_SCRAPE_TOKEN = 'scrape-secret-0123456789';
    for (const header of [undefined, 'Bearer wrong', 'scrape-secret-0123456789', 'Basic scrape-secret-0123456789']) {
      const r = run(header);
      expect(r.next).not.toHaveBeenCalled();
      expect(r.status).toBe(404);
    }
  });

  it('admits the scraper presenting the token as a bearer', () => {
    process.env.METRICS_SCRAPE_TOKEN = 'scrape-secret-0123456789';
    expect(run('Bearer scrape-secret-0123456789').next).toHaveBeenCalled();
  });
});
