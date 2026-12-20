// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The `plugin-remediation` queue job (docs/plugin-publishing.md "Scan gates").
 *
 * Queued by the nightly rescan at the end of a completed pass
 * (services/remediation/queueing.ts) on the org's plugin build TIER queue with a
 * BullMQ priority, so it runs on the same workers as builds and always AFTER
 * un-prioritised user builds. On top of the worker's own gates it holds:
 *  - a fleet-wide remediation slot: at most PLUGIN_REMEDIATION_CONCURRENCY at
 *    once (the shared-base pass has its own PLUGIN_REMEDIATION_BASE_CONCURRENCY);
 *  - the org's normal build slot (the `flexible` class, so remediation never
 *    eats the org's standard headroom) and the replica build budget per build.
 * Without a slot it is delayed (no attempt spent) and tried again.
 *
 * It spends no build credits (build-credits.ts) and reserves no `plugins` quota
 * slot (build-quota.ts): remediation versions don't count toward the plugin quota.
 *
 * The row in `plugin_remediations` is the source of truth; the job re-reads it
 * and acts only while it is still active. One run:
 *   queued → rebuild → libraries → (engine) →
 *     nothing fixable  → needs_owner (N39)
 *     propose          → awaiting_approval (N36 awaiting; N39 for the rest)
 *     apply            → published → rolling_out (N36; N39 for the rest)
 * An APPROVED remediation (awaiting_approval + decided) re-runs the engine and
 * publishes its verified result. A `kind = 'toolchain'` row (a managed
 * toolchain release) runs services/remediation/toolchain.ts instead: it only
 * ever records a release candidate — the job never publishes one; a system-org
 * admin approves it through routes/toolchain-fixes.ts. A canary fixture runs as a dry run (never
 * published). Errors: a fail-closed engine error (SOURCE_CHECKSUM_MISMATCH)
 * fails it at once; anything else is retried by BullMQ and fails it
 * (`error`, a short code) on the last attempt — through the worker's `failed`
 * handler ({@link failAbandonedRemediation}) when the run could not end the row
 * itself.
 */

import * as fs from 'fs';
import * as os from 'os';
import path from 'path';

import {
  ACTIVE_BUILD_REMEDIATION_STAGES,
  createLogger,
  createQuotaService,
  getServiceAuthHeader,
  PLUGIN_REMEDIATION_JOB_NAME,
  pluginRemediationApprovedJobId,
  type QuotaService,
  errorMessage,
  isSystemOrgId,
  nextRemediationVersion,
  remediationArtifactPrefix,
  remediationDiffKey,
  remediationPatchedSourceKey,
  remediationPublishMode,
  type PluginRemediationJobData,
  type RemediationVersionBump,
  type PluginSmokeTest,
} from '@pipeline-builder/api-core';
import { incCounter } from '@pipeline-builder/api-server';
import { schema, type PluginRemediation } from '@pipeline-builder/pipeline-data';
import { DelayedError, type Job, type Queue } from 'bullmq';
import { and, eq, isNull } from 'drizzle-orm';

import { getHealthRedisConnection, getOrgTier, getTierQueue } from './connections.js';
import { remediationConfig } from '../config.js';
import { openOfficialListingFix } from '../services/ecosystem/remediation-fixes.js';
import { putRemediationArtifact } from '../services/plugin-sources.js';
import { recordCanaryOutcome, isCanaryPlugin } from '../services/remediation/canary.js';
import { keepLease, release, tryAcquire, type SemaphoreRedis } from '../services/remediation/concurrency.js';
import { remediationJobData } from '../services/remediation/dto.js';
import { runRemediationEngine, type EngineOutcome } from '../services/remediation/engine.js';
import { advisoryIds, auditRemediation, countCleared, countStage, sendOwnerRequest } from '../services/remediation/lifecycle.js';
import type { RemediationPorts } from '../services/remediation/ports.js';
import { publishCandidate, recordFromRow, RemediationPublishAbort, smokeCommand } from '../services/remediation/publish.js';
import { recordRolloutStart } from '../services/remediation/rollout-start.js';
import { startTenantRollout } from '../services/remediation/rollout.js';
import { elevatedTx, getRemediation, newestCleanOwnerVersion, pluginRow, readSettings, takenVersions, updateRemediation } from '../services/remediation/store.js';
import type { ToolchainInputsStore } from '../services/remediation/toolchain-inputs.js';
import type { ToolchainPorts } from '../services/remediation/toolchain.js';
import { sendRemediationNotice } from '../services/remediation-notices.js';

