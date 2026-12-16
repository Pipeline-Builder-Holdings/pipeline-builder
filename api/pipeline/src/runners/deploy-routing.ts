// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Which runner deploys a never-deployed pipeline, and queueing the deploy.
 *
 * DEPLOYABLE = the org's eligible runners (its own, and each ancestor's shared
 * with teams — {@link eligibleRunners}) that are active, healthy, list
 * `deploy:1`, allow the pipeline's name by their prefix allowlist and have a region — and, for an ancestor's runner, whose
 * owner turned on `shareDeploysWithTeams`; for an existing pipeline reading its
 * source through a CodeConnections connection, that are in the connection's AWS
 * account (when known) and allow its region (`source_connection`), offered only
 * that region. Every eligible runner is listed by
 * `GET …/deploy-targets` with its reason when it is not deployable.
 *
 * `POST …/deploys`: no runnerId → the runner-choice order (runner-choice.ts:
 * the pipeline's last deploy runner, the org default, the only deployable
 * runner, the caller's last-used one); none of those and several deployable →
 * 409 DEPLOY_RUNNER_REQUIRED (details.runners); none → NO_RUNNER, or
 * RUNNER_DEPLOY_UNSUPPORTED when every runner just lacks `deploy:1`, else
 * RUNNER_NOT_DEPLOYABLE (details.reason). The region is the body's, else the
 * order's preselection (last deploy region, the default's home region, the
 * runner's only one) — DEPLOY_REGION_NOT_ALLOWED outside the runner's;
 * SOURCE_CONNECTION_WRONG_REGION for a region other than the source
 * connection's (checked first, a connection source defaulting to it). The runner
 * then pre-checks the pipeline's source (a SOURCE_* /
 * GITHUB_TOKEN_MISSING refusal fails the request before anything is queued).
 *
 * A runner whose self-upgrade is requested or running is not deployable
 * (`runner_upgrading`, its last-ranked reason): the targets list it so, an
 * automatic pick passes over it, and a deploy that names it (or finds no other
 * deployable runner) is refused RUNNER_UPGRADING (409, retryable) until it
 * finishes.
 *
 * Picking a runner happens ONLY here, for a pipeline with no registry row. The
 * runner link is written only once the runner's own job deployed it (the
 * proof); from then on the tag rules apply unchanged — nobody re-points a
 * runner by hand.
 */

import { createLogger, errorMessage } from '@pipeline-builder/api-core';
import {
  DEPLOY_JOB_PROTOCOL_VERSION, DEPLOY_SETUP_COMMAND, IN_FLIGHT_RUNNER_UPGRADE_STATES, pipelineNameMatchesPrefixes, prefixAllowlistFix, runnerStackRegion, runnerSupportsAction,
  type DeployStartBody, type DeployTargetReason, type DeployTargetRunnerDto, type DeployTargetsBaseDto, type DeployTargetsDto,
  type NewPipelineDeployTargetsDto, type PrefixAllowlistFixDto, type QueuedDeployDto,
} from '@pipeline-builder/api-core/pipeline-runners';
import { isUniqueViolation } from '@pipeline-builder/pipeline-data';
import { runnerEnableDeploy } from './admin.js';
import { newDeployRow } from './deploys.js';
import type { RunnerDeps } from './deps.js';
import { eligibleRunners, RunnerRouteError, runnersUnavailable, type EligibleRunner } from './routing.js';
import { chooseByPrecedence, loadChoiceContext, sourceConnectionOf, type RunnerChoiceContext } from './runner-choice.js';
import { checkDeploySource } from './source-options.js';
import type { RunRequestRow, RunnerRow } from './store.js';
import { RUN_REQUEST_TTL_MS, runnerSettings } from './vocabulary.js';

const logger = createLogger('runner-deploy-routing');

