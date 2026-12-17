// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The platform read tools (plan Phase 4f): list_compliance_rules, my_requests,
 * toolchain_releases, recent_changes, usage_spend.
 *
 * Per tool: the routes it reads (GET only, never the operator console or the
 * billing-only own-usage route), the allowlisted shape, the masking of text
 * someone else wrote (secrets built in code), no personal data (no emails, IPs,
 * user agents, session ids, user ids), the cross-org drop for a caller the
 * services do not pin, switched-off services, and a structured `unavailable`
 * per leg — never a throw.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { stubModule } from '@pipeline-builder/api-core/testing';

import type { ToolMeta } from '../src/services/tool-deps.js';

jest.unstable_mockModule('@pipeline-builder/ai-core', () => stubModule('@pipeline-builder/ai-core', {
  tool: (def: unknown) => def,
}));

const { platformReadTools, platformReadToolMeta } = await import('../src/services/tools/platform-reads.js');
const { DownstreamError, PeerTransportError } = await import('../src/services/downstream-error.js');
const { SYSTEM_ORG_ID } = await import('@pipeline-builder/api-core');

const ORG = 'org-own';
const PARENT = 'org-parent';
const OTHER = 'org-other';
/** A secret-shaped value, built in code (never a literal key-shaped string). */
const SECRET = 'x'.repeat(24);
const withSecret = (text: string) => `${text} password=${SECRET}`;

type Client = { get: jest.Mock<AnyFn>; post: jest.Mock<AnyFn> };
const client = (): Client => ({ get: jest.fn<AnyFn>(), post: jest.fn<AnyFn>() });

let compliance: Client;
let plugin: Client;
let platform: Client;
let quota: Client;
let billing: Client;
let profile: Record<string, unknown>;

beforeEach(() => {
  compliance = client();
  plugin = client();
  platform = client();
  quota = client();
  billing = client();
  profile = {
    role: 'member',
    tier: 'pro',
    features: [],
    permissions: [],
    isSuperAdmin: false,
    parentOrgId: PARENT,
    askEnabled: true,
    platformModelEnabled: true,
    billingEnabled: true,
  };
});

type Exec = (input: Record<string, unknown>) => Promise<Record<string, unknown>>;
function run(name: string, input: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const deps = { orgId: ORG, compliance, plugin, platform, quota, billing, profile } as never;
  const tools = platformReadTools(deps) as unknown as Record<string, { execute: Exec }>;
  return tools[name]!.execute(input);
}

/** Route a client's GETs by path prefix; an unrouted path rejects 404. */
function route(c: Client, table: Record<string, unknown>) {
  c.get.mockImplementation(async (path: unknown) => {
    const p = String(path);
    const key = Object.keys(table).sort((a, b) => b.length - a.length).find((k) => p.startsWith(k));
    if (key === undefined) throw new DownstreamError(`GET ${p} -> 404`, 404);
    const v = table[key];
    if (v instanceof Error) throw v;
    return v;
  });
}

const allClients = () => [compliance, plugin, platform, quota, billing];
const paths = (c: Client) => c.get.mock.calls.map((a) => String(a[0]));
const text = (v: unknown) => JSON.stringify(v);

describe('platformReadToolMeta', () => {
  const meta: Readonly<Record<string, ToolMeta>> = platformReadToolMeta;

  it('declares requires/scope for every tool and nothing else', () => {
    const tools = Object.keys(platformReadTools({ orgId: ORG, compliance, plugin, platform, quota, billing, profile } as never));
    expect(Object.keys(meta).sort()).toEqual(tools.sort());
    for (const name of tools) expect(meta[name]!.scope).toBeDefined();
    // Compliance has no instance switch: its tools are gated by permission alone.
    expect(meta.list_compliance_rules).toEqual({ requires: { permission: 'compliance:read' }, scope: 'own-and-parent' });
    expect(meta.toolchain_releases!.requires).toEqual({ permission: 'pipelines:read' });
    expect(meta.recent_changes!.requires).toEqual({ permission: 'audit:read' });
    // BILLING_DISABLED hides usage_spend (check_quota_headroom still answers quotas).
    expect(meta.usage_spend!.requires).toEqual({ permission: 'quotas:read', service: 'billing' });
    expect(meta.my_requests!.requires).toBeUndefined();
  });

  it('every description is at most 600 characters', () => {
    const tools = platformReadTools({ orgId: ORG, compliance, plugin, platform, quota, billing, profile } as never) as unknown as Record<string, { description: string }>;
    for (const [name, t] of Object.entries(tools)) expect([name, t.description.length <= 600]).toEqual([name, true]);
  });
});

