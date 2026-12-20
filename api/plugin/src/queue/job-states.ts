// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The BullMQ job states and job kinds the build queues care about, named once.
 *
 * `prioritized` is the one that keeps getting left out: a job added with a
 * `priority` (every remediation job) waits in BullMQ's prioritized set, NOT in
 * `waiting`, so a list of "queued" states without it silently skips the whole
 * remediation backlog — its depth gauge, its context-dir protection, its slot
 * reconciliation.
 */

import { PLUGIN_REMEDIATION_JOB_NAME } from '@pipeline-builder/api-core';
import type { Job, JobType } from 'bullmq';

/** Queued and not yet running. */
export const QUEUED_JOB_STATES = ['waiting', 'prioritized', 'delayed', 'waiting-children'] as const satisfies readonly JobType[];

/** Running right now. */
export const RUNNING_JOB_STATES = ['active'] as const satisfies readonly JobType[];

/** Queued or running: a job in one of these will still do work. */
export const LIVE_JOB_STATES = [...QUEUED_JOB_STATES, ...RUNNING_JOB_STATES] as const;

/** Every state the queue-depth gauge reports (bounded label values). */
export const GAUGE_JOB_STATES = ['waiting', 'prioritized', 'active', 'completed', 'failed', 'delayed'] as const satisfies readonly JobType[];

/** The DLQ's state sets, each its own BullMQ set (nothing there is prioritized). */
export const DLQ_JOB_STATES = ['waiting', 'delayed', 'active', 'completed', 'failed'] as const satisfies readonly JobType[];

/**
 * Whether a build-queue job is a nightly CVE remediation rather than a build.
 * A remediation holds no `plugins` quota slot by design (its fix versions are
 * stored with `quota_reset_at` NULL, so they are never counted and never
 * refunded) and no build context, and its data has no `pluginRecord`.
 */
export function isRemediationJob(job: Pick<Job<unknown>, 'name' | 'data'>): boolean {
  return job.name === PLUGIN_REMEDIATION_JOB_NAME || (job.data as { kind?: unknown } | undefined)?.kind === 'plugin-remediation';
}

/**
 * The tier-queue job id a DLQ record hands its build back under. Fixed per
 * record, so a retried DLQ processor cannot enqueue the build twice — and so
 * whoever later settles the record's slot can tell whether the hand-off landed.
 */
export function dlqHandOffJobId(dlqRecordId: string | undefined): string {
  return `dlq-retry:${dlqRecordId}`;
}

/**
 * Whether the re-queued job a DLQ record handed off to exists in any of
 * `tierQueues`. The DLQ processor marks `slotHandedOff` BEFORE its add, so a
 * record whose add failed carries the mark with nothing owning the slot.
 * Rejects when a queue cannot be read; callers then treat it as landed
 * (stranding a slot self-heals at the period reset; releasing one a live build
 * owns over-admits now).
 */
export async function dlqHandOffLanded(dlqRecordId: string | undefined, tierQueues: ReadonlyArray<{ getJob(id: string): Promise<unknown> }>): Promise<boolean> {
  const found = await Promise.all(tierQueues.map((q) => q.getJob(dlqHandOffJobId(dlqRecordId))));
  return found.some(Boolean);
}
