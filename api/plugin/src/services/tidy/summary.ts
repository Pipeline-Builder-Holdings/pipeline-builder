// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * An org's last tidy computation, in brief (`plugin_tidy_summaries`, one row
 * per org): every preview and every real run of the daily job records it, so
 * `GET /plugins/tidy/summary` answers from one row — no planning, no
 * image-registry call. Recording is fail-soft: a failed write is logged and
 * counted (`plugin_tidy_failed_total{stage="summary"}`), never the preview's or
 * the run's failure. The newest computation wins: an older one finishing late
 * (a slow preview overtaken by a run) does not overwrite it.
 */

import { createLogger, errorMessage } from '@pipeline-builder/api-core';
import { incCounter } from '@pipeline-builder/api-server';
import { schema, type PluginTidySummary } from '@pipeline-builder/pipeline-data';
import { eq, sql } from 'drizzle-orm';

import type { AutoTidyMode } from './settings.js';
import { elevated } from '../ecosystem/store.js';

const logger = createLogger('plugin-tidy');

/** What computed a summary. */
export type TidySummarySource = 'preview' | 'run';

/** An org's last tidy computation (the `last` of `GET /plugins/tidy/summary`). */
export interface TidySummary {
  source: TidySummarySource;
  /** When it was computed (ISO). */
  generatedAt: string;
  mode: AutoTidyMode;
  /** Versions on their way out: warn + warnQueued + warned + deactivate + deactivated + retire. */
  staleVersions: number;
  /** The preview: versions it would retire now; a run: versions it retired. */
  retiring: number;
  /** Bytes tidying frees; null when unmeasured (a run never measures). */
  bytesFreed: number | null;
  measured: boolean;
}

/** The slice of a tidy report a summary is made of (pass.ts `TidyOrgReport`). */
export interface TidySummaryReport {
  orgId: string;
  generatedAt: string;
  mode: AutoTidyMode;
  totals: { warn: number; warnQueued: number; warned: number; deactivate: number; deactivated: number; retire: number; bytesFreed: number | null };
  storage: { measured: boolean };
  versions: ReadonlyArray<{ action?: string }>;
}

/** A report in brief: a run's `retiring` is what it actually retired. */
export function summarizeTidyReport(report: TidySummaryReport, source: TidySummarySource): TidySummary {
  const t = report.totals;
  return {
    source,
    generatedAt: report.generatedAt,
    mode: report.mode,
    staleVersions: t.warn + t.warnQueued + t.warned + t.deactivate + t.deactivated + t.retire,
    retiring: source === 'run' ? report.versions.filter((v) => v.action === 'retired').length : t.retire,
    bytesFreed: report.storage.measured ? t.bytesFreed : null,
    measured: report.storage.measured,
  };
}

const S = () => schema.pluginTidySummary;

/** Record an org's summary of `report`. Never throws. */
export async function recordTidySummary(report: TidySummaryReport, source: TidySummarySource): Promise<void> {
  const org = report.orgId.toLowerCase();
  const s = summarizeTidyReport(report, source);
  const values = {
    source: s.source,
    generatedAt: new Date(s.generatedAt),
    mode: s.mode,
    staleVersions: s.staleVersions,
    retiring: s.retiring,
    bytesFreed: s.bytesFreed,
    measured: s.measured,
  };
  try {
    await elevated((tx) => tx.insert(S()).values({ orgId: org, ...values })
      .onConflictDoUpdate({ target: S().orgId, set: values, setWhere: sql`${S().generatedAt} <= excluded.generated_at` }));
  } catch (err) {
    incCounter('plugin_tidy_failed_total', { stage: 'summary' });
    logger.warn('Tidy summary not recorded; the last one stands', { orgId: org, source, error: errorMessage(err) });
  }
}

/** An org's last summary, or null before any computation. */
export async function readTidySummary(orgId: string): Promise<TidySummary | null> {
  const rows = await elevated((tx) => tx.select().from(S()).where(eq(S().orgId, orgId.toLowerCase())).limit(1)) as PluginTidySummary[];
  const row = rows[0];
  if (!row) return null;
  return {
    source: row.source,
    generatedAt: row.generatedAt.toISOString(),
    mode: row.mode,
    staleVersions: row.staleVersions,
    retiring: row.retiring,
    bytesFreed: row.bytesFreed === null ? null : Number(row.bytesFreed),
    measured: row.measured,
  };
}