describe('list_compliance_rules', () => {
  const rule = (over: Record<string, unknown>) => ({
    id: 'r1',
    orgId: ORG,
    name: 'no-latest',
    target: 'pipeline',
    severity: 'error',
    scope: 'org',
    priority: 5,
    isActive: true,
    tags: ['a'],
    field: 'image',
    operator: 'notContains',
    value: 'latest',
    description: withSecret('Images must be pinned.'),
    createdBy: 'user-1',
    updatedBy: 'user-2',
    deletedBy: null,
    ...over,
  });

  it('reads the org rules and the published catalog (name filter encoded) and shapes them', async () => {
    route(compliance, {
      '/compliance/rules': { data: { rules: [rule({}), rule({ id: 'r2', orgId: PARENT, inherited: true, sourceOrgName: 'Parent' }), rule({ id: 'r3', orgId: SYSTEM_ORG_ID, scope: 'published', policyInactive: true })], pagination: { hasMore: true } } },
      '/compliance/published-rules': { data: { rules: [{ id: 'p1', orgId: SYSTEM_ORG_ID, name: 'cis-1', target: 'plugin', severity: 'warning', subscribed: true, conditions: [{ field: 'a', operator: 'eq', value: 1 }, { field: 'b', operator: 'eq', value: 2 }], conditionMode: 'any' }] } },
    });
    const out = await run('list_compliance_rules', { search: 'a&b' });
    expect(paths(compliance)).toEqual([
      '/compliance/rules?limit=20&sortBy=priority&sortOrder=desc&name=a%26b',
      '/compliance/published-rules?limit=20&name=a%26b',
    ]);
    const rules = out.rules as { rows: Record<string, unknown>[]; hasMore: boolean };
    expect(rules.hasMore).toBe(true);
    expect(rules.rows.map((r) => r.id)).toEqual(['r1', 'r2', 'r3']);
    expect(rules.rows[0]).toMatchObject({ name: 'no-latest', enforced: true, checks: 'image notContains "latest"', link: '/dashboard/compliance?view=rules' });
    expect(rules.rows[1]).toMatchObject({ inherited: true, sourceOrgName: 'Parent' });
    expect(rules.rows[2]!.enforced).toBe(false);
    // Allowlisted: no author ids, no raw orgId.
    for (const r of rules.rows) {
      expect(r).not.toHaveProperty('createdBy');
      expect(r).not.toHaveProperty('updatedBy');
      expect(r).not.toHaveProperty('orgId');
    }
    const catalog = out.publishedCatalog as { rows: Record<string, unknown>[] };
    expect(catalog.rows[0]).toMatchObject({ id: 'p1', subscribed: true, checks: 'a eq 1 OR b eq 2' });
  });

  it('masks a secret in a rule description', async () => {
    route(compliance, { '/compliance/rules': { data: { rules: [rule({})] } }, '/compliance/published-rules': { data: { rules: [] } } });
    const out = await run('list_compliance_rules');
    expect(text(out)).not.toContain(SECRET);
    expect(text(out)).toContain('Images must be pinned.');
  });

  it('drops rules of an org outside own + parent + system (a superadmin caller)', async () => {
    profile.isSuperAdmin = true;
    route(compliance, {
      '/compliance/rules': { data: { rules: [rule({}), rule({ id: 'foreign', orgId: OTHER })] } },
      '/compliance/published-rules': { data: { rules: [{ id: 'p-foreign', orgId: OTHER, name: 'x' }, { id: 'p1', orgId: SYSTEM_ORG_ID, name: 'y' }] } },
    });
    const out = await run('list_compliance_rules');
    expect((out.rules as { rows: { id: string }[] }).rows.map((r) => r.id)).toEqual(['r1']);
    expect((out.publishedCatalog as { rows: { id: string }[] }).rows.map((r) => r.id)).toEqual(['p1']);
  });

  it('a refused leg is a structured unavailable beside the other', async () => {
    route(compliance, {
      '/compliance/rules': new DownstreamError('GET /compliance/rules -> 403', 403, 'INSUFFICIENT_PERMISSIONS', { permission: 'compliance:read' }),
      '/compliance/published-rules': { data: { rules: [] } },
    });
    const out = await run('list_compliance_rules');
    expect(out.rules).toEqual({ unavailable: expect.objectContaining({ kind: 'forbidden', permission: 'compliance:read' }) });
    expect(out.publishedCatalog).toMatchObject({ rows: [] });
  });
});

