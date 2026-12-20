// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Report and exposure queries whose defect only shows on a REAL Postgres (the
 * shipped init script), through the real functions:
 *
 *  - a DORA incident belongs to the deploy it followed, in ITS org, whichever
 *    pipeline that was: a per-pipeline view or a rollup must not move it;
 *  - an execution's failing stage / action / reason are its FIRST failure;
 *  - a commit that reached production is not "stuck", wherever it went next;
 *  - a publish refresh measures the gap of a prerelease version;
 *  - a fan-out larger than one statement's bind limit is written;
 *  - the purge guard sees an image-less version held by an open exposure;
 *  - the stakeholder-report purge locks the tombstones it picks, so a recipient
 *    re-added (revived) meanwhile is not hard-deleted.
 */

import { randomUUID } from 'node:crypto';
import type { PGlite } from '@electric-sql/pglite';
import { describe, it, expect, beforeAll, afterAll, beforeEach, jest } from '@jest/globals';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { bootInitDb } from '../src/testing/pglite-init.js';

let pg: PGlite;
let db: ReturnType<typeof drizzle>;
const statements: string[] = [];

jest.unstable_mockModule('../src/database/tenancy.js', () => ({
  withTenantTx: (fn: (tx: unknown) => unknown) => fn(db),
  withTenantTxRead: (fn: (tx: unknown) => unknown) => fn(db),
  runWithTenantContext: <T>(_ctx: unknown, fn: () => T) => fn(),
  getTenantContext: () => undefined,
  tenantContext: { run: <T>(_ctx: unknown, fn: () => T) => fn(), getStore: () => undefined },
  runAsSysadminRead: <T>(fn: () => T) => fn(),
}));
const passThrough = { getOrSet: <T>(_k: string, fn: () => Promise<T>) => fn(), invalidatePattern: async () => undefined };
jest.unstable_mockModule('../src/api/reporting/caches.js', () => ({
  inventoryCache: passThrough,
  timeseriesCache: passThrough,
  invalidateOrgReports: async () => undefined,
}));

const { reportingService } = await import('../src/api/reporting-service.js');
const { getPromotionView } = await import('../src/api/reporting/analytics-queries.js');
const { refreshLatestForPlugin, upsertExposures } = await import('../src/api/reporting/plugin-exposure.js');
const { StakeholderReportStore } = await import('../src/api/reporting/stakeholder/store.js');
const { versionReferencedPredicate, findVersionReferences } = await import('../src/api/version-references.js');

const ORG_A = 'aaaaaaaaaaaaaaaaaaaaaaa3';
const ORG_B = 'bbbbbbbbbbbbbbbbbbbbbbb3';
const PIPE_A1 = randomUUID();
const PIPE_A2 = randomUUID();
const PIPE_B = randomUUID();
const ORG_OF: Record<string, string> = { [PIPE_A1]: ORG_A, [PIPE_A2]: ORG_A, [PIPE_B]: ORG_B };

beforeAll(async () => {
  pg = await bootInitDb();
  db = drizzle(pg, { logger: { logQuery: (query) => { statements.push(query); } } });
  for (const [id, org] of Object.entries(ORG_OF)) {
    await pg.query(
      `INSERT INTO pipelines (id, org_id, project, organization, pipeline_name, props, created_by, updated_by)
       VALUES ($1::uuid, $2, $3, 'acc', $3, '{}'::jsonb, 'u1', 'u1')`,
      [id, org, `p-${id}`],
    );
  }
}, 120_000);
afterAll(async () => { await pg?.close(); });
beforeEach(async () => {
  for (const t of ['pipeline_events', 'incidents', 'dora_deployments', 'pipeline_plugin_resolution', 'plugin_vuln_exposure']) {
    await pg.query(`DELETE FROM ${t}`);
  }
});

async function event(pipe: string, exec: string, e: {
  type: 'PIPELINE' | 'STAGE' | 'ACTION';
  status: string;
  at: string;
  stage?: string;
  action?: string;
  env?: string;
  error?: string;
}): Promise<void> {
  await pg.query(
    `INSERT INTO pipeline_events
       (pipeline_id, org_id, event_source, event_type, status, execution_id, stage_name, action_name,
        started_at, completed_at, environment, error_message, source_event_id, created_at)
     VALUES ($1, $2, 'codepipeline', $3, $4, $5, $6, $7, $8, $8, $9, $10, $11, $8)`,
    [pipe, ORG_OF[pipe], e.type, e.status, exec, e.stage ?? null, e.action ?? null, e.at, e.env ?? null, e.error ?? null, randomUUID()],
  );
}
const deploy = (pipe: string, exec: string, at: string) =>
  event(pipe, exec, { type: 'STAGE', status: 'SUCCEEDED', stage: 'Deploy', env: 'production', at });
