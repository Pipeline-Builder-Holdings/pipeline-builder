// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Silence ownership (list + expire) for non-sysadmins.
 *
 * Regression: ownership used to be "any `org_id` matcher whose value equals my
 * org", ignoring isEqual / isRegex. A sysadmin silence `org_id!="org-a"`
 * (silence everyone EXCEPT org-a) therefore showed up in org-a's list and an
 * org-a member could expire it — un-silencing every other tenant.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';

type Matcher = { name: string; value: string; isRegex: boolean; isEqual: boolean };
type Silence = { id: string; matchers: Matcher[] };

const mockListSilences = jest.fn<() => Promise<Silence[]>>();
const mockDeleteSilence = jest.fn<(id: string) => Promise<void>>();
const mockListAlerts = jest.fn<(orgId?: string) => Promise<Array<{ labels: Record<string, string> }>>>();

jest.unstable_mockModule('../src/observability/alertmanager-client.js', () => ({
  listSilences: () => mockListSilences(),
  deleteSilence: (id: string) => mockDeleteSilence(id),
  listAlerts: (orgId?: string) => mockListAlerts(orgId),
  createSilence: jest.fn(async () => ({ silenceID: 'new' })),
}));
jest.unstable_mockModule('../src/helpers/audit.js', () => ({ audit: jest.fn() }));

const { observabilityAlerts, observabilitySilencesList, observabilitySilenceDelete, observabilitySilenceCreate } = await import('../src/observability/controller.js');
const { makeRes } = await import('./helpers/pglite-controller.js');

const m = (value: string, over: Partial<Matcher> = {}): Matcher => ({ name: 'org_id', value, isRegex: false, isEqual: true, ...over });

const TENANCY_ORG: Matcher = { name: 'tenancy', value: 'org', isRegex: false, isEqual: true };
const OWN: Silence = { id: 's-own', matchers: [m('org-a'), TENANCY_ORG, { name: 'alertname', value: 'X', isRegex: false, isEqual: true }] };
// An OPERATOR silence on a platform alert that happens to carry org-a's org_id
// (e.g. ReportingIngestInvalidTimeDropped is `tenancy: platform` + `by (org_id)`).
// No `tenancy="org"` matcher, so it also mutes operator alerts — not org-a's to see or expire.
const OPERATOR_ON_ORG: Silence = { id: 's-op', matchers: [m('org-a'), { name: 'alertname', value: 'ReportingIngestInvalidTimeDropped', isRegex: false, isEqual: true }] };
const NEGATED: Silence = { id: 's-neg', matchers: [m('org-a', { isEqual: false })] };
const REGEX: Silence = { id: 's-re', matchers: [m('org-a', { isRegex: true })] };
const OTHER: Silence = { id: 's-b', matchers: [m('org-b')] };

const req = (over: Record<string, unknown> = {}) => ({
  method: 'GET',
  headers: {},
  params: {},
  query: {},
  body: undefined,
  user: { sub: 'u-a', organizationId: 'org-a', role: 'admin' },
  ...over,
});

beforeEach(() => {
  mockListSilences.mockReset().mockResolvedValue([OWN, NEGATED, REGEX, OTHER, OPERATOR_ON_ORG]);
  mockDeleteSilence.mockReset().mockResolvedValue(undefined);
});

describe('silence ownership for a non-sysadmin', () => {
  it('lists only silences with a positive, literal org_id matcher for the caller', async () => {
    const res = makeRes();
    await observabilitySilencesList(req() as never, res as never);
    expect(res.statusCode).toBe(200);
    expect((res.body?.data?.silences as Silence[]).map((s) => s.id)).toEqual(['s-own']);
  });

  it.each([
    ['a negated org_id matcher (org_id!="org-a" — silences every OTHER tenant)', 's-neg'],
    ['a regex org_id matcher', 's-re'],
    ['another org\'s silence', 's-b'],
    ['an operator silence that mutes platform alerts labelled with the caller\'s org_id (no tenancy="org")', 's-op'],
  ])('cannot expire %s — answered 404 like an unknown id, so a foreign silence id does not leak', async (_label, id) => {
    const res = makeRes();
    await observabilitySilenceDelete(req({ method: 'DELETE', params: { id } }) as never, res as never);
    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual((await (async () => {
      const unknown = makeRes();
      await observabilitySilenceDelete(req({ method: 'DELETE', params: { id: 's-missing' } }) as never, unknown as never);
      return unknown.body;
    })()));
    expect(mockDeleteSilence).not.toHaveBeenCalled();
  });

  it('can expire its own silence', async () => {
    const res = makeRes();
    await observabilitySilenceDelete(req({ method: 'DELETE', params: { id: 's-own' } }) as never, res as never);
    expect(res.statusCode).toBeLessThan(300);
    expect(mockDeleteSilence).toHaveBeenCalledWith('s-own');
  });
});

