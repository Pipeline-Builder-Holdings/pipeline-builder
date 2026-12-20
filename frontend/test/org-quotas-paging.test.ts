// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `GET /quotas/all` is paged (100 a page unless asked). The quota page's org
 * picker falls back to it when the org directory is down, so one page must not
 * pass for the whole fleet.
 */

import { describe, it, expect, jest } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import type { ApiCore } from '../src/lib/api/core';
import { adminApi } from '../src/lib/api/domains/admin';

/** A quota service holding `total` orgs, paging like the real route (max 1000). */
function fleetOf(total: number) {
  const request = jest.fn<AnyFn>(async (path: string) => {
    const q = new URL(path, 'http://x').searchParams;
    const limit = Math.min(Number(q.get('limit') ?? 100), 1000);
    const offset = Number(q.get('offset') ?? 0);
    const organizations = Array.from({ length: Math.max(0, Math.min(limit, total - offset)) }, (_, i) => ({ orgId: `o${offset + i}` }));
    return { success: true, statusCode: 200, data: { organizations, total, limit, offset } };
  });
  return { api: adminApi({ request } as unknown as ApiCore), request };
}

describe('getAllOrgQuotas', () => {
  it('returns every organization, not the first page', async () => {
    const { api } = fleetOf(2300);
    const res = await api.getAllOrgQuotas();
    expect(res.data?.organizations).toHaveLength(2300);
    expect(new Set(res.data?.organizations.map((o) => o.orgId)).size).toBe(2300);
    expect(res.data?.total).toBe(2300);
  });

  it('stops after one read when the fleet fits a page, and on an empty page', async () => {
    const one = fleetOf(3);
    await one.api.getAllOrgQuotas();
    expect(one.request).toHaveBeenCalledTimes(1);

    const request = jest.fn<AnyFn>(async () => ({ success: true, data: { organizations: [], total: 5 } }));
    const res = await adminApi({ request } as unknown as ApiCore).getAllOrgQuotas();
    expect(request).toHaveBeenCalledTimes(1);
    expect(res.data?.organizations).toEqual([]);
  });
});
