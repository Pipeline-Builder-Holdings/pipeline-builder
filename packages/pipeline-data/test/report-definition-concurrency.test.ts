// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `stakeholderReportStore.updateDefinition` with an `expectedUpdatedAt` token, on a
 * REAL Postgres (PGlite + the shipped init script, as the app role under RLS).
 *
 * The token is the `updatedAt` the editor (the Reports form, or an Ask draft) read.
 * It is checked IN the UPDATE's WHERE, so there is no window between a check and
 * the write: a stale token writes nothing and throws ConcurrencyConflictError
 * (412 PRECONDITION_FAILED), and of two writers holding the same token exactly one
 * lands. Postgres keeps microseconds while a client's copy keeps milliseconds, so
 * the compare is at millisecond precision.
 */

import { randomUUID } from 'node:crypto';
import { describe, it, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import { ConcurrencyConflictError, NotFoundError } from '@pipeline-builder/api-core';
import { asTenantContext, bootTenantDb, type TenantTestDb } from '../src/testing/index.js';

const { stakeholderReportStore } = await import('../src/index.js');

let tdb: TenantTestDb;
const ORG = 'org-report-concurrency';
/** A stored value with MICROSECONDS, as a `now()` write leaves it. */
const STORED = '2026-03-04T05:06:07.123456Z';
/** The same instant as a client holds it (a JSON / JS Date copy: milliseconds). */
const TOKEN = '2026-03-04T05:06:07.123Z';

beforeAll(async () => { tdb = await bootTenantDb(); }, 120_000);
afterAll(async () => { await tdb?.close(); });
beforeEach(async () => { await tdb.asOwner((q) => q.exec('DELETE FROM report_definitions;')); });

/** A definition whose updated_at is pinned to {@link STORED} (the modtime trigger is held off for the pin). */
async function definition(): Promise<string> {
  const id = randomUUID();
  await tdb.asOwner(async (q) => {
    await q.query(
      `INSERT INTO report_definitions (id, org_id, owner_id, name, template, cadence, scope, created_by)
       VALUES ($1, $2, 'user-lead', 'Weekly', 'weekly_delivery', 'weekly', '{"kind":"org"}', 'user-lead')`,
      [id, ORG],
    );
    await q.query('ALTER TABLE report_definitions DISABLE TRIGGER trigger_report_definitions_updated');
    try {
      await q.query('UPDATE report_definitions SET updated_at = $2 WHERE id = $1', [id, STORED]);
    } finally {
      await q.query('ALTER TABLE report_definitions ENABLE TRIGGER trigger_report_definitions_updated');
    }
  });
  return id;
}

const stored = async (id: string) => (await tdb.asOwner((q) => q.query<{ name: string; updated_at: string }>(
  'SELECT name, updated_at FROM report_definitions WHERE id = $1', [id]))).rows[0]!;

const update = (id: string, name: string, expectedUpdatedAt?: string) => asTenantContext(
  { orgId: ORG, userId: 'user-lead' },
  () => stakeholderReportStore.updateDefinition(ORG, id, { name }, 'user-lead', expectedUpdatedAt === undefined ? {} : { expectedUpdatedAt }),
);

describe('updateDefinition: the expectedUpdatedAt token (real Postgres)', () => {
  it('a token at millisecond precision matches a microsecond stored value, and the write lands', async () => {
    const id = await definition();
    const updated = await update(id, 'Renamed', TOKEN);
    expect(updated.name).toBe('Renamed');
    expect((await stored(id)).name).toBe('Renamed');
  });

  it('a stale token is a ConcurrencyConflictError (412) naming both instants, and writes nothing', async () => {
    const id = await definition();
    const stale = '2026-03-04T05:06:07.122Z';
    const err = await update(id, 'Renamed', stale).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConcurrencyConflictError);
    expect((err as ConcurrencyConflictError).statusCode).toBe(412);
    expect((err as ConcurrencyConflictError).details).toEqual({ expectedUpdatedAt: stale, currentUpdatedAt: TOKEN });
    expect((await stored(id)).name).toBe('Weekly');
  });

  it('two writers holding the same token: exactly one lands, the other is a 412', async () => {
    const id = await definition();
    const results = await Promise.allSettled([update(id, 'First', TOKEN), update(id, 'Second', TOKEN)]);
    const landed = results.filter((r) => r.status === 'fulfilled');
    const refused = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(landed).toHaveLength(1);
    expect(refused).toHaveLength(1);
    expect(refused[0]!.reason).toBeInstanceOf(ConcurrencyConflictError);
    expect((await stored(id)).name).toBe((landed[0] as PromiseFulfilledResult<{ name: string }>).value.name);
  });

  it('the row a write returns carries the token for the next edit', async () => {
    const id = await definition();
    const first = await update(id, 'First', TOKEN);
    const second = await update(id, 'Second', first.updatedAt.toISOString());
    expect(second.name).toBe('Second');
  });

  it('no token: last write wins, as before', async () => {
    const id = await definition();
    await update(id, 'First');
    expect((await update(id, 'Second')).name).toBe('Second');
  });

  it('a token for a definition that is not there (or another org\'s) is a 404, not a 412', async () => {
    const err = await update(randomUUID(), 'Renamed', TOKEN).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NotFoundError);
  });
});
