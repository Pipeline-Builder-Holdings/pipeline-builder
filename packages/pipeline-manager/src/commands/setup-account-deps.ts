// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * What the account-connector flows need from outside (all injectable,
 * {@link AccountDeps}) and its real AWS half ({@link realAwsDeps}): the SDK for
 * reads and small writes, the `aws` CLI for `cloudformation deploy` and the
 * template bucket. `infra upgrade-check` reads the account's regions and
 * connector stacks through it too.
 */

import { execFile, execFileSync } from 'child_process';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import * as os from 'os';
import path from 'path';
import {
  CloudFormationClient, DeleteStackCommand, DescribeStacksCommand, ListStackResourcesCommand, ListStacksCommand, SetStackPolicyCommand, type Stack,
  type StackStatus, waitUntilStackDeleteComplete,
} from '@aws-sdk/client-cloudformation';
import { LambdaClient, UpdateFunctionCodeCommand, waitUntilFunctionUpdatedV2 } from '@aws-sdk/client-lambda';
import { DescribeSecretCommand, GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { AWS_REGION_PATTERN, RUNNER_STACK_PREFIX, type RunnerHealth, type RunnerSigningKeyDto, type RunnerStatus } from '@pipeline-builder/api-core/pipeline-runners';
import { buildBootstrapCommand } from './bootstrap.js';
import { csv } from './setup-account-plan.js';
import { restrictStackPolicy, DEFAULT_CDK_QUALIFIER, UPGRADE_JOB_BUNDLE } from '../utils/account-template.js';
import { readBootstrapVersion } from '../utils/cdk-bootstrap.js';
import { executeCdkShellCommand } from '../utils/cdk-utils.js';
import { ValidationError } from '../utils/error-handler.js';
import { printInfo, printWarning } from '../utils/output-utils.js';
import { type StepUpProvider } from '../utils/service-account.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface PlatformApi {
  get<T = unknown>(url: string, params?: Record<string, unknown>, headers?: Record<string, string>): Promise<T>;
  post<T = unknown>(url: string, data?: unknown, headers?: Record<string, string>): Promise<T>;
  put<T = unknown>(url: string, data?: unknown, headers?: Record<string, string>): Promise<T>;
  patch<T = unknown>(url: string, data?: unknown, headers?: Record<string, string>): Promise<T>;
  delete<T = unknown>(url: string, headers?: Record<string, string>): Promise<T>;
}

export interface RunnerDto {
  id: string;
  orgId?: string;
  label: string;
  /** pending (registered, endpoint not yet verified) | active | revoked. */
  status?: RunnerStatus;
  health?: RunnerHealth;
  /** Own org admins only. Compared, never printed. */
  functionUrl?: string | null;
}

/** A parent organization's runner shared with this team (`inherited` on the runner list). */
export interface InheritedRunnerDto extends RunnerDto {
  fromOrgId?: string;
  fromOrgName?: string;
}

/** What `GET /pipelines/runners` tells setup-account. */
export interface RunnerList {
  own: RunnerDto[];
  inherited: InheritedRunnerDto[];
  signingKey: RunnerSigningKeyDto | null;
}

/** One `pipeline-builder-runner-*` stack in the account (read with the operator's credentials, never sent to the platform). */
export interface RunnerStackInfo {
  stackName: string;
  region: string;
  /** Its RunnerId parameter (the function's RUNNER_ID): the connector id. */
  runnerId?: string;
  /** Its AllowedPipelinePrefixes parameter. */
  prefixes: string[];
  /** Every parameter as the last run left it (key → value). */
  parameters?: Record<string, string>;
}

