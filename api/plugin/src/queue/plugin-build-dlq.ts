// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import * as fs from 'fs';

import { SYSTEM_ACTOR_ID, createLogger, errorMessage, getServiceAuthHeader, recordAudit } from '@pipeline-builder/api-core';
import type { QuotaService } from '@pipeline-builder/api-core';
import { Worker } from 'bullmq';
import type { Job, ConnectionOptions } from 'bullmq';

import { isFinalAttempt, recordTerminalFailedBuildEvent } from './build-failures.js';
import { releasePluginQuota } from './build-quota.js';
import { BuildContextMissingError, cleanupBuildArtifacts, markBuildContextCleaned } from './build-workspace.js';
import {
  DLQ_NAME,
  getBuildCfg,
  getConnectionForDb,
  getAllTierQueues,
  getDeadLetterQueue,
  getOrgTier,
  getTierQueue,
  totalAttemptBudget,
} from './connections.js';
import { dlqHandOffJobId, dlqHandOffLanded } from './job-states.js';
import { config } from '../config.js';
import type { PluginBuildJobData } from '../helpers/plugin-helpers.js';

const logger = createLogger('plugin-build-queue');

/**
 * Whether a DLQ record is ABANDONED: nothing will run it again, yet it still
 * holds the build context (kept so an operator can replay it). That is every
 * `failed` record — a DLQ job waiting for another attempt sits in
 * `delayed`/`waiting`, never `failed`, whatever its `attemptsMade` — and a
 * `completed` one that gave up without handing the build back
 * (`slotHandedOff` unset). A completed record that DID hand off is pure
 * bookkeeping: its re-queued job owns the slot and the context now.
 *
 * Eviction and purge use it; `replayDlqJob` (requeue.ts) applies the same
 * rule to decide what may be replayed.
 */
export function isAbandonedDlqRecord(state: string, job: Pick<Job<PluginBuildJobData>, 'data'>): boolean {
  return state === 'failed' || (state === 'completed' && !job.data?.slotHandedOff);
}

/**
 * Emit the SINGLE terminal build-failure audit event at TRUE DLQ exhaustion /
 * give-up.
 *
 * The tier queue deliberately SUPPRESSES its final-attempt terminal emit for
 * retryable (DLQ-bound) failures — a DLQ retry may still succeed and produce a
 * `plugin.build.completed`. So for jobs that ultimately die in the DLQ, the one
 * terminal `plugin.build.failed` / `plugin.build.timeout` is emitted here,
 * exactly once, only when the build is genuinely abandoned. `causeMessage`
 * carries the underlying build failure (`job.data.lastError`) so the audit
 * records why the BUILD died, not the DLQ plumbing; `.timeout` is chosen when
 * that cause looks like a timeout, mirroring the tier queue's classification.
 *
 * Exported for the ONE case of abandonment that happens outside this module:
 * `failure-handler` failing to hand a retryable job over to the DLQ at all. That
 * job never enters the DLQ, so no path here can emit for it, and "exactly once"
 * still holds.
 */
export function emitTerminalBuildFailure(job: Job<PluginBuildJobData>, causeMessage: string | undefined): void {
  const { orgId, userId, pluginRecord } = job.data;
  const causeText = causeMessage ?? 'Build failed after exhausting all retries';
  const isTimeout = /timed out|timeout/i.test(causeText);
  recordAudit({
    action: isTimeout ? 'plugin.build.timeout' : 'plugin.build.failed',
    actorId: userId ?? SYSTEM_ACTOR_ID,
    orgId,
    targetType: 'plugin',
    details: {
      pluginName: pluginRecord.name,
      pluginVersion: pluginRecord.version,
      jobId: job.id,
      requestId: job.data.requestId,
      errorMessage: causeText,
      isTimeout,
    },
  });

  // Record the terminal `failed` build event for DORA metrics. The tier worker
  // deliberately SKIPS the failed event for retryable (DLQ-bound) jobs — a DLQ
  // retry may still succeed — so for a build that ultimately dies in the DLQ,
  // this is the ONLY place a `failed` build event is written. Without it,
  // change-failure-rate / build-failure metrics silently undercount every
  // DLQ-abandoned build. executionId keys on the DLQ job id (distinct from the
  // never-recorded original tier job), so this can't double-count. The helper
  // wraps the RLS insert in tenant context; fire-and-forget.
  recordTerminalFailedBuildEvent(orgId, job, {
    pluginName: pluginRecord.name,
    pluginVersion: pluginRecord.version,
    errorMessage: causeText,
    isTimeout,
  });
}