/** What the route resolved about the pipeline before any runner is chosen. */
export interface DeployPipelineFacts {
  pipelineId: string;
  orgId: string;
  parentOrgId?: string;
  /** pipeline-core `deployedPipelineNames` — the single naming source. */
  pipelineName: string;
  stackName: string;
  /** It already has a registry row (deploys through a runner are for a never-deployed pipeline only). */
  registered: boolean;
  /** The pipeline's pinned (or default) managed toolchain release. */
  toolchain: { releaseVersion: string; imageDigest: string | null; deployJobProtocol: number | null };
  /** The pipeline's `synth.source`, for the pre-check (source-options.ts `checkDeploySource`) and the runner choice (a connection's account and region come first). */
  source?: unknown;
}

type SourceConnection = RunnerChoiceContext['sourceConnection'];

/**
 * The runner can't read the pipeline's source connection: it is in another
 * AWS account, or does not allow the connection's region. A runner whose
 * account is not known yet is judged by its regions only (its account can't be
 * told; the runner's own pre-check still refuses a wrong one). A runner with
 * no region at all is left to the `region` reason.
 */
function outsideConnection(runner: RunnerRow, conn: SourceConnection): boolean {
  if (!conn) return false;
  if (runner.awsAccountId && runner.awsAccountId !== conn.accountId) return true;
  const regions = runner.regions ?? [];
  return regions.length > 0 && !regions.includes(conn.region);
}

const IN_FLIGHT_UPGRADE: ReadonlySet<string> = new Set(IN_FLIGHT_RUNNER_UPGRADE_STATES);

/** The ids of the eligible runners with a self-upgrade requested or running (one read for all). */
async function upgradingRunnerIds(deps: RunnerDeps, eligible: readonly EligibleRunner[]): Promise<ReadonlySet<string>> {
  if (eligible.length === 0) return new Set();
  const latest = await deps.store.latestUpgrades(eligible.map((e) => e.runner.id));
  return new Set([...latest].filter(([, u]) => IN_FLIGHT_UPGRADE.has(u.status)).map(([id]) => id));
}

/**
 * Why `runner` cannot deploy a pipeline named `pipelineName` reading through
 * source connection `conn` (null: it can). The order is the reason shown: the
 * runner's own state first, then the pipeline's connection (a runner that
 * can't read it is not worth widening), then its allowlist and regions, and
 * last an upgrade in flight (it passes on its own).
 */
function deployBlocker(entry: EligibleRunner, pipelineName: string, conn: SourceConnection, upgrading: ReadonlySet<string>): DeployTargetReason | null {
  const { runner } = entry;
  if (!runnerSupportsAction(runner.capabilities ?? [], 'deploy')) return 'deploy_not_enabled';
  if (runner.health !== 'healthy') return 'unhealthy';
  if (entry.depth > 0 && !runner.shareDeploysWithTeams) return 'team_deploys_not_shared';
  if (outsideConnection(runner, conn)) return 'source_connection';
  if (!pipelineNameMatchesPrefixes(pipelineName, runner.pipelinePrefixes ?? [])) return 'prefix_mismatch';
  if ((runner.regions ?? []).length === 0) return 'region';
  if (upgrading.has(runner.id)) return 'runner_upgrading';
  return null;
}

/** The regions a runner is offered for the pipeline: only the source connection's when it allows it (connections are regional), else its own. */
function offeredRegions(runner: RunnerRow, conn: SourceConnection): string[] {
  const regions = runner.regions ?? [];
  return conn && regions.includes(conn.region) ? [conn.region] : regions;
}

/**
 * Who reads the targets: whether they may Test-ping a runner (the Test route's
 * `org_settings:write`), and their organization's pipeline identity (the
 * pipeline's `organization`: an own pipeline carries the caller's).
 */
interface DeployTargetsViewer {
  canManageRunners: boolean;
  organization: string;
}

/**
 * The caller's own runner whose allowlist misses `pipelineName`: the widening
 * command only for a viewer who may manage runners (setup-account updates the
 * runner through org_settings:write routes); why it must not be widened
 * (`other_organization`) for everyone; else null.
 */
