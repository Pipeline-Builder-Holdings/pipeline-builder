// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The ONE order a connector is chosen in when the caller names none — the
 * create form's Deploy with, an existing pipeline's deploy panel, a deploy
 * through the API or CLI, the Source connection listing and the repository
 * reads all ask this:
 *
 *   0. for a pipeline whose source is a CodeConnections connection: a runner
 *      in the connection's AWS account that serves its region, in that region
 *      (the pipeline's last deploy runner when it is one, else the org
 *      default, else the caller's last-used one among them, else the first) —
 *      a runner anywhere else gets the deploy refused
 *      (SOURCE_CONNECTION_WRONG_ACCOUNT / _WRONG_REGION);
 *   1. the pipeline's last deploy runner (and its region);
 *   2. the org's default connector — its explicit one, else its only eligible
 *      connector — in its home region when allowed;
 *   3. the only usable runner;
 *   4. the caller's last-used runner;
 *   5. none: the caller chooses.
 *
 * Each step applies only to a runner that can do the job (`reason` null — the
 * caller judges that: deploy vs. listing differ). A default passed over at
 * step 2 is reported with its reason, so the picker can say why; a default
 * outranked at step 0 or 1 was not passed over and is not reported.
 */

import type { DefaultRunnerSkippedDto, DeployTargetReason, RunnerPickSource } from '@pipeline-builder/api-core/pipeline-runners';
import { connectionArnParts } from '@pipeline-builder/api-core/pipeline-source';
import type { RunnerDeps } from './deps.js';
import type { EligibleRunner } from './routing.js';
import type { RunnerRow } from './store.js';

/** An eligible runner, judged for the job at hand (null reason: it can do it). */
export interface JudgedRunner {
  entry: EligibleRunner;
  reason: DeployTargetReason | null;
}

/** What the order needs besides the judged runners. */
export interface RunnerChoiceContext {
  /** The pipeline's most recent deploy request's runner and region (an existing pipeline only). */
  pipelineLast: { runnerId: string; region: string | null } | null;
  /** The org's default: its explicit one, else its only eligible connector; null when neither. */
  defaultId: string | null;
  /** The explicit default names a runner outside the eligible set (its owner stopped sharing it with teams). */
  defaultOutside: { runnerId: string; label: string } | null;
  /** The runner of the caller's most recent deploy request in the org. */
  lastUsedId: string | null;
  /** The AWS account and region of the pipeline's source connection (an existing pipeline reading through one only). */
  sourceConnection: { accountId: string; region: string } | null;
}

/** The account and region of a pipeline's `synth.source` connection, or null (not a connection source, or no valid ARN). */
export function sourceConnectionOf(source: unknown): RunnerChoiceContext['sourceConnection'] {
  if (!source || typeof source !== 'object' || Array.isArray(source)) return null;
  const { type, options } = source as { type?: unknown; options?: { connectionArn?: unknown } | null };
  if (type !== 'codestar' || typeof options?.connectionArn !== 'string') return null;
  const parts = connectionArnParts(options.connectionArn);
  return parts ? { accountId: parts.accountId, region: parts.region } : null;
}

/** The automatic pick (null: choose) and a default passed over on the way. */
export interface RunnerChoice {
  pick: { entry: EligibleRunner; region: string | null; via: Exclude<RunnerPickSource, 'explicit'> } | null;
  defaultSkipped: DefaultRunnerSkippedDto | null;
}

/** A connector's preselected region: its home region when it may deploy there, else its only region, else none (choose). */
export function preferredRegion(runner: Pick<RunnerRow, 'regions' | 'awsHomeRegion'>): string | null {
  const regions = runner.regions ?? [];
  if (runner.awsHomeRegion && regions.includes(runner.awsHomeRegion)) return runner.awsHomeRegion;
  return regions.length === 1 ? regions[0]! : null;
}

/** The only region, else none. */
const onlyRegion = (runner: Pick<RunnerRow, 'regions'>): string | null => ((runner.regions ?? []).length === 1 ? runner.regions[0]! : null);

/** Apply the order to `judged` (see the module doc). */
export function chooseByPrecedence(judged: readonly JudgedRunner[], ctx: RunnerChoiceContext): RunnerChoice {
  const find = (id: string | null) => (id ? judged.find((j) => j.entry.runner.id.toLowerCase() === id.toLowerCase()) : undefined);
  const usable = judged.filter((j) => j.reason === null);
  const last = ctx.pipelineLast ? find(ctx.pipelineLast.runnerId) : undefined;

  const conn = ctx.sourceConnection;
  if (conn) {
    const matching = usable.filter((j) => j.entry.runner.awsAccountId === conn.accountId && (j.entry.runner.regions ?? []).includes(conn.region));
    const isMatch = (j: JudgedRunner | undefined) => (j && matching.includes(j) ? j : undefined);
    const lastMatch = isMatch(last);
    if (lastMatch) return { pick: { entry: lastMatch.entry, region: conn.region, via: 'pipeline_last_deploy' }, defaultSkipped: null };
    const hit = isMatch(find(ctx.defaultId)) ?? isMatch(find(ctx.lastUsedId)) ?? matching[0];
    if (hit) return { pick: { entry: hit.entry, region: conn.region, via: 'source_connection' }, defaultSkipped: null };
  }

  if (last && last.reason === null) {
    const region = ctx.pipelineLast!.region && (last.entry.runner.regions ?? []).includes(ctx.pipelineLast!.region)
      ? ctx.pipelineLast!.region
      : preferredRegion(last.entry.runner);
    return { pick: { entry: last.entry, region, via: 'pipeline_last_deploy' }, defaultSkipped: null };
  }

  let defaultSkipped: DefaultRunnerSkippedDto | null = null;
  const dflt = find(ctx.defaultId);
  if (dflt && dflt.reason === null) {
    return { pick: { entry: dflt.entry, region: preferredRegion(dflt.entry.runner), via: 'org_default' }, defaultSkipped: null };
  }
  if (dflt) defaultSkipped = { runnerId: dflt.entry.runner.id, label: dflt.entry.runner.label, reason: dflt.reason! };
  else if (ctx.defaultOutside) defaultSkipped = { ...ctx.defaultOutside, reason: 'team_deploys_not_shared' };

  if (usable.length === 1) return { pick: { entry: usable[0]!.entry, region: onlyRegion(usable[0]!.entry.runner), via: 'only_usable' }, defaultSkipped };
  const lastUsed = find(ctx.lastUsedId);
  if (lastUsed && lastUsed.reason === null) return { pick: { entry: lastUsed.entry, region: onlyRegion(lastUsed.entry.runner), via: 'last_used' }, defaultSkipped };
  return { pick: null, defaultSkipped };
}

/**
 * The org's default connector: its explicit one, else — with exactly one
 * eligible connector — that one, implicitly (no row).
 */
export async function orgDefaultRunner(deps: RunnerDeps, orgId: string, eligible: readonly EligibleRunner[]): Promise<{ defaultRunnerId: string | null; defaultExplicit: boolean }> {
  const explicit = await deps.store.getRunnerDefault(orgId);
  if (explicit) return { defaultRunnerId: explicit.runnerId, defaultExplicit: true };
  return { defaultRunnerId: eligible.length === 1 ? eligible[0]!.runner.id : null, defaultExplicit: false };
}

/** Load the order's context for org `orgId` (and its pipeline `pipelineId` with its `synth.source`, when it exists), given its eligible runners. */
export async function loadChoiceContext(
  deps: RunnerDeps, q: { orgId: string; userId: string; pipelineId?: string; source?: unknown }, eligible: readonly EligibleRunner[],
): Promise<RunnerChoiceContext> {
  const [dflt, lastUsedId, lastDeploy] = await Promise.all([
    orgDefaultRunner(deps, q.orgId, eligible),
    deps.store.lastDeployRunnerOf(q.orgId, q.userId),
    q.pipelineId ? deps.store.latestDeploy(q.orgId, q.pipelineId) : Promise.resolve(null),
  ]);
  let pipelineLast: RunnerChoiceContext['pipelineLast'] = null;
  if (lastDeploy?.runnerId) {
    pipelineLast = { runnerId: lastDeploy.runnerId, region: (await deps.store.getDeploy(lastDeploy.id))?.region ?? null };
  }
  let defaultOutside: RunnerChoiceContext['defaultOutside'] = null;
  const defaultId = dflt.defaultRunnerId;
  if (dflt.defaultExplicit && defaultId && !eligible.some((e) => e.runner.id === defaultId)) {
    const row = await deps.store.getRunner(defaultId);
    if (row && row.status === 'active') defaultOutside = { runnerId: row.id, label: row.label };
  }
  return {
    pipelineLast,
    defaultId,
    defaultOutside,
    lastUsedId,
    sourceConnection: sourceConnectionOf(q.source),
  };
}
