// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `infra upgrade-check` — a DRY RUN of an account connector's self-upgrade,
 * with the operator's own AWS credentials (no platform write, so no step-up).
 *
 * Finds the connector's stack (`--account <id or name>`; a name is resolved
 * through the platform's runner list, an id needs no platform call), requires
 * EnableSelfUpgrade on it, and starts its upgrade CodeBuild project with
 * PB_DRY_RUN=true, a fresh PB_REQUEST_ID and PB_TARGET_VERSION (--version, or
 * npm's latest stable release). The job runs every check a real upgrade runs —
 * registry, integrity, signature, provenance, rendering, the template guard —
 * creates and describes the change set, prints its change summary to the build
 * log, deletes it and reports DRY_RUN_OK. The runner never sets PB_DRY_RUN (its
 * role may override PB_REQUEST_ID / PB_TARGET_VERSION only).
 *
 * The result shown here: the build's exported stage and result code, the LAST
 * {@link UPGRADE_CHECK_LOG_LINES} lines of its CloudWatch log (where the job
 * prints the change summary) and the console link to the full log. Reading the
 * log tail with `aws logs get-log-events` keeps this to the AWS CLI setup-account
 * already needs; the exported values are the authoritative verdict.
 */

import { execFile } from 'child_process';
import { randomUUID } from 'crypto';
import { CloudFormationClient, DescribeStacksCommand } from '@aws-sdk/client-cloudformation';
import { BatchGetBuildsCommand, CodeBuildClient, StartBuildCommand } from '@aws-sdk/client-codebuild';
import {
  isRunnerUpgradeResultCode, isStableSemver, RUNNER_UPGRADE_DEADLINE_MS, RUNNER_UPGRADE_ERRORS, RUNNER_UPGRADE_STAGES, runnerStackName,
  SELF_UPGRADE_PACKAGE, UPGRADE_JOB_ENV, UPGRADE_RESULT_DRY_RUN_OK, upgradeProjectName,
  type RunnerUpgradeResultCode, type RunnerUpgradeStage,
} from '@pipeline-builder/api-core/pipeline-runners';
import { Command } from 'commander';
import { awsEnabledRegions, listRegionRunnerStacks, scanRegionStacks } from './setup-account.js';
import { auditLog } from '../utils/audit-log.js';
import { applyAwsProfile, resolveDeployRegion } from '../utils/aws-env.js';
import { createAuthenticatedClientAsync, printCommandHeader, printSslWarning, withProfileOption, withSslOptions } from '../utils/command-utils.js';
import { ERROR_CODES, handleError, ValidationError } from '../utils/error-handler.js';
import { printInfo, printKeyValue, printSection, printSuccess, printWarning, setMachineOutput } from '../utils/output-utils.js';
import { ensurePlatformToken } from '../utils/platform-secret.js';
import { unwrapData } from '../utils/response-utils.js';

/** How many of the build log's last lines are shown (the change summary is printed at the end of a dry run). */
export const UPGRADE_CHECK_LOG_LINES = 100;
/** How often the build is polled. */
const POLL_MS = 5_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The connector stack as upgrade-check needs it. */
export interface UpgradeCheckStack {
  stackName: string;
  region: string;
  parameters: Record<string, string>;
}

/** A build as BatchGetBuilds tells it (exported variables by name). */
export interface UpgradeBuildView {
  status: string;
  exported: Record<string, string>;
  logGroup?: string;
  logStream?: string;
  deepLink?: string;
}

/** Everything upgrade-check calls (injectable). */
export interface UpgradeCheckDeps {
  /** A connector id as-is; a name through the platform's runner list (own connectors). */
  resolveRunnerId(account: string): Promise<string>;
  /** The connector's stack: in `region` first, else anywhere in the account's enabled regions. */
  findStack(runnerId: string, region: string): Promise<UpgradeCheckStack | undefined>;
  /** npm's latest stable release of the CLI. */
  latestStableVersion(): Promise<string>;
  startBuild(a: { projectName: string; region: string; env: Record<string, string> }): Promise<string>;
  getBuild(buildId: string, region: string): Promise<UpgradeBuildView>;
  logTail(a: { group: string; stream: string; region: string; limit: number }): Promise<string[]>;
  sleep(ms: number): Promise<void>;
  requestId(): string;
  now(): number;
}

export interface UpgradeCheckResult {
  /** The dry run passed every check (result DRY_RUN_OK). */
  ok: boolean;
  runnerId: string;
  stackName: string;
  region: string;
  buildId: string;
  currentVersion: string | null;
  targetVersion: string;
  buildStatus: string;
  stage: RunnerUpgradeStage | null;
  result: RunnerUpgradeResultCode | null;
  /** The failure's headline (api-core RUNNER_UPGRADE_ERRORS). */
  title?: string;
  /** Still running at the deadline. */
  timedOut?: true;
  consoleUrl?: string;
  log: string[];
}

/** npm's `latest` dist-tag of a packument, refused unless it is a stable x.y.z. */
export function latestStableFromPackument(packument: unknown): string {
  const latest = (packument as { 'dist-tags'?: { latest?: unknown } } | null)?.['dist-tags']?.latest;
  if (typeof latest !== 'string') throw new Error(`The npm registry lists no latest version of ${SELF_UPGRADE_PACKAGE}`);
  if (!isStableSemver(latest)) throw new Error(`npm's latest ${SELF_UPGRADE_PACKAGE} (${latest}) is not a stable release: pass --version <x.y.z>`);
  return latest;
}

/** Run the dry run and wait for its verdict. */
export async function upgradeCheckFlow(
  opts: { account: string; version?: string; region: string; pollMs?: number },
  deps: UpgradeCheckDeps,
): Promise<UpgradeCheckResult> {
  if (opts.version !== undefined && !isStableSemver(opts.version)) {
    throw new ValidationError(`--version "${opts.version}" must be a stable x.y.z release (no pre-release, no "v")`, 'version');
  }
  const runnerId = await deps.resolveRunnerId(opts.account.trim());
  const stack = await deps.findStack(runnerId, opts.region);
  if (!stack) {
    throw new ValidationError(`No connector stack ${runnerStackName(runnerId)} in this AWS account (scanned its enabled regions with these credentials). `
      + 'Use the credentials (--profile) of the account the connector is installed in.', 'account');
  }
  if (stack.parameters.EnableSelfUpgrade !== 'true') {
    throw new ValidationError(`Self-upgrade is not enabled on ${stack.stackName} (${stack.region}). Turn it on with `
      + `pipeline-manager infra setup-account --region ${stack.region} --account ${runnerId} --self-upgrade (plus the connector's other flags).`, 'account');
  }
  const targetVersion = opts.version ?? await deps.latestStableVersion();
  const env = {
    [UPGRADE_JOB_ENV.requestId]: deps.requestId(),
    [UPGRADE_JOB_ENV.targetVersion]: targetVersion,
    [UPGRADE_JOB_ENV.dryRun]: 'true',
  };
  const buildId = await deps.startBuild({ projectName: upgradeProjectName(runnerId), region: stack.region, env });

  const deadline = deps.now() + RUNNER_UPGRADE_DEADLINE_MS;
  let build = await deps.getBuild(buildId, stack.region);
  while (build.status === 'IN_PROGRESS' && deps.now() < deadline) {
    await deps.sleep(opts.pollMs ?? POLL_MS);
    build = await deps.getBuild(buildId, stack.region);
  }
  const rawStage = build.exported[UPGRADE_JOB_ENV.stage];
  const rawResult = build.exported[UPGRADE_JOB_ENV.result];
  const stage = (RUNNER_UPGRADE_STAGES as readonly string[]).includes(rawStage ?? '') ? rawStage as RunnerUpgradeStage : null;
  const result = isRunnerUpgradeResultCode(rawResult) ? rawResult : null;
  const log = build.logGroup && build.logStream
    ? await deps.logTail({ group: build.logGroup, stream: build.logStream, region: stack.region, limit: UPGRADE_CHECK_LOG_LINES }).catch(() => [])
    : [];
  const title = result && Object.hasOwn(RUNNER_UPGRADE_ERRORS, result) ? RUNNER_UPGRADE_ERRORS[result as keyof typeof RUNNER_UPGRADE_ERRORS].title : undefined;
  return {
    ok: build.status === 'SUCCEEDED' && result === UPGRADE_RESULT_DRY_RUN_OK,
    runnerId,
    stackName: stack.stackName,
    region: stack.region,
    buildId,
    currentVersion: stack.parameters.PipelineManagerVersion ?? null,
    targetVersion,
    buildStatus: build.status,
    stage,
    result,
    ...(title ? { title } : {}),
    ...(build.status === 'IN_PROGRESS' ? { timedOut: true as const } : {}),
    ...(build.deepLink ? { consoleUrl: build.deepLink } : {}),
    log,
  };
}

// ─── Real dependencies ───────────────────────────────────────────────────────

function execAws(args: string[], profile: string | undefined): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('aws', [...args, ...(profile ? ['--profile', profile] : [])], { encoding: 'utf-8', maxBuffer: 16 * 1024 * 1024 },
      (err, out, errOut) => (err ? reject(new Error(String(errOut || err.message).trim())) : resolve(out)));
  });
}