/** {@link dlqHandOffLanded} over every tier queue, answering `true` when they cannot be read. */
async function handOffLanded(job: Job<PluginBuildJobData>): Promise<boolean> {
  try {
    return await dlqHandOffLanded(job.id, getAllTierQueues().map(({ queue }) => queue));
  } catch (err) {
    logger.warn('Could not confirm a DLQ hand-off; leaving its slot with the hand-off', { jobId: job.id, error: errorMessage(err) });
    return true;
  }
}

/**
 * Release an ABANDONED DLQ record's slot (terminal failure, eviction, purge).
 * Same as {@link releasePluginQuota}, except a hand-off mark whose re-queued
 * job never landed is dropped first: the record still owns the slot.
 */
async function releaseAbandonedDlqSlot(job: Job<PluginBuildJobData>, quotaService: QuotaService): Promise<void> {
  if (job.data.slotHandedOff && !job.data.quotaReleased && !(await handOffLanded(job))) {
    delete job.data.slotHandedOff;
  }
  // Persists the cleared mark too (it writes `job.data` back).
  releasePluginQuota(job, quotaService);
}

let dlqWorker: Worker<PluginBuildJobData> | null = null;

const DLQ_ENFORCE_SCAN_INTERVAL_MS = config.queue.dlqScanIntervalMs;
let lastDlqEnforceMs = 0;

/**
 * Enforce DLQ max size by purging oldest terminal jobs first. Rate-limited
 * to once per DLQ_ENFORCE_SCAN_INTERVAL_MS and gated by a cheap getJobCounts
 * total-check so the expensive scan only runs when the queue is close to its
 * cap.
 */
export async function enforceDlqMaxSize(quotaService: QuotaService): Promise<void> {
  const now = Date.now();
  if (now - lastDlqEnforceMs < DLQ_ENFORCE_SCAN_INTERVAL_MS) return;
  lastDlqEnforceMs = now;

  const cfg = getBuildCfg();
  const q = getDeadLetterQueue();
  const counts = await q.getJobCounts('waiting', 'delayed', 'active', 'completed', 'failed');
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  if (total < cfg.dlqMaxSize) return;

  // Fetch the two evictable states SEPARATELY, because they must be purged
  // differently.
  //
  // A DLQ job's processor SUCCEEDS by re-queueing the build onto the main
  // queue, so a re-queued job sits in `completed` with
  // `attemptsMade (1) < maxAttempts (3)`. An attempt-count filter excluded
  // exactly the jobs that actually accumulate — and once `dlqMaxSize` of them
  // were retained, `total < dlqMaxSize` was false forever while every
  // retryable failure ran a full 5-state `getJobs` scan and purged NOTHING.
  const [completed, failed, pending] = await Promise.all([
    q.getJobs(['completed']),
    q.getJobs(['failed']),
    q.getJobs(['waiting', 'delayed', 'active']),
  ]);

  // Abandoned records (isAbandonedDlqRecord): nothing more will happen to
  // them, and they still hold the build artifacts (and, unless their terminal
  // handler already gave it back, the slot), so purging must hand both back.
  // Every `failed` one counts — one failed by an UnrecoverableError (a vanished
  // context, a stall past the limit) has attempts left on paper but will never
  // run again, and filtering on the count left those unevictable forever.
  const abandoned = [...failed, ...completed.filter((job) => isAbandonedDlqRecord('completed', job))];

  // Re-queued (completed, handed off) records: the NEW main-queue job owns the
  // slot AND the build artifacts, so evicting the DLQ record must NOT release
  // either — doing so would free a slot that is still in use and delete the
  // inputs the live build is about to read.
  const requeued = completed.filter((job) => !isAbandonedDlqRecord('completed', job));

  const oldestFirst = (a: { timestamp?: number }, b: { timestamp?: number }) => (a.timestamp ?? 0) - (b.timestamp ?? 0);
  requeued.sort(oldestFirst);
  abandoned.sort(oldestFirst);

  const purgeCount = completed.length + failed.length + pending.length - cfg.dlqMaxSize + 1;
  if (purgeCount <= 0) return;

  // Drop the already-handed-off records first — they are pure bookkeeping —
  // before touching abandoned ones, which an operator could still replay.
  const toPurge = [
    ...requeued.map((job) => ({ job, releaseResources: false })),
    ...abandoned.map((job) => ({ job, releaseResources: true })),
  ].slice(0, purgeCount);

  for (const { job, releaseResources } of toPurge) {
    if (releaseResources) {
      // Give the slot back unless the job already released it on exhaustion
      // (its terminal handler decremented + marked it) — purging is otherwise a
      // silent quota leak for any not-yet-terminal job we evict for capacity.
      await releaseAbandonedDlqSlot(job, quotaService);
      cleanupBuildArtifacts(job.data.buildRequest);
    }
    try {
      await job.remove();
    } catch (err) {
      logger.warn('Could not remove an evicted DLQ job', { jobId: job.id, error: errorMessage(err) });
      continue;
    }
    logger.info('Purged DLQ job', {
      jobId: job.id,
      pluginName: job.data.pluginRecord.name,
      reason: releaseResources ? 'abandoned' : 'already-requeued',
    });
  }
}