function ownPrefixFix(runner: RunnerRow, pipelineName: string, viewer: DeployTargetsViewer): PrefixAllowlistFixDto | null {
  const fix = prefixAllowlistFix({
    runnerId: runner.id,
    awsAccountId: runner.awsAccountId ?? null,
    homeRegion: runner.awsHomeRegion ?? runnerStackRegion(runner.functionUrl),
    regions: runner.regions ?? [],
    prefixes: runner.pipelinePrefixes ?? [],
    capabilities: runner.capabilities ?? [],
    pipelineName,
    runnerOrganization: viewer.organization,
  });
  return fix?.kind === 'widen' && !viewer.canManageRunners ? null : fix;
}

/** The eligible runners for `pipelineName`, each judged, with the caller's last-used one (names of other orgs from the hierarchy client). */
async function judgeTargets(
  deps: RunnerDeps, facts: { orgId: string; parentOrgId?: string; pipelineName: string; pipelineId?: string; source?: unknown }, userId: string, viewer: DeployTargetsViewer,
): Promise<DeployTargetsBaseDto> {
  const base = { setupCommand: DEPLOY_SETUP_COMMAND };
  const avail = await deps.runnersAvailable();
  if (!avail.available) {
    return { ...base, available: false, unavailableReason: avail.reason ?? null, runners: [], preferred: null, defaultSkipped: null };
  }
  const eligible = await eligibleRunners(deps, facts.orgId, facts.parentOrgId);
  const choiceCtx = await loadChoiceContext(deps, { orgId: facts.orgId, userId, pipelineId: facts.pipelineId, source: facts.source }, eligible);
  const foreign = [...new Set(eligible.filter((e) => e.depth > 0).map((e) => e.runner.orgId))];
  const names = foreign.length > 0 ? await deps.hierarchy.names(foreign) : {};
  const conn = sourceConnectionOf(facts.source);
  const upgrading = await upgradingRunnerIds(deps, eligible);
  const judged = eligible.map((e) => ({ entry: e, reason: deployBlocker(e, facts.pipelineName, conn, upgrading) }));
  const runners: DeployTargetRunnerDto[] = judged.map(({ entry: e, reason }) => {
    const own = e.depth === 0;
    return {
      id: e.runner.id,
      label: e.runner.label,
      awsAccountId: e.runner.awsAccountId ?? null,
      awsHomeRegion: e.runner.awsHomeRegion ?? null,
      isOwn: own,
      ownerOrgName: own ? null : (names[e.runner.orgId.toLowerCase()] ?? e.runner.orgId),
      regions: offeredRegions(e.runner, conn),
      deployable: reason === null,
      reason,
      enableDeploy: reason === 'deploy_not_enabled' && own ? runnerEnableDeploy(e.runner, facts.orgId) : null,
      prefixFix: reason === 'prefix_mismatch' && own ? ownPrefixFix(e.runner, facts.pipelineName, viewer) : null,
      testable: own && viewer.canManageRunners && e.runner.status === 'active' && !!e.runner.functionUrl,
      isDefault: e.runner.id === choiceCtx.defaultId,
    };
  });
  const { pick, defaultSkipped } = chooseByPrecedence(judged, choiceCtx);
  return {
    ...base,
    available: true,
    unavailableReason: null,
    runners,
    preferred: pick ? { runnerId: pick.entry.runner.id, region: pick.region, via: pick.via } : null,
    defaultSkipped,
  };
}

/** The deploy-targets listing for the pipeline. */
export async function deployTargets(
  deps: RunnerDeps, facts: Omit<DeployPipelineFacts, 'toolchain'>, userId: string, viewer: DeployTargetsViewer,
): Promise<DeployTargetsDto> {
  const [judged, active] = await Promise.all([
    judgeTargets(deps, facts, userId, viewer),
    deps.store.findActiveDeploy(facts.orgId, facts.pipelineId),
  ]);
  return {
    ...judged,
    pipelineId: facts.pipelineId,
    alreadyDeployed: facts.registered,
    activeRequestId: judged.available ? (active?.id ?? null) : null,
  };
}

