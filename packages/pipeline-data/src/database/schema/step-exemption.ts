// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `pipeline_step_exemptions` — the break-glass for a failing security step
 * (api-core `types/step-exemptions.ts`). One row per request; at most one live
 * (pending or approved) request per (pipeline, step), enforced by a partial
 * unique index. An approval past its `expires_at` no longer applies; the next
 * request on that step marks it `expired` before inserting. Owned by the
 * pipeline service; removed with its pipeline (FK cascade) and on an org purge.
 */

import type { StepExemptionApproval, StepExemptionStatus } from '@pipeline-builder/api-core';
import { sql } from 'drizzle-orm';
import { index, pgTable, text, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';
import { pipeline } from './pipeline.js';

export const pipelineStepExemption = pgTable('pipeline_step_exemptions', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: varchar('org_id', { length: 255 }).notNull(),
  pipelineId: uuid('pipeline_id').notNull().references(() => pipeline.id, { onDelete: 'cascade' }),
  /** `<stageName>/<alias ?? name>` — pipeline-core `pluginStepLabel`. */
  stepKey: varchar('step_key', { length: 255 }).notNull(),
  /** For display: `publisher/name` or `name`. */
  plugin: varchar('plugin', { length: 255 }).notNull(),
  /**
   * The plugin the step resolved to when the request was filed (api-core
   * `StepExemptionPlugin`): synth applies the exemption only while the step
   * still runs this name, version and image digest.
   */
  pluginName: varchar('plugin_name', { length: 255 }).notNull(),
  pluginVersion: varchar('plugin_version', { length: 50 }).notNull(),
  pluginDigest: varchar('plugin_digest', { length: 71 }),
  reason: text('reason').notNull(),
  status: varchar('status', { length: 16 }).$type<StepExemptionStatus>().default('pending').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  requestedBy: text('requested_by').notNull(),
  requestedAt: timestamp('requested_at', { withTimezone: true }).defaultNow().notNull(),
  decidedBy: text('decided_by'),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
  /** How the approval was given; null until approved. */
  approval: varchar('approval', { length: 16 }).$type<StepExemptionApproval>(),
  rejectionReason: text('rejection_reason'),
  revokedBy: text('revoked_by'),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  /** When the requester was told the approval lapses soon (once per exemption). */
  expiryWarnedAt: timestamp('expiry_warned_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  oneLive: uniqueIndex('pipeline_step_exemptions_one_live_uq')
    .on(table.pipelineId, table.stepKey)
    .where(sql`status IN ('pending', 'approved')`),
  pipelineIdx: index('pipeline_step_exemptions_pipeline_idx').on(table.pipelineId, table.requestedAt),
  orgStatusIdx: index('pipeline_step_exemptions_org_status_idx').on(table.orgId, table.status),
}));

export type PipelineStepExemption = typeof pipelineStepExemption.$inferSelect;
export type PipelineStepExemptionInsert = typeof pipelineStepExemption.$inferInsert;