const logger = createLogger('plugin-remediation');

/** How long a job without a remediation slot waits before trying again. */
const REMEDIATION_SLOT_RETRY_MS = 60_000;

export interface RemediationJobDeps {
  ports?: RemediationPorts;
  redis?: SemaphoreRedis;
  /** Run `fn` holding the org's build slot (production: slot-manager + replica gate); false = no slot now. */
  withOrgSlot?: <T>(fn: () => Promise<T>) => Promise<{ ran: true; value: T } | { ran: false }>;
  /** A toolchain row's ports (the engine's plus image labels) and kept build inputs. */
  toolchainPorts?: ToolchainPorts;
  toolchainInputs?: ToolchainInputsStore;
}

let livePorts: RemediationPorts | null = null;
async function defaultPorts(): Promise<RemediationPorts> {
  if (!livePorts) livePorts = (await import('../services/remediation/tooling.js')).liveRemediationPorts();
  return livePorts;
}

type JobResult = 'skipped' | 'delayed' | PluginRemediation['stage'];

/** The worker entry point for a `plugin-remediation` job. */
export async function processRemediationJob(job: Job<PluginRemediationJobData>, token: string | undefined, deps: RemediationJobDeps = {}): Promise<JobResult> {
  const cfg = remediationConfig();
  const row = await getRemediation(job.data.remediationId);
  if (!row || !(ACTIVE_BUILD_REMEDIATION_STAGES as readonly string[]).includes(row.stage)) return 'skipped';
  if (row.stage === 'awaiting_approval' && !row.decidedAt) return 'skipped';
  if (!cfg.enabled) {
    // A toolchain candidate's approved publish is resumed by its own sweep, never ended here.
    if (row.kind === 'toolchain' && row.stage === 'awaiting_approval') return 'skipped';
    // Ended, not left `queued`: a stranded active row would block every later remediation of
    // this version (the active-version unique index) and cannot be retried. Retry re-runs it.
    return fail(row, 'REMEDIATION_DISABLED', 'cancelled');
  }

  const redis = deps.redis ?? (getHealthRedisConnection() as unknown as SemaphoreRedis);
  if (!await tryAcquire(redis, 'tenant', row.id, cfg.concurrency)) {
    await job.moveToDelayed(Date.now() + REMEDIATION_SLOT_RETRY_MS, token);
    throw new DelayedError();
  }
  const stop = keepLease(redis, 'tenant', row.id);
  try {
    const run = () => runRemediation(row, deps, { lastAttempt: job.attemptsMade + 1 >= (job.opts.attempts ?? 1) });
    if (!deps.withOrgSlot) return await run();
    const r = await deps.withOrgSlot(run);
    if (r.ran) return r.value;
  } finally {
    stop();
    // A lost release only holds the fleet slot until its lease lapses.
    await release(redis, 'tenant', row.id).catch((err) =>
      logger.warn('Remediation slot release failed; it lapses with its lease', { remediationId: row.id, error: errorMessage(err) }));
  }
  await job.moveToDelayed(Date.now() + REMEDIATION_SLOT_RETRY_MS, token);
  throw new DelayedError();
}