/** The deploy-targets listing for a pipeline not created yet, named `pipelineName`. */
export async function newPipelineDeployTargets(
  deps: RunnerDeps, facts: { orgId: string; parentOrgId?: string; pipelineName: string }, userId: string, viewer: DeployTargetsViewer,
): Promise<NewPipelineDeployTargetsDto> {
  return { ...(await judgeTargets(deps, facts, userId, viewer)), pipelineName: facts.pipelineName };
}

/** The reused answer for the pipeline's active deploy. */
async function reuseActive(deps: RunnerDeps, active: RunRequestRow): Promise<QueuedDeployDto & { runnerId: string }> {
  const [deploy, runner] = await Promise.all([
    deps.store.getDeploy(active.id),
    active.runnerId ? deps.store.getRunner(active.runnerId) : Promise.resolve(null),
  ]);
  return {
    requestId: active.id,
    status: active.status === 'delivering' || active.status === 'deploying' ? active.status : 'queued',
    runnerLabel: runner?.label ?? '',
    region: deploy?.region ?? '',
    reused: true,
    runnerId: active.runnerId ?? '',
  };
}

const unsupported = (label: string) => new RunnerRouteError('RUNNER_DEPLOY_UNSUPPORTED',
  `Pipeline runner "${label}" can't deploy pipelines yet: update it with ${DEPLOY_SETUP_COMMAND}.`, { runnerLabel: label });

const REASON_TEXT: Record<DeployTargetReason, string> = {
  deploy_not_enabled: `deploys are not enabled on it (${DEPLOY_SETUP_COMMAND})`,
  unhealthy: 'it is unreachable',
  prefix_mismatch: `its pipeline-name allowlist does not cover this pipeline — its owning organization widens it by re-running ${DEPLOY_SETUP_COMMAND} --allowed-prefixes in its AWS account (the deploy panel shows the exact command)`,
  team_deploys_not_shared: 'its owner has not shared deploys with teams',
  region: 'it has no allowed region',
  source_connection: 'it is in another AWS account or region than the pipeline\'s source connection (connections are regional and read only in their own account)',
  runner_upgrading: 'it is being upgraded right now; deploy again once the upgrade finishes',
};

const upgradingRefusal = (label: string) => new RunnerRouteError('RUNNER_UPGRADING',
  `Pipeline runner "${label}" is being upgraded right now; deploy again once the upgrade finishes.`, { runnerLabel: label });

