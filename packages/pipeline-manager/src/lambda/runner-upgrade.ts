// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The runner's SELF-UPGRADE actions — opt-in (`infra setup-account
 * --self-upgrade`, stack parameter EnableSelfUpgrade). The Lambda only starts
 * the stack's own upgrade CodeBuild project (`upgradeProjectName(runnerId)`);
 * that project's trusted job — installed by a human's setup-account run —
 * resolves, verifies, renders and applies the release. Every decision that
 * matters here is made from the stack and the bundle, never from the request:
 *
 *   upgrade (claim validated by runner-jws.ts: `targetVersion` is stable x.y.z):
 *     1. UPGRADE_NOT_ENABLED without EnableSelfUpgrade;
 *     2. the target must be newer than the version COMPILED INTO this bundle
 *        (compiled-version.ts), else UPGRADE_VERSION_REFUSED;
 *     3. the project's recent builds: this request's own build (PB_REQUEST_ID
 *        == jti), in any state, is returned (a redelivery starts nothing);
 *        any other running build → UPGRADE_IN_PROGRESS;
 *     4. StartBuild with idempotencyToken = jti and ONLY the
 *        {@link UPGRADE_JOB_OVERRIDE_ENV} names (PB_REQUEST_ID,
 *        PB_TARGET_VERSION) — never an image, buildspec, role or timeout
 *        override, and never PB_DRY_RUN (only `infra upgrade-check`, with a
 *        human's AWS credentials, makes a dry run). The concurrent-build limit
 *        (ConcurrentBuildLimit 1) → UPGRADE_IN_PROGRESS.
 *   upgrade_status: BatchGetBuilds of the claimed build — it must be this
 *     runner's upgrade project and carry the claimed request id, else
 *     RUNNER_REFUSED; the answer is the normalized state plus the job's
 *     exported stage and result code (fixed vocabularies; anything else is
 *     dropped) — never a log, message or ARN.
 */

import { BatchGetBuildsCommand, ListBuildsForProjectCommand, StartBuildCommand } from '@aws-sdk/client-codebuild';
import {
  deployBuildState, isNewerStableVersion, isRunnerUpgradeResultCode, RUNNER_UPGRADE_STAGES, UPGRADE_JOB_ENV, upgradeProjectName,
  type DeployBuildState, type RunClaims, type RunnerUpgradeResultCode, type RunnerUpgradeStage, type RunnerUpgradeStatusReply, type UPGRADE_JOB_OVERRIDE_ENV,
} from '@pipeline-builder/api-core/pipeline-runners';
import type { Sender } from './pipeline-tag.js';

/** The upgrade half of the runner's configuration (from the stack; `enabled: false` = EnableSelfUpgrade off). */
export type UpgradeConfig = { enabled: false } | { enabled: true; projectName: string };

/**
 * Read the self-upgrade settings (UPGRADE_ENABLED, UPGRADE_PROJECT_NAME);
 * throws (the runner is misconfigured) when it is on and the project is
 * missing or not this runner's own upgrade project.
 */
export function upgradeConfigFromEnv(env: Record<string, string | undefined>, runnerId: string | undefined): UpgradeConfig {
  if (env.UPGRADE_ENABLED?.trim() !== 'true') return { enabled: false };
  const projectName = env.UPGRADE_PROJECT_NAME?.trim();
  if (!projectName) throw new Error('UPGRADE_PROJECT_NAME environment variable is required when UPGRADE_ENABLED=true');
  if (runnerId && projectName !== upgradeProjectName(runnerId)) throw new Error('UPGRADE_PROJECT_NAME is not this connector\'s upgrade project');
  return { enabled: true, projectName };
}

/** What an upgrade action answers: an outcome with its details, or a refusal code. */
export type UpgradeAnswer =
  | { outcome: 'upgrading'; buildId: string }
  | ({ outcome: 'upgrade_status' } & RunnerUpgradeStatusReply)
  | { refuse: 'UPGRADE_NOT_ENABLED' | 'UPGRADE_VERSION_REFUSED' | 'UPGRADE_IN_PROGRESS' | 'UPGRADE_BUILD_NOT_FOUND' | 'RUNNER_REFUSED' };

export interface UpgradeContext {
  config: UpgradeConfig;
  /** The version compiled into this bundle: a target must be newer. */
  currentVersion: string;
  /** The stack region's CodeBuild (the upgrade project). */
  codebuild: Sender;
}

interface Build {
  id?: string;
  projectName?: string;
  buildStatus?: string;
  environment?: { environmentVariables?: Array<{ name?: string; value?: string }> };
  exportedEnvironmentVariables?: Array<{ name?: string; value?: string }>;
  phases?: Array<{ phaseType?: string; phaseStatus?: string }>;
}

const errName = (err: unknown): string => String((err as { name?: string })?.name ?? '');
const envOf = (b: Build, name: string): string | undefined => b.environment?.environmentVariables?.find((v) => v.name === name)?.value;
const exportedOf = (b: Build, name: string): string | undefined => b.exportedEnvironmentVariables?.find((v) => v.name === name)?.value;

/**
 * The project's newest builds, any state. One page (100, newest first) covers
 * every build a live request can have started: ConcurrentBuildLimit is 1 and a
 * request lives 10 minutes.
 */
async function recentBuilds(ctx: UpgradeContext, projectName: string): Promise<Build[]> {
  const listed = await ctx.codebuild.send(new ListBuildsForProjectCommand({ projectName, sortOrder: 'DESCENDING' })) as { ids?: string[] };
  const ids = (listed.ids ?? []).slice(0, 100);
  if (ids.length === 0) return [];
  const got = await ctx.codebuild.send(new BatchGetBuildsCommand({ ids })) as { builds?: Build[] };
  return got.builds ?? [];
}

/** upgrade: start (or find) the upgrade build for this request. */
async function startUpgrade(ctx: UpgradeContext, claims: RunClaims): Promise<UpgradeAnswer> {
  const cfg = ctx.config;
  if (!cfg.enabled) return { refuse: 'UPGRADE_NOT_ENABLED' };
  const targetVersion = claims.upgrade!.targetVersion;
  // Monotonic: never sideways or back, and only from a stable version of our own.
  if (!isNewerStableVersion(targetVersion, ctx.currentVersion)) return { refuse: 'UPGRADE_VERSION_REFUSED' };

  // This request's own build, in ANY state: a redelivery (the other container,
  // after CodeBuild's idempotency window) must return it, not start another.
  const builds = await recentBuilds(ctx, cfg.projectName);
  const own = builds.find((b) => b.id && envOf(b, UPGRADE_JOB_ENV.requestId) === claims.jti);
  if (own?.id) return { outcome: 'upgrading', buildId: own.id };
  if (builds.some((b) => deployBuildState(b.buildStatus) === 'in_progress')) return { refuse: 'UPGRADE_IN_PROGRESS' };

  // Exactly UPGRADE_JOB_OVERRIDE_ENV, every value from the validated claim.
  const env: Record<(typeof UPGRADE_JOB_OVERRIDE_ENV)[number], string> = {
    [UPGRADE_JOB_ENV.requestId]: claims.jti,
    [UPGRADE_JOB_ENV.targetVersion]: targetVersion,
  };

  let started: { build?: { id?: string } };
  try {
    started = await ctx.codebuild.send(new StartBuildCommand({
      projectName: cfg.projectName,
      // A redelivery within CodeBuild's token window starts ONE build (the scan above covers the rest).
      idempotencyToken: claims.jti,
      environmentVariablesOverride: Object.entries(env).map(([name, value]) => ({ name, value, type: 'PLAINTEXT' })),
    })) as { build?: { id?: string } };
  } catch (err) {
    // ConcurrentBuildLimit 1: a build the scan did not see is running.
    if (errName(err) === 'AccountLimitExceededException') return { refuse: 'UPGRADE_IN_PROGRESS' };
    throw err;
  }
  if (!started.build?.id) throw new Error('StartBuild returned no build id');
  return { outcome: 'upgrading', buildId: started.build.id };
}

/** The claimed build, only when it is this runner's upgrade project's build of the claimed request. */
async function ownBuild(ctx: UpgradeContext, claims: RunClaims): Promise<Build | UpgradeAnswer> {
  const cfg = ctx.config;
  if (!cfg.enabled) return { refuse: 'UPGRADE_NOT_ENABLED' };
  const { requestId, buildId } = claims.upgradeStatus!;
  // A build id is `<project>:<uuid>`: another project's is refused before any call.
  if (!buildId.startsWith(`${cfg.projectName}:`)) return { refuse: 'RUNNER_REFUSED' };
  const got = await ctx.codebuild.send(new BatchGetBuildsCommand({ ids: [buildId] })) as { builds?: Build[] };
  const b = (got.builds ?? []).find((x) => x.id === buildId);
  if (!b) return { refuse: 'UPGRADE_BUILD_NOT_FOUND' };
  if (b.projectName !== cfg.projectName) return { refuse: 'RUNNER_REFUSED' };
  if (envOf(b, UPGRADE_JOB_ENV.requestId) !== requestId) return { refuse: 'RUNNER_REFUSED' };
  return b;
}
const isAnswer = (v: Build | UpgradeAnswer): v is UpgradeAnswer => 'refuse' in v || 'outcome' in v;

/** The job's exported stage / result, only when inside the fixed vocabularies. */
function reported(b: Build, state: DeployBuildState): { stage: RunnerUpgradeStage | null; resultCode: RunnerUpgradeResultCode | null } {
  const rawStage = exportedOf(b, UPGRADE_JOB_ENV.stage);
  const rawResult = exportedOf(b, UPGRADE_JOB_ENV.result);
  let stage: RunnerUpgradeStage | null = (RUNNER_UPGRADE_STAGES as readonly string[]).includes(rawStage ?? '') ? rawStage as RunnerUpgradeStage : null;
  let resultCode: RunnerUpgradeResultCode | null = isRunnerUpgradeResultCode(rawResult) ? rawResult : null;
  // The job never ran: the build failed bringing up its managed image (or its network).
  if (state === 'failed' && !resultCode && b.phases?.some((p) => p.phaseType === 'PROVISIONING' && p.phaseStatus === 'FAILED')) {
    resultCode = 'UPGRADE_REGISTRY_UNREACHABLE';
    stage = stage ?? 'starting';
  }
  return { stage, resultCode };
}

async function upgradeStatus(ctx: UpgradeContext, claims: RunClaims): Promise<UpgradeAnswer> {
  const b = await ownBuild(ctx, claims);
  if (isAnswer(b)) return b;
  const buildState = deployBuildState(b.buildStatus);
  return { outcome: 'upgrade_status', buildState, ...reported(b, buildState) };
}

/** Act on one verified upgrade-family request. */
export async function runUpgradeAction(ctx: UpgradeContext, claims: RunClaims): Promise<UpgradeAnswer> {
  switch (claims.action) {
    case 'upgrade':
      return startUpgrade(ctx, claims);
    case 'upgrade_status':
      return upgradeStatus(ctx, claims);
    default:
      throw new Error(`not an upgrade action: ${claims.action}`);
  }
}