function realDeps(options: Record<string, any>): UpgradeCheckDeps {
  const profile = options.profile as string | undefined;
  return {
    async resolveRunnerId(account) {
      if (UUID_RE.test(account)) return account.toLowerCase();
      // A name: the platform knows it (read only, no step-up).
      await ensurePlatformToken(options);
      const client = await createAuthenticatedClientAsync(options);
      const res = unwrapData<{ own?: Array<{ id: string; label: string; status?: string }> }>(await client.get('/api/pipelines/runners'));
      const found = (res.own ?? []).filter((r) => r.status !== 'revoked' && r.label.toLowerCase() === account.toLowerCase());
      if (found.length !== 1) {
        throw new ValidationError(found.length === 0
          ? `Your organization has no connector named "${account}". Pass its id (--account <connector id>).`
          : `More than one connector of your organization is named "${account}". Pass its id (--account <connector id>).`, 'account');
      }
      return found[0]!.id;
    },
    async findStack(runnerId, region) {
      const name = runnerStackName(runnerId);
      try {
        const s = (await new CloudFormationClient({ region }).send(new DescribeStacksCommand({ StackName: name }))).Stacks?.[0];
        if (s && s.StackStatus !== 'DELETE_COMPLETE') {
          return { stackName: name, region, parameters: Object.fromEntries((s.Parameters ?? []).map((p) => [p.ParameterKey ?? '', p.ParameterValue ?? ''])) };
        }
      } catch (err) {
        if (!/does not exist/i.test((err as Error)?.message ?? '')) throw err;
      }
      // Not in that region: like setup-account, look through every enabled region of the account.
      const regions = (await awsEnabledRegions(region, profile)).filter((r) => r !== region);
      const stacks = await scanRegionStacks(regions, [], listRegionRunnerStacks, (m) => printWarning(m));
      const found = stacks.find((s) => s.runnerId === runnerId);
      return found ? { stackName: found.stackName, region: found.region, parameters: found.parameters ?? {} } : undefined;
    },
    async latestStableVersion() {
      const res = await fetch(`https://registry.npmjs.org/${SELF_UPGRADE_PACKAGE.replace('/', '%2f')}`, { headers: { accept: 'application/vnd.npm.install-v1+json' } });
      if (!res.ok) throw new Error(`Could not read ${SELF_UPGRADE_PACKAGE} from registry.npmjs.org (HTTP ${res.status}): pass --version <x.y.z>`);
      return latestStableFromPackument(await res.json());
    },
    async startBuild({ projectName, region, env }) {
      const out = await new CodeBuildClient({ region }).send(new StartBuildCommand({
        projectName,
        idempotencyToken: env[UPGRADE_JOB_ENV.requestId],
        environmentVariablesOverride: Object.entries(env).map(([name, value]) => ({ name, value, type: 'PLAINTEXT' })),
      }));
      if (!out.build?.id) throw new Error(`CodeBuild started no build of ${projectName}`);
      return out.build.id;
    },
    async getBuild(buildId, region) {
      const b = (await new CodeBuildClient({ region }).send(new BatchGetBuildsCommand({ ids: [buildId] }))).builds?.[0];
      if (!b) throw new Error(`CodeBuild has no build ${buildId}`);
      return {
        status: b.buildStatus ?? 'IN_PROGRESS',
        exported: Object.fromEntries((b.exportedEnvironmentVariables ?? []).map((v) => [v.name ?? '', v.value ?? ''])),
        ...(b.logs?.groupName ? { logGroup: b.logs.groupName } : {}),
        ...(b.logs?.streamName ? { logStream: b.logs.streamName } : {}),
        ...(b.logs?.deepLink ? { deepLink: b.logs.deepLink } : {}),
      };
    },
    async logTail({ group, stream, region, limit }) {
      const out = await execAws(['logs', 'get-log-events', '--log-group-name', group, '--log-stream-name', stream, '--limit', String(limit),
        '--query', 'events[].message', '--output', 'json', '--region', region], profile);
      const messages: unknown = JSON.parse(out);
      return Array.isArray(messages) ? messages.map((m) => String(m).replace(/\n$/, '')) : [];
    },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    requestId: () => randomUUID(),
    now: () => Date.now(),
  };
}

