// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Stakeholder-report storage usage, against a REAL Postgres (PGlite + the
 * shipped init script, as the app role under RLS).
 *
 * Pins what each figure counts — live definitions only, every stored run and
 * its snapshot bytes (a deleted definition's runs stay stored until the
 * definition is purged), share links that still open (not revoked, not
 * expired), the oldest stored run — and that another org's rows never leak in.
 */

import { randomUUID } from 'node:crypto';
import { describe, it, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import { asTenantContext, bootTenantDb, type TenantTestDb } from '@pipeline-builder/pipeline-data/testing';

const { stakeholderReportStore } = await import('@pipeline-builder/pipeline-data');

let tdb: TenantTestDb;
type PGlite = TenantTestDb['pglite'];
const owner = <T>(fn: (q: PGlite) => Promise<T>) => tdb.asOwner(fn);

const ORG = 'org-acme';
const OTHER = 'org-other';

const usageFor = (orgId: string) => asTenantContext({ orgId, userId: 'user-1' }, () => stakeholderReportStore.storageUsage(orgId));

async function definition(orgId: string, opts: { deleted?: boolean } = {}): Promise<string> {
  const id = randomUUID();
  await owner((q) => q.query(
    `INSERT INTO report_definitions (id, org_id, owner_id, name, template, cadence, scope, created_by, deleted_at)
     VALUES ($1, $2, 'u', 'd', 'weekly_delivery', 'weekly', '{"kind":"org"}', 'u', $3)`,
    [id, orgId, opts.deleted ? new Date() : null],
  ));
  return id;
}

async function run(orgId: string, definitionId: string, createdAt: string, snapshot: unknown): Promise<string> {
  const id = randomUUID();
  await owner((q) => q.query(
    `INSERT INTO report_runs (id, org_id, definition_id, period_start, period_end, period_label, snapshot, created_at)
     VALUES ($1, $2, $3, $4, $4::timestamptz + interval '7 days', '2026-W01', $5, $4)`,
    [id, orgId, definitionId, createdAt, snapshot === null ? null : JSON.stringify(snapshot)],
  ));
  return id;
}

async function link(orgId: string, runId: string, opts: { revoked?: boolean; expired?: boolean } = {}): Promise<void> {
  const expires = new Date(Date.now() + (opts.expired ? -1 : 1) * 86_400_000);
  await owner((q) => q.query(
    `INSERT INTO report_share_links (id, org_id, run_id, token_hash, expires_at, revoked_at, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, 'u')`,
    [randomUUID(), orgId, runId, randomUUID().replace(/-/g, '').padEnd(64, '0'), expires, opts.revoked ? new Date() : null],
  ));
}

/** What Postgres itself reports for the stored snapshots, so the test pins the column, not a guess at jsonb's on-disk size. */
async function snapshotBytes(orgId: string): Promise<number> {
  const res = await owner((q) => q.query<{ b: string | null }>('SELECT sum(pg_column_size(snapshot))::bigint AS b FROM report_runs WHERE org_id = $1', [orgId]));
  return Number(res.rows[0]?.b ?? 0);
}

beforeAll(async () => { tdb = await bootTenantDb(); }, 120_000);
afterAll(async () => { await tdb?.close(); });
beforeEach(async () => {
  await owner((q) => q.exec('DELETE FROM report_share_links; DELETE FROM report_runs; DELETE FROM report_definitions;'));
});

describe('stakeholderReportStore.storageUsage (real Postgres, RLS)', () => {
  it('an org with nothing stored reads all zeros and a null oldest run', async () => {
    expect(await usageFor(ORG)).toEqual({ definitions: 0, runs: 0, snapshotBytes: 0, activeShareLinks: 0, oldestRunAt: null });
  });

  it('counts live definitions, every stored run and its snapshot bytes, and only links that still open', async () => {
    const live = await definition(ORG);
    const gone = await definition(ORG, { deleted: true });
    const r1 = await run(ORG, live, '2026-03-01T00:00:00.000Z', { sections: [{ id: 'dora', rows: [1, 2, 3] }] });
    await run(ORG, live, '2026-05-01T00:00:00.000Z', null); // still drafting: no snapshot yet
    const r3 = await run(ORG, gone, '2026-01-15T00:00:00.000Z', { sections: [] });
    await link(ORG, r1);
    await link(ORG, r1, { revoked: true });
    await link(ORG, r1, { expired: true });
    await link(ORG, r3);

    const usage = await usageFor(ORG);
    expect(usage).toEqual({
      definitions: 1,
      runs: 3,
      snapshotBytes: await snapshotBytes(ORG),
      activeShareLinks: 2,
      oldestRunAt: '2026-01-15T00:00:00.000Z',
    });
    expect(usage.snapshotBytes).toBeGreaterThan(0);
  });

  it('never counts another org\'s rows', async () => {
    const mine = await definition(ORG);
    await run(ORG, mine, '2026-04-01T00:00:00.000Z', { a: 1 });
    const theirs = await definition(OTHER);
    const theirRun = await run(OTHER, theirs, '2025-01-01T00:00:00.000Z', { big: 'x'.repeat(500) });
    await link(OTHER, theirRun);

    const usage = await usageFor(ORG);
    expect(usage).toEqual({
      definitions: 1,
      runs: 1,
      snapshotBytes: await snapshotBytes(ORG),
      activeShareLinks: 0,
      oldestRunAt: '2026-04-01T00:00:00.000Z',
    });
  });
});