const incident = (org: string, at: string, resolved: string) => pg.query(
  `INSERT INTO incidents (incident_id, org_id, environment, opened_at, resolved_at, severity)
   VALUES ($1, $2, 'production', $3, $4, 'sev2')`,
  [randomUUID(), org, at, resolved],
);

describe('DORA incident correlation', () => {
  const FROM = '2026-11-01T00:00:00Z';
  const TO = '2026-11-14T23:59:59Z';

  it('a per-pipeline view never takes an incident that followed ANOTHER pipeline\'s deploy', async () => {
    await deploy(PIPE_A1, 'a1', '2026-11-03T08:00:00Z');
    await deploy(PIPE_A2, 'a2', '2026-11-03T10:00:00Z');
    await incident(ORG_A, '2026-11-03T11:00:00Z', '2026-11-03T12:00:00Z');

    const view = (pipelineId: string) => reportingService.getDoraMetrics(ORG_A, FROM, TO, undefined, { pipelineId });
    const [one, two] = [await view(PIPE_A1), await view(PIPE_A2)];
    expect(one.environments[0]?.changeFailureRate).toMatchObject({ postDeployFailures: 0, attempts: 1 });
    expect(one.meanTimeToRestore.incidents).toBe(0);
    expect(two.environments[0]?.changeFailureRate).toMatchObject({ postDeployFailures: 1, attempts: 1 });
    expect(two.meanTimeToRestore).toMatchObject({ incidents: 1, restored: 1, medianSeconds: 3600 });

    const trend = await reportingService.getDoraTrend(ORG_A, 'week', FROM, TO, undefined, { pipelineId: PIPE_A1 });
    expect(trend).toEqual([expect.objectContaining({ total: 1, postDeployFailures: 0 })]);
  });

  it('a rollup attributes an incident inside its own org only', async () => {
    await deploy(PIPE_A1, 'a1', '2026-11-03T08:00:00Z');
    await deploy(PIPE_B, 'b1', '2026-11-03T10:00:00Z');
    await incident(ORG_A, '2026-11-03T11:00:00Z', '2026-11-03T12:00:00Z');
    // Org B deployed nothing within the window of ITS incident.
    await incident(ORG_B, '2026-11-09T11:00:00Z', '2026-11-09T12:00:00Z');
    await deploy(PIPE_A2, 'a2', '2026-11-09T10:00:00Z');

    const dora = await reportingService.getDoraMetrics(ORG_A, FROM, TO, [ORG_A, ORG_B]);
    // Only org A's incident followed a deploy of its own org (a1).
    expect(dora.environments[0]?.changeFailureRate).toMatchObject({ postDeployFailures: 1, attempts: 3 });
    expect(dora.meanTimeToRestore.incidents).toBe(1);
  });
});

describe('listPipelineExecutions', () => {
  it('names the FIRST failure, whatever order the events were stored in', async () => {
    const failed = (stage: string, action: string, at: string) => Promise.all([
      event(PIPE_A1, 'x1', { type: 'STAGE', status: 'FAILED', stage, at }),
      event(PIPE_A1, 'x1', { type: 'ACTION', status: 'FAILED', stage, action, error: `${action} broke`, at }),
    ]);
    await failed('Cleanup', 'notify', '2026-11-03T10:05:00Z');
    await failed('Build', 'compile', '2026-11-03T10:00:00Z');

    // The planner is free to read the table in heap order; an index that happens
    // to return events by time must not be what makes the answer right.
    await pg.query('SET enable_indexscan = off');
    await pg.query('SET enable_bitmapscan = off');
    const [run] = await reportingService.listPipelineExecutions(ORG_A, PIPE_A1);
    await pg.query('RESET enable_indexscan');
    await pg.query('RESET enable_bitmapscan');
    expect(run).toMatchObject({ failing_stage: 'Build', failing_action: 'compile', failure: { message: 'compile broke' } });
  });
});

describe('getPromotionView', () => {
  it('a commit that reached production is not stuck when it reaches staging afterwards (a hotfix)', async () => {
    for (const [environment, at] of [['production', '2026-09-10T08:00:00Z'], ['staging', '2026-09-10T10:00:00Z']]) {
      await pg.query(
        `INSERT INTO dora_deployments (org_id, pipeline_id, execution_id, environment, deployed_at, succeeded, commit_sha)
         VALUES ($1, $2, $3, $4, $5, true, $6)`,
        [ORG_A, PIPE_A1, randomUUID(), environment, at, 'a'.repeat(40)],
      );
    }
    const view = await getPromotionView({ orgId: ORG_A, from: '2026-09-01T00:00:00Z', to: '2026-10-01T00:00:00Z' } as never);
    expect(view).toMatchObject({ stuckCount: 0, commits: [{ stuck: false, furthest: 'production' }] });
  });
});