/** What a DLQ purge discarded: the exact count plus each job's id and owning org (for the audit row). */
export interface DlqPurgeResult {
  count: number;
  jobs: Array<{ jobId: string | null; orgId: string | null; pluginName: string | null }>;
}

export async function purgeDlq(quotaService: QuotaService): Promise<DlqPurgeResult> {
  const q = getDeadLetterQueue();
  // Split by state for the SAME reason `enforceDlqMaxSize` does. A DLQ job's
  // processor succeeds by re-queueing the build onto the MAIN queue, so a
  // handed-off `completed` record means a retry is in flight and the new
  // main-queue job now owns the org's build slot AND the build artifacts.
  // Releasing those here freed a slot still in use and deleted the inputs a
  // live build was about to read — an operator "clear the DLQ" quietly broke
  // every in-flight retry. Only records that will never run again hand their
  // resources back: the queued ones and the abandoned ones (isAbandonedDlqRecord).
  const [completed, rest] = await Promise.all([
    q.getJobs(['completed']),
    q.getJobs(['waiting', 'delayed', 'failed']),
  ]);
  const requeued = completed.filter((job) => !isAbandonedDlqRecord('completed', job));
  const abandoned = [...rest, ...completed.filter((job) => isAbandonedDlqRecord('completed', job))];

  for (const job of abandoned) {
    // Release each still-reserved slot before obliterating — jobs that never
    // reached a terminal handler would otherwise leak quota until period reset.
    await releaseAbandonedDlqSlot(job, quotaService);
    cleanupBuildArtifacts(job.data.buildRequest);
  }
  await q.obliterate({ force: true });
  const all = [...requeued, ...abandoned];
  return {
    count: all.length,
    jobs: all.map((job) => ({
      jobId: job.id ?? null,
      orgId: job.data?.orgId ?? null,
      pluginName: job.data?.pluginRecord?.name ?? null,
    })),
  };
}

// ---------------------------------------------------------------------------
// DLQ worker -- re-queues retryable jobs back to the main queue
// ---------------------------------------------------------------------------

