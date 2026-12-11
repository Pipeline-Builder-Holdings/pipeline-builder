// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * GET /organization/deleted-summary — one read-only count of everything the
 * caller's org has in "recently deleted", across every service that keeps
 * soft-deleted rows.
 *
 * What is worth pinning:
 *  - a resource appears ONLY when the caller holds the permission its own
 *    list-deleted route demands (superadmin: all), and a source that answers
 *    401/403 is omitted rather than reported;
 *  - one source timing out, 5xx-ing or answering garbage marks THAT resource
 *    `unavailable` and never fails the response;
 *  - counting pages through each list to a small cap and says when it hit it;
 *  - the purge date is the row's `purgeAfter`, else `deletedAt` + retention;
 *  - the caller's own Authorization (and org) is what reaches each service.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { stubModule, type AnyFn } from '@pipeline-builder/api-core/testing';
import { controllerHelperMock } from './helpers/controller-helper-mock.js';
import { apiCoreMock } from './helpers/mock-api-core.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

const ORG = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const DAY = 86_400_000;

/** Every GET any InternalHttpClient makes: (host, path, options). */
const mockGet = jest.fn<(host: string, path: string, options: any) => Promise<unknown>>();
const mockListDeletedTeams = jest.fn<AnyFn>();

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({
  InternalHttpClient: class {
    private host: string;
    constructor(cfg: { host: string }) { this.host = cfg.host; }
    get(path: string, options: unknown) { return mockGet(this.host, path, options); }
  },
  // Smaller than the row cap, so counting has to page.
  MAX_PAGE_LIMIT: 200,
  sendError: (res: any, status: number, msg: string) => res.status(status).json({ success: false, message: msg }),
  sendSuccess: (res: any, status: number, data: unknown) => res.status(status).json({ success: true, statusCode: status, data }),
}));

jest.unstable_mockModule('@pipeline-builder/pipeline-data', () => stubModule('@pipeline-builder/pipeline-data', {
  pipelineDataConfig: { softDelete: { retentionDays: 30 } },
}));

jest.unstable_mockModule('mongoose', () => {
  class Schema {
    constructor() { /* no-op */ }
    index() { /* no-op */ }
    method() { /* no-op */ }
    static Types = { Mixed: class {}, ObjectId: class {} };
  }
  return { Types: { ObjectId: class {} }, Schema, models: {}, model: jest.fn<AnyFn>() };
});

jest.unstable_mockModule('../src/helpers/controller-helper.js', () => controllerHelperMock());

jest.unstable_mockModule('../src/models/index.js', () => ({
  PersonalAccessToken: {},
  UserPreferences: {},
  Organization: {},
  User: {},
}));

jest.unstable_mockModule('../src/services/org-hierarchy-service.js', () => ({
  orgHierarchyService: { listDeletedTeams: (...a: unknown[]) => mockListDeletedTeams(...a) },
}));

jest.unstable_mockModule('../src/config/index.js', () => ({
  config: {
    organization: { deletedSummarySourceTimeoutMs: 3000 },
    pipeline: { serviceHost: 'pipeline', servicePort: 3000 },
    plugin: { serviceHost: 'plugin', servicePort: 3000 },
    compliance: { enabled: true, serviceHost: 'compliance', servicePort: 3000 },
    message: { enabled: true, serviceHost: 'message', servicePort: 3000 },
    opsCenter: { serviceHost: 'ops-center', servicePort: 3000 },
  },
}));

const { getDeletedSummary } = await import('../src/controllers/deleted-summary.js');
const { DELETED_SUMMARY_ROW_CAP } = await import('../src/services/deleted-summary.js');

function mockRes() {
  const res: any = { headers: {} as Record<string, string> };
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);
  res.setHeader = jest.fn((k: string, v: string) => { res.headers[k] = v; return res; });
  return res;
}

const AUTH = 'Bearer caller-token';
const member = (permissions: string[]): any => ({
  headers: { authorization: AUTH },
  user: { sub: 'u1', organizationId: ORG, role: 'member', permissions },
});
const superadmin = (): any => ({
  headers: { authorization: AUTH },
  user: { sub: 'root', organizationId: ORG, role: 'owner', isSuperAdmin: true, permissions: [] },
});

const EVERY_PERMISSION = [
  'pipelines:read', 'templates:read', 'plugins:read', 'compliance:read', 'messages:read',
  'dashboards:read', 'observability:read', 'org_settings:write',
];