/** Pick the runner (and region) for a deploy, or refuse. */
async function chooseRunner(deps: RunnerDeps, facts: DeployPipelineFacts, body: DeployStartBody, userId: string): Promise<{ runner: RunnerRow; region: string }> {
  const eligible = await eligibleRunners(deps, facts.orgId, facts.parentOrgId);
  if (eligible.length === 0) {
    throw new RunnerRouteError('NO_RUNNER', `Deploying needs a pipeline runner in the target AWS account, set up with ${DEPLOY_SETUP_COMMAND}.`);
  }
  const conn = sourceConnectionOf(facts.source);
  if (conn && body.region && body.region !== conn.region) {
    throw new RunnerRouteError('SOURCE_CONNECTION_WRONG_REGION',
      `The pipeline's source connection is in ${conn.region}, so it deploys only to ${conn.region} (connections are regional). Deploy to ${conn.region}, or choose a connection in ${body.region}.`,
      { regions: [conn.region] });
  }
  const upgrading = await upgradingRunnerIds(deps, eligible);
  const judged = eligible.map((e) => ({ entry: e, reason: deployBlocker(e, facts.pipelineName, conn, upgrading) }));
  let chosen: RunnerRow;
  /** The order's preselected region for an automatic pick. */
  let regionHint: string | null = null;
  if (body.runnerId) {
    const hit = judged.find((j) => j.entry.runner.id.toLowerCase() === body.runnerId!.toLowerCase());
    if (!hit) throw new RunnerRouteError('RUNNER_NOT_DEPLOYABLE', 'That runner is not one this pipeline can be deployed through.');
    if (hit.reason === 'deploy_not_enabled') throw unsupported(hit.entry.runner.label);
    if (hit.reason === 'runner_upgrading') throw upgradingRefusal(hit.entry.runner.label);
    if (hit.reason) {
      throw new RunnerRouteError('RUNNER_NOT_DEPLOYABLE', `Pipeline runner "${hit.entry.runner.label}" can't deploy this pipeline: ${REASON_TEXT[hit.reason]}.`, { runnerLabel: hit.entry.runner.label, reason: hit.reason });
    }
    chosen = hit.entry.runner;
  } else {
    const deployable = judged.filter((j) => j.reason === null).map((j) => j.entry.runner);
    const { pick } = chooseByPrecedence(judged, await loadChoiceContext(deps, { orgId: facts.orgId, userId, pipelineId: facts.pipelineId, source: facts.source }, eligible));
    if (pick) {
      chosen = pick.entry.runner;
      regionHint = pick.region;
    } else if (deployable.length > 1) {
      throw new RunnerRouteError('DEPLOY_RUNNER_REQUIRED', 'Several pipeline runners can deploy this pipeline: choose one.', {
        runners: deployable.map((r) => ({ id: r.id, label: r.label, regions: r.regions ?? [] })),
      });
    } else {
      if (judged.every((j) => j.reason === 'deploy_not_enabled')) throw unsupported(judged[0]!.entry.runner.label);
      // A runner that would deploy it once its upgrade finishes: say so (retryable), not "cannot deploy".
      const waiting = judged.find((j) => j.reason === 'runner_upgrading');
      if (waiting) throw upgradingRefusal(waiting.entry.runner.label);
      const first = judged.find((j) => j.reason !== 'deploy_not_enabled') ?? judged[0]!;
      throw new RunnerRouteError('RUNNER_NOT_DEPLOYABLE', `No pipeline runner can deploy this pipeline: "${first.entry.runner.label}" — ${REASON_TEXT[first.reason!]}.`, {
        runnerLabel: first.entry.runner.label, reason: first.reason!,
      });
    }
  }
  const regions = chosen.regions ?? [];
  // A connection source deploys only to the connection's region (the chosen runner allows it: deployBlocker),
  // whatever the order preselected (a last deploy elsewhere).
  const region = body.region ?? conn?.region ?? regionHint ?? (regions.length === 1 ? regions[0]! : undefined);
  if (!region || !regions.includes(region)) {
    throw new RunnerRouteError('DEPLOY_REGION_NOT_ALLOWED', body.region
      ? `Pipeline runner "${chosen.label}" deploys only to ${regions.join(', ')}.`
      : `Pipeline runner "${chosen.label}" allows several regions: choose one (${regions.join(', ')}).`, { runnerLabel: chosen.label, regions });
  }
  return { runner: chosen, region };
}

/**
 * Queue the deploy of a never-deployed pipeline (`POST …/deploys`, after the
 * route's gates and compliance re-check). Returns the pipeline's active deploy
 * when one is running on the same runner (or no runner was named).
 */