function printResult(r: UpgradeCheckResult, json: boolean): void {
  if (json) {
    console.log(JSON.stringify({ success: r.ok, ...r }, null, 2));
    return;
  }
  console.log('');
  printSection('Upgrade Check (dry run — nothing changed)');
  printKeyValue({
    'Connector Id': r.runnerId,
    'Stack': `${r.stackName} (${r.region})`,
    'Version': `${r.currentVersion ?? '(unknown)'} → ${r.targetVersion}`,
    'Build': `${r.buildId} (${r.buildStatus})`,
    'Stage': r.stage ?? '(none reported)',
    'Result': r.result ? `${r.result}${r.title ? ` — ${r.title}` : ''}` : '(none reported)',
    ...(r.consoleUrl ? { 'Full Log': r.consoleUrl } : {}),
  });
  if (r.log.length > 0) printInfo(`Build log (last ${r.log.length} lines):\n${r.log.join('\n')}`);
  if (r.timedOut) printWarning('The build is still running: follow it with the console link above.');
  if (r.ok) printSuccess(`An upgrade to ${r.targetVersion} would pass every check: the change summary above is what it would apply.`);
  else if (!r.timedOut) printWarning('An upgrade to this version would not go through: see the result and the log above.');
}

/**
 * Registers `infra upgrade-check`.
 *
 * @example
 * ```bash
 * pipeline-manager infra upgrade-check --account 3f2b8c1e-9d4a-4e6f-8a7b-1c2d3e4f5a6b --region us-east-1
 * pipeline-manager infra upgrade-check --account "Prod — US East" --version 6.5.25 --json
 * ```
 */
