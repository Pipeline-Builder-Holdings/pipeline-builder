// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The report_definitions modtime trigger (postgres-init.sql, real SQL on PGlite).
 *
 * `updated_at` is the editor's optimistic-concurrency token. The scheduler writes
 * `next_run_at` (its claim) and `last_run_at` (each period it reports) on every run;
 * those are bookkeeping, not edits, so they must leave the token alone, or every open
 * edit form and Ask draft would go stale whenever the report runs. Any other change
 * still bumps it.
 */

import { randomUUID } from 'crypto';
import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { bootTenantDb, type TenantTestDb } from '../src/testing/index.js';

let tdb: TenantTestDb;
const ORG = 'org-report-modtime';
const PAST = '2020-01-01T00:00:00.000Z';

beforeAll(async () => {
  tdb = await bootTenantDb();
}, 120_000);
afterAll(async () => { await tdb?.close(); });

/** A definition whose updated_at is pinned in the past, so any trigger bump is visible. */
async function staleDefinition(): Promise<string> {
  const id = `def-${randomUUID().slice(0, 8)}`;
  await tdb.asOwner(async (q) => {
    await q.query(
      `INSERT INTO report_definitions (id, org_id, owner_id, name, template, cadence, scope, created_by)
       VALUES ($1, $2, 'user-lead', 'Weekly', 'weekly_delivery', 'weekly', '{"kind":"org"}', 'user-lead')`,
      [id, ORG],
    );
    await q.query('ALTER TABLE report_definitions DISABLE TRIGGER trigger_report_definitions_updated');
    try {
      await q.query('UPDATE report_definitions SET updated_at = $2 WHERE id = $1', [id, PAST]);
    } finally {
      await q.query('ALTER TABLE report_definitions ENABLE TRIGGER trigger_report_definitions_updated');
    }
  });
  return id;
}

const updatedAt = async (id: string): Promise<string> => new Date((await tdb.asOwner((q) => q.query<{ updated_at: string }>(
  'SELECT updated_at FROM report_definitions WHERE id = $1', [id]))).rows[0]!.updated_at).toISOString();

describe('report_definitions modtime trigger: scheduler bookkeeping is not an edit', () => {
  it('a claim (next_run_at alone) leaves updated_at unchanged', async () => {
    const id = await staleDefinition();
    await tdb.asOwner((q) => q.query("UPDATE report_definitions SET next_run_at = now() + interval '7 days' WHERE id = $1", [id]));
    expect(await updatedAt(id)).toBe(PAST);
  });

  it('recording a reported period (last_run_at alone) leaves updated_at unchanged', async () => {
    const id = await staleDefinition();
    await tdb.asOwner((q) => q.query('UPDATE report_definitions SET last_run_at = now() WHERE id = $1', [id]));
    expect(await updatedAt(id)).toBe(PAST);
  });

  it('an edit bumps updated_at, even when it also moves the schedule', async () => {
    const id = await staleDefinition();
    await tdb.asOwner((q) => q.query("UPDATE report_definitions SET cadence = 'monthly', next_run_at = now() WHERE id = $1", [id]));
    expect(await updatedAt(id)).not.toBe(PAST);
  });

  it('a pause bumps updated_at: the definition an editor holds has changed state', async () => {
    const id = await staleDefinition();
    await tdb.asOwner((q) => q.query(
      "UPDATE report_definitions SET is_active = false, paused_reason = 'entitlement', next_run_at = NULL WHERE id = $1", [id]));
    expect(await updatedAt(id)).not.toBe(PAST);
  });
});
