// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Which of an org's pipelines use ONE plugin — `GET /plugins/plugin-usage?name=`'s
 * `pipelines` (who an upgrade of it affects) — and how many templates the
 * caller can see reference each plugin (its `templateCounts`).
 */

import { SYSTEM_ORG_ID } from '@pipeline-builder/api-core';
import { executeRows, privateRungSql, runAsSysadminRead, stepLabelOf } from '@pipeline-builder/pipeline-data';
import { sql } from 'drizzle-orm';
import { pipelinePluginRefs } from '../helpers/pipeline-plugin-refs.js';

/** Most pipelines `GET /plugins/plugin-usage?name=` lists for one plugin. */
export const PLUGIN_USAGE_PIPELINES_CAP = 50;

/** One pipeline on one version of the plugin, with the steps on it. */
export interface PluginUsagePipeline {
  id: string;
  name: string | null;
  /** What those steps' config resolves to today; null when it resolves to nothing. */
  version: string | null;
  stepKeys: string[];
}

/**
 * The org's live pipelines whose config resolves `plugin`, by RESOLVED identity
 * (the `versions` identity: a null publisher is the org's own / parent's row,
 * a publisher is that publisher's listing), from `pipeline_plugin_resolution`.
 * Another author's PRIVATE pipeline is left out for the request's viewer, as
 * every pipeline read does (pipeline-data `privateRungSql`; a superadmin sees
 * it). One entry per pipeline and version, ordered by pipeline name; at most
 * {@link PLUGIN_USAGE_PIPELINES_CAP}, `truncated` when there were more.
 */
export async function pipelinesUsing(
  tx: Parameters<typeof executeRows>[0], orgId: string, plugin: { name: string; publisher: string | null },
): Promise<{ pipelines: PluginUsagePipeline[]; truncated: boolean }> {
  const rows = await executeRows<{
    pipeline_id: string; pipeline_name: string | null; version: string | null; steps: Array<[string, string]> | null;
  }>(tx, sql`
    SELECT r.pipeline_id, p.pipeline_name, r.resolved_version AS version,
           jsonb_agg(jsonb_build_array(r.stage_name, r.step_name)) AS steps
      FROM pipeline_plugin_resolution r
      JOIN pipelines p ON p.id::text = r.pipeline_id AND p.is_active = true AND p.deleted_at IS NULL AND p.org_id = ${orgId}
                      AND ${privateRungSql('p')}
     WHERE r.org_id = ${orgId}
       AND r.plugin_name = ${plugin.name}
       AND ${plugin.publisher === null ? sql`r.plugin_publisher IS NULL` : sql`r.plugin_publisher = ${plugin.publisher}`}
     GROUP BY r.pipeline_id, p.pipeline_name, r.resolved_version
     ORDER BY p.pipeline_name NULLS LAST, r.pipeline_id, r.resolved_version NULLS LAST
     LIMIT ${PLUGIN_USAGE_PIPELINES_CAP + 1}
  `);
  return {
    pipelines: rows.slice(0, PLUGIN_USAGE_PIPELINES_CAP).map((r) => ({
      id: r.pipeline_id,
      name: r.pipeline_name ?? null,
      version: r.version ?? null,
      stepKeys: [...new Set((r.steps ?? []).map(([stage, step]) => stepLabelOf(stage, step)))].sort(),
    })),
    truncated: rows.length > PLUGIN_USAGE_PIPELINES_CAP,
  };
}

/**
 * How many templates the caller can see reference each plugin, keyed like
 * `counts` (the bare `name` for an unqualified reference, `publisher/name` for
 * a qualified one): the org's live templates (another author's private draft
 * left out for the request's viewer, as every read does) plus the catalog — the
 * system org's and the parent org's `public` ones. Zero-count keys are absent.
 *
 * Its own read, opened with `openTx` (pipeline-data's `withTenantTx` in the
 * route): RLS lets a tenant see only its own and the system org's templates, so
 * with a parent org the read is widened as `CrudService` widens the template
 * list — the WHERE built here, before the widening, is the gate, and its
 * private rung reflects the real caller, not the widened scope.
 */
export async function templateCountsByPlugin(
  openTx: <T>(fn: (tx: Parameters<typeof executeRows>[0]) => Promise<T>) => Promise<T>,
  orgId: string,
  parentOrgId: string | undefined,
): Promise<Record<string, number>> {
  const catalogOrgs = [SYSTEM_ORG_ID.toLowerCase(), ...(parentOrgId ? [parentOrgId.toLowerCase()] : [])];
  const query = sql`
    SELECT CASE WHEN COALESCE(ref->>'publisher', '') = '' THEN ref->>'name'
                ELSE (ref->>'publisher') || '/' || (ref->>'name') END AS ref_key,
           COUNT(DISTINCT t.id) AS cnt
      FROM pipeline_templates t,
           ${pipelinePluginRefs(sql`t.props`)}
     WHERE t.is_active = true
       AND t.deleted_at IS NULL
       AND ref->>'name' IS NOT NULL
       AND (
         (t.org_id = ${orgId} AND ${privateRungSql('t')})
         OR (t.visibility = 'public' AND t.org_id IN (${sql.join(catalogOrgs.map((o) => sql`${o}`), sql`, `)}))
       )
     GROUP BY 1
  `;
  const read = () => openTx((tx) => executeRows<{ ref_key: string; cnt: string | number }>(tx, query));
  const rows = await (parentOrgId ? runAsSysadminRead(read) : read());
  const counts: Record<string, number> = {};
  for (const row of rows) {
    const n = typeof row.cnt === 'number' ? row.cnt : parseInt(String(row.cnt), 10);
    if (row.ref_key && Number.isFinite(n) && n > 0) counts[row.ref_key] = n;
  }
  return counts;
}