export async function startDeploy(deps: RunnerDeps, facts: DeployPipelineFacts, body: DeployStartBody, userId: string): Promise<QueuedDeployDto & { runnerId: string }> {
  const avail = await deps.runnersAvailable();
  if (!avail.available) throw runnersUnavailable(avail.reason ?? 'paused');
  if (facts.registered) {
    throw new RunnerRouteError('ALREADY_DEPLOYED', 'This pipeline is already deployed (it has a registration); deploys through a runner are for a pipeline that was never deployed.');
  }
  const inProgress = (active: RunRequestRow) => new RunnerRouteError('DEPLOY_IN_PROGRESS', 'This pipeline is already being deployed through another runner.', { requestId: active.id });
  // The pipeline's active deploy is reused when no runner was named or it runs on the named one.
  const reuseOrRefuse = (active: RunRequestRow) => {
    if (!body.runnerId || active.runnerId?.toLowerCase() === body.runnerId.toLowerCase()) return reuseActive(deps, active);
    throw inProgress(active);
  };
  const active = await deps.store.findActiveDeploy(facts.orgId, facts.pipelineId);
  if (active) return reuseOrRefuse(active);
  const { toolchain } = facts;
  if (toolchain.deployJobProtocol !== DEPLOY_JOB_PROTOCOL_VERSION || !toolchain.imageDigest) {
    throw new RunnerRouteError('TOOLCHAIN_TOO_OLD_FOR_DEPLOY',
      `Toolchain release ${toolchain.releaseVersion} can't deploy through a runner (its cdk-synth image ships deploy-job protocol ${toolchain.deployJobProtocol ?? 'none'}; this platform needs ${DEPLOY_JOB_PROTOCOL_VERSION}). `
      + 'Pin a newer toolchain release in the pipeline\'s toolchain.release (or follow your organization\'s default), then deploy again.',
      { toolchainRelease: toolchain.releaseVersion, deployJobProtocol: toolchain.deployJobProtocol });
  }
  // A runner whose stack and code are being upgraded is refused RUNNER_UPGRADING here (nothing spent).
  const { runner, region } = await chooseRunner(deps, facts, body, userId);

  const { deployRequestsPerHour, maxActiveDeploysPerRunner } = runnerSettings();
  // A busy runner refuses before the hourly token is spent: nothing was queued.
  if ((await deps.store.countActiveDeploys(runner.id)) >= maxActiveDeploysPerRunner) {
    throw new RunnerRouteError('TOO_MANY_DEPLOYS', `Pipeline runner "${runner.label}" is already running ${maxActiveDeploysPerRunner} deploys; wait for one to finish.`, { runnerLabel: runner.label });
  }
  // Counted BEFORE the source pre-check, which calls the runner: the limit protects it.
  const limitKey = `deploy:${facts.orgId.toLowerCase()}`;
  if (!(await deps.limiter.hit(limitKey, deployRequestsPerHour, 3_600_000, { failClosed: true }))) {
    throw new RunnerRouteError('DEPLOY_RATE_LIMITED', `Your organization can deploy at most ${deployRequestsPerHour} pipelines per hour through runners; try again later.`, { runnerLabel: runner.label });
  }
  // The source can be read in that account and region (a refusal throws; nothing is queued).
  // A refusal gives the hourly token back: a user fixing a source connection
  // retries without spending the org's deploys on deploys that never queued.
  try {
    await checkDeploySource(deps, runner, facts.orgId, region, userId, facts.source);
  } catch (err) {
    await deps.limiter.refund(limitKey);
    throw err;
  }

  const deployRow = await newDeployRow(deps, facts.orgId, facts.pipelineId, {
    region, pipelineName: facts.pipelineName, stackName: facts.stackName, imageDigest: toolchain.imageDigest, toolchainRelease: toolchain.releaseVersion,
  });
  let request: RunRequestRow;
  try {
    request = (await deps.store.insertDeploy({
      id: deps.newId(),
      orgId: facts.orgId,
      pipelineId: facts.pipelineId,
      action: 'deploy',
      requestedBy: userId,
      requestedAt: new Date(deps.now()),
      expiresAt: new Date(deps.now() + RUN_REQUEST_TTL_MS),
      status: 'queued',
      runnerId: runner.id,
    }, deployRow)).request;
  } catch (err) {
    // The one-active-deploy index: a concurrent Deploy inserted first — answered as if it had been seen above.
    if (!isUniqueViolation(err)) throw err;
    const winner = await deps.store.findActiveDeploy(facts.orgId, facts.pipelineId);
    if (!winner) throw err;
    return reuseOrRefuse(winner);
  }
  deps.metrics.inc('pipeline_runner_requests_total', { status: 'queued' });
  await deps.queue.enqueue(request.id).catch((err: unknown) => {
    logger.warn('Deploy enqueue failed; the sweep re-kicks the request', { requestId: request.id, error: errorMessage(err) });
  });
  return { requestId: request.id, status: 'queued', runnerLabel: runner.label, region, reused: false, runnerId: runner.id };
}