/**
 * End the row of a remediation job that FAILED FOR GOOD — its last attempt, or
 * an UnrecoverableError (a stall past BullMQ's limit) — called from the tier
 * worker's `failed` handler. The run fails its own row for an engine error on
 * its last attempt, but anything else it throws (a store read, a notice, the
 * stall) failed only the job and left the row active forever, where the
 * active-version unique index blocks every later remediation of that version.
 *
 * Conditional like every other end: a row no longer active, an undecided
 * proposal (it waits for a person, not for the job) and a toolchain candidate
 * awaiting approval (its own sweep resumes it) are left alone.
 */
export async function failAbandonedRemediation(data: Pick<PluginRemediationJobData, 'remediationId'>, err: Error): Promise<void> {
  const row = await getRemediation(data.remediationId);
  if (!row || !(ACTIVE_BUILD_REMEDIATION_STAGES as readonly string[]).includes(row.stage)) return;
  if (row.stage === 'awaiting_approval' && (!row.decidedAt || row.kind === 'toolchain')) return;
  const code = (err as { code?: unknown }).code;
  await fail(row, typeof code === 'string' && code ? code : 'JOB_ERROR');
  logger.warn('Remediation job failed for good; its row is ended', { remediationId: row.id, error: errorMessage(err) });
}

async function fail(row: PluginRemediation, code: string, outcome: 'error' | 'cancelled' = 'error'): Promise<'failed'> {
  await updateRemediation(row.id, { stage: 'failed', outcome, error: code.slice(0, 64), finishedAt: new Date() }, ACTIVE_BUILD_REMEDIATION_STAGES);
  countStage('failed', outcome);
  return 'failed';
}

/** A toolchain release candidate run: never publishes (approval is a route). */
async function runToolchain(row: PluginRemediation, deps: RemediationJobDeps, opts: { lastAttempt: boolean }): Promise<JobResult> {
  if (row.stage === 'awaiting_approval') return 'skipped';
  const { runToolchainRemediation } = await import('../services/remediation/toolchain.js');
  const ports = deps.toolchainPorts ?? (await import('../services/remediation/tooling.js')).liveToolchainPorts();
  const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-toolchain-fix-'));
  try {
    return await runToolchainRemediation(row, { ports, workRoot, ...(deps.toolchainInputs ? { inputs: deps.toolchainInputs } : {}) });
  } catch (err) {
    logger.warn('Toolchain remediation run failed', { remediationId: row.id, error: errorMessage(err) });
    if (opts.lastAttempt) return await fail(row, (err as { code?: string }).code ?? 'JOB_ERROR');
    throw err;
  } finally {
    fs.rmSync(workRoot, { recursive: true, force: true });
  }
}

