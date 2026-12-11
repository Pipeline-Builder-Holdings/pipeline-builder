// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The scan-step exemption store against the real schema (postgres-init.sql on
 * PGlite): the one-live index, lapsed requests superseded, guarded decisions
 * and revokes, the active read synth uses, and the pipeline FK cascade.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from '@jest/globals';
import { runWithTenantContext, schema, withTenantTx } from '@pipeline-builder/pipeline-data';
import { bootTenantDb, type TenantTestDb } from '@pipeline-builder/pipeline-data/testing';

process.env.JWT_SECRET ||= 'step-exemption-store-test-secret';
const { drizzleStepExemptionStore: raw, StepExemptionExistsError } = await import('../src/services/step-exemption-store.js');

const ORG = '0123456789abcdef01234567';
const OTHER = '0123456789abcdef01234568';
const PIPE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DAY = 24 * 60 * 60 * 1000;
const T0 = new Date('2026-12-10T12:00:00Z');
const at = (days: number) => new Date(T0.getTime() + days * DAY);

let tdb: TenantTestDb;

/** Every store call runs as a request of `orgId` would: inside its tenant context (RLS applies). */
const as = <T>(orgId: string, fn: () => Promise<T>) => runWithTenantContext({ orgId, isSuperAdmin: false }, fn);
const store = {
  list: (o: string, p: string) => as(o, () => raw.list(o, p)),
  active: (o: string, p: string, n: Date) => as(o, () => raw.active(o, p, n)),
  get: (o: string, p: string, i: string) => as(o, () => raw.get(o, p, i)),
  create: (input: Parameters<typeof raw.create>[0], n: Date) => as(input.orgId, () => raw.create(input, n)),
  decide: (o: string, p: string, i: string, d: Parameters<typeof raw.decide>[3], n: Date) => as(o, () => raw.decide(o, p, i, d, n)),
  revoke: (o: string, p: string, i: string, b: string, n: Date) => as(o, () => raw.revoke(o, p, i, b, n)),
  listOrg: (o: string, f: Parameters<typeof raw.listOrg>[1], n: Date) => as(o, () => raw.listOrg(o, f, n)),
  markExpiryWarned: (o: string, i: string, n: Date) => as(o, () => raw.markExpiryWarned(o, i, n)),
  /** The sweep runs as the system, across orgs. */
  dueForExpiryWarning: (n: Date, h: Date) => runWithTenantContext({ isSuperAdmin: true }, () => raw.dueForExpiryWarning(n, h)),
};
const identity = (plugin: string) => ({ plugin, pluginName: plugin, pluginVersion: '1.0.0', pluginDigest: `sha256:${'a'.repeat(64)}` });

beforeAll(async () => { tdb = await bootTenantDb(); }, 120_000);
afterAll(async () => { await tdb?.close(); });
beforeEach(async () => {
  await tdb.asOwner((q) => q.exec('DELETE FROM pipeline_step_exemptions; DELETE FROM pipelines;'));
  await tdb.asOwner((q) => q.query(
    "INSERT INTO pipelines (id, org_id, project, organization, pipeline_name, props) VALUES ($1, $2, 'p', 'o', 'acme', '{}')", [PIPE, ORG]));
});

const request = (over: Partial<Parameters<typeof store.create>[0]> = {}) => store.create({
  orgId: ORG,
  pipelineId: PIPE,
  stepKey: 'Security/npm-audit',
  ...identity('npm-audit'),
  reason: 'Upstream fix next sprint',
  expiresAt: at(7),
  requestedBy: 'u-req',
  ...over,
}, T0);

