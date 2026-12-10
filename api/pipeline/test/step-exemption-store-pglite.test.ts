// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The scan-step exemption store against the real schema (postgres-init.sql on
 * PGlite): the one-live index, lapsed requests superseded, guarded decisions
 * and revokes, the active read synth uses, and the pipeline FK cascade.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from '@jest/globals';
import { runWithTenantContext } from '@pipeline-builder/pipeline-data';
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
};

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
  plugin: 'npm-audit',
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
    await expect(request({ stepKey: 'Security/git-secrets', plugin: 'git-secrets' })).resolves.toMatchObject({ status: 'pending' });

    await store.decide(ORG, PIPE, first.id, { status: 'rejected', decidedBy: 'u-app', rejectionReason: 'fix it' }, T0);
    await expect(request()).resolves.toMatchObject({ status: 'pending' });
  });

  it('approves only a pending, unexpired request, recording who and how', async () => {
    const row = await request();
    const approved = await store.decide(ORG, PIPE, row.id, { status: 'approved', decidedBy: 'u-app', approval: 'two_person' }, at(1));
    expect(approved).toMatchObject({ status: 'approved', decidedBy: 'u-app', approval: 'two_person', rejectionReason: null });
    // Already decided: no second decision.
    expect(await store.decide(ORG, PIPE, row.id, { status: 'rejected', decidedBy: 'u-x' }, at(1))).toBeNull();

    const late = await request({ stepKey: 'Security/trivy', plugin: 'trivy', expiresAt: at(1) });
    expect(await store.decide(ORG, PIPE, late.id, { status: 'approved', decidedBy: 'u-app' }, at(2))).toBeNull();
    // A lapsed request may still be rejected (closed).
    expect(await store.decide(ORG, PIPE, late.id, { status: 'rejected', decidedBy: 'u-app' }, at(2))).toMatchObject({ status: 'rejected' });
  });

  it('active: approved and unexpired only, which is what synth applies', async () => {
    const a = await request();
    await store.decide(ORG, PIPE, a.id, { status: 'approved', decidedBy: 'u-app' }, T0);
    await request({ stepKey: 'Security/trivy', plugin: 'trivy' }); // pending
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
      plugin: 'npm-audit',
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
});
