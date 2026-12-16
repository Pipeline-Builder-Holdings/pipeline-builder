// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0
/**
 * `CrudService` hard-purge (`purgeExpired` / `purgeById`) and the
 * "recently deleted" list (`findDeleted`) on a REAL Postgres (the shipped init
 * script), over the real `pipelines` table.
 *
 * The purge picks its doomed ids with one SELECT and deletes them with a
 * second statement that matches on id alone. Without a row lock on the SELECT,
 * a restore committing between the two (READ COMMITTED: each statement sees
 * the latest commit) clears `deleted_at`, and the DELETE then hard-deletes the
 * row the user just brought back — plus `onBeforePurge` has already torn down
 * its dependents. The SELECT must therefore lock what it picks (`FOR UPDATE`,
 * which also re-checks the WHERE against a concurrently-updated row); the
 * sweep skips rows somebody else holds (`SKIP LOCKED`, retried next tick).
 * PGlite is a single connection, so the interleaving itself cannot be staged
 * here; what is pinned is the statement the database actually runs.
 *
 * `findDeleted` pages with LIMIT/OFFSET. A bulk delete stamps ONE `deleted_at`
 * on every row it tombstones, so ordering by `deleted_at` alone left ties in an
 * undefined order and page 2 could repeat or skip page-1 rows: the order must
 * end on the unique `id`.
 */

import type { PGlite } from '@electric-sql/pglite';
import { jest, describe, it, expect, beforeAll, beforeEach, afterAll } from '@jest/globals';
import type { SQL } from 'drizzle-orm';
import type { AnyColumn } from 'drizzle-orm/column';
import type { PgTable } from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/pglite';
import { apiCoreMock } from './helpers/mock-api-core.js';
import { bootInitDb } from '../src/testing/pglite-init.js';

let db: PGlite;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let orm: any;
const statements: string[] = [];

jest.unstable_mockModule('../src/database/postgres-connection.js', () => ({ db: {} }));
jest.unstable_mockModule('../src/database/tenancy.js', () => ({
  withTenantTx: (fn: (t: unknown) => unknown) => fn(orm),
  runWithTenantContext: <T>(_ctx: unknown, fn: () => T) => fn(),
  getTenantContext: () => undefined,
  tenantContext: { run: <T>(_ctx: unknown, fn: () => T) => fn(), getStore: () => undefined },
  withTenantTxRead: (fn: (t: unknown) => unknown) => fn(orm),
  runAsSysadminRead: <T>(fn: () => T) => fn(),
}));
jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock());

const { CrudService } = await import('../src/api/crud-service.js');
const { schema } = await import('../src/database/drizzle-schema.js');

const ORG = '000000000000000000000a01';
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
class PipelineLike extends CrudService<any, any, any, any> {
  protected get schema(): PgTable { return schema.pipeline; }
  protected buildConditions(): SQL[] { return []; }
  protected getSortColumn(): AnyColumn | null { return null; }
  protected getProjectColumn(): AnyColumn { return schema.pipeline.project; }
  protected getOrgColumn(): AnyColumn { return schema.pipeline.orgId; }
  protected get conflictTarget(): AnyColumn[] { return [schema.pipeline.project, schema.pipeline.organization, schema.pipeline.orgId]; }
}

async function insertTombstone(n: number, deletedAt: string, purgeAfter: string): Promise<void> {
  await db.query(
    `INSERT INTO pipelines (id, org_id, project, organization, pipeline_name, is_active, visibility, deleted_at, purge_after, created_by, updated_by)
     VALUES ($1, $2, $3, 'acme', $4, false, 'org', $5, $6, 'u', 'u')`,
    [uuid(n), ORG, `p${n}`, `p${n}`, deletedAt, purgeAfter],
  );
}

/** The SELECT that picked the doomed ids (the one statement before the DELETE). */
function doomedSelect(): string {
  const i = statements.findIndex((s) => /^delete from "pipelines"/i.test(s));
  expect(i).toBeGreaterThan(0);
  return statements[i - 1]!;
}

beforeAll(async () => {
  db = await bootInitDb();
  orm = drizzle(db, { schema, logger: { logQuery: (query: string) => { statements.push(query); } } });
}, 120_000);
afterAll(async () => { await db?.close(); });

beforeEach(async () => {
  await db.query('DELETE FROM pipelines');
  statements.length = 0;
});

describe('hard purge locks the rows it picks', () => {
  it('the sweep selects its batch FOR UPDATE SKIP LOCKED, and still purges only expired tombstones', async () => {
    await insertTombstone(1, '2026-01-01T00:00:00Z', '2026-01-31T00:00:00Z');
    await insertTombstone(2, '2026-01-01T00:00:00Z', '2099-01-01T00:00:00Z'); // not yet due
    statements.length = 0;

    const purged = await new PipelineLike().purgeExpired(new Date('2026-06-01T00:00:00Z'), 10);

    expect(purged).toBe(1);
    expect(doomedSelect()).toMatch(/for update skip locked$/i);
    const left = await db.query<{ id: string }>('SELECT id FROM pipelines ORDER BY id');
    expect(left.rows.map((r) => r.id)).toEqual([uuid(2)]);
  });

  it('a manual purge selects its tombstone FOR UPDATE (waits for a concurrent restore, then re-checks)', async () => {
    await insertTombstone(3, '2026-01-01T00:00:00Z', '2099-01-01T00:00:00Z');
    statements.length = 0;

    expect(await new PipelineLike().purgeById(uuid(3), ORG)).toBe(uuid(3));
    expect(doomedSelect()).toMatch(/for update$/i);
    expect(doomedSelect()).not.toMatch(/skip locked/i);
  });
});

describe('findDeleted paging', () => {
  it('breaks deleted_at ties on id, so a bulk delete pages without repeats or gaps', async () => {
    for (const n of [7, 3, 9, 1, 5]) await insertTombstone(n, '2026-03-01T00:00:00Z', '2099-01-01T00:00:00Z');
    statements.length = 0;

    const svc = new PipelineLike();
    const pages = [
      await svc.findDeleted(ORG, { limit: 2, offset: 0 }),
      await svc.findDeleted(ORG, { limit: 2, offset: 2 }),
      await svc.findDeleted(ORG, { limit: 2, offset: 4 }),
    ];
    expect(statements[0]).toMatch(/order by "pipelines"\."deleted_at" desc, "pipelines"\."id" desc/i);
    expect(pages.flat().map((r: { id: string }) => r.id)).toEqual([9, 7, 5, 3, 1].map(uuid));
  });
});