describe('my_requests', () => {
  const exemptions = {
    data: {
      exemptions: [
        { id: 'e1', orgId: ORG, ruleId: 'r1', entityType: 'pipeline', entityId: 'p1', entityName: 'api', reason: withSecret('needs latest'), status: 'rejected', rejectionReason: withSecret('no'), approvedBy: 'user-approver', createdBy: 'user-requester', updatedBy: 'user-approver', createdAt: '2026-12-01T00:00:00Z' },
        { id: 'e-foreign', orgId: OTHER, ruleId: 'r9', entityType: 'plugin', entityId: 'p9', reason: 'other tenant', status: 'pending', createdBy: 'user-x' },
      ],
    },
  };
  const installs = {
    data: {
      installs: [
        { id: 'i1', publisherHandle: 'acme', name: 'lint', status: 'pending_approval', inherited: false, installedBy: 'user-a', createdAt: '2026-12-02T00:00:00Z' },
        { id: 'i2', publisherHandle: 'acme', name: 'scan', status: 'active', inherited: false, versionPolicy: 'pinned', pinnedVersion: '1.0.0', pendingChange: { version: '2.0.0', versionPolicy: 'pinned', requestedBy: 'user-b', requestedAt: '2026-12-03T00:00:00Z', note: withSecret('upgrade') } },
        { id: 'i3', publisherHandle: 'acme', name: 'old', status: 'denied', inherited: false, approvedBy: 'user-c', decidedAt: '2026-12-04T00:00:00Z' },
        { id: 'i4', publisherHandle: 'acme', name: 'quiet', status: 'active', inherited: false, pendingChange: null },
        { id: 'i5', publisherHandle: 'parent', name: 'theirs', status: 'pending_approval', inherited: true },
      ],
    },
  };
  const publish = {
    data: {
      requests: [
        { id: 'q1', kind: 'new_version', status: 'rejected', listingName: 'lint', version: '1.1.0', submittedBy: 'user-d', submittedOrgId: ORG, decidedBy: 'user-moderator', decidedAt: '2026-12-05T00:00:00Z', reason: withSecret('fails smoke test'), payload: { claimantEmailHash: 'h' } },
        { id: 'q2', kind: 'new_listing', status: 'approved', submittedOrgId: ORG, autoRuleId: 'rule-1', decidedAt: '2026-12-06T00:00:00Z' },
      ],
      nextCursor: 'c2',
    },
  };

  it('reads the three request sources (installs via /plugins/installs, not the approvers\' queue)', async () => {
    route(compliance, { '/compliance/exemptions': exemptions });
    route(plugin, { '/plugins/installs': installs, '/plugins/publish-requests': publish });
    const out = await run('my_requests');
    expect(paths(compliance)).toEqual(['/compliance/exemptions?limit=20']);
    expect(paths(plugin).sort()).toEqual(['/plugins/installs', '/plugins/publish-requests?limit=20']);
    expect(paths(plugin)).not.toContain('/plugins/installs/change-requests');

    const ex = (out.exemptions as { rows: Record<string, unknown>[] }).rows;
    expect(ex.map((r) => r.id)).toEqual(['e1']);
    expect(ex[0]).toMatchObject({ status: 'rejected', decider: expect.stringContaining('compliance:write'), link: '/dashboard/compliance?view=exemptions' });
    expect(ex[0]!.decisionNote).toContain('no');

    const inst = (out.installs as { rows: Record<string, unknown>[] }).rows;
    expect(inst.map((r) => r.installId)).toEqual(['i1', 'i2', 'i3']);
    expect(inst[1]).toMatchObject({ request: 'change', status: 'pending', requested: { version: '2.0.0', versionPolicy: 'pinned' } });
    expect(inst[2]).toMatchObject({ request: 'install', status: 'denied', decidedAt: '2026-12-04T00:00:00Z', decider: expect.stringContaining('plugin_installs:manage') });

    const pub = out.publishRequests as { rows: Record<string, unknown>[]; hasMore: boolean };
    expect(pub.rows.map((r) => r.id)).toEqual(['q1', 'q2']);
    expect(pub.hasMore).toBe(true);
    expect(pub.rows[0]).toMatchObject({ decider: 'platform moderation (the system organization)' });
    expect(pub.rows[1]).toMatchObject({ decider: 'an auto-approval rule' });
  });

  it('masks secrets in notes and names no person (no user ids anywhere)', async () => {
    route(compliance, { '/compliance/exemptions': exemptions });
    route(plugin, { '/plugins/installs': installs, '/plugins/publish-requests': publish });
    const out = text(await run('my_requests'));
    expect(out).not.toContain(SECRET);
    for (const id of ['user-approver', 'user-requester', 'user-a', 'user-b', 'user-c', 'user-d', 'user-moderator', 'claimantEmailHash']) {
      expect(out).not.toContain(id);
    }
    expect(out).not.toContain('other tenant');
  });

  it('keeps every request on the org\'s publisher, including ones the platform filed on it (an advisory)', async () => {
    route(plugin, {
      '/plugins/publish-requests': {
        data: {
          requests: [
            { id: 'own', kind: 'new_version', status: 'pending', submittedOrgId: ORG },
            { id: 'filed-by-platform', kind: 'advisory', status: 'pending', submittedOrgId: SYSTEM_ORG_ID },
            { id: 'anonymous-submission', kind: 'submission', status: 'pending', submittedOrgId: null },
          ],
          nextCursor: null,
        },
      },
    });
    const out = await run('my_requests', { kind: 'publish' });
    const pub = out.publishRequests as { rows: { id: string }[]; hasMore: boolean };
    expect(pub.rows.map((r) => r.id)).toEqual(['own', 'filed-by-platform', 'anonymous-submission']);
    expect(pub.hasMore).toBe(false);
  });

  it('says when there are more exemptions than it listed', async () => {
    route(compliance, { '/compliance/exemptions': { data: { exemptions: [exemptions.data.exemptions[0]], pagination: { hasMore: true } } } });
    const out = await run('my_requests', { kind: 'exemption' });
    expect(out.exemptions).toMatchObject({ hasMore: true });
  });

  it('says when there are more install requests than it listed (the route returns them all, unpaged)', async () => {
    const many = Array.from({ length: 25 }, (_, i) => ({ id: `i${i}`, publisherHandle: 'acme', name: `p${i}`, status: 'pending_approval', inherited: false }));
    route(plugin, { '/plugins/installs': { data: { installs: many } } });
    const out = await run('my_requests', { kind: 'install' });
    expect(out.installs).toMatchObject({ hasMore: true });
    route(plugin, { '/plugins/installs': installs });
    expect((await run('my_requests', { kind: 'install' })).installs).toMatchObject({ hasMore: false });
  });

  it('kind narrows to one source', async () => {
    route(plugin, { '/plugins/publish-requests': publish });
    const out = await run('my_requests', { kind: 'publish' });
    expect(Object.keys(out)).toEqual(['publishRequests']);
    expect(compliance.get).not.toHaveBeenCalled();
    expect(paths(plugin)).toEqual(['/plugins/publish-requests?limit=20']);
  });

  it('install decisions say no reason is recorded, so a rejection is never given an invented reason', async () => {
    route(plugin, { '/plugins/installs': installs });
    const out = await run('my_requests', { kind: 'install' });
    const inst = (out.installs as { rows: Record<string, unknown>[] }).rows;
    const denied = inst.find((r) => r.installId === 'i3')!;
    expect(denied.decisionNote).toBeNull();
    expect(String(denied.note)).toMatch(/no reason/i);
    expect(String(denied.note)).toMatch(/approver/i);
    // A pending request has nothing decided yet, so no note.
    expect(inst.find((r) => r.installId === 'i1')).not.toHaveProperty('note');
  });

  it('a forbidden leg does not sink the others', async () => {
    route(compliance, { '/compliance/exemptions': exemptions });
    route(plugin, {
      '/plugins/installs': installs,
      '/plugins/publish-requests': new DownstreamError('GET -> 403', 403, 'INSUFFICIENT_PERMISSIONS', { permission: 'plugins:read' }),
    });
    const out = await run('my_requests');
    expect((out.exemptions as { rows: unknown[] }).rows).toHaveLength(1);
    expect(out.publishRequests).toEqual({ unavailable: expect.objectContaining({ kind: 'forbidden', permission: 'plugins:read' }) });
    expect((out.installs as { rows: unknown[] }).rows).toHaveLength(3);
  });
});