/** Which list key + host each service path answers with. */
const SOURCES: Record<string, { host: string; key: string }> = {
  '/pipelines/deleted': { host: 'pipeline', key: 'pipelines' },
  '/pipeline-templates/deleted': { host: 'pipeline', key: 'templates' },
  '/plugins/deleted': { host: 'plugin', key: 'plugins' },
  '/compliance/rules/deleted': { host: 'compliance', key: 'rules' },
  '/compliance/policies/deleted': { host: 'compliance', key: 'policies' },
  '/messages/deleted': { host: 'message', key: 'messages' },
  '/dashboards/deleted': { host: 'ops-center', key: 'dashboards' },
  '/observability/alert-rules/deleted': { host: 'ops-center', key: 'rules' },
  '/observability/alert-destinations/deleted': { host: 'ops-center', key: 'destinations' },
};

const basePath = (path: string) => path.split('?')[0];
const query = (path: string) => new URLSearchParams(path.split('?')[1] ?? '');

/** Rows per source path; the default GET mock pages through them. */
let rowsByPath: Record<string, unknown[]>;
/** Per-path override of the whole answer. */
let answerByPath: Record<string, (path: string) => Promise<unknown>>;

function defaultGet(host: string, path: string): Promise<unknown> {
  const base = basePath(path);
  const src = SOURCES[base];
  if (!src) throw new Error(`unexpected GET ${path}`);
  expect(host).toBe(src.host);
  if (answerByPath[base]) return answerByPath[base](path);
  const rows = rowsByPath[base] ?? [];
  const q = query(path);
  const page = q.has('limit')
    ? rows.slice(Number(q.get('offset') ?? 0), Number(q.get('offset') ?? 0) + Number(q.get('limit')))
    : rows;
  return Promise.resolve({ statusCode: 200, body: { success: true, statusCode: 200, data: { [src.key]: page } }, headers: {} });
}

async function run(req: any) {
  const res = mockRes();
  await (getDeletedSummary as unknown as (req: any, res: any) => Promise<void>)(req, res);
  return res;
}
const body = (res: any) => res.json.mock.calls[0][0];
const entry = (res: any, resource: string) => body(res).data.resources.find((r: any) => r.resource === resource);
const resources = (res: any) => body(res).data.resources.map((r: any) => r.resource);

beforeEach(() => {
  mockGet.mockReset();
  mockGet.mockImplementation(defaultGet);
  mockListDeletedTeams.mockReset();
  mockListDeletedTeams.mockResolvedValue({ teams: [] });
  rowsByPath = {};
  answerByPath = {};
});

describe('GET /organization/deleted-summary — permission filtering', () => {
  it('a superadmin gets every resource, in the documented order', async () => {
    const res = await run(superadmin());
    expect(res.status).toHaveBeenCalledWith(200);
    expect(resources(res)).toEqual([
      'pipeline', 'template', 'plugin', 'compliance-rule', 'compliance-policy',
      'message', 'dashboard', 'alert-rule', 'alert-destination', 'team',
    ]);
  });

  it('a member holding every source permission gets every resource', async () => {
    const res = await run(member(EVERY_PERMISSION));
    expect(resources(res)).toHaveLength(10);
  });

  it('a member without compliance:read gets no compliance rows and the compliance service is never called', async () => {
    const res = await run(member(EVERY_PERMISSION.filter((p) => p !== 'compliance:read')));
    expect(resources(res)).not.toContain('compliance-rule');
    expect(resources(res)).not.toContain('compliance-policy');
    expect(mockGet.mock.calls.some(([host]) => host === 'compliance')).toBe(false);
  });

  it('each resource is gated by its own source permission', async () => {
    const cases: Array<[string, string[]]> = [
      ['pipelines:read', ['pipeline']],
      ['templates:read', ['template']],
      ['plugins:read', ['plugin']],
      ['compliance:read', ['compliance-rule', 'compliance-policy']],
      ['messages:read', ['message']],
      ['dashboards:read', ['dashboard']],
      ['observability:read', ['alert-rule', 'alert-destination']],
      ['org_settings:write', ['team']],
    ];
    for (const [permission, expected] of cases) {
      mockGet.mockClear();
      const res = await run(member([permission]));
      expect(resources(res)).toEqual(expected);
    }
  });

  it('a member with none of the permissions gets an empty list (200, not 403)', async () => {
    const res = await run(member([]));
    expect(res.status).toHaveBeenCalledWith(200);
    expect(body(res).data.resources).toEqual([]);
    expect(mockGet).not.toHaveBeenCalled();
    expect(mockListDeletedTeams).not.toHaveBeenCalled();
  });

  it('401s an unauthenticated caller and calls nothing', async () => {
    const res = await run({ headers: {} });
    expect(res.status).toHaveBeenCalledWith(401);
    expect(mockGet).not.toHaveBeenCalled();
  });

  it('400s a caller with no org', async () => {
    const res = await run({ headers: { authorization: AUTH }, user: { sub: 'u1', permissions: EVERY_PERMISSION } });
    expect(res.status).toHaveBeenCalledWith(400);
    expect(mockGet).not.toHaveBeenCalled();
  });

  it('omits a resource whose source answers 403 or 401', async () => {
    answerByPath['/plugins/deleted'] = async () => ({ statusCode: 403, body: { success: false }, headers: {} });
    answerByPath['/messages/deleted'] = async () => ({ statusCode: 401, body: { success: false }, headers: {} });
    const res = await run(superadmin());
    expect(resources(res)).not.toContain('plugin');
    expect(resources(res)).not.toContain('message');
    expect(entry(res, 'pipeline').status).toBe('ok');
  });

  it('omits compliance when compliance is disabled for the deployment', async () => {
    const cfg = (await import('../src/config/index.js')).config as any;
    cfg.compliance.enabled = false;
    try {
      const res = await run(superadmin());
      expect(resources(res)).not.toContain('compliance-rule');
      expect(mockGet.mock.calls.some(([host]) => host === 'compliance')).toBe(false);
    } finally {
      cfg.compliance.enabled = true;
    }
  });
});