/** One remediation run (exported for tests). */
export async function runRemediation(row: PluginRemediation, deps: RemediationJobDeps, opts: { lastAttempt: boolean } = { lastAttempt: true }): Promise<JobResult> {
  if (row.kind === 'toolchain') return runToolchain(row, deps, opts);
  const approved = row.stage === 'awaiting_approval' && !!row.decidedAt;
  // NULL once the version was purged (its fix record outlives it): nothing to rebuild.
  const from = row.pluginId ? await pluginRow(row.pluginId) : null;
  if (!from || from.deletedAt) return fail(row, 'VERSION_DELETED', 'cancelled');
  // A previous attempt already STORED this remediation's fix version and died
  // before the row said so: finish that publish rather than build another.
  const stored = await storedFixVersion(row);
  if (stored) return resumeStoredFix(row, stored, from.createdBy ?? null);
  const settings = await readSettings(row.orgId);
  if (settings.mode === 'off' && !approved) return fail(row, 'MODE_OFF', 'cancelled');

  // The owner's own clean upload wins.
  if (await newestCleanOwnerVersion(row.orgId, row.pluginName, row.fromVersion)) {
    await updateRemediation(row.id, { stage: 'done', outcome: 'superseded', finishedAt: new Date() }, ACTIVE_BUILD_REMEDIATION_STAGES);
    countStage('done', 'superseded');
    return 'done';
  }

  const taken = await takenVersions(row.orgId, row.pluginName);
  const versionFor = (bump: RemediationVersionBump): string => {
    const v = nextRemediationVersion(from.version, taken, bump);
    if (!v) throw Object.assign(new Error('version is not semver'), { code: 'VERSION_NOT_SEMVER' });
    return v;
  };
  try { versionFor('patch'); } catch { return fail(row, 'VERSION_NOT_SEMVER'); }

  if (!approved) await updateRemediation(row.id, { stage: 'rebuild', startedAt: new Date() }, ['queued', 'rebuild', 'libraries']);
  const ports = deps.ports ?? await defaultPorts();
  const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-remediation-'));
  let outcome: EngineOutcome;
  try {
    outcome = await runRemediationEngine({
      remediationId: row.id,
      orgId: row.orgId,
      plugin: {
        id: from.id,
        name: from.name,
        version: from.version,
        imageDigest: from.imageDigest ?? null,
        sourceKind: from.sourceKind,
        sourceKey: from.sourceKey ?? null,
        sourceSha256: from.sourceSha256 ?? null,
        smokeTest: smokeCommand(from.smokeTest as PluginSmokeTest | null) || null,
        originalFindings: from.scanSummary?.findings ?? [],
        record: recordFromRow(from),
      },
      targeted: row.targeted ?? [],
      settings,
      versionFor,
      onStage: async (stage) => { if (!approved) await updateRemediation(row.id, { stage }, ['rebuild', 'libraries']); },
      workRoot,
    }, ports);
  } catch (err) {
    logger.warn('Remediation run failed', { remediationId: row.id, error: errorMessage(err) });
    if (opts.lastAttempt) return await fail(row, (err as { code?: string }).code ?? 'JOB_ERROR');
    throw err;
  } finally {
    fs.rmSync(workRoot, { recursive: true, force: true });
  }
  if (outcome.error) return fail(row, outcome.error);

  const base = {
    cleared: outcome.cleared,
    remaining: outcome.remaining,
    fixMethods: outcome.fixMethods,
    versionBump: outcome.candidate ? outcome.versionBump : null,
    upgradeLevel: outcome.upgradeLevel,
  };
  const current = (await updateRemediation(row.id, base, ACTIVE_BUILD_REMEDIATION_STAGES));
  if (!current) {
    if (outcome.candidate) await discardCandidate(ports, outcome.candidate.ref, row.id);
    return 'skipped'; // cancelled while it ran
  }

  // A canary is a dry run: verified, never published.
  if (isCanaryPlugin(row.orgId, row.pluginName)) {
    if (outcome.candidate) await discardCandidate(ports, outcome.candidate.ref, row.id);
    const stage = outcome.candidate ? 'done' : 'needs_owner';
    const result = outcome.candidate ? (outcome.remaining.length ? 'partial' : 'cleared') : 'owner_request';
    await updateRemediation(row.id, { stage, outcome: result, finishedAt: new Date() });
    countStage(stage, result);
    await recordCanaryOutcome(row.pluginName, result === 'cleared');
    return stage;
  }

  if (!outcome.candidate) {
    const done = (await updateRemediation(row.id, { stage: 'needs_owner', outcome: 'owner_request', finishedAt: new Date() }, ACTIVE_BUILD_REMEDIATION_STAGES)) ?? current;
    countStage('needs_owner', 'owner_request');
    await sendOwnerRequest(done, outcome.remaining, from.createdBy ?? null);
    return 'needs_owner';
  }

  // The patch and the patched context are kept with the remediation (a reviewer reads the diff).
  const c = outcome.candidate;
  let patchKey: string | null = null;
  try {
    await putRemediationArtifact(remediationPatchedSourceKey(row.orgId, from.id, row.fromVersion, row.id, c.patched.sha256), c.patched.zip);
    if (c.diff) {
      patchKey = remediationDiffKey(row.orgId, from.id, row.fromVersion, row.id);
      await putRemediationArtifact(patchKey, c.diff);
    }
  } catch (err) {
    logger.warn('Remediation artifacts not stored', { remediationId: row.id, prefix: remediationArtifactPrefix(row.orgId, from.id, row.fromVersion, row.id), error: errorMessage(err) });
  }

  const decision = remediationPublishMode(approved ? 'apply' : settings.mode, {
    majorUpgrade: !approved && outcome.majorUpgrade,
    hasSmokeTest: approved || outcome.hasSmokeTest,
  });
  // `approved` stands in for the org mode only: the reasons a person approved stay on the row.
  const proposeReasons = approved ? row.proposeReasons : decision.proposeReasons;
  await updateRemediation(row.id, { patchKey, proposeReasons, publishMode: approved ? 'propose' : (decision.mode === 'apply' ? 'apply' : 'propose') });

  if (decision.mode !== 'apply') {
    // Propose: nothing is published without a plugins:write approval with step-up.
    // The candidate image goes; approval re-runs and publishes a freshly verified build.
    await discardCandidate(ports, c.ref, row.id);
    const waiting = (await updateRemediation(row.id, { stage: 'awaiting_approval', decidedAt: null, decidedBy: null }, ACTIVE_BUILD_REMEDIATION_STAGES)) ?? current;
    countStage('awaiting_approval', null);
    await sendRemediationNotice({
      code: 'N36',
      orgId: row.orgId,
      remediationId: row.id,
      pluginName: row.pluginName,
      fromVersion: row.fromVersion,
      toVersion: c.version,
      awaitingApproval: true,
      cleared: outcome.cleared,
      remaining: outcome.remaining,
      proposeReasons,
      uploaderId: from.createdBy ?? null,
    }).catch(() => undefined);
    if (outcome.remaining.length > 0) await sendOwnerRequest(waiting, outcome.remaining, from.createdBy ?? null);
    return 'awaiting_approval';
  }

  try {
    const published = await publishCandidate({ row: { ...current, ...base }, from, candidate: c, uploaderId: from.createdBy ?? null });
    if (outcome.remaining.length > 0) await sendOwnerRequest(published, outcome.remaining, from.createdBy ?? null);
    return published.stage;
  } catch (err) {
    if (!(err instanceof RemediationPublishAbort)) {
      // The publish may have failed AFTER the fix version was stored: its image
      // is then a live version's, never a candidate to discard. Finish that
      // publish; when it can't be told, leave everything for the retry to resume.
      let fix: StoredFix | null;
      try { fix = await storedFixVersion(row); } catch { throw err; }
      if (fix) {
        logger.warn('Remediation publish failed after its fix version was stored; finishing it', { remediationId: row.id, toPluginId: fix.id, error: errorMessage(err) });
        return resumeStoredFix({ ...current, ...base }, fix, from.createdBy ?? null);
      }
    }
    await discardCandidate(ports, c.ref, row.id);
    if (err instanceof RemediationPublishAbort) return 'skipped';
    logger.warn('Remediation publish failed', { remediationId: row.id, error: errorMessage(err) });
    return fail(row, (err as { code?: string }).code ?? 'PUBLISH_FAILED');
  }
}