export function upgradeCheck(program: Command): void {
  withSslOptions(withProfileOption(program
    .command('upgrade-check')
    .description('Dry-run this AWS account\'s connector self-upgrade: every check and the CloudFormation change summary, nothing applied (AWS credentials only)')
    .requiredOption('--account <id or name>', 'The connector, by id (no platform call) or name (looked up on the platform)')
    .option('--version <x.y.z>', 'The release to check (default: npm\'s latest stable)')
    .option('--region <region>', 'Where to look for the connector stack first (default: AWS_REGION / the profile\'s region); every enabled region is scanned otherwise')
    .option('--json', 'Output result as JSON', false)))
    .action(async (options) => {
      const executionId = printCommandHeader('Connector Upgrade Check', undefined, { quiet: options.json });
      if (options.json) setMachineOutput(true);
      try {
        printSslWarning(options.verifySsl);
        applyAwsProfile(options.profile);
        const region = options.region || await resolveDeployRegion(undefined, options.profile);
        const result = await upgradeCheckFlow({ account: options.account, ...(options.version ? { version: options.version } : {}), region }, realDeps(options));
        auditLog('upgrade-check', { executionId, runnerId: result.runnerId, region: result.region, result: result.result ?? null });
        printResult(result, !!options.json);
        if (!result.ok) process.exitCode = 1;
      } catch (error) {
        handleError(error, ERROR_CODES.API_REQUEST, { exit: true, context: { command: 'upgrade-check', executionId } });
      }
    });
}
