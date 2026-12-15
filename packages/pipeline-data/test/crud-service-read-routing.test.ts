// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Read offload: a READ must not claim to have written.
 *
 * `mayHaveWritten` on the tenant context means "this request may have
 * written". api-server's tenant middleware reads it after the response and,
 * when set, writes the Redis `rw-pin:<org>` key that routes the whole org to
 * the primary for the pin TTL. If CrudService's list reads and the report reads
 * open a PRIMARY transaction (`withTenantTx`), every plain `GET /pipelines` or
 * `GET /reports/dora` pins its org, and read-splitting offloads nothing.
 *
 * Runs the real CrudService and report code against PGlite (no replica, so the
 * read falls back to the primary — exactly the path that must not set the flag).
 */

import type { PGlite } from '@electric-sql/pglite';
import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { eq, sql, type SQL } from 'drizzle-orm';
import type { AnyColumn } from 'drizzle-orm/column';
import type { PgTable } from 'drizzle-orm/pg-core';
import { CrudService } from '../src/api/crud-service.js';
import { getDoraMetrics } from '../src/api/reporting/dora.js';
import { getFlakyStages } from '../src/api/reporting/flaky-stages.js';
import { getPluginRuntime } from '../src/api/reporting/plugin-runtime.js';
import { report } from '../src/api/reporting/query-scope.js';
import { schema } from '../src/database/drizzle-schema.js';
import { getTenantContext, runAsSysadminRead, type TenantContext } from '../src/database/tenancy.js';
import { asTenantContext, bootTenantDb, type TenantTestDb } from '../src/testing/index.js';

const ORG = 'org-read-offload';

/* eslint-disable @typescript-eslint/no-explicit-any */
class PipelineReads extends CrudService<any, any, any, any> {
  protected get schema(): PgTable { return schema.pipeline; }
  protected buildConditions(_f: unknown, orgId?: string): SQL[] { return orgId ? [eq(schema.pipeline.orgId, orgId)] : []; }
  protected getSortColumn(): AnyColumn | null { return null; }
  protected getProjectColumn(): AnyColumn { return schema.pipeline.project; }
  protected getOrgColumn(): AnyColumn { return schema.pipeline.orgId; }
  protected get conflictTarget(): AnyColumn[] { return [schema.pipeline.project, schema.pipeline.organization, schema.pipeline.orgId]; }
}
/* eslint-enable @typescript-eslint/no-explicit-any */

const svc = new PipelineReads();
let tdb: TenantTestDb;

/** Run `fn` in a fresh request scope and return the flag it left behind. */
async function flagAfter(fn: () => Promise<unknown>): Promise<boolean | undefined> {
  let ctx: TenantContext | undefined;
  await asTenantContext({ orgId: ORG }, async () => {
    ctx = getTenantContext();
    await fn();
  });
  return ctx?.mayHaveWritten;
}

beforeAll(async () => {
  tdb = await bootTenantDb();
  await tdb.asOwner((db: PGlite) => db.query(
    `INSERT INTO pipelines (id, org_id, project, organization, pipeline_name, props, created_by, updated_by)
     VALUES ('00000000-0000-4000-8000-000000000001', $1, 'p', 'acme', 'pipe', '{}'::jsonb, 'u1', 'u1')`,
    [ORG],
  ));
}, 120_000);
afterAll(async () => { await tdb?.close(); });

const FROM = '2026-11-01T00:00:00.000Z';
const TO = '2026-11-15T23:59:59.000Z';

describe('CrudService list reads leave mayHaveWritten unset', () => {
  it.each([
    ['find', () => svc.find({}, ORG)],
    ['findFirst', () => svc.findFirst({}, ORG)],
    ['findPaginated', () => svc.findPaginated({}, ORG, { includeTotal: true })],
    ['count', () => svc.count({}, ORG)],
    ['findDeleted', () => svc.findDeleted(ORG)],
  ])('%s', async (_name, fn) => {
    expect(await flagAfter(fn)).not.toBe(true);
  });

  it('a parent-widened read also leaves it unset', async () => {
    expect(await flagAfter(() => svc.find({}, ORG, 'org-parent'))).not.toBe(true);
  });

  it('findById stays on the primary (read half of read-modify-write)', async () => {
    expect(await flagAfter(() => svc.findById('00000000-0000-4000-8000-000000000001', ORG))).toBe(true);
  });
});

describe('report reads leave mayHaveWritten unset', () => {
  it.each([
    ['report()', () => report('k', ORG, undefined, (pred) => sql`SELECT count(*) FROM pipeline_events WHERE org_id ${pred}`)],
    ['getDoraMetrics', () => getDoraMetrics(ORG, FROM, TO)],
    ['getFlakyStages', () => getFlakyStages(ORG, FROM, TO)],
    ['getPluginRuntime', () => getPluginRuntime(ORG, FROM, TO)],
  ])('%s', async (_name, fn) => {
    expect(await flagAfter(fn)).not.toBe(true);
  });
});

describe('runAsSysadminRead', () => {
  it('carries the request\'s write flag into the elevated scope', async () => {
    await asTenantContext({ orgId: ORG, mayHaveWritten: true }, async () => {
      const inner = runAsSysadminRead(() => getTenantContext());
      expect(inner).toEqual({ isSuperAdmin: true, mayHaveWritten: true });
    });
  });

  it('starts an unflagged sysadmin scope for a request that has not written', async () => {
    await asTenantContext({ orgId: ORG }, async () => {
      expect(runAsSysadminRead(() => getTenantContext())).toEqual({ isSuperAdmin: true });
    });
  });
});