interface StoredFix { id: string; version: string; imageDigest: string | null }

/**
 * The fix version an attempt of `row` already stored, if any: the live
 * version whose `remediation_id` is this remediation (publish.ts sets it on the
 * INSERT; a unique index keeps it to one).
 */
async function storedFixVersion(row: PluginRemediation): Promise<StoredFix | null> {
  const p = schema.plugin;
  const [hit] = await elevatedTx((tx) => tx.select({ id: p.id, version: p.version, imageDigest: p.imageDigest }).from(p)
    .where(and(eq(p.remediationId, row.id), eq(p.orgId, row.orgId), isNull(p.deletedAt))).limit(1)) as Array<StoredFix>;
  return hit ?? null;
}

/**
 * Finish the publish of a fix version a crashed attempt stored (publish.ts
 * `publishCandidate` from its row update on): the row goes `published`, then
 * the rollout starts (a tenant fix) or the listing request opens (an official
 * one). Without this BullMQ's retry rebuilt and published a SECOND fix version.
 */
async function resumeStoredFix(row: PluginRemediation, fix: StoredFix, uploaderId: string | null): Promise<JobResult> {
  const outcome = (row.remaining ?? []).length > 0 ? 'partial' : 'cleared';
  const published = await updateRemediation(row.id, {
    stage: 'published', toVersion: fix.version, toPluginId: fix.id, publishedAt: new Date(), outcome,
  }, ACTIVE_BUILD_REMEDIATION_STAGES);
  if (!published) return 'skipped'; // cancelled meanwhile: the cancel stands
  logger.warn('Resumed the publish of a fix version a previous attempt stored', { remediationId: row.id, toPluginId: fix.id, toVersion: fix.version });
  countStage('published', outcome);
  countCleared(published);
  auditRemediation('plugin.remediation.published', published, {
    toVersion: fix.version,
    toPluginId: fix.id,
    imageDigest: fix.imageDigest,
    cleared: advisoryIds(published.cleared ?? []),
    publishMode: published.publishMode,
    fixMethods: published.fixMethods,
    resumed: true,
  });
  // Deduplicated per findings set, so an attempt that had already asked asks nobody twice.
  if ((published.remaining ?? []).length > 0) await sendOwnerRequest(published, published.remaining!, uploaderId);
  if (isSystemOrgId(published.orgId)) {
    if (fix.imageDigest) {
      await openOfficialListingFix({ remediationId: published.id, toPluginId: fix.id, toVersion: fix.version, digest: fix.imageDigest })
        .catch((err: unknown) => logger.warn('Official listing fix not opened', { remediationId: published.id, error: errorMessage(err) }));
    }
    return published.stage;
  }
  // A failed start is counted and retried by the nightly sweep, as at publish.
  const started = await recordRolloutStart(published, await startTenantRollout(published), 'publish');
  return (started.row ?? published).stage;
}