describe('toolchain_releases', () => {
  const panel = {
    data: {
      effective: { releaseVersion: '3.1.0', resolvedVia: 'org-default' },
      orgDefault: { releaseVersion: '3.1.0', setBy: 'user-setter', setAt: '2026-11-01T00:00:00Z', reason: withSecret('stay put') },
      inheritedFrom: null,
      canary: { member: false, releaseVersion: null, effective: false },
      platformDefault: '3.2.0',
      counts: { pipelines: 7, pinned: 2, behind: 5 },
      pinnedReleases: [{ releaseVersion: '3.0.0', pipelines: 2 }],
    },
  };
  const eligible = {
    data: {
      platformDefault: '3.2.0',
      releases: [{ releaseVersion: '3.2.0', status: 'default', relation: 'current', toolchain: { pipelineManager: '1.0.0', awsCdk: '2.170.0', cdkAssets: '3.0.0', node: '22.11.0', extra: 'x' }, releaseNotes: withSecret('Bumps CDK.'), scan: { scannedAt: null, criticalFixable: 1, highFixable: 0, kev: 0 } }],
      retiredInUse: [{ releaseVersion: '3.0.0', status: 'deprecated', relation: 'older', toolchain: {}, releaseNotes: null, scan: {} }],
    },
  };

  it('reads the org panel and eligible releases — never the operator console', async () => {
    route(plugin, { '/plugins/toolchain/org-default': panel, '/plugins/toolchain/eligible': eligible });
    const out = await run('toolchain_releases');
    expect(paths(plugin).sort()).toEqual(['/plugins/toolchain/eligible', '/plugins/toolchain/org-default']);
    expect(paths(plugin).some((p) => p.includes('/releases'))).toBe(false);
    expect(out.organization).toMatchObject({
      effective: { releaseVersion: '3.1.0', resolvedVia: 'org-default' },
      orgDefault: { releaseVersion: '3.1.0', setAt: '2026-11-01T00:00:00Z' },
      inheritedFromParent: false,
      platformDefault: '3.2.0',
      pipelines: { pipelines: 7, pinned: 2, behind: 5 },
    });
    const e = out.eligible as { releases: Record<string, unknown>[]; retiredInUse: unknown[] };
    expect(e.releases[0]!.toolchain).toEqual({ pipelineManager: '1.0.0', awsCdk: '2.170.0', cdkAssets: '3.0.0', node: '22.11.0' });
    expect(e.retiredInUse).toHaveLength(1);
    expect(out.link).toBe('/dashboard/settings?tab=organization&section=pipelines');
    const t = text(out);
    expect(t).not.toContain(SECRET);
    expect(t).not.toContain('user-setter');
  });

  it('an unreachable leg is unavailable, the other still answers', async () => {
    route(plugin, { '/plugins/toolchain/org-default': new PeerTransportError('GET -> unreachable', 'unreachable'), '/plugins/toolchain/eligible': eligible });
    const out = await run('toolchain_releases');
    expect(out.organization).toEqual({ unavailable: expect.objectContaining({ kind: 'unreachable' }) });
    expect((out.eligible as { releases: unknown[] }).releases).toHaveLength(1);
  });
});