export interface AccountDeps {
  platform: PlatformApi;
  platformBaseUrl: string;
  stepUp: StepUpProvider;
  /**
   * `aws cloudformation deploy` of the given template (written to a temp file).
   * `s3Bucket` uploads it first, for one over CloudFormation's 51,200-byte inline
   * limit: the bucket must be in `region`.
   */
  deployStack(a: { stackName: string; template: Record<string, unknown>; parameters: string[]; region: string; s3Bucket?: string }): Promise<void>;
  /** Set the stack's policy (before an update; after a create). */
  setStackPolicy(stackName: string, policy: Record<string, unknown>, region: string): Promise<void>;
  /** The stack's outputs and parameters, or undefined when it does not exist. */
  describeStack(stackName: string, region: string): Promise<{ status: string; outputs: Record<string, string>; parameters: Record<string, string> } | undefined>;
  /** The account's enabled regions (EC2 DescribeRegions, AllRegions=false), asked in `region`. */
  enabledRegions(region: string): Promise<string[]>;
  /**
   * Every connector stack with a runner (`pipeline-builder-runner-*`) in these
   * regions of the account. An unreadable region in `required` fails the call;
   * any other is warned about and skipped.
   */
  listRunnerStacks(regions: string[], required: string[]): Promise<RunnerStackInfo[]>;
  /** The regions (of `regions`) holding a forwarder stack of this name. */
  forwarderRegions(stackName: string, regions: string[]): Promise<string[]>;
  deleteStack(stackName: string, region: string): Promise<void>;
  /** Upload one bundled Lambda handler and wait until the function is updated. */
  uploadCode(functionName: string, region: string, bundle: LambdaBundle): Promise<void>;
  /** SHA-256 (hex) of the upgrade job script this CLI installs (dist/lambda/runner-upgrade-job.js). */
  upgradeJobSha256(): string;
  /** --self-upgrade: put that script at `key` in the template bucket. */
  uploadUpgradeJob(a: { bucket: string; key: string; region: string }): Promise<void>;
  /** The org's registered pipeline names (for the default prefix). */
  registeredPipelineNames(): Promise<string[]>;
  /** SHA-256 (hex) of the runner bundle this CLI deploys. */
  bundleSha256(): string;
  /** A y/N question; false when nobody can answer (not a terminal, --json). */
  confirm(question: string): Promise<boolean>;
  warn(message: string): void;
  /** The org the operator's token acts for (secret names, OrgId). */
  organizationId(): Promise<string>;
  /** This AWS account's id (sts:GetCallerIdentity): the default name. */
  accountId(region: string): Promise<string>;
  /** A region's CDK bootstrap version (undefined = not bootstrapped with that qualifier). */
  bootstrapVersion(region: string, qualifier: string): Promise<number | undefined>;
  /** The home region's CDK bootstrap bucket (the template goes there), or undefined when there is none. */
  bootstrapBucket(region: string, qualifier: string): Promise<string | undefined>;
  /** --bootstrap: `cdk bootstrap` the region with these credentials. */
  runBootstrap(region: string, qualifier: string): Promise<void>;
  /** Whether a Secrets Manager secret exists. */
  secretExists(name: string, region: string): Promise<boolean>;
  /**
   * remove-account: the ids of the key a secret holds (never the key itself),
   * or undefined when the secret carries none.
   */
  readStoredKey(secretName: string, region: string): Promise<{ keyId: string; serviceAccountId: string } | undefined>;
}

/** The connector's bundled Lambda handlers (dist/lambda/*). */
export type LambdaBundle = 'runner' | 'events' | 'renew';

/**
 * Read each region's runner stacks IN PARALLEL with `listOne`, in `regions`
 * order. A failed region in `required` fails the scan (naming it); any other
 * failed region is warned about and skipped.
 */
export async function scanRegionStacks(
  regions: string[],
  required: string[],
  listOne: (region: string) => Promise<RunnerStackInfo[]>,
  warn: (message: string) => void,
): Promise<RunnerStackInfo[]> {
  const settled = await Promise.allSettled(regions.map((r) => listOne(r)));
  const out: RunnerStackInfo[] = [];
  settled.forEach((res, i) => {
    const region = regions[i]!;
    if (res.status === 'fulfilled') { out.push(...res.value); return; }
    const why = res.reason instanceof Error ? res.reason.message : String(res.reason);
    if (required.includes(region)) {
      throw new ValidationError(`Could not list the connector stacks in ${region}: ${why}`, 'region');
    }
    warn(`Could not list the connector stacks in ${region} (${why}); the one-connector-per-account check skipped that region.`);
  });
  return out;
}

/** A bundled handler `uploadCode` ships (dist/lambda/<name>.js once built). */
export function bundlePath(bundle: LambdaBundle): string {
  const file = { runner: 'runner-handler.js', events: 'events-handler.js', renew: 'token-renew-handler.js' }[bundle];
  return path.join(__dirname, '../lambda', file);
}

/** The upgrade job script --self-upgrade installs (dist/lambda/runner-upgrade-job.js once built). */
function upgradeJobPath(): string {
  return path.join(__dirname, '../lambda', UPGRADE_JOB_BUNDLE);
}

