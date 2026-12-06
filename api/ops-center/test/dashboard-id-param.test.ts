// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A dashboard id that is not a UUID is answered 404 before any handler runs.
 * Without it the id reached Postgres, failed the uuid cast and came back as a
 * 400 "Invalid identifier or value format" — which is what a stale link such
 * as /dashboard/observability/traces showed on the dashboard page.
 */

import { describe, it, expect, jest } from '@jest/globals';
import { dashboardIdParam } from '../src/helpers/dashboard-id.js';

function makeRes() {
  const res: any = {};
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);
  return res;
}

describe('dashboardIdParam', () => {
  it('passes a UUID through to the handler', () => {
    const next = jest.fn();
    const res = makeRes();
    dashboardIdParam({} as any, res, next, '3f1c2b9e-8a4d-4c7e-9b1a-2d3e4f5a6b7c');
    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
  });

  it.each(['traces', 'not-a-uuid', '1', ''])('answers %p with 404 Dashboard not found', (id) => {
    const next = jest.fn();
    const res = makeRes();
    dashboardIdParam({} as any, res, next, id);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(404);
    expect(JSON.stringify(res.json.mock.calls[0]?.[0])).toContain('Dashboard not found');
  });
});