describe('recent_changes', () => {
  const event = (over: Record<string, unknown>) => ({
    action: 'pipeline.update',
    actorId: 'user-actor',
    actorEmail: 'actor@example.com',
    actorRole: 'admin',
    orgId: ORG,
    targetType: 'pipeline',
    targetId: 'p1',
    outcome: 'success',
    ip: '203.0.113.9',
    userAgent: 'Mozilla/5.0',
    requestId: 'req-1',
    traceId: 'trace-1',
    hash: 'h',
    seq: 4,
    prevHash: 'g',
    idempotencyKey: 'k',
    details: { field: 'stages', by: 'someone@example.com', sessionId: 'sess-1', nested: { apiToken: 'tok', note: withSecret('rotated') }, from: '198.51.100.4' },
    createdAt: '2026-12-10T00:00:00Z',
    ...over,
  });

  it('reads both trails, pinned to the caller org, with the filters encoded', async () => {
    route(platform, { '/audit': { data: { events: [event({})], pagination: { hasMore: false } } } });
    route(compliance, { '/compliance/audit': { data: { entries: [] } } });
    await run('recent_changes', { entity: 'pipeline', id: 'p1' });
    // `affectedOrgId`: the org an event AFFECTED (always stored — the chain key), the
    // same key the rows are kept by. `orgId=` would be the ACTOR's org for a
    // superadmin, missing another org's actions on this one.
    expect(paths(platform)).toEqual([`/audit?limit=20&affectedOrgId=${ORG}&targetType=pipeline&targetId=p1`]);
    expect(paths(compliance)).toEqual(['/compliance/audit?limit=100&target=pipeline']);
  });

  it('who/what/when only: no emails, IPs, user agents, session or user ids; secrets masked', async () => {
    route(platform, { '/audit': { data: { events: [event({}), event({ action: 'org.member.add', targetType: 'user', targetId: 'user-victim', actorId: 'system', actorRole: undefined, impersonatorId: 'sa-1' })] } } });
    route(compliance, { '/compliance/audit': { data: { entries: [] } } });
    const out = await run('recent_changes');
    const rows = (out.platformEvents as { rows: Record<string, unknown>[] }).rows;
    expect(rows[0]).toMatchObject({ action: 'pipeline.update', targetType: 'pipeline', targetId: 'p1', outcome: 'success', at: '2026-12-10T00:00:00Z', who: { actor: 'person', role: 'admin', impersonated: false }, link: '/dashboard/pipelines/p1' });
    expect(rows[1]).toMatchObject({ who: { actor: 'system', role: null, impersonated: true } });
    expect(rows[1]).not.toHaveProperty('targetId');
    const t = text(out);
    for (const leaked of ['example.com', '203.0.113.9', '198.51.100.4', 'Mozilla', 'sess-1', 'user-actor', 'user-victim', 'sa-1', 'req-1', 'trace-1', 'tok', 'idempotencyKey', SECRET]) {
      expect([leaked, t.includes(leaked)]).toEqual([leaked, false]);
    }
    expect(rows[0]!.details).toContain('stages');
  });

  it('drops events and checks of another org (a superadmin is not pinned by the route)', async () => {
    profile.isSuperAdmin = true;
    route(platform, { '/audit': { data: { events: [event({}), event({ orgId: OTHER, targetId: 'foreign' }), event({ orgId: OTHER, affectedOrgId: ORG, targetId: 'on-us' })] } } });
    route(compliance, { '/compliance/audit': { data: { entries: [{ orgId: OTHER, entityId: 'x', result: 'block' }, { orgId: ORG, userId: 'user-checker', target: 'plugin', action: 'upload', entityId: 'pl1', entityName: 'lint', result: 'block', ruleCount: 3, violations: [{ ruleName: 'r', severity: 'error', message: withSecret('bad'), actualValue: SECRET }], createdAt: '2026-12-11T00:00:00Z' }] } } });
    const out = await run('recent_changes');
    expect((out.platformEvents as { rows: { targetId: string }[] }).rows.map((r) => r.targetId)).toEqual(['p1', 'on-us']);
    const checks = (out.complianceChecks as { rows: Record<string, unknown>[] }).rows;
    expect(checks).toHaveLength(1);
    expect(checks[0]).toMatchObject({ entityId: 'pl1', result: 'block', violationCount: 1, link: '/dashboard/plugins' });
    expect(text(checks)).not.toContain('user-checker');
    expect(text(checks)).not.toContain(SECRET);
  });

  it('drops a person from audit details at any depth: user-id keys, IP keys, IPv4/IPv6 and email values', async () => {
    const details = {
      listing: 'acme/lint',
      requestedBy: 'user-requester',
      to: { versionPolicy: 'pinned', invitedBy: 'user-inviter', deeper: { newOwnerId: 'user-owner', serviceAccountId: 'sa-9', members: 3 } },
      clientIpHash: 'iphash-1',
      remote_ip: 'rip-1',
      membership: 'kept-membership',
      note: 'from 2001:db8::7 and fe80::1%eth0 and 2001:0db8:0000:0000:0000:ff00:0042:8329, mail bob@example.org',
      at: '2026-12-10T12:30:45.000Z',
    };
    route(platform, { '/audit': { data: { events: [event({ details })] } } });
    route(compliance, { '/compliance/audit': { data: { entries: [] } } });
    const out = await run('recent_changes');
    const shown = String((out.platformEvents as { rows: Record<string, unknown>[] }).rows[0]!.details);
    for (const leaked of ['user-requester', 'user-inviter', 'user-owner', 'sa-9', 'iphash-1', 'rip-1', '2001:db8', 'fe80', 'ff00:0042', 'bob@']) {
      expect([leaked, shown.includes(leaked)]).toEqual([leaked, false]);
    }
    for (const kept of ['acme/lint', 'pinned', 'kept-membership', '"members":3', '12:30:45']) {
      expect([kept, shown.includes(kept)]).toEqual([kept, true]);
    }
  });

  it('shows a target id only for a known entity target — never a person\'s, nor an unknown kind\'s', async () => {
    route(platform, {
      '/audit': {
        data: {
          events: [
            event({ targetType: 'support_contact', targetId: 'user-contact' }),
            event({ targetType: 'some-new-kind', targetId: 'opaque-1' }),
            event({ targetType: 'plugin-publish-request', targetId: 'req-9' }),
            event({ targetType: 'plugin-install', targetId: 'inst-1' }),
          ],
        },
      },
    });
    route(compliance, { '/compliance/audit': { data: { entries: [] } } });
    const rows = ((await run('recent_changes')).platformEvents as { rows: Record<string, unknown>[] }).rows;
    expect(rows[0]).not.toHaveProperty('targetId');
    expect(rows[0]!.link).toBe('/dashboard/audit');
    expect(rows[1]).not.toHaveProperty('targetId');
    expect(rows[2]).toMatchObject({ targetId: 'req-9', link: '/dashboard/publisher?tab=requests&section=requests' });
    expect(rows[3]).toMatchObject({ targetId: 'inst-1', link: '/dashboard/plugins?tab=installs' });
    expect(text(rows)).not.toContain('user-contact');
    expect(text(rows)).not.toContain('opaque-1');
  });

  it('drops an event the caller\'s org did to ANOTHER org (a system-org superadmin\'s cross-tenant action)', async () => {
    profile.isSuperAdmin = true;
    route(platform, { '/audit': { data: { events: [event({ targetId: 'own' }), event({ targetId: 'their-pipeline', affectedOrgId: OTHER })] } } });
    route(compliance, { '/compliance/audit': { data: { entries: [] } } });
    const out = await run('recent_changes');
    expect((out.platformEvents as { rows: { targetId: string }[] }).rows.map((r) => r.targetId)).toEqual(['own']);
    expect(text(out)).not.toContain('their-pipeline');
  });

  it('a named id filters the compliance log (it has no id filter of its own)', async () => {
    route(platform, { '/audit': { data: { events: [] } } });
    route(compliance, { '/compliance/audit': { data: { entries: [{ orgId: ORG, target: 'pipeline', entityId: 'p1', result: 'pass' }, { orgId: ORG, target: 'pipeline', entityId: 'p2', result: 'block' }] } } });
    const out = await run('recent_changes', { entity: 'pipeline', id: 'p1' });
    expect((out.complianceChecks as { rows: { entityId: string }[] }).rows.map((r) => r.entityId)).toEqual(['p1']);
  });

  it('an entity the check log never records skips it', async () => {
    route(platform, { '/audit': { data: { events: [] } } });
    const ruleOut = await run('recent_changes', { entity: 'rule' });
    expect(compliance.get).not.toHaveBeenCalled();
    expect(ruleOut).not.toHaveProperty('complianceChecks');
  });

  it('refuses an id that is not an opaque id', () => {
    const tools = platformReadTools({ orgId: ORG, compliance, plugin, platform, quota, billing, profile } as never) as unknown as Record<string, { inputSchema: { safeParse: (v: unknown) => { success: boolean } } }>;
    expect(tools.recent_changes!.inputSchema.safeParse({ id: '../users' }).success).toBe(false);
    expect(tools.recent_changes!.inputSchema.safeParse({ entity: 'user' }).success).toBe(false);
  });

  it('filters on exactly the audit targets the catalog marks filterable, and kinds on exactly the deciders\' keys', () => {
    const tools = platformReadTools({ orgId: ORG, compliance, plugin, platform, quota, billing, profile } as never) as unknown as Record<string, { inputSchema: { safeParse: (v: unknown) => { success: boolean } } }>;
    const entityOk = (entity: string) => tools.recent_changes!.inputSchema.safeParse({ entity }).success;
    expect(['pipeline', 'plugin', 'plugin-install', 'rule', 'policy', 'exemption', 'pipeline_template', 'organization'].filter(entityOk)).toHaveLength(8);
    // Named in answers (id and link), but not a filter.
    expect(entityOk('plugin-listing')).toBe(false);
    expect(entityOk('plugin-publish-request')).toBe(false);
    const kindOk = (kind: string) => tools.my_requests!.inputSchema.safeParse({ kind }).success;
    expect(['exemption', 'install', 'publish'].every(kindOk)).toBe(true);
    expect(kindOk('advisory')).toBe(false);
  });
});