/**
 * Remove a candidate image that will not be published — best-effort, never
 * allowed to change the run's outcome. A failure leaves a pushed, signed image
 * no version row references, so it is logged and counted on the same
 * `plugin_refused_image_discards_total{outcome="failed"}` a refused build's
 * discard is alerted on, rather than swallowed.
 */
async function discardCandidate(ports: RemediationPorts, ref: Parameters<RemediationPorts['discardImage']>[0], remediationId: string): Promise<void> {
  try {
    await ports.discardImage(ref);
  } catch (err) {
    incCounter('plugin_refused_image_discards_total', { outcome: 'failed' });
    logger.error('Could not remove a remediation candidate image; it stays in the registry, signed', { remediationId, error: errorMessage(err) });
  }
}

let quota: QuotaService | null = null;

/**
 * Add a remediation job to its org's tier queue (idempotent per job id).
 * `suffix` distinguishes the approved-publish run of the same remediation.
 */
export async function enqueueRemediationJob(
  orgId: string,
  data: PluginRemediationJobData,
  opts: { jobId: string; priority: number },
  quotaService?: QuotaService,
): Promise<void> {
  quota ??= quotaService ?? createQuotaService();
  const tier = await getOrgTier(quota, orgId, getServiceAuthHeader({ serviceName: 'plugin', orgId, role: 'member' }));
  await (getTierQueue(tier) as unknown as Queue<PluginRemediationJobData>).add(PLUGIN_REMEDIATION_JOB_NAME, data, {
    jobId: opts.jobId, priority: opts.priority, attempts: 2,
  });
}

/** Queue the approved-publish run of a remediation. */
export async function enqueueApprovedRun(row: PluginRemediation): Promise<void> {
  await enqueueRemediationJob(row.orgId, remediationJobData(row), { jobId: pluginRemediationApprovedJobId(row.id), priority: 1 });
}