describe('refreshLatestForPlugin', () => {
  const resolved = (step: string, version: string) => pg.query(
    `INSERT INTO pipeline_plugin_resolution (org_id, pipeline_id, stage_name, step_name, plugin_name, resolved_version)
     VALUES ($1, $2, 'Build', $3, 'trivy', $4)`,
    [ORG_A, PIPE_A1, step, version],
  );
  const gaps = async () => Object.fromEntries((await pg.query<{ step_name: string; version_gap: string | null }>(
    'SELECT step_name, version_gap FROM pipeline_plugin_resolution')).rows.map((r) => [r.step_name, r.version_gap]));

  it('measures a prerelease or build-tagged resolved version instead of failing every row', async () => {
    await resolved('pre', '1.2.3-beta.1');
    await resolved('build', '1.2.4+meta.7');
    await resolved('plain', '1.1.0');
    expect(await refreshLatestForPlugin('trivy', { orgId: ORG_A }, '1.2.4')).toBe(3);
    expect(await gaps()).toEqual({ pre: 'patch', build: 'none', plain: 'minor' });
  });

  it('measures against a prerelease latest', async () => {
    await resolved('plain', '1.2.0');
    expect(await refreshLatestForPlugin('trivy', { orgId: ORG_A }, '2.0.0-rc.1')).toBe(1);
    expect(await gaps()).toEqual({ plain: 'major' });
  });
});

describe('upsertExposures', () => {
  it('writes a fan-out wider than one statement can bind', async () => {
    const inputs = Array.from({ length: 5000 }, (_, i) => ({
      orgId: ORG_A,
      pipelineId: `pipe-${i}`,
      pluginName: 'trivy',
      pluginVersion: '1.0.0',
      source: 'deployed' as const,
      criticalCount: 1,
      highCount: 0,
    }));
    expect(await upsertExposures(inputs)).toBe(5000);
  }, 60_000);
});

describe('the purge guard', () => {
  it('agrees with findVersionReferences about an image-less version held by a deployed exposure', async () => {
    await upsertExposures([{
      orgId: ORG_A, pipelineId: PIPE_A1, pluginName: 'lint', pluginVersion: '1.0.0', source: 'deployed', criticalCount: 1, highCount: 0,
    }]);
    const refs = await findVersionReferences({ pluginName: 'lint', pluginVersion: '1.0.0', ownerOrgId: ORG_A });
    expect(refs.map((r) => r.source)).toEqual(['exposure']);
    const res = await db.execute(sql`SELECT ${versionReferencedPredicate({
      digest: sql`NULL::text`, name: sql`'lint'`, version: sql`'1.0.0'`, orgId: sql`${ORG_A}::text`,
    })} AS held`);
    expect((res.rows as Array<{ held: boolean }>)[0]?.held).toBe(true);
  });
});

describe('the stakeholder-report purge', () => {
  beforeAll(async () => {
    await pg.query(
      `INSERT INTO report_definitions (id, org_id, owner_id, name, template, cadence, scope, created_by, deleted_at, purge_after)
       VALUES ('def-1', $1, 'u1', 'Weekly', 'weekly_delivery', 'weekly', '{}'::jsonb, 'u1', '2026-01-01', '2026-01-31')`, [ORG_A]);
    await pg.query(
      `INSERT INTO report_runs (id, org_id, definition_id, period_start, period_end, period_label, deleted_at, purge_after)
       VALUES ('run-1', $1, 'def-2', '2025-12-01', '2025-12-08', 'w49', '2026-01-01', '2026-01-31')`, [ORG_A]);
    await pg.query(
      `INSERT INTO report_recipients (id, org_id, email, created_by, deleted_at, purge_after)
       VALUES ('rcp-1', $1, 'a@example.com', 'u1', '2026-01-01', '2026-01-31')`, [ORG_A]);
  });

  it.each([
    ['report_run', 'report_runs'], ['report_definition', 'report_definitions'], ['report_recipient', 'report_recipients'],
  ])('picks the due %s tombstones FOR UPDATE SKIP LOCKED before deleting them', async (entity, table) => {
    const target = new StakeholderReportStore().purgeableEntities().find((e) => e.name === entity)!;
    statements.length = 0;
    expect(await target.purgeExpired(new Date('2026-06-01T00:00:00Z'), 10)).toBe(1);
    expect(statements[0]).toContain(`from "${table}"`);
    expect(statements[0]).toMatch(/for update skip locked$/i);
  });
});