describe('usage_spend', () => {
  const usage = {
    data: {
      period: { start: '2026-12-01T00:00:00Z', end: '2027-01-01T00:00:00Z', daysElapsed: 15, daysRemaining: 16 },
      subscription: { planId: 'plan_internal', planName: 'Pro', tier: 'pro', interval: 'month', priceCents: 4900 },
      usage: { apiCalls: { used: 1, limit: 2 } },
      seats: { limit: 10, used: 4 },
      cost: { subscriptionCents: 4900, currency: 'usd' },
    },
  };
  const quotas = { data: { quota: { orgId: ORG, tier: 'pro', quotas: { aiCalls: { limit: 100, used: 95, remaining: 5, resetAt: '2027-01-01T00:00:00Z' }, apiCalls: { limit: -1, used: 3, remaining: -1 } } } } };

  it('reads billing usage, the last six invoices, and the SAME quota route as check_quota_headroom (never own-usage)', async () => {
    route(billing, { '/billing/usage': usage, '/billing/invoices': { data: { invoices: [] } } });
    route(quota, { '/quotas': quotas });
    const out = await run('usage_spend');
    expect(paths(billing).sort()).toEqual(['/billing/invoices?limit=6', '/billing/usage']);
    expect(paths(quota)).toEqual(['/quotas']);
    expect(out.billing).toEqual({
      period: usage.data.period,
      subscription: { planName: 'Pro', tier: 'pro', interval: 'month', priceCents: 4900 },
      cost: { subscriptionCents: 4900, currency: 'usd' },
      seats: { used: 4, limit: 10 },
      link: '/dashboard/usage?tab=billing',
    });
    expect(out.quotas).toMatchObject({ tier: 'pro', atRisk: ['aiCalls'], link: '/dashboard/usage?tab=quotas' });
    expect((out.quotas as { dimensions: { type: string; unlimited: boolean }[] }).dimensions.find((d) => d.type === 'apiCalls')!.unlimited).toBe(true);
    expect(text(out)).not.toContain('plan_internal');
  });

  it('lists the last six invoices: period, amounts, currency, status and a link — no hosted URL or internal id', async () => {
    const invoice = (i: number) => ({
      periodStart: `2026-${String(12 - i).padStart(2, '0')}-01T00:00:00.000Z`,
      periodEnd: `2026-${String(13 - i).padStart(2, '0')}-01T00:00:00.000Z`,
      grossCents: 5000,
      discountCents: 100,
      creditCents: 0,
      taxCents: 400,
      netCents: 5300,
      amountPaidCents: 5300,
      currency: 'usd',
      status: 'paid',
      hostedInvoiceUrl: 'https://pay.example.com/i',
      stripeInvoiceId: 'in_internal',
    });
    route(billing, { '/billing/usage': usage, '/billing/invoices': { data: { invoices: [1, 2].map(invoice), pagination: { total: 9, limit: 6, offset: 0 } } } });
    route(quota, { '/quotas': quotas });
    const out = await run('usage_spend');
    const inv = out.invoices as { rows: Record<string, unknown>[]; hasMore: boolean; link: string };
    expect(inv.rows[0]).toEqual({
      periodStart: '2026-11-01T00:00:00.000Z',
      periodEnd: '2026-12-01T00:00:00.000Z',
      grossCents: 5000,
      discountCents: 100,
      creditCents: 0,
      taxCents: 400,
      netCents: 5300,
      amountPaidCents: 5300,
      currency: 'usd',
      status: 'paid',
    });
    expect(inv.hasMore).toBe(true);
    expect(inv.link).toBe('/dashboard/usage?tab=billing');
    expect(text(out)).not.toContain('pay.example.com');
    expect(text(out)).not.toContain('in_internal');
  });

  it('a refused invoice read is unavailable beside the usage that answered', async () => {
    route(billing, { '/billing/usage': usage, '/billing/invoices': new DownstreamError('GET -> 403', 403, 'INSUFFICIENT_PERMISSIONS', { permission: 'billing:read' }) });
    route(quota, { '/quotas': quotas });
    const out = await run('usage_spend');
    expect(out.invoices).toEqual({ unavailable: expect.objectContaining({ kind: 'forbidden', permission: 'billing:read' }) });
    expect(out.billing).toMatchObject({ subscription: { planName: 'Pro' } });
  });

  it('a member without billing:read gets forbidden on the billing leg only', async () => {
    route(billing, { '/billing/usage': new DownstreamError('GET -> 403', 403, 'INSUFFICIENT_PERMISSIONS', { permission: 'billing:read' }) });
    route(quota, { '/quotas': new DownstreamError('GET -> 429', 429, 'RATE_LIMIT_EXCEEDED', { retryAfterSec: 9 }) });
    const out = await run('usage_spend');
    expect(out.billing).toEqual({ unavailable: expect.objectContaining({ kind: 'forbidden', permission: 'billing:read' }) });
    expect(out.quotas).toEqual({ unavailable: expect.objectContaining({ kind: 'rate_limited', retryAfterSec: 9 }) });
    expect(quota.get).toHaveBeenCalledTimes(1);
  });
});

