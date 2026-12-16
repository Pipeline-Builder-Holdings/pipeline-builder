// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A connector's platform-triggered self-upgrade (`upgrade:1` stacks).
 *
 *  request  an org admin clicks Upgrade (`POST …/runners/:id/upgrade`): the
 *           platform picks the target (the OWNING org's effective
 *           managed-toolchain release's stable pipeline-manager version) and
 *           refuses — before anything is stored or signed — a runner that is
 *           not its own, live, active, healthy and on its pinned account, has
 *           no `upgrade:1`, is already on (or past) the target, whose target
 *           release is younger than RUNNER_UPGRADE_MIN_RELEASE_AGE_HOURS
 *           (RUNNER_UPGRADE_TOO_NEW), that has a deploy / undeploy or a
 *           connection inspection in flight (RUNNER_BUSY), or past
 *           RUNNER_UPGRADES_PER_HOUR per org (the limiter fails closed). An
 *           upgrade already in flight is answered again (`reused`): the
 *           database holds at most one per runner.
 *  start    ONE signed `upgrade { targetVersion }` with jti = the upgrade id
 *           (the build's idempotency token): `upgrading { buildId }` → running;
 *           a delivery that does not get through stays `requested` and the
 *           sweep delivers it again (same jti) until the deadline.
 *  follow   the leader's sweep ({@link pollRunnerUpgrades}) sends a signed
 *           `upgrade_status` every RUNNER_UPGRADE_POLL_MS: the stage is
 *           recorded; a succeeded build is confirmed by a test ping that must
 *           report the target version (else UPGRADE_VERSION_NOT_REPORTED); a
 *           failed one records the job's result code (UPGRADE_JOB_ERROR when
 *           it ended without one); past
 *           RUNNER_UPGRADE_DEADLINE_MS it fails UPGRADE_TIMED_OUT. Transport
 *           errors only reschedule.
 *  fleet    operators list every non-revoked runner against its OWNING org's
 *           target ({@link listRunnerFleet}): never a Function URL or account id.
 *  finish   exactly once (a conditional update): audited
 *           `pipeline.runner.upgrade.complete` by the system actor, and the
 *           owning org's admins are told (inbox, email, webhooks).
 *
 * While an upgrade is requested or running, new deploys routed to the runner
 * are refused RUNNER_UPGRADING (deploy-routing.ts); everything else keeps
 * working. Nothing here logs or audits a Function URL or an AWS account id.
 */

import { createLogger, errorMessage, SYSTEM_ACTOR_ID } from '@pipeline-builder/api-core';
import {
  isNewerStableVersion, isRunnerUpgradeErrorCode, runnerUpgradeAvailableAt, runnerUpgradeFailure,
  RUNNER_UPGRADE_DEADLINE_MS, RUNNER_UPGRADE_POLL_MS, RUNNER_UPGRADES_PER_HOUR, UPGRADE_CAPABILITY,
  type QueuedRunnerUpgradeDto, type RunnerFleetDto, type RunnerFleetQuery, type RunnerFleetRowDto,
  type RunnerUpgradeDto, type RunnerUpgradeStage, type UpgradeErrorCode,
} from '@pipeline-builder/api-core/pipeline-runners';
import { ownLiveRunner, ownRunner, runnerUpgradeCommandFor, upgradeDto } from './admin.js';
import { deliverPush, type ReplyVerdict } from './delivery.js';
import type { RunnerDeps } from './deps.js';
import { auditRunnerScopeChange, PLATFORM_SIDE, recordRunnerFailure, recordRunnerSuccess } from './lifecycle.js';
import { RunnerRouteError } from './routing.js';
import type { FleetRunnerRow, RunnerRow, RunnerUpgradeRow } from './store.js';
import { SYSTEM_RUNNER_UPGRADE } from './vocabulary.js';
import { HOUR_MS } from '../helpers/time.js';

export { upgradeDto } from './admin.js';

const logger = createLogger('runner-upgrades');


/** The 202 body of `POST …/runners/:id/upgrade`. */
export function queuedUpgradeDto(row: RunnerUpgradeRow, reused: boolean): QueuedRunnerUpgradeDto {
  return { ...upgradeDto(row), reused };
}

const busyError = (runner: RunnerRow) => new RunnerRouteError('RUNNER_BUSY',
  `Account connector "${runner.label}" is deploying, removing or reading a repository right now. Upgrade it once that finishes.`, { runnerLabel: runner.label });

/** Whether the runner has a deploy / undeploy in flight, or a connection inspection running. */
async function isBusy(deps: RunnerDeps, runner: RunnerRow): Promise<boolean> {
  return (await deps.store.countInFlightDeploys(runner.id)) > 0 || (await deps.activity.busy(runner.id));
}

/**
 * Upgrade the caller's own connector `runnerId` to its org's target (see the
 * module doc for every refusal). Returns the upgrade as stored after the one
 * synchronous delivery, and whether it was the one already in flight.
 */
export async function requestRunnerUpgrade(deps: RunnerDeps, orgId: string, userId: string, runnerId: string): Promise<{ upgrade: RunnerUpgradeRow; reused: boolean }> {
  const runner = await ownLiveRunner(deps, orgId, runnerId);
  const label = { runnerLabel: runner.label };
  if (runner.status === 'pending' || !runner.functionUrl) {
    throw new RunnerRouteError('RUNNER_PENDING', 'This account connector has no URL yet: deploy its stack, then set its Function URL.', label);
  }
  const live = await deps.store.inFlightUpgrade(runner.id);
  if (live) return { upgrade: live, reused: true };
  if (runner.accountMismatchId) {
    throw new RunnerRouteError('RUNNER_ACCOUNT_CHANGED', `Account connector "${runner.label}" answered from another AWS account: confirm or fix that first.`, label);
  }
  if (runner.health !== 'healthy') {
    throw new RunnerRouteError('RUNNER_UNREACHABLE', `Account connector "${runner.label}" is unreachable: it must answer the platform before it can be upgraded.`, label);
  }
  if (!(runner.capabilities ?? []).includes(UPGRADE_CAPABILITY)) {
    throw new RunnerRouteError('RUNNER_UPGRADE_UNSUPPORTED',
      `Account connector "${runner.label}" was set up without --self-upgrade: upgrade it by re-running setup-account in its AWS account.`, label);
  }
  const target = await deps.runnerTargetVersion(runner.orgId);
  if (!target) {
    throw new RunnerRouteError('RUNNER_UPGRADE_TARGET_UNKNOWN', 'Your organization\'s toolchain release names no pipeline-manager version to upgrade to.', label);
  }
  if (!isNewerStableVersion(target.version, runner.version)) {
    throw new RunnerRouteError('RUNNER_UP_TO_DATE', `Account connector "${runner.label}" already runs ${runner.version ?? 'an unknown version'}; the latest is ${target.version}.`,
      { ...label, targetVersion: target.version });
  }
  const availableAt = runnerUpgradeAvailableAt(target.releasedAt);
  if (availableAt && Date.parse(availableAt) > deps.now()) {
    throw new RunnerRouteError('RUNNER_UPGRADE_TOO_NEW', `pipeline-manager ${target.version} was released less than a day ago; the one-click upgrade is available from ${availableAt}.`,
      { ...label, targetVersion: target.version, upgradeAvailableAt: availableAt });
  }
  if (await isBusy(deps, runner)) throw busyError(runner);
  if (!(await deps.limiter.hit(`runner-upgrade:${orgId.toLowerCase()}`, RUNNER_UPGRADES_PER_HOUR, HOUR_MS, { failClosed: true }))) {
    throw new RunnerRouteError('RUNNER_UPGRADE_RATE_LIMITED', `Your organization can request at most ${RUNNER_UPGRADES_PER_HOUR} connector upgrades per hour; try again later.`, label);
  }
  const now = deps.now();
  const { upgrade, reused } = await deps.store.insertUpgrade({
    id: deps.newId(),
    runnerId: runner.id,
    orgId: runner.orgId,
    status: 'requested',
    fromVersion: runner.version ?? null,
    targetVersion: target.version,
    requestedBy: userId,
    requestedAt: new Date(now),
    deadlineAt: new Date(now + RUNNER_UPGRADE_DEADLINE_MS),
  });
  if (reused) return { upgrade, reused };
  // A deploy queued between the check and the insert: withdraw the upgrade (never sent).
  if ((await deps.store.countInFlightDeploys(runner.id)) > 0) {
    await deps.store.deleteUpgrade(upgrade.id);
    throw busyError(runner);
  }
  return { upgrade: await deliverUpgrade(deps, runner, upgrade), reused: false };
}

/** The signed `upgrade` (jti = the upgrade id), and what its answer does to the upgrade. */
async function deliverUpgrade(deps: RunnerDeps, runner: RunnerRow, upgrade: RunnerUpgradeRow): Promise<RunnerUpgradeRow> {
  const verdict = await deliverPush(deps, runner, {
    runnerId: runner.id,
    requestId: upgrade.id,
    action: 'upgrade',
    upgrade: { targetVersion: upgrade.targetVersion },
    requestedBy: upgrade.requestedBy,
  });
  const now = deps.now();
  if (verdict.kind === 'success' && verdict.buildId) {
    await recordRunnerSuccess(deps, runner, {});
    return (await deps.store.updateUpgrade(upgrade.id, {
      status: 'running', buildId: verdict.buildId, stage: 'starting', nextPollAt: new Date(now + RUNNER_UPGRADE_POLL_MS),
    }, { onlyIfInFlight: true })) ?? upgrade;
  }
  const reschedule = async () => (await deps.store.updateUpgrade(upgrade.id, { nextPollAt: new Date(now + RUNNER_UPGRADE_POLL_MS) }, { onlyIfInFlight: true })) ?? upgrade;
  if (verdict.kind === 'retry' || verdict.kind === 'not_yet_visible') {
    // Not through (or DUPLICATE: the runner holds this jti in flight): delivered again by the sweep.
    if (verdict.kind === 'retry' && verdict.transport) await recordRunnerFailure(deps, runner, verdict.immediate);
    return reschedule();
  }
  if (verdict.kind === 'fail' && verdict.code === 'RUNNERS_UNAVAILABLE') return reschedule(); // paused / key service: wait
  const code = verdict.kind === 'fail' ? verdict.code : 'RUNNER_ERROR';
  if (!PLATFORM_SIDE.has(code)) await onRunnerRefusal(deps, runner, code);
  return (await finishUpgrade(deps, upgrade, runner, 'failed', code as UpgradeErrorCode)) ?? upgrade;
}

/** A runner answered with a refusal: it is reachable; UPGRADE_NOT_ENABLED also means its stored `upgrade:1` is stale. */
async function onRunnerRefusal(deps: RunnerDeps, runner: RunnerRow, code: string): Promise<void> {
  await recordRunnerSuccess(deps, runner, {});
  if (code !== 'UPGRADE_NOT_ENABLED') return;
  const capabilities = (runner.capabilities ?? []).filter((c) => c !== UPGRADE_CAPABILITY);
  await deps.store.updateRunner(runner.id, { capabilities });
  auditRunnerScopeChange(deps, { ...runner, lastDeliveryAt: runner.lastDeliveryAt ?? new Date(deps.now()) }, { capabilities }, SYSTEM_ACTOR_ID);
}

/**
 * Move an in-flight upgrade to `succeeded` / `failed` — only if it is still in
 * flight, so of two finishers only one audits and notifies. Returns the row,
 * or null when it had already finished.
 */
async function finishUpgrade(
  deps: RunnerDeps, upgrade: RunnerUpgradeRow, runner: RunnerRow | null, status: 'succeeded' | 'failed', errorCode: UpgradeErrorCode | null, stage?: RunnerUpgradeStage | null,
): Promise<RunnerUpgradeRow | null> {
  const now = deps.now();
  const row = await deps.store.updateUpgrade(upgrade.id, {
    status, errorCode, finishedAt: new Date(now), nextPollAt: null, ...(stage !== undefined ? { stage } : {}),
  }, { onlyIfInFlight: true });
  if (!row) return null;
  deps.audit({
    action: 'pipeline.runner.upgrade.complete',
    actorId: SYSTEM_ACTOR_ID,
    orgId: row.orgId,
    targetType: 'pipeline_runner',
    targetId: row.runnerId,
    ...(status === 'succeeded' ? {} : { outcome: 'failure' as const }),
    details: {
      requestId: row.id,
      outcome: status,
      fromVersion: row.fromVersion,
      targetVersion: row.targetVersion,
      stage: row.stage,
      errorCode: row.errorCode,
      durationMs: Math.max(0, now - row.requestedAt.getTime()),
    },
  });
  await notifyOwner(deps, row, runner);
  return row;
}

/** The owning org's notice of a finished upgrade (never a URL or an account id). */
async function notifyOwner(deps: RunnerDeps, row: RunnerUpgradeRow, runner: RunnerRow | null): Promise<void> {
  const name = runner ? `account connector "${runner.label}"` : 'an account connector';
  let notice: { subject: string; content: string; priority: 'high' | 'normal' };
  if (row.status === 'succeeded') {
    notice = {
      subject: `Upgraded ${name} to pipeline-manager ${row.targetVersion}`,
      content: `The ${name} now runs pipeline-manager ${row.targetVersion}${row.fromVersion ? ` (it ran ${row.fromVersion})` : ''}.`,
      priority: 'normal',
    };
  } else {
    const failure = runnerUpgradeFailure(row.errorCode);
    const command = failure?.needsOperator && runner ? runnerUpgradeCommandFor(runner, row.targetVersion) : null;
    notice = {
      subject: `Upgrading ${name} to pipeline-manager ${row.targetVersion} failed`,
      content: `${failure?.title ?? 'The upgrade failed.'} `
        + (command ? `Someone with AWS credentials for its account must run: ${command} ` : failure?.retryable ? 'You can try the upgrade again. ' : '')
        + 'Open Account connectors in Pipeline Builder for details.',
      priority: 'high',
    };
  }
  await deps.notify({ recipientOrgId: row.orgId, ...notice }).catch((err: unknown) => {
    logger.warn('Connector upgrade notification failed', { upgradeId: row.id, error: errorMessage(err) });
    return false;
  });
}

// -- The sweep ----------------------------------------------------------------------

export interface UpgradePollCounts {
  /** Signed reads (upgrade_status) and re-deliveries (upgrade) sent. */
  polled: number;
  finished: number;
}

/** The leader's upgrade step: every in-flight upgrade whose poll or deadline is due (see the module doc). */
export async function pollRunnerUpgrades(deps: RunnerDeps, now: number): Promise<UpgradePollCounts> {
  const counts: UpgradePollCounts = { polled: 0, finished: 0 };
  for (const upgrade of await deps.store.listUpgradesDue(new Date(now), 100)) {
    try {
      if (await pollOne(deps, upgrade, now, counts)) counts.finished++;
    } catch (err) {
      logger.warn('Connector upgrade poll failed', { upgradeId: upgrade.id, error: errorMessage(err) });
    }
  }
  return counts;
}

/** One due upgrade; true when it finished. */
async function pollOne(deps: RunnerDeps, upgrade: RunnerUpgradeRow, now: number, counts: UpgradePollCounts): Promise<boolean> {
  const runner = await deps.store.getRunner(upgrade.runnerId);
  if (!runner || runner.status === 'revoked') return !!(await finishUpgrade(deps, upgrade, runner, 'failed', 'RUNNER_REVOKED'));
  const pastDeadline = upgrade.deadlineAt.getTime() <= now;
  const reschedule = async (stage?: RunnerUpgradeStage | null) => {
    await deps.store.updateUpgrade(upgrade.id, { nextPollAt: new Date(now + RUNNER_UPGRADE_POLL_MS), ...(stage ? { stage } : {}) }, { onlyIfInFlight: true });
    return false;
  };
  const timedOut = async (stage?: RunnerUpgradeStage | null) => !!(await finishUpgrade(deps, upgrade, runner, 'failed', 'UPGRADE_TIMED_OUT', stage));
  // An unreachable runner is not asked (its health pings decide); the deadline still applies.
  const reachable = runner.status === 'active' && runner.health === 'healthy' && !!runner.functionUrl && !runner.accountMismatchId;
  if (upgrade.status === 'requested') {
    if (pastDeadline) return timedOut();
    if (!reachable) return reschedule();
    counts.polled++;
    return (await deliverUpgrade(deps, runner, upgrade)).status === 'failed';
  }
  if (!reachable || !upgrade.buildId) return pastDeadline ? timedOut() : reschedule();
  counts.polled++;
  const verdict = await deliverPush(deps, runner, {
    runnerId: runner.id,
    requestId: deps.newId(),
    action: 'upgrade_status',
    upgradeStatus: { requestId: upgrade.id, buildId: upgrade.buildId },
    requestedBy: SYSTEM_RUNNER_UPGRADE,
  });
  return applyStatus(deps, runner, upgrade, verdict, pastDeadline, { reschedule, timedOut });
}

/** What one upgrade_status answer does; true when the upgrade finished. */
async function applyStatus(
  deps: RunnerDeps, runner: RunnerRow, upgrade: RunnerUpgradeRow, verdict: ReplyVerdict, pastDeadline: boolean,
  then: { reschedule: (stage?: RunnerUpgradeStage | null) => Promise<boolean>; timedOut: (stage?: RunnerUpgradeStage | null) => Promise<boolean> },
): Promise<boolean> {
  const fail = async (code: UpgradeErrorCode, stage?: RunnerUpgradeStage | null) => !!(await finishUpgrade(deps, upgrade, runner, 'failed', code, stage));
  if (verdict.kind === 'success' && verdict.buildState) {
    const stage = verdict.upgradeStage ?? upgrade.stage;
    const code = verdict.upgradeResultCode ?? null;
    switch (verdict.buildState) {
      case 'in_progress':
        return pastDeadline ? then.timedOut(stage) : then.reschedule(stage);
      case 'succeeded':
        if (isRunnerUpgradeErrorCode(code)) return fail(code, stage);
        return confirmVersion(deps, runner, upgrade, stage, pastDeadline, then.reschedule);
      case 'timed_out':
        return fail(isRunnerUpgradeErrorCode(code) ? code : 'UPGRADE_TIMED_OUT', stage);
      default:
        return fail(isRunnerUpgradeErrorCode(code) ? code : 'UPGRADE_JOB_ERROR', stage);
    }
  }
  if (verdict.kind === 'fail' && (verdict.code === 'UPGRADE_BUILD_NOT_FOUND' || verdict.code === 'UPGRADE_NOT_ENABLED')) {
    await onRunnerRefusal(deps, runner, verdict.code);
    return fail(verdict.code as UpgradeErrorCode);
  }
  // A blip or an unusable answer: asked again next poll, until the deadline.
  return pastDeadline ? then.timedOut() : then.reschedule();
}

/**
 * The build succeeded: a test ping must report the target version (the
 * compiled-in version — a stack update whose code update did not land still
 * reports the old one). The pong is recorded like any other (version,
 * capabilities). A ping that does not get through is tried again next poll.
 */
async function confirmVersion(
  deps: RunnerDeps, runner: RunnerRow, upgrade: RunnerUpgradeRow, stage: RunnerUpgradeStage | null, pastDeadline: boolean,
  reschedule: (stage?: RunnerUpgradeStage | null) => Promise<boolean>,
): Promise<boolean> {
  const ping = await deliverPush(deps, runner, { runnerId: runner.id, requestId: deps.newId(), action: 'ping', requestedBy: SYSTEM_RUNNER_UPGRADE });
  if (ping.kind === 'success') {
    await recordRunnerSuccess(deps, runner, ping);
    const reported = ping.runnerVersion === upgrade.targetVersion;
    return !!(await finishUpgrade(deps, upgrade, runner, reported ? 'succeeded' : 'failed', reported ? null : 'UPGRADE_VERSION_NOT_REPORTED', stage));
  }
  if (pastDeadline) return !!(await finishUpgrade(deps, upgrade, runner, 'failed', 'UPGRADE_VERSION_NOT_REPORTED', stage));
  return reschedule(stage);
}

// -- Reads --------------------------------------------------------------------------

/** The caller's own runner's latest upgrade (any state), or null when it has none. Another org's runner: NOT_FOUND. */
export async function readRunnerUpgrade(deps: RunnerDeps, orgId: string, runnerId: string): Promise<RunnerUpgradeDto | null> {
  const runner = await ownRunner(deps, orgId, runnerId);
  const latest = (await deps.store.latestUpgrades([runner.id])).get(runner.id);
  return latest ? upgradeDto(latest) : null;
}

// -- The operator fleet list -------------------------------------------------------------

/**
 * `GET /pipelines/admin/runners`: every non-revoked runner, each against its
 * OWNING org's own target (one lookup per org; a lookup that fails counts as
 * unknown for that org, so it is never shown as outdated), filtered and paged
 * by the store, with the whole-fleet summary. The rows carry the home region
 * only: never a Function URL or an AWS account id.
 */
export async function listRunnerFleet(deps: RunnerDeps, q: RunnerFleetQuery): Promise<RunnerFleetDto> {
  const orgIds = await deps.store.fleetOrgIds();
  const targets = new Map<string, string | null>(await Promise.all(orgIds.map(async (orgId) => {
    try {
      return [orgId, (await deps.runnerTargetVersion(orgId))?.version ?? null] as const;
    } catch (err) {
      logger.warn('Runner upgrade target lookup failed; treated as unknown', { orgId, error: errorMessage(err) });
      return [orgId, null] as const;
    }
  })));
  const [{ rows, total }, summary] = await Promise.all([deps.store.listFleetRunners(q, targets), deps.store.fleetSummary(targets)]);
  const names = await fleetOrgNames(deps, [...new Set(rows.map((r) => r.runner.orgId))]);
  return { runners: rows.map((r) => fleetRowDto(r, targets.get(r.runner.orgId) ?? null, names)), total, limit: q.limit, offset: q.offset, summary };
}

/** Org names by lowercase id; an unreadable directory gives no names (each row's orgName is then null). */
async function fleetOrgNames(deps: RunnerDeps, orgIds: string[]): Promise<Record<string, string>> {
  if (orgIds.length === 0) return {};
  try {
    const raw = await deps.hierarchy.names(orgIds);
    return Object.fromEntries(Object.entries(raw).map(([k, v]) => [k.toLowerCase(), v]));
  } catch (err) {
    logger.warn('Org names unavailable for the runner fleet list', { error: errorMessage(err) });
    return {};
  }
}

const fleetUpgrade = ({ status, targetVersion, errorCode, finishedAt }: RunnerUpgradeDto): RunnerFleetRowDto['upgrade'] => ({ status, targetVersion, errorCode, finishedAt });

function fleetRowDto({ runner, upgrade }: FleetRunnerRow, latestVersion: string | null, names: Record<string, string>): RunnerFleetRowDto {
  return {
    id: runner.id,
    orgId: runner.orgId,
    orgName: names[runner.orgId.toLowerCase()] ?? null,
    label: runner.label,
    version: runner.version ?? null,
    latestVersion,
    outdated: isNewerStableVersion(latestVersion, runner.version ?? null),
    capabilities: runner.capabilities ?? [],
    health: runner.health,
    status: runner.status,
    lastDeliveryAt: runner.lastDeliveryAt ? runner.lastDeliveryAt.toISOString() : null,
    awsHomeRegion: runner.awsHomeRegion ?? null,
    upgrade: upgrade ? fleetUpgrade(upgradeDto(upgrade)) : null,
  };
}
