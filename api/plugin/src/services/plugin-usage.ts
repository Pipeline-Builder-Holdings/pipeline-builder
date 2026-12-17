// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Which of an org's pipelines use ONE plugin — `GET /plugins/plugin-usage?name=`'s
 * `pipelines` (who an upgrade of it affects).
 */

import { executeRows, stepLabelOf } from '@pipeline-builder/pipeline-data';
import { sql } from 'drizzle-orm';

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

/** Who is asking: another author's PRIVATE pipeline is theirs alone (a superadmin sees every one). */
export interface PluginUsageViewer {
  userId: string;
  isSuperAdmin: boolean;
}

/**
 * The org's live pipelines whose config resolves `plugin`, by RESOLVED identity
 * (the `versions` identity: a null publisher is the org's own / parent's row,
 * a publisher is that publisher's listing), from `pipeline_plugin_resolution`.
 * Another author's PRIVATE pipeline is left out, as every pipeline read does
 * (the private rung of pipeline-data's access-control-builder), unless the
 * viewer is a superadmin. One entry per pipeline and version, ordered by pipeline name; at most
 * {@link PLUGIN_USAGE_PIPELINES_CAP}, `truncated` when there were more.
 */
export async function pipelinesUsing(
  tx: Parameters<typeof executeRows>[0], orgId: string, viewer: PluginUsageViewer, plugin: { name: string; publisher: string | null },
): Promise<{ pipelines: PluginUsagePipeline[]; truncated: boolean }> {
  const rows = await executeRows<{
    pipeline_id: string; pipeline_name: string | null; version: string | null; steps: Array<[string, string]> | null;
  }>(tx, sql`
    SELECT r.pipeline_id, p.pipeline_name, r.resolved_version AS version,
           jsonb_agg(jsonb_build_array(r.stage_name, r.step_name)) AS steps
      FROM pipeline_plugin_resolution r
      JOIN pipelines p ON p.id::text = r.pipeline_id AND p.is_active = true AND p.deleted_at IS NULL AND p.org_id = ${orgId}
                      AND (p.visibility <> 'private' OR p.created_by = ${viewer.userId} OR ${viewer.isSuperAdmin})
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