export function startDlqWorker(quotaService: QuotaService): void {
  if (dlqWorker) return;

  dlqWorker = new Worker<PluginBuildJobData>(DLQ_NAME,
    async (job: Job<PluginBuildJobData>) => {
      const { orgId, pluginRecord, buildRequest, totalAttempts } = job.data;
      const budget = totalAttemptBudget();

      if ((totalAttempts ?? 0) >= budget) {
        // The build context is KEPT: this completed, never-handed-off record is
        // replayable (requeue.ts), and eviction / purge hand the context back.
        releasePluginQuota(job, quotaService);
        emitTerminalBuildFailure(job, job.data.lastError);
        logger.warn('DLQ: max total attempts reached, giving up', {
          jobId: job.id,
          pluginName: pluginRecord.name,
          totalAttempts,
        });
        return;
      }

      // The DLQ worker only re-queues (the main worker rebuilds); it needs the
      // context to still be recoverable. Local dir present ⇒ same replica; else
      // an S3 key means the main worker can rehydrate it (ensureLocalBuildContext).
      // Unrecoverable: no retry can bring a vanished context back.
      if (!fs.existsSync(buildRequest.contextDir) && !buildRequest.s3Key) {
        throw new BuildContextMissingError(`${buildRequest.contextDir} (no S3 key to restore from)`);
      }

      // Best-effort keep-warm of the local dir (no-op when it lives on another
      // replica — the S3 object is what the rebuild will use).
      try { fs.utimesSync(buildRequest.contextDir, new Date(), new Date()); } catch { /* ignore */ }

      logger.info('DLQ: re-queuing job', {
        jobId: job.id,
        pluginName: pluginRecord.name,
        dlqAttempt: job.attemptsMade,
        totalAttempts,
      });

      // The slot-wait clock is per RUN: carried over, the retry's first slot
      // denial would measure from the original run's wait (possibly hours ago)
      // and fail terminally at once.
      const { failureCategory: _, lastError: __, slotDelays: _sd, slotWaitStartedAt: _sw, slotHandedOff: _ho, ...cleanData } = job.data;
      const tier = await getOrgTier(quotaService, orgId, getServiceAuthHeader({ serviceName: 'plugin', orgId, role: 'member' }));

      // Mark the hand-off BEFORE making it. The re-queued job (carrying this
      // record's own `quotaReleased`) owns this org's plugin-quota slot and
      // releases it on its terminal, so the original DLQ record must stop
      // claiming it or `purgeDlq` / the auto-purge will release the SAME slot
      // again when they evict this lingering completed record.
      //
      // Its OWN flag, not `quotaReleased`: that one is copied into the re-queued
      // job, so setting it here meant a processor RETRY (the add below failed
      // once) re-queued a build that believed its slot was already released —
      // and its terminal failure then never gave the slot back.
      //
      // Ordering matters because either write can fail. Adding first left a
      // window where the retry was live but the record still claimed the slot —
      // a double-release, which frees capacity that is genuinely in use.
      // Marking first leaves a mark with nothing behind it if every `add` then
      // fails; the record's terminal / eviction / purge release checks whether
      // the hand-off job exists before honouring the mark
      // (releaseAbandonedDlqSlot), so that slot still comes back.
      job.data.slotHandedOff = true;
      await job.updateData(job.data);

      // Deterministic job id so a re-run of this processor (BullMQ retries it on
      // any throw below) cannot enqueue the same build twice.
      await getTierQueue(tier).add(`retry-${pluginRecord.name}`, cleanData, {
        jobId: dlqHandOffJobId(job.id),
      });
    },
    {
      connection: getConnectionForDb(0) as ConnectionOptions,
      concurrency: 1,
    },
  );

  dlqWorker.on('failed', (job, error) => {
    if (!job) return;

    const final = isFinalAttempt(job, error);

    logger.error('DLQ retry failed', {
      jobId: job.id,
      pluginName: job.data.pluginRecord.name,
      error: error.message,
      attemptsMade: job.attemptsMade,
      isFinalAttempt: final,
    });

    if (!final) return;
    // The build context is KEPT for an operator's replay (requeue.ts): the
    // DLQ retains this failed record (removeOnFail: false) for exactly that,
    // and eviction / purge hand the context back. Unless it is already gone —
    // then say so on the record, so a replay is refused up front rather than
    // reserving a slot for a build that dies in ensureLocalBuildContext.
    if (error instanceof BuildContextMissingError) void markBuildContextCleaned(job);
    // The build is genuinely abandoned — emit the single terminal audit
    // event. Prefer the original build failure (lastError) over this DLQ
    // processing error so the trail records why the BUILD died.
    emitTerminalBuildFailure(job, job.data.lastError ?? error.message);
    logger.warn('DLQ exhausted all retries; build abandoned (context kept for a replay)', {
      jobId: job.id,
      pluginName: job.data.pluginRecord.name,
    });
    return releaseAbandonedDlqSlot(job, quotaService);
  });

  // An EventEmitter with no 'error' listener throws the error: without this a
  // Redis blip on the DLQ worker's connection crashed the process.
  dlqWorker.on('error', (err) => {
    logger.error('DLQ worker error', { error: errorMessage(err) });
  });

  dlqWorker.on('completed', (job) => {
    logger.info('DLQ job processed', { jobId: job.id, name: job.name });
  });

  logger.info('DLQ worker started');
}

/** Close the DLQ worker (graceful-shutdown step, before tier workers). */
export async function closeDlqWorker(): Promise<void> {
  if (dlqWorker) {
    await dlqWorker.close();
    dlqWorker = null;
  }
}