describe('step exemption store (real SQL)', () => {
  it('files one live request per step; a second is refused until the first is decided or lapses', async () => {
    const first = await request();
    expect(first).toMatchObject({ status: 'pending', approval: null, decidedBy: null });
    await expect(request()).rejects.toBeInstanceOf(StepExemptionExistsError);
    // Another step of the same pipeline is independent.
    await expect(request({ stepKey: 'Security/git-secrets', ...identity('git-secrets') })).resolves.toMatchObject({ status: 'pending' });

    await store.decide(ORG, PIPE, first.id, { status: 'rejected', decidedBy: 'u-app', rejectionReason: 'fix it' }, T0);
    await expect(request()).resolves.toMatchObject({ status: 'pending' });
  });

  it('approves only a pending, unexpired request, recording who and how', async () => {
    const row = await request();
    const approved = await store.decide(ORG, PIPE, row.id, { status: 'approved', decidedBy: 'u-app', approval: 'two_person' }, at(1));
    expect(approved).toMatchObject({ status: 'approved', decidedBy: 'u-app', approval: 'two_person', rejectionReason: null });
    // Already decided: no second decision.
    expect(await store.decide(ORG, PIPE, row.id, { status: 'rejected', decidedBy: 'u-x' }, at(1))).toBeNull();

    const late = await request({ stepKey: 'Security/trivy', ...identity('trivy'), expiresAt: at(1) });
    expect(await store.decide(ORG, PIPE, late.id, { status: 'approved', decidedBy: 'u-app' }, at(2))).toBeNull();
    // A lapsed request may still be rejected (closed).
    expect(await store.decide(ORG, PIPE, late.id, { status: 'rejected', decidedBy: 'u-app' }, at(2))).toMatchObject({ status: 'rejected' });
  });

  it('active: approved and unexpired only, which is what synth applies', async () => {
    const a = await request();
    await store.decide(ORG, PIPE, a.id, { status: 'approved', decidedBy: 'u-app' }, T0);
    await request({ stepKey: 'Security/trivy', ...identity('trivy') }); // pending
    expect((await store.active(ORG, PIPE, at(1))).map((r) => r.stepKey)).toEqual(['Security/npm-audit']);
    expect(await store.active(ORG, PIPE, at(8))).toEqual([]);
    // Another org sees nothing.
    expect(await store.active(OTHER, PIPE, at(1))).toEqual([]);
  });

  it('a new request on a step supersedes a lapsed approval or request (marked expired)', async () => {
    const a = await request({ expiresAt: at(2) });
    await store.decide(ORG, PIPE, a.id, { status: 'approved', decidedBy: 'u-app' }, T0);
    const next = await store.create({
      orgId: ORG,
      pipelineId: PIPE,
      stepKey: 'Security/npm-audit',
      ...identity('npm-audit'),
      reason: 'Still waiting on upstream',
      expiresAt: at(9),
      requestedBy: 'u-req',
    }, at(3));
    expect(next.status).toBe('pending');
    expect(await store.get(ORG, PIPE, a.id)).toMatchObject({ status: 'expired' });
  });

  it('revokes a pending or approved request once; a decided-and-closed one is not revocable', async () => {
    const a = await request();
    expect(await store.revoke(ORG, PIPE, a.id, 'u-rev', T0)).toMatchObject({ status: 'revoked', revokedBy: 'u-rev' });
    expect(await store.revoke(ORG, PIPE, a.id, 'u-rev', T0)).toBeNull();
    const b = await request();
    await store.decide(ORG, PIPE, b.id, { status: 'rejected', decidedBy: 'u-app' }, T0);
    expect(await store.revoke(ORG, PIPE, b.id, 'u-rev', T0)).toBeNull();
  });

  it('is removed with its pipeline (FK cascade) and refuses an unknown pipeline', async () => {
    await request();
    await tdb.asOwner((q) => q.exec(`DELETE FROM pipelines WHERE id = '${PIPE}'`));
    expect(await store.list(ORG, PIPE)).toEqual([]);
    await expect(request()).rejects.toThrow();
  });

  it('stores the plugin identity synth matches against', async () => {
    const row = await request();
    expect(row).toMatchObject({ pluginName: 'npm-audit', pluginVersion: '1.0.0', pluginDigest: `sha256:${'a'.repeat(64)}`, expiryWarnedAt: null });
  });

  it('RLS: another org can neither read nor write the rows, whatever the query says', async () => {
    const row = await request();
    // A query with NO org filter, as the other org: the policy alone hides the row.
    const seen = await as(OTHER, () => withTenantTx((tx) => tx.select().from(schema.pipelineStepExemption)));
    expect(seen).toEqual([]);
    // Nor can it change it.
    const changed = await as(OTHER, () => withTenantTx((tx) => tx.update(schema.pipelineStepExemption).set({ status: 'approved' }).returning()));
    expect(changed).toEqual([]);
    expect(await store.get(ORG, PIPE, row.id)).toMatchObject({ status: 'pending' });
    // Nor insert a row claiming the first org.
    await expect(as(OTHER, () => raw.create({
      orgId: ORG, pipelineId: PIPE, stepKey: 'Security/x', ...identity('x'), reason: 'cross-org write attempt', expiresAt: at(3), requestedBy: 'u-evil',
    }, T0))).rejects.toThrow();
    // The owner still sees exactly its own.
    expect((await as(ORG, () => withTenantTx((tx) => tx.select().from(schema.pipelineStepExemption)))).map((r) => r.id)).toEqual([row.id]);
  });

  it('listOrg: the approver queue (pending / active / all) with the pipeline names, own org only', async () => {
    const a = await request();
    const b = await request({ stepKey: 'Security/trivy', ...identity('trivy') });
    await store.decide(ORG, PIPE, b.id, { status: 'approved', decidedBy: 'u-app' }, T0);
    expect((await store.listOrg(ORG, 'pending', at(1))).map((r) => r.id)).toEqual([a.id]);
    expect((await store.listOrg(ORG, 'active', at(1))).map((r) => r.id)).toEqual([b.id]);
    expect((await store.listOrg(ORG, 'all', at(1))).map((r) => [r.id, r.pipelineName])).toEqual(expect.arrayContaining([[a.id, 'acme'], [b.id, 'acme']]));
    expect(await store.listOrg(ORG, 'pending', at(8))).toEqual([]);
    expect(await store.listOrg(OTHER, 'all', at(1))).toEqual([]);
  });

  it('expiry warnings: due once inside the horizon, stamped once, never for a revoked one', async () => {
    const a = await request({ expiresAt: at(2) });
    await store.decide(ORG, PIPE, a.id, { status: 'approved', decidedBy: 'u-app' }, T0);
    expect(await store.dueForExpiryWarning(T0, at(1))).toEqual([]);
    expect((await store.dueForExpiryWarning(at(1), at(3))).map((r) => r.id)).toEqual([a.id]);
    expect(await store.markExpiryWarned(ORG, a.id, at(1))).toBe(true);
    expect(await store.markExpiryWarned(ORG, a.id, at(1))).toBe(false);
    expect(await store.dueForExpiryWarning(at(1), at(3))).toEqual([]);
    const b = await request({ stepKey: 'Security/trivy', ...identity('trivy'), expiresAt: at(2) });
    await store.decide(ORG, PIPE, b.id, { status: 'approved', decidedBy: 'u-app' }, T0);
    await store.revoke(ORG, PIPE, b.id, 'u-rev', T0);
    expect(await store.dueForExpiryWarning(at(1), at(3))).toEqual([]);
  });
});