describe('GET /organization/deleted-summary — failure isolation', () => {
  it('a source that times out / is unreachable is unavailable; the rest stay ok', async () => {
    answerByPath['/plugins/deleted'] = async () => { throw new Error('Request timeout after 3000ms'); };
    rowsByPath['/pipelines/deleted'] = [{ deletedAt: new Date().toISOString() }];
    const res = await run(superadmin());
    expect(res.status).toHaveBeenCalledWith(200);
    expect(entry(res, 'plugin')).toEqual({ resource: 'plugin', status: 'unavailable', count: 0, capped: false, soonestPurgeAt: null });
    expect(entry(res, 'pipeline')).toMatchObject({ status: 'ok', count: 1 });
    expect(body(res).data.resources.filter((r: any) => r.status === 'unavailable')).toHaveLength(1);
  });

  it('a 5xx is unavailable', async () => {
    answerByPath['/dashboards/deleted'] = async () => ({ statusCode: 503, body: {}, headers: {} });
    const res = await run(superadmin());
    expect(entry(res, 'dashboard').status).toBe('unavailable');
    expect(entry(res, 'alert-rule').status).toBe('ok');
  });

  it('a malformed 2xx body is unavailable', async () => {
    answerByPath['/compliance/rules/deleted'] = async () => ({ statusCode: 200, body: { data: { rules: 'nope' } }, headers: {} });
    answerByPath['/compliance/policies/deleted'] = async () => ({ statusCode: 200, body: 'garbage', headers: {} });
    const res = await run(superadmin());
    expect(entry(res, 'compliance-rule').status).toBe('unavailable');
    expect(entry(res, 'compliance-policy').status).toBe('unavailable');
  });

  it('a source that never answers is cut off by the per-source deadline', async () => {
    jest.useFakeTimers();
    try {
      answerByPath['/messages/deleted'] = (path) => new Promise((_resolve, reject) => {
        const call = mockGet.mock.calls.find(([, p]) => p === path)!;
        const signal: AbortSignal = call[2].signal;
        signal.addEventListener('abort', () => reject(new Error('aborted')));
      });
      const pending = run(superadmin());
      await jest.advanceTimersByTimeAsync(3000);
      const res = await pending;
      expect(entry(res, 'message').status).toBe('unavailable');
      expect(entry(res, 'pipeline').status).toBe('ok');
    } finally {
      jest.useRealTimers();
    }
  });

  it('a failing team read is unavailable, not a 500', async () => {
    mockListDeletedTeams.mockRejectedValue(new Error('mongo down'));
    const res = await run(superadmin());
    expect(res.status).toHaveBeenCalledWith(200);
    expect(entry(res, 'team').status).toBe('unavailable');
  });
});