/** SHA-256 of the runner bundle: what release notes list, so an operator can check what runs in their account. */
export function sha256OfFile(file: string): string {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

type RealDeps = 'deployStack' | 'setStackPolicy' | 'describeStack' | 'enabledRegions' | 'listRunnerStacks' | 'forwarderRegions' | 'deleteStack' | 'uploadCode'
  | 'upgradeJobSha256' | 'uploadUpgradeJob' | 'bundleSha256' | 'confirm' | 'warn' | 'accountId' | 'bootstrapVersion' | 'bootstrapBucket' | 'runBootstrap' | 'secretExists' | 'readStoredKey';

/** Every stack status but DELETE_COMPLETE: the ListStacks filter for stacks that still exist. */
const LIVE_STACK_STATUSES: StackStatus[] = [
  'CREATE_IN_PROGRESS', 'CREATE_FAILED', 'CREATE_COMPLETE', 'ROLLBACK_IN_PROGRESS', 'ROLLBACK_FAILED', 'ROLLBACK_COMPLETE',
  'DELETE_IN_PROGRESS', 'DELETE_FAILED', 'UPDATE_IN_PROGRESS', 'UPDATE_COMPLETE_CLEANUP_IN_PROGRESS', 'UPDATE_COMPLETE',
  'UPDATE_FAILED', 'UPDATE_ROLLBACK_IN_PROGRESS', 'UPDATE_ROLLBACK_FAILED', 'UPDATE_ROLLBACK_COMPLETE_CLEANUP_IN_PROGRESS',
  'UPDATE_ROLLBACK_COMPLETE', 'REVIEW_IN_PROGRESS', 'IMPORT_IN_PROGRESS', 'IMPORT_COMPLETE', 'IMPORT_ROLLBACK_IN_PROGRESS',
  'IMPORT_ROLLBACK_FAILED', 'IMPORT_ROLLBACK_COMPLETE',
];

/** One region's connector stacks with a runner: list the summaries, keep the runner-prefixed names, describe only those. */
export async function listRegionRunnerStacks(region: string): Promise<RunnerStackInfo[]> {
  const cfn = new CloudFormationClient({ region });
  const names: string[] = [];
  let next: string | undefined;
  do {
    const page = await cfn.send(new ListStacksCommand({ StackStatusFilter: LIVE_STACK_STATUSES, ...(next ? { NextToken: next } : {}) }));
    for (const s of page.StackSummaries ?? []) if (s.StackName?.startsWith(RUNNER_STACK_PREFIX)) names.push(s.StackName);
    next = page.NextToken;
  } while (next);
  const described = await Promise.all(names.map(async (name) => (await cfn.send(new DescribeStacksCommand({ StackName: name }))).Stacks?.[0]));
  return described.flatMap((s) => { const info = s ? runnerStackInfo(s, region) : undefined; return info ? [info] : []; });
}

/** A stack's parameters by name. */
export function stackParameters(stack: Pick<Stack, 'Parameters'> | undefined): Record<string, string> {
  return Object.fromEntries((stack?.Parameters ?? []).map((p) => [p.ParameterKey ?? '', p.ParameterValue ?? '']));
}

/** A DescribeStacks entry as {@link RunnerStackInfo}, or undefined when it is not a connector stack with a runner. */
export function runnerStackInfo(s: Stack, region: string): RunnerStackInfo | undefined {
  if (!s.StackName?.startsWith(RUNNER_STACK_PREFIX) || s.StackStatus === 'DELETE_COMPLETE') return undefined;
  const params = stackParameters(s);
  return {
    stackName: s.StackName,
    region,
    ...(params.RunnerId ? { runnerId: params.RunnerId } : {}),
    prefixes: csv(params.AllowedPipelinePrefixes),
    parameters: params,
  };
}

/** The account's enabled regions (`aws ec2 describe-regions --no-all-regions`), asked in `region`. */
export async function awsEnabledRegions(region: string): Promise<string[]> {
  const args = ['ec2', 'describe-regions', '--no-all-regions', '--query', 'Regions[].RegionName', '--output', 'json', '--region', region];
  const stdout = await new Promise<string>((resolve, reject) => {
    execFile('aws', args, { encoding: 'utf-8' }, (err, out, errOut) => (err ? reject(new Error(String(errOut || err.message).trim())) : resolve(out)));
  });
  const regions: unknown = JSON.parse(stdout);
  if (!Array.isArray(regions) || !regions.every((r) => typeof r === 'string' && AWS_REGION_PATTERN.test(r))) {
    throw new Error('describe-regions answered no region list');
  }
  return regions as string[];
}

const notFound = (err: unknown): boolean => /does not exist|ResourceNotFound|NoSuchBucket/i.test(`${(err as { name?: string })?.name ?? ''} ${(err as Error)?.message ?? ''}`);

/**
 * The AWS half of {@link AccountDeps}. Call applyAwsProfile first: the SDK
 * clients AND the spawned `aws` / `cdk` read their credentials from this
 * process's environment, so every call reaches one account. The children are
 * not given `--profile`: the AWS CLI prefers it over environment credentials,
 * where the SDK clients here do not.
 */
export function realAwsDeps(interactive: boolean): Pick<AccountDeps, RealDeps> {
  const aws = (args: string[]): void => {
    // Progress to stderr: stdout stays clean for --json (and never carries outputs).
    execFileSync('aws', args, { stdio: ['ignore', 2, 2] });
  };
  return {
    async accountId(region) {
      const id = await new STSClient({ region }).send(new GetCallerIdentityCommand({}));
      if (!id.Account) throw new Error('Could not read this AWS account\'s id (sts:GetCallerIdentity)');
      return id.Account;
    },
    bootstrapVersion: (region, qualifier) => readBootstrapVersion(region, qualifier),
    async bootstrapBucket(region, qualifier) {
      // The CDK bootstrap stack names its bucket in the BucketName output.
      try {
        const out = await new CloudFormationClient({ region }).send(new DescribeStacksCommand({ StackName: 'CDKToolkit' }));
        const stack = out.Stacks?.[0];
        const params = stackParameters(stack);
        if ((params.Qualifier || DEFAULT_CDK_QUALIFIER) !== qualifier) return undefined;
        return stack?.Outputs?.find((o) => o.OutputKey === 'BucketName')?.OutputValue || undefined;
      } catch (err) {
        if (notFound(err)) return undefined;
        throw err;
      }
    },
    async runBootstrap(region, qualifier) {
      const id = await new STSClient({ region }).send(new GetCallerIdentityCommand({}));
      if (!id.Account) throw new Error('Could not read this AWS account\'s id (sts:GetCallerIdentity) to bootstrap it');
      const command = buildBootstrapCommand({ account: id.Account, region, ...(qualifier !== DEFAULT_CDK_QUALIFIER ? { qualifier } : {}) });
      printInfo(`Bootstrapping CDK in ${region}`, { qualifier });
      executeCdkShellCommand(command, { showOutput: false });
    },
    async secretExists(name, region) {
      try {
        const out = await new SecretsManagerClient({ region }).send(new DescribeSecretCommand({ SecretId: name }));
        return !out.DeletedDate;
      } catch (err) {
        if ((err as { name?: string })?.name === 'ResourceNotFoundException') return false;
        throw err;
      }
    },
    async readStoredKey(secretName, region) {
      const out = await new SecretsManagerClient({ region }).send(new GetSecretValueCommand({ SecretId: secretName }));
      const stored = JSON.parse(out.SecretString ?? '{}') as { keyId?: unknown; serviceAccountId?: unknown };
      return typeof stored.keyId === 'string' && stored.keyId && typeof stored.serviceAccountId === 'string' && stored.serviceAccountId
        ? { keyId: stored.keyId, serviceAccountId: stored.serviceAccountId }
        : undefined;
    },
    bundleSha256: () => sha256OfFile(bundlePath('runner')),
    upgradeJobSha256: () => {
      const file = upgradeJobPath();
      if (!fs.existsSync(file)) throw new Error(`The upgrade job script was not found at ${file} — was the package built?`);
      return sha256OfFile(file);
    },
    async uploadUpgradeJob({ bucket, key, region }) {
      // Content-addressed: the key carries the sha256 the stack pins, so an existing object is the same bytes.
      aws(['s3', 'cp', '--only-show-errors', upgradeJobPath(), `s3://${bucket}/${key}`, '--region', region]);
    },
    warn: (m) => printWarning(m),
    async confirm(question) {
      if (!interactive) return false;
      const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
      try {
        return /^y(es)?$/i.test((await rl.question(`${question} [y/N] `)).trim());
      } finally {
        rl.close();
      }
    },
    enabledRegions: (region) => awsEnabledRegions(region),
    async listRunnerStacks(regions, required) {
      return scanRegionStacks(regions, required, listRegionRunnerStacks, (m) => printWarning(m));
    },
    async forwarderRegions(stackName, regions) {
      const found = await Promise.all(regions.map(async (region) => {
        try {
          const out = await new CloudFormationClient({ region }).send(new DescribeStacksCommand({ StackName: stackName }));
          return out.Stacks?.[0] && out.Stacks[0].StackStatus !== 'DELETE_COMPLETE' ? region : undefined;
        } catch (err) {
          if (notFound(err)) return undefined;
          printWarning(`Could not read ${region} for a reporting forwarder (${(err as Error)?.message ?? err}) — skipped`);
          return undefined;
        }
      }));
      return found.filter((r): r is string => !!r);
    },
    async deployStack({ stackName, template, parameters, region, s3Bucket }) {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'account-stack-'));
      try {
        const file = path.join(tmp, 'template.json');
        fs.writeFileSync(file, JSON.stringify(template));
        aws(['cloudformation', 'deploy', '--stack-name', stackName, '--template-file', file,
          ...(s3Bucket ? ['--s3-bucket', s3Bucket, '--s3-prefix', 'pipeline-builder-account'] : []),
          '--parameter-overrides', ...parameters, '--capabilities', 'CAPABILITY_NAMED_IAM', '--no-fail-on-empty-changeset', '--region', region]);
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    },
    async setStackPolicy(stackName, policy, region) {
      const cfn = new CloudFormationClient({ region });
      // Only the resources the stack has: CloudFormation refuses a policy naming any other.
      const present: string[] = [];
      let NextToken: string | undefined;
      do {
        const page = await cfn.send(new ListStackResourcesCommand({ StackName: stackName, NextToken }));
        for (const r of page.StackResourceSummaries ?? []) if (r.LogicalResourceId) present.push(r.LogicalResourceId);
        NextToken = page.NextToken;
      } while (NextToken);
      const narrowed = restrictStackPolicy(policy as { Statement: Array<Record<string, unknown>> }, present);
      await cfn.send(new SetStackPolicyCommand({ StackName: stackName, StackPolicyBody: JSON.stringify(narrowed) }));
    },
    async describeStack(stackName, region) {
      const cfn = new CloudFormationClient({ region });
      try {
        const out = await cfn.send(new DescribeStacksCommand({ StackName: stackName }));
        const s = out.Stacks?.[0];
        if (!s) return undefined;
        return {
          status: s.StackStatus ?? '',
          outputs: Object.fromEntries((s.Outputs ?? []).map((o) => [o.OutputKey ?? '', o.OutputValue ?? ''])),
          parameters: stackParameters(s),
        };
      } catch (err) {
        if (/does not exist/i.test((err as Error)?.message ?? '')) return undefined;
        throw err;
      }
    },
    async deleteStack(stackName, region) {
      const cfn = new CloudFormationClient({ region });
      await cfn.send(new DeleteStackCommand({ StackName: stackName }));
      await waitUntilStackDeleteComplete({ client: cfn, maxWaitTime: 900 }, { StackName: stackName });
    },
    async uploadCode(functionName, region, bundle) {
      const handlerSrc = bundlePath(bundle);
      if (!fs.existsSync(handlerSrc)) throw new Error(`Bundled ${bundle} handler not found at ${handlerSrc} — was the package built?`);
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'account-code-'));
      try {
        // ESM bundle: the zip entry must be index.mjs (Handler stays index.handler).
        fs.copyFileSync(handlerSrc, path.join(tmp, 'index.mjs'));
        const zipPath = path.join(tmp, 'index.zip');
        execFileSync('zip', ['-j', zipPath, 'index.mjs'], { cwd: tmp, stdio: 'pipe' });
        const lambda = new LambdaClient({ region });
        await lambda.send(new UpdateFunctionCodeCommand({ FunctionName: functionName, ZipFile: fs.readFileSync(zipPath) }));
        await waitUntilFunctionUpdatedV2({ client: lambda, maxWaitTime: 300 }, { FunctionName: functionName });
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    },
  };
}