describe('silence creation for a non-sysadmin', () => {
  // A second org_id matcher naming ANOTHER org made the silence "owned" by that
  // org too: it appeared in org-b's list and org-b could expire it.
  it('refuses a foreign org_id matcher anywhere in the list, not only the first', async () => {
    const res = makeRes();
    await observabilitySilenceCreate(req({
      method: 'POST',
      body: {
        matchers: [{ name: 'org_id', value: 'org-a' }, { name: 'org_id', value: 'org-b' }],
        durationMs: 60_000,
        comment: 'maintenance',
      },
    }) as never, res as never);
    expect(res.statusCode).toBe(403);
  });

  // `org_id="org-a"` alone also matched PLATFORM alerts carrying org-a's org_id
  // (`tenancy: platform` rules aggregated `by (org_id)`), so an org member could
  // mute the operators' own alert about their org. The silence is pinned to
  // org-routed alerts with `tenancy="org"`.
  it('pins the silence to org-routed alerts (tenancy="org"), so it can never mute a platform alert', async () => {
    const create = (await import('../src/observability/alertmanager-client.js')).createSilence as unknown as jest.Mock;
    create.mockClear();
    const res = makeRes();
    await observabilitySilenceCreate(req({
      method: 'POST',
      body: { matchers: [{ name: 'alertname', value: 'X' }], durationMs: 60_000, comment: 'maintenance' },
    }) as never, res as never);
    expect(res.statusCode).toBe(201);
    const sent = (create.mock.calls[0][0] as { matchers: Matcher[] }).matchers;
    expect(sent).toEqual(expect.arrayContaining([
      { name: 'org_id', value: 'org-a', isRegex: false, isEqual: true },
      { name: 'tenancy', value: 'org', isRegex: false, isEqual: true },
    ]));
  });

  it('refuses a tenancy matcher other than "org"', async () => {
    const res = makeRes();
    await observabilitySilenceCreate(req({
      method: 'POST',
      body: { matchers: [{ name: 'tenancy', value: 'platform' }], durationMs: 60_000, comment: 'maintenance' },
    }) as never, res as never);
    expect(res.statusCode).toBe(403);
  });

  it('refuses an unbounded matcher list', async () => {
    const res = makeRes();
    await observabilitySilenceCreate(req({
      method: 'POST',
      body: { matchers: Array.from({ length: 500 }, (_, i) => ({ name: `l${i}`, value: 'v' })), durationMs: 60_000, comment: 'c' },
    }) as never, res as never);
    expect(res.statusCode).toBe(400);
  });
});

describe('alert listing for a non-sysadmin', () => {
  // Alertmanager holds every tenant's alerts AND the platform's own (no org_id).
  const ALERTS: Array<{ labels: Record<string, string> }> = [
    { labels: { alertname: 'TenantA', org_id: 'org-a', tenancy: 'org' } },
    { labels: { alertname: 'PlatformDiskFull' } },
    // An operator alert that carries org-a's org_id but routes to the ops team.
    { labels: { alertname: 'ReportingIngestInvalidTimeDropped', org_id: 'org-a', tenancy: 'platform' } },
  ];
  beforeEach(() => { mockListAlerts.mockReset().mockResolvedValue(ALERTS); });

  it('shows a member only its own org\'s alerts', async () => {
    const res = makeRes();
    await observabilityAlerts(req() as never, res as never);
    expect(mockListAlerts).toHaveBeenCalledWith('org-a');
    expect((res.body?.data?.alerts as typeof ALERTS).map((a) => a.labels.alertname)).toEqual(['TenantA']);
  });

  it('never shows a member a platform (tenancy!="org") alert that merely carries its org_id', async () => {
    const res = makeRes();
    await observabilityAlerts(req() as never, res as never);
    expect((res.body?.data?.alerts as typeof ALERTS).map((a) => a.labels.alertname)).not.toContain('ReportingIngestInvalidTimeDropped');
  });

  it('shows a caller with no organization nothing — never the fleet-wide (no org_id) alerts', async () => {
    const res = makeRes();
    await observabilityAlerts(req({ user: { sub: 'u-x', role: 'member' } }) as never, res as never);
    expect(res.statusCode).toBe(200);
    expect(res.body?.data?.alerts).toEqual([]);
    expect(mockListAlerts).not.toHaveBeenCalled();
  });
});

describe('silence id', () => {
  // `encodeURIComponent` leaves `.` alone, so `..` became `/api/v2/silence/..`,
  // which URL normalisation turns into a DELETE on `/api/v2/`.
  it.each(['..', '.', 'a.b'])('refuses %p before it reaches the Alertmanager path (sysadmin path, no ownership lookup)', async (id) => {
    const res = makeRes();
    await observabilitySilenceDelete(req({
      method: 'DELETE',
      params: { id },
      user: { sub: 'root', organizationId: 'system', role: 'admin', isSuperAdmin: true },
    }) as never, res as never);
    expect(res.statusCode).toBe(400);
    expect(mockDeleteSilence).not.toHaveBeenCalled();
  });
});

describe('expiring a silence Alertmanager does not hold', () => {
  // A sysadmin skips the ownership lookup, so an unknown (or already-collected)
  // id reaches Alertmanager, which answers 404. That is the caller's miss, not
  // the "Upstream rejected query (catalog bug)" 500 every other 4xx means.
  it('answers 404 for a sysadmin, not a 500', async () => {
    mockDeleteSilence.mockRejectedValueOnce({ kind: 'upstream-4xx', status: 404, message: 'silence not found' });
    const res = makeRes();
    await observabilitySilenceDelete(req({
      method: 'DELETE',
      params: { id: 'gone' },
      user: { sub: 'root', organizationId: 'system', role: 'admin', isSuperAdmin: true },
    }) as never, res as never);
    expect(res.statusCode).toBe(404);
  });
});