describe('GET /organization/deleted-summary — counting and purge dates', () => {
  it('counts rows and takes the soonest purge date (purgeAfter wins over deletedAt + retention)', async () => {
    const now = Date.now();
    const deletedAt = new Date(now - 10 * DAY).toISOString(); // purges in ~20 days by retention
    const purgeSoon = new Date(now + 2 * DAY).toISOString();
    rowsByPath['/pipelines/deleted'] = [{ deletedAt }, { deletedAt: new Date(now).toISOString(), purgeAfter: purgeSoon }];
    // No purgeAfter on either: deletedAt + 30 days.
    rowsByPath['/plugins/deleted'] = [{ deletedAt }];
    const res = await run(superadmin());
    expect(entry(res, 'pipeline')).toEqual({ resource: 'pipeline', status: 'ok', count: 2, capped: false, soonestPurgeAt: purgeSoon });
    expect(entry(res, 'plugin').soonestPurgeAt).toBe(new Date(Date.parse(deletedAt) + 30 * DAY).toISOString());
    expect(entry(res, 'template')).toEqual({ resource: 'template', status: 'ok', count: 0, capped: false, soonestPurgeAt: null });
    expect(body(res).data.retentionDays).toBe(30);
  });

  it('reads snake_case purge_after / deleted_at too', async () => {
    const purgeAt = new Date(Date.now() + 5 * DAY).toISOString();
    rowsByPath['/dashboards/deleted'] = [{ deleted_at: new Date().toISOString(), purge_after: purgeAt }];
    const res = await run(superadmin());
    expect(entry(res, 'dashboard')).toMatchObject({ count: 1, soonestPurgeAt: purgeAt });
  });

  it('pages with the largest limit and stops at the cap, saying so', async () => {
    const rows = Array.from({ length: DELETED_SUMMARY_ROW_CAP + 50 }, () => ({ deletedAt: new Date().toISOString() }));
    rowsByPath['/messages/deleted'] = rows;
    const res = await run(superadmin());
    expect(entry(res, 'message')).toMatchObject({ status: 'ok', count: DELETED_SUMMARY_ROW_CAP, capped: true });
    const calls = mockGet.mock.calls.filter(([, p]) => basePath(p) === '/messages/deleted');
    // Pages of MAX_PAGE_LIMIT (200), the last trimmed so the total asked for is
    // cap + 1 (the +1 tells "exactly the cap" from "more").
    expect(calls.map(([, p]) => [query(p).get('limit'), query(p).get('offset')])).toEqual([
      ['200', '0'], ['200', '200'], [String(DELETED_SUMMARY_ROW_CAP + 1 - 400), '400'],
    ]);
  });

  it('exactly the cap is not capped', async () => {
    rowsByPath['/messages/deleted'] = Array.from({ length: DELETED_SUMMARY_ROW_CAP }, () => ({ deletedAt: new Date().toISOString() }));
    const res = await run(superadmin());
    expect(entry(res, 'message')).toMatchObject({ count: DELETED_SUMMARY_ROW_CAP, capped: false });
  });

  it('an unpaged source (ops-center) is fetched once and capped the same way', async () => {
    rowsByPath['/observability/alert-rules/deleted'] = Array.from({ length: DELETED_SUMMARY_ROW_CAP + 1 }, () => ({}));
    const res = await run(superadmin());
    const calls = mockGet.mock.calls.filter(([, p]) => basePath(p) === '/observability/alert-rules/deleted');
    expect(calls).toHaveLength(1);
    expect(calls[0][1]).toBe('/observability/alert-rules/deleted');
    expect(entry(res, 'alert-rule')).toMatchObject({ count: DELETED_SUMMARY_ROW_CAP, capped: true, soonestPurgeAt: null });
  });

  it('counts deleted teams locally from the caller\'s org', async () => {
    const purgeAfter = new Date(Date.now() + 3 * DAY);
    mockListDeletedTeams.mockResolvedValue({ teams: [{ orgId: 't1', deletedAt: new Date(), purgeAfter }, { orgId: 't2', deletedAt: new Date(), purgeAfter: new Date(Date.now() + 6 * DAY) }] });
    const res = await run(member(['org_settings:write']));
    expect(mockListDeletedTeams).toHaveBeenCalledWith(ORG, false);
    expect(entry(res, 'team')).toEqual({ resource: 'team', status: 'ok', count: 2, capped: false, soonestPurgeAt: purgeAfter.toISOString() });
  });
});

describe('GET /organization/deleted-summary — forwarding and response', () => {
  it('forwards the caller\'s own Authorization and org to every source, without retries', async () => {
    await run(superadmin());
    expect(mockGet).toHaveBeenCalledTimes(9);
    for (const [, , options] of mockGet.mock.calls) {
      expect(options.headers).toEqual(expect.objectContaining({ 'Authorization': AUTH, 'x-org-id': ORG }));
      expect(options.maxRetries).toBe(0);
      expect(options.signal).toBeDefined();
    }
  });

  it('is never cached', async () => {
    const res = await run(superadmin());
    expect(res.headers['Cache-Control']).toBe('private, no-store');
  });

  it('every entry has exactly the documented shape', async () => {
    const res = await run(superadmin());
    for (const r of body(res).data.resources) {
      expect(Object.keys(r).sort()).toEqual(['capped', 'count', 'resource', 'soonestPurgeAt', 'status']);
      expect(['ok', 'unavailable']).toContain(r.status);
      expect(typeof r.count).toBe('number');
      expect(typeof r.capped).toBe('boolean');
    }
    expect(Object.keys(body(res).data).sort()).toEqual(['resources', 'retentionDays']);
  });
});
