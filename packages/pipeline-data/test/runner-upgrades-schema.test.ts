// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A connector's self-upgrades (`pipeline_runner_upgrades`), against the shipped
 * init script (PGlite): the status vocabulary, at most ONE upgrade in flight
 * per runner (the partial unique index), history kept, the cascade from the
 * runner row, tenant isolation, the drizzle mirror and the ownership entry
 * that makes an org purge / export cover it.
 */

import type { PGlite } from '@electric-sql/pglite';
import { describe, it, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import { RUNNER_UPGRADE_STATES } from '@pipeline-builder/api-core/pipeline-runners';
import { getTableColumns, getTableName } from 'drizzle-orm';
import { ORG_DATA_OWNERSHIP } from '../src/api/org-data-ownership.js';
import { schema } from '../src/database/drizzle-schema.js';
import { asTenant, bootInitDb } from '../src/testing/pglite-init.js';

const ORG_A = 'org-a';
const ORG_B = 'org-b';

let db: PGlite;
beforeAll(async () => { db = await bootInitDb(); }, 120_000);
afterAll(async () => { await db?.close(); });
beforeEach(async () => {
  await db.exec('DELETE FROM pipeline_runner_upgrades; DELETE FROM pipeline_runners;');
});

async function runner(org: string, label: string): Promise<string> {
  const r = await db.query<{ id: string }>(
    "INSERT INTO pipeline_runners (org_id, label, status) VALUES ($1, $2, 'active') RETURNING id", [org, label]);
  return r.rows[0]!.id;
}

async function upgrade(runnerId: string, org: string, status: string): Promise<string> {
  const r = await db.query<{ id: string }>(
    `INSERT INTO pipeline_runner_upgrades (runner_id, org_id, status, from_version, target_version, requested_by, deadline_at)
     VALUES ($1, $2, $3, '1.0.0', '1.1.0', 'u1', now() + interval '45 minutes') RETURNING id`, [runnerId, org, status]);
  return r.rows[0]!.id;
}

describe('pipeline_runner_upgrades', () => {
  it('accepts exactly the api-core upgrade states', async () => {
    const r = await runner(ORG_A, 'prod');
    for (const s of RUNNER_UPGRADE_STATES) {
      await db.exec('DELETE FROM pipeline_runner_upgrades');
      await expect(upgrade(r, ORG_A, s)).resolves.toMatch(/^[0-9a-f-]{36}$/);
    }
    await expect(upgrade(r, ORG_A, 'bogus')).rejects.toThrow(/check/i);
  });

  it('holds at most one upgrade in flight (requested | running) per runner; finished ones are history', async () => {
    const r = await runner(ORG_A, 'prod');
    const other = await runner(ORG_A, 'staging');
    await upgrade(r, ORG_A, 'succeeded');
    await upgrade(r, ORG_A, 'failed');
    const live = await upgrade(r, ORG_A, 'requested');
    await expect(upgrade(r, ORG_A, 'requested')).rejects.toThrow(/unique|duplicate/i);
    await expect(upgrade(r, ORG_A, 'running')).rejects.toThrow(/unique|duplicate/i);
    // Another runner is independent.
    await expect(upgrade(other, ORG_A, 'running')).resolves.toBeDefined();
    // Once the in-flight one finishes, a new one may start.
    await db.query("UPDATE pipeline_runner_upgrades SET status = 'failed', finished_at = now() WHERE id = $1", [live]);
    await expect(upgrade(r, ORG_A, 'requested')).resolves.toBeDefined();
    expect((await db.query('SELECT 1 FROM pipeline_runner_upgrades WHERE runner_id = $1', [r])).rows).toHaveLength(4);
  });

  it('names a runner that exists, and deleting the runner row removes its upgrades', async () => {
    await expect(db.query(
      `INSERT INTO pipeline_runner_upgrades (runner_id, org_id, status, target_version, requested_by, deadline_at)
       VALUES (gen_random_uuid(), $1, 'requested', '1.1.0', 'u1', now())`, [ORG_A])).rejects.toThrow();
    const r = await runner(ORG_A, 'prod');
    await upgrade(r, ORG_A, 'succeeded');
    await db.query('DELETE FROM pipeline_runners WHERE id = $1', [r]);
    expect((await db.query('SELECT 1 FROM pipeline_runner_upgrades')).rows).toHaveLength(0);
  });

  it('is own-org only: another org neither sees nor writes it', async () => {
    const r = await runner(ORG_A, 'prod');
    const id = await upgrade(r, ORG_A, 'running');
    await asTenant(db, { orgId: ORG_B }, async (q) => {
      expect((await q.query('SELECT 1 FROM pipeline_runner_upgrades')).rows).toHaveLength(0);
      expect((await q.query("UPDATE pipeline_runner_upgrades SET stage = 'done' WHERE id = $1", [id])).affectedRows).toBe(0);
    });
    await expect(asTenant(db, { orgId: ORG_B }, (q) => q.query(
      `INSERT INTO pipeline_runner_upgrades (runner_id, org_id, status, target_version, requested_by, deadline_at)
       VALUES ($1, $2, 'succeeded', '1.1.0', 'u1', now())`, [r, ORG_A]))).rejects.toThrow();
    await asTenant(db, { orgId: ORG_A }, async (q) => {
      expect((await q.query('SELECT 1 FROM pipeline_runner_upgrades')).rows).toHaveLength(1);
    });
  });

  it('the drizzle table mirrors the SQL columns', async () => {
    const t = schema.pipelineRunnerUpgrade;
    expect(getTableName(t)).toBe('pipeline_runner_upgrades');
    const sqlCols = (await db.query<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'pipeline_runner_upgrades'")).rows.map((c) => c.column_name).sort();
    expect(Object.values(getTableColumns(t)).map((c) => c.name).sort()).toEqual(sqlCols);
    expect(sqlCols).toEqual([
      'build_id', 'deadline_at', 'error_code', 'finished_at', 'from_version', 'id', 'next_poll_at', 'org_id',
      'requested_at', 'requested_by', 'runner_id', 'stage', 'status', 'target_version',
    ]);
  });

  it('an org purge removes it (hard, before its runner row), and the export carries it', () => {
    const hard = ORG_DATA_OWNERSHIP.pipeline.hard.map((t) => t.name);
    expect(hard).toContain('pipeline_runner_upgrades');
    expect(hard.indexOf('pipeline_runner_upgrades')).toBeLessThan(hard.indexOf('pipeline_runners'));
  });
});