describe('every tool', () => {
  const inputs: Record<string, Record<string, unknown>> = {
    list_compliance_rules: {}, my_requests: {}, toolchain_releases: {}, recent_changes: {}, usage_spend: {},
  };
  const failures: Array<[string, () => unknown]> = [
    ['403', () => new DownstreamError('GET -> 403', 403, 'INSUFFICIENT_PERMISSIONS')],
    ['404', () => new DownstreamError('GET -> 404', 404)],
    ['429', () => new DownstreamError('GET -> 429', 429, 'RATE_LIMIT_EXCEEDED')],
    ['500', () => new DownstreamError('GET -> 500', 500)],
    ['ECONNREFUSED', () => Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:3000'), { code: 'ECONNREFUSED' })],
  ];

  it.each(failures)('never throws and never writes when every read fails with %s', async (_n, make) => {
    for (const c of allClients()) c.get.mockImplementation(async () => { throw make(); });
    for (const [name, input] of Object.entries(inputs)) {
      const out = await run(name, input);
      expect(text(out)).toContain('"unavailable"');
      expect(text(out)).not.toMatch(/10\.0\.0\.1|ECONNREFUSED|http:/);
    }
    for (const c of allClients()) expect(c.post).not.toHaveBeenCalled();
  });

  it('caps rows at 20 with large fixtures', async () => {
    const many = <T>(n: number, f: (i: number) => T) => Array.from({ length: n }, (_, i) => f(i));
    route(compliance, {
      '/compliance/rules': { data: { rules: many(50, (i) => ({ id: `r${i}`, orgId: ORG, name: `n${i}`, description: 'd'.repeat(5000) })) } },
      '/compliance/published-rules': { data: { rules: many(50, (i) => ({ id: `p${i}`, orgId: SYSTEM_ORG_ID })) } },
      '/compliance/exemptions': { data: { exemptions: many(50, (i) => ({ id: `e${i}`, orgId: ORG, reason: 'r'.repeat(5000) })) } },
      '/compliance/audit': { data: { entries: many(150, (i) => ({ orgId: ORG, entityId: `x${i}` })) } },
    });
    route(plugin, {
      '/plugins/installs': { data: { installs: many(50, (i) => ({ id: `i${i}`, status: 'pending_approval' })) } },
      '/plugins/publish-requests': { data: { requests: many(50, (i) => ({ id: `q${i}`, reason: 'n'.repeat(5000) })) } },
    });
    route(platform, { '/audit': { data: { events: many(50, (i) => ({ orgId: ORG, action: `a${i}`, details: { blob: 'b'.repeat(5000) } })) } } });
    const rules = await run('list_compliance_rules');
    expect((rules.rules as { rows: unknown[] }).rows).toHaveLength(20);
    expect((rules.publishedCatalog as { rows: unknown[] }).rows).toHaveLength(20);
    expect(text(rules).length).toBeLessThan(32_000);
    const reqs = await run('my_requests');
    for (const k of ['exemptions', 'installs', 'publishRequests']) expect((reqs[k] as { rows: unknown[] }).rows).toHaveLength(20);
    expect(text(reqs).length).toBeLessThan(32_000);
    const changes = await run('recent_changes');
    expect((changes.platformEvents as { rows: unknown[] }).rows).toHaveLength(20);
    expect((changes.complianceChecks as { rows: unknown[] }).rows).toHaveLength(20);
    expect(text(changes).length).toBeLessThan(32_000);
  });
});
