// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The ACCOUNT CONNECTOR stack, completed for one install:
 * `src/templates/account-stack.json` is deployable on its own for one region
 * and one prefix, but a connector may be allowlisted for several regions and
 * several pipeline-name prefixes — a cross product CloudFormation cannot
 * express. {@link buildAccountTemplate} fills the runner role's
 * `PipelineActions` with exactly one ARN per (region, prefix), the deploy and
 * source statements per allowlisted region ({@link runnerSourceResources}),
 * the inspect build's buildspec (`inspect-buildspec.ts`), the API Gateway
 * deployment keyed to the IP allowlist, and the REPORTING rule's event pattern
 * ({@link reportingEventPattern}: detail.pipeline prefix-matched to the same
 * allowlist). {@link buildForwarderTemplate} is the per-extra-region forwarder;
 * {@link accountStackParameters} the matching parameter set and
 * {@link accountStackPolicy} the stack policy. Pure functions: the CLI writes
 * the result to a temp file.
 */

import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { DEPLOY_BUILD_TIMEOUT_MINUTES, RUNNER_UPGRADE_MIN_RELEASE_AGE_HOURS, UPGRADE_JOB_OVERRIDE_ENV } from '@pipeline-builder/api-core/pipeline-runners';
import { inspectBuildspec } from './inspect-buildspec.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** The CodePipeline actions the runner handler calls — exactly these, nothing else on CodePipeline. */
export const RUNNER_PIPELINE_ACTIONS: readonly string[] = [
  'codepipeline:StartPipelineExecution',
  'codepipeline:StopPipelineExecution',
  'codepipeline:GetPipelineExecution',
  'codepipeline:ListTagsForResource',
];

/** What the runner calls on its own deploy project (RunnerRole `DeployBuild`, UseDeploy only) — exactly these. */
export const RUNNER_DEPLOY_BUILD_ACTIONS: readonly string[] = [
  'codebuild:StartBuild',
  'codebuild:BatchGetBuilds',
  'codebuild:StopBuild',
  'codebuild:ListBuildsForProject',
];

/**
 * The runner's CodeConnections LIST calls (RunnerRole `ListSourceConnections`):
 * AWS supports no resource scoping for these, so they are on `*` — read-only,
 * names and states. Both service prefixes: CodeConnections answers to either.
 */
export const RUNNER_SOURCE_LIST_ACTIONS: readonly string[] = [
  'codeconnections:ListConnections',
  'codeconnections:ListHosts',
  'codestar-connections:ListConnections',
  'codestar-connections:ListHosts',
];

/** The runner's per-resource CodeConnections reads (RunnerRole `ReadSourceConnections`), on the allowlisted regions only. */
export const RUNNER_SOURCE_READ_ACTIONS: readonly string[] = [
  'codeconnections:GetConnection',
  'codeconnections:GetHost',
  'codestar-connections:GetConnection',
  'codestar-connections:GetHost',
];

/** The CDK bootstrap roles the deploy job may assume: `cdk-<qualifier>-<kind>-role-<account>-<region>`. */
export const CDK_BOOTSTRAP_ROLE_KINDS: readonly string[] = ['deploy', 'file-publishing', 'image-publishing', 'lookup'];

/** CDK's default bootstrap qualifier (account-stack.json's CdkQualifier default). */
export const DEFAULT_CDK_QUALIFIER = 'hnb659fds';

/** The deploy project's ConcurrentBuildLimit bounds and default (account-stack.json's DeployConcurrency, pinned by a test). */
export const DEPLOY_CONCURRENCY = { min: 1, max: 20, default: 2 } as const;

/**
 * The longest deploy build timeout a runner accepts (account-stack.json's
 * DeployTimeoutMinutes MaxValue, setup-account --deploy-timeout): api-core's
 * DEPLOY_BUILD_TIMEOUT_MINUTES.max, the platform's deploy deadline
 * (RUNNER_DEPLOY_DEADLINE_MINUTES, default 120). A longer build would only be
 * cancelled by the platform first and fail DEPLOY_TIMED_OUT.
 */
export const DEPLOY_TIMEOUT_MAX_MINUTES: number = DEPLOY_BUILD_TIMEOUT_MINUTES.max;

/** Where the deploy job writes its result for the buildspec's post_build to export (account-stack.json's buildspec). */
export const DEPLOY_RESULT_FILE = '/tmp/pb-deploy-result.env';

// ─── Self-upgrade (EnableSelfUpgrade / UseSelfUpgrade) ───────────────────────

/**
 * The self-upgrade machinery an upgrade may never change: the upgrade job copies
 * each one's LIVE definition into the new template, refuses a change set that
 * touches one, and setup-account's LOCKED stack policy denies every update to
 * them ({@link selfUpgradeLockStatement}). Only a human re-running setup-account
 * (which first sets the unlocked policy) changes them. None is retained: they
 * delete with the stack.
 */
export const SELF_UPGRADE_PROTECTED = ['UpgradeRole', 'UpgradeProject', 'UpgradeLogGroup', 'ConnectorBoundaryPolicy'] as const;
export type SelfUpgradeProtectedId = (typeof SELF_UPGRADE_PROTECTED)[number];

/**
 * The connector's roles: each takes the EFFECTIVE permissions boundary — the
 * operator's (--permissions-boundary), else ConnectorBoundaryPolicy with
 * self-upgrade, else none. The upgrade role is not one (operator boundary only).
 */
export const CONNECTOR_ROLES = ['RunnerRole', 'DeployRole', 'InspectBuildRole', 'EventsRole', 'RenewRole'] as const;

/** Where the upgrade job writes its result for the buildspec's post_build to export (PB_UPGRADE_STAGE / PB_UPGRADE_RESULT). */
export const UPGRADE_RESULT_FILE = '/tmp/pb-upgrade-result.env';

/** The upgrade job bundle setup-account uploads (dist/lambda/<this>). */
export const UPGRADE_JOB_BUNDLE = 'runner-upgrade-job.js';

/** The template-bucket prefix of the pinned job scripts (UpgradeRole may read, never write, it). */
export const UPGRADE_JOB_PREFIX = 'pipeline-builder-account/upgrade-job/';

/** The pinned job script's key in the template bucket: content-addressed by its sha256 (the stack's UpgradeJobKey). */
export function upgradeJobKey(runnerId: string, sha256: string): string {
  return `${UPGRADE_JOB_PREFIX}${runnerId}/${sha256}.js`;
}

/** Where the upgrade job puts the templates it renders (the only prefix UpgradeRole may write). */
export function upgradeTemplatePrefix(runnerId: string): string {
  return `pipeline-builder-account/upgrade/${runnerId}/`;
}

/** Every change set the upgrade job creates is named `pb-upgrade-<id8>` (UpgradeRole may create no other). */
export const UPGRADE_CHANGE_SET_PREFIX = 'pb-upgrade-';

/** The upgrade project's environment, in template order: exactly what the job reads (plus CodeBuild's AWS_REGION). */
export const UPGRADE_PROJECT_ENV = [
  'STACK_NAME', 'TEMPLATE_BUCKET', 'MIN_RELEASE_AGE_HOURS', 'UPGRADE_JOB_KEY', 'UPGRADE_JOB_SHA256',
  'RUNNER_FUNCTION_NAME', 'EVENTS_FUNCTION_NAME', 'RENEW_FUNCTION_NAME', 'PB_RUNNER_ID',
] as const;

/** What the runner calls on its upgrade project (RunnerRole `UpgradeBuild`, UseSelfUpgrade only) — never StopBuild. */
export const RUNNER_UPGRADE_BUILD_ACTIONS: readonly string[] = ['codebuild:StartBuild', 'codebuild:BatchGetBuilds', 'codebuild:ListBuildsForProject'];

/**
 * StartBuild request fields the upgrade project may never be started with
 * (CodeBuild condition keys, Null-checked): each gets an explicit Deny in the
 * RunnerRole and in ConnectorBoundaryPolicy, beside a Deny of any env override
 * but api-core's UPGRADE_JOB_OVERRIDE_ENV. So no caller can swap the buildspec,
 * image, role or source the job runs under, nor set PB_DRY_RUN.
 */
export const UPGRADE_START_BUILD_FORBIDDEN_OVERRIDES = [
  'codebuild:source.buildspec', 'codebuild:source.location', 'codebuild:source.type',
  'codebuild:environment.image', 'codebuild:environment.privilegedMode', 'codebuild:serviceRole',
] as const;

/** SelfUpgradeMinReleaseAgeHours' bounds and default (setup-account --self-upgrade-min-release-age). */
export const SELF_UPGRADE_MIN_RELEASE_AGE_HOURS = { min: 0, max: 720, default: RUNNER_UPGRADE_MIN_RELEASE_AGE_HOURS } as const;

/** The upgrade project's ARN on RunnerRole's Denies: exact. */
const UPGRADE_PROJECT_ARN = 'arn:${AWS::Partition}:codebuild:${AWS::Region}:${AWS::AccountId}:project/pipeline-builder-runner-upgrade-${RunnerId}';
/**
 * On the boundary's Denies: any partition, region and account. A Deny that
 * matches more is never weaker, and the boundary is held to IAM's
 * managed-policy quota ({@link MANAGED_POLICY_MAX_CHARS}).
 */
const BOUNDARY_UPGRADE_PROJECT_ARN = 'arn:*:codebuild:*:*:project/pipeline-builder-runner-upgrade-${RunnerId}';

/** The upgrade project's StartBuild Deny statements (RunnerRole and ConnectorBoundaryPolicy) on `projectArn`. */
function upgradeStartBuildDenies(projectArn: string = UPGRADE_PROJECT_ARN): Array<Record<string, unknown>> {
  const project = { 'Fn::Sub': projectArn };
  return [
    // No Sid: IAM's policy size quotas are tight on the runner role and the boundary.
    ...UPGRADE_START_BUILD_FORBIDDEN_OVERRIDES.map((key) => ({ Effect: 'Deny', Action: 'codebuild:StartBuild', Resource: project, Condition: { Null: { [key]: 'false' } } })),
    {
      Effect: 'Deny',
      Action: 'codebuild:StartBuild',
      Resource: project,
      Condition: { 'ForAnyValue:StringNotEquals': { 'codebuild:environment.environmentVariables.name': [...UPGRADE_JOB_OVERRIDE_ENV] } },
    },
  ];
}

/**
 * The connector boundary (ConnectorBoundaryPolicy): a ceiling over every action
 * a connector role is granted, scoped to this connector — the allowlisted
 * pipelines, its own projects, queues, parameter and bucket, the org's secrets —
 * plus the upgrade project's override Denies. The CDK bootstrap roles only with
 * deploys. Rendered from the allowlist like the runner role.
 */
function connectorBoundaryStatements(prefixes: string[]): Array<Record<string, unknown>> {
  if (prefixes.length === 0) throw new Error('At least one pipeline prefix is required');
  const sub = (s: string) => ({ 'Fn::Sub': s });
  // Partition `*`: a role only ever reaches its own partition, so this is no wider than
  // ${AWS::Partition} — and the boundary is held to IAM's managed-policy quota.
  const anyRegion = (service: string, rest: string) => sub(`arn:*:${service}:*:\${AWS::AccountId}:${rest}`);
  const here = (service: string, rest: string) => sub(`arn:*:${service}:\${AWS::Region}:\${AWS::AccountId}:${rest}`);
  const project = (name: string) => here('codebuild', `project/${name}`);
  return [
    { Sid: 'Unscoped', Effect: 'Allow', Action: ['tag:GetResources', 'cloudwatch:GetMetricStatistics', ...RUNNER_SOURCE_LIST_ACTIONS], Resource: '*' },
    {
      Sid: 'Logs',
      Effect: 'Allow',
      Action: ['logs:CreateLogGroup', 'logs:CreateLogStream', 'logs:PutLogEvents'],
      Resource: [anyRegion('logs', 'log-group:/aws/lambda/pipeline-builder-*'), anyRegion('logs', 'log-group:/aws/codebuild/pipeline-builder-*')],
    },
    { Sid: 'ReadBuildLogs', Effect: 'Allow', Action: 'logs:FilterLogEvents', Resource: anyRegion('logs', 'log-group:/aws/codebuild/*') },
    // Per prefix in any region (the runner role narrows it to the allowlisted regions): the policy stays small however wide the install.
    {
      Sid: 'Pipelines',
      Effect: 'Allow',
      Action: [...RUNNER_PIPELINE_ACTIONS],
      Resource: (prefixes.includes('*') ? ['*'] : prefixes.map((p) => `${p}*`)).map((name) => anyRegion('codepipeline', name)),
    },
    {
      Sid: 'Connections',
      Effect: 'Allow',
      Action: [...RUNNER_SOURCE_READ_ACTIONS, 'codeconnections:GetConnectionToken', 'codeconnections:UseConnection', 'codeconnections:PassConnection',
        'codestar-connections:GetConnectionToken', 'codestar-connections:UseConnection', 'codestar-connections:PassConnection'],
      Resource: [anyRegion('codeconnections', '*'), anyRegion('codestar-connections', '*')],
    },
    { Sid: 'ReadSecrets', Effect: 'Allow', Action: ['secretsmanager:DescribeSecret', 'secretsmanager:GetSecretValue'], Resource: anyRegion('secretsmanager', 'secret:pipeline-builder/*') },
    { Sid: 'PutOrgSecrets', Effect: 'Allow', Action: 'secretsmanager:PutSecretValue', Resource: here('secretsmanager', 'secret:pipeline-builder/${OrgId}/*') },
    { Sid: 'ReadBuilds', Effect: 'Allow', Action: 'codebuild:BatchGetBuilds', Resource: anyRegion('codebuild', 'project/*') },
    {
      Sid: 'ConnectorBuilds',
      Effect: 'Allow',
      Action: ['codebuild:StartBuild', 'codebuild:StopBuild', 'codebuild:ListBuildsForProject'],
      Resource: [project('pipeline-builder-inspect-${RunnerId}'), project('pipeline-builder-runner-deploy-${RunnerId}'), project('pipeline-builder-runner-upgrade-${RunnerId}')],
    },
    { Sid: 'InspectResults', Effect: 'Allow', Action: ['s3:GetObject', 's3:PutObject'], Resource: sub('${InspectResultsBucket.Arn}/*') },
    {
      Sid: 'EventQueues',
      Effect: 'Allow',
      Action: ['sqs:ReceiveMessage', 'sqs:DeleteMessage', 'sqs:GetQueueAttributes', 'sqs:SendMessage', 'sqs:StartMessageMoveTask', 'sqs:ListMessageMoveTasks'],
      Resource: here('sqs', 'pipeline-builder-events${NameSuffix}*'),
    },
    {
      Sid: 'Parameters',
      Effect: 'Allow',
      Action: ['ssm:GetParameter', 'ssm:PutParameter'],
      Resource: [here('ssm', 'parameter/pipeline-builder/events${NameSuffix}/*'), anyRegion('ssm', 'parameter/cdk-bootstrap/*')],
    },
    { Sid: 'GrantKey', Effect: 'Allow', Action: ['kms:Encrypt', 'kms:Decrypt'], Resource: here('kms', 'key/*') },
    { Sid: 'CommitMeta', Effect: 'Allow', Action: 'codecommit:GetCommit', Resource: anyRegion('codecommit', '*') },
    {
      'Fn::If': ['UseDeploy', {
        Sid: 'AssumeCdkBootstrapRoles',
        Effect: 'Allow',
        Action: 'sts:AssumeRole',
        Resource: sub('arn:*:iam::${AWS::AccountId}:role/cdk-${CdkQualifier}-*-role-${AWS::AccountId}-*'),
      }, { Ref: 'AWS::NoValue' }],
    },
    ...upgradeStartBuildDenies(BOUNDARY_UPGRADE_PROJECT_ARN),
  ];
}

/** IAM's quota on a customer managed policy's document: characters, whitespace not counted. */
export const MANAGED_POLICY_MAX_CHARS = 6_144;

/**
 * The longest value each substitution in the connector boundary can resolve
 * to: the longest partition (aws-us-gov), the longest region names (14
 * characters), a runner id (a UUID), the longest OrgId and CdkQualifier the
 * stack's AllowedPatterns admit, and an S3 bucket ARN with a 63-character name.
 */
const BOUNDARY_WORST_CASE: Readonly<Record<string, string>> = {
  'AWS::Partition': 'aws-us-gov',
  'AWS::Region': 'ap-southeast-5',
  'AWS::AccountId': '0'.repeat(12),
  'RunnerId': '0'.repeat(8) + '-0000-0000-0000-' + '0'.repeat(12),
  'NameSuffix': '-' + '0'.repeat(8) + '-0000-0000-0000-' + '0'.repeat(12),
  'OrgId': 'o'.repeat(64),
  'CdkQualifier': 'q'.repeat(10),
  'InspectResultsBucket.Arn': `arn:aws-us-gov:s3:::${'b'.repeat(63)}`,
};

/** A boundary node as IAM stores it in the worst case: every Fn::If branch that adds a statement taken, every Fn::Sub at its longest. */
function worstCaseBoundary(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(worstCaseBoundary).filter((n) => (n as { Ref?: string } | null)?.Ref !== 'AWS::NoValue');
  if (!node || typeof node !== 'object') return node;
  const n = node as Record<string, unknown>;
  if (n['Fn::If']) return worstCaseBoundary((n['Fn::If'] as unknown[])[1]);
  if (typeof n['Fn::Sub'] === 'string') {
    return (n['Fn::Sub'] as string).replace(/\$\{([^}]+)\}/g, (_m, k: string) => {
      const v = BOUNDARY_WORST_CASE[k];
      if (v === undefined) throw new Error(`connector boundary: no worst-case length for \${${k}}`);
      return v;
    });
  }
  if (n.Ref) throw new Error(`connector boundary: no worst-case length for Ref ${String(n.Ref)}`);
  return Object.fromEntries(Object.entries(n).map(([k, v]) => [k, worstCaseBoundary(v)]));
}

/**
 * The size IAM counts for the connector boundary rendered for `prefixes`, at
 * the longest value of every substitution ({@link MANAGED_POLICY_MAX_CHARS} is
 * the quota).
 */
export function connectorBoundarySize(prefixes: string[]): number {
  return JSON.stringify({ Version: '2012-10-17', Statement: worstCaseBoundary(connectorBoundaryStatements(prefixes)) }).length;
}

/**
 * How many allowed prefixes a self-upgrade connector's boundary always fits:
 * that many of the longest prefixes PIPELINE_PREFIX_PATTERN admits (100
 * characters) stay within {@link MANAGED_POLICY_MAX_CHARS} at the longest
 * substituted values, one more does not (asserted by the template's tests).
 * Shorter prefixes fit more (about 16 of 20 characters, 19 of 10):
 * {@link connectorBoundaryFits} is the real check.
 */
export const SELF_UPGRADE_MAX_PREFIXES = 6;

/** Whether a self-upgrade connector's boundary rendered for `prefixes` fits IAM's managed-policy quota. */
export function connectorBoundaryFits(prefixes: string[]): boolean {
  return connectorBoundarySize(prefixes) <= MANAGED_POLICY_MAX_CHARS;
}

/** Why `prefixes` cannot be a self-upgrade connector's allowlist (the boundary would not fit), or null when they can. */
export function connectorBoundaryOverflow(prefixes: string[]): string | null {
  if (connectorBoundaryFits(prefixes)) return null;
  return `${prefixes.length} allowed prefixes do not fit the connector boundary (an IAM managed policy, at most `
    + `${MANAGED_POLICY_MAX_CHARS.toLocaleString('en-US')} characters: ${connectorBoundarySize(prefixes).toLocaleString('en-US')} at the longest account values). `
    + `Allow at most ${SELF_UPGRADE_MAX_PREFIXES} prefixes (more fit when they are shorter than the 100-character maximum), `
    + 'or set the connector up without --self-upgrade';
}

/**
 * The lock setup-account adds to the stack policy after deploying a
 * self-upgrade connector: no update of any kind to {@link SELF_UPGRADE_PROTECTED}.
 * The upgrade job refuses to run (UPGRADE_STACK_POLICY_MISSING) when the live
 * policy lacks this exact statement.
 */
export function selfUpgradeLockStatement(): { Effect: 'Deny'; Principal: '*'; Action: 'Update:*'; Resource: string[] } {
  return { Effect: 'Deny', Principal: '*', Action: 'Update:*', Resource: SELF_UPGRADE_PROTECTED.map((id) => `LogicalResourceId/${id}`) };
}

/** The deploy role's per-region statements, filled with one resource per allowlisted region. */
function deployRoleResources(regions: string[]): Record<string, Array<{ 'Fn::Sub': string }>> {
  const arn = (service: string, region: string, rest: string) => ({ 'Fn::Sub': `arn:\${AWS::Partition}:${service}:${region}:\${AWS::AccountId}:${rest}` });
  return {
    AssumeCdkBootstrapRoles: regions.flatMap((r) => CDK_BOOTSTRAP_ROLE_KINDS.map((k) => ({
      'Fn::Sub': `arn:\${AWS::Partition}:iam::\${AWS::AccountId}:role/cdk-\${CdkQualifier}-${k}-role-\${AWS::AccountId}-${r}`,
    }))),
    ReadCdkBootstrapVersion: regions.map((r) => arn('ssm', r, 'parameter/cdk-bootstrap/${CdkQualifier}/version')),
    DescribeAccountSecrets: regions.map((r) => arn('secretsmanager', r, 'secret:pipeline-builder/*')),
  };
}

/**
 * The GitHub token secrets' ARN leaves: the org default `github-token` — bare,
 * as a lookup of a secret that doesn't exist is authorized (so it answers "not
 * found", not "access denied"), and with the 6-character suffix AWS appends to
 * every secret ARN — and any owner's `github-token/<owner>`. Not
 * `github-token*`, which also matched unrelated secrets such as
 * `github-tokens-backup`.
 */
const GITHUB_TOKEN_SECRET_LEAVES = ['github-token', 'github-token-??????', 'github-token/*'];

/**
 * The runner role's per-region source statements: its own account's
 * connections and hosts (both service prefixes), and the GitHub token secrets
 * of any org (`pipeline-builder/<org>/github-token[/<owner>]`, nothing else) — described for
 * list_sources / check_source, their value read for inspect_repository. The
 * stack does not know its org; the signed claim names the one looked up.
 */
export function runnerSourceResources(regions: string[]): Record<string, Array<{ 'Fn::Sub': string }>> {
  const arn = (service: string, region: string, rest: string) => ({ 'Fn::Sub': `arn:\${AWS::Partition}:${service}:${region}:\${AWS::AccountId}:${rest}` });
  return {
    ReadSourceConnections: regions.flatMap((r) => ['codeconnections', 'codestar-connections'].flatMap((svc) => [arn(svc, r, 'connection/*'), arn(svc, r, 'host/*')])),
    DescribeGitHubTokenSecrets: regions.flatMap((r) => GITHUB_TOKEN_SECRET_LEAVES.map((leaf) => arn('secretsmanager', r, `secret:pipeline-builder/*/${leaf}`))),
    ReadGitHubTokenSecrets: regions.flatMap((r) => GITHUB_TOKEN_SECRET_LEAVES.map((leaf) => arn('secretsmanager', r, `secret:pipeline-builder/*/${leaf}`))),
  };
}

export interface AccountTemplateOptions {
  regions: string[];
  /** Pipeline-name prefixes; `['*']` = every pipeline in those regions (the CLI requires --yes). */
  prefixes: string[];
  apiGateway?: boolean;
  /** With apiGateway: the source CIDRs its resource policy admits. */
  allowIps?: string[];
  /** With apiGateway: attach the WAFv2 rate limit (default true; `false` = --no-waf). */
  waf?: boolean;
  /** With apiGateway + waf: requests per 5 minutes per source IP (omitted = {@link DEFAULT_WAF_RATE_LIMIT}, always passed explicitly). */
  wafRateLimit?: number;
  /**
   * EnableSelfUpgrade (true, or the stack parameters' {@link SelfUpgradeParams}):
   * the connector boundary is created, so it must fit IAM's quota ({@link connectorBoundaryOverflow}).
   */
  selfUpgrade?: boolean | SelfUpgradeParams;
}

/**
 * The WAF rate-based rule's default: requests one source IP may send in any
 * 5-minute window (keep in sync with account-stack.json's WafRateLimit). The
 * platform sends a runner a few requests per run plus a status read every 15 s
 * per watched execution, so 1000 (~3.3 rps sustained) leaves room for a busy org
 * while sitting under the stage throttle (5 rps = 1500 per 5 minutes).
 */
export const DEFAULT_WAF_RATE_LIMIT = 1000;
/** WAFv2's bounds for a rate-based rule's limit. */
export const WAF_RATE_LIMIT_MIN = 10;
export const WAF_RATE_LIMIT_MAX = 2_000_000_000;

export interface AccountStackParamsInput extends AccountTemplateOptions {
  /** The connector id (the registered runner's): required with the runner, omitted for a reporting-only connector. */
  runnerId?: string;
  /** The organization: scopes every secret grant, and names a reporting-only connector. */
  orgId: string;
  platformBaseUrl: string;
  allowIps?: string[];
  version: string;
  /** The runner part (default true; `--no-runner` = false). */
  runner?: boolean;
  /** EventBridge reporting (`--no-reporting` = false). */
  reporting?: boolean;
  /** Reporting: the reporting:ingest credential secret. */
  reportingSecretName?: string;
  /** Reporting: DORA lead time in-account (advanced_reporting). */
  dora?: boolean;
  /** Reporting: the SNS topic the reporting alarms notify ('' / omitted = none; the alarms still show in the console). */
  alarmTopicArn?: string;
  /** The credential secrets the key renewal rotates ([] = none). */
  renewSecretNames?: string[];
  /** An IAM permissions boundary for EVERY role ('' / omitted = none). */
  permissionsBoundaryArn?: string;
  /** `--deploy`: the deploy parameters (omitted = EnableDeploy=false, always passed explicitly). */
  deploy?: RunnerDeployParams;
  /** `--self-upgrade`: the self-upgrade parameters (omitted = EnableSelfUpgrade=false, always passed explicitly). */
  selfUpgrade?: SelfUpgradeParams;
}

/** The self-upgrade half of the runner stack's parameters. */
export interface SelfUpgradeParams {
  /** The home region's CDK bootstrap bucket: the pinned job script and the rendered templates live there. */
  templateBucket: string;
  /** {@link upgradeJobKey} of the uploaded job script. */
  jobKey: string;
  /** Its sha256 (hex): the buildspec runs it only when it still matches. */
  jobSha256: string;
  /** The youngest release an upgrade installs, in hours (default {@link SELF_UPGRADE_MIN_RELEASE_AGE_HOURS}.default). */
  minReleaseAgeHours?: number;
}

/** The deploy half of the runner stack's parameters. */
export interface RunnerDeployParams {
  /** The platform registry host (`host` or `host:port`) the build pulls system/cdk-synth from. */
  registryPullHost: string;
  /** `pipeline-builder/<orgId>/registry-push`. */
  registryCredentialSecretName: string;
  cdkQualifier?: string;
  timeoutMinutes?: number;
  concurrency?: number;
}

/** Name suffix on the role/function/API/log group (`pipeline-builder-runner-<runnerId>`). */
export function runnerNameSuffix(runnerId: string): string {
  return `-${runnerId}`;
}

/** The CFN-managed function name for a runner (keep in sync with account-stack.json). */
export function runnerFunctionName(runnerId: string): string {
  return `pipeline-builder-runner${runnerNameSuffix(runnerId)}`;
}

/**
 * The events role's per-region statements. Forwarders deliver other regions'
 * CodePipeline events to the home rule, and the handler reads each event's
 * pipeline tags, build facts, build logs and commit metadata in the EVENT's
 * region — so each grant covers every allowlisted region, and the tag lookup
 * only the allowlisted pipelines.
 */
export function eventsRoleResources(regions: string[], prefixes: string[]): Record<string, Array<{ 'Fn::Sub': string }>> {
  const arn = (service: string, region: string, rest: string) => ({ 'Fn::Sub': `arn:\${AWS::Partition}:${service}:${region}:\${AWS::AccountId}:${rest}` });
  return {
    EventPipelineTags: pipelineActionResources(regions, prefixes),
    EventBuildFacts: regions.map((r) => arn('codebuild', r, 'project/*')),
    EventBuildLogs: regions.map((r) => arn('logs', r, 'log-group:/aws/codebuild/*:*')),
    EventCommitMeta: regions.map((r) => arn('codecommit', r, '*')),
  };
}

/** One `Fn::Sub` ARN per (region, prefix). A `*` prefix grants the region's every pipeline. */
export function pipelineActionResources(regions: string[], prefixes: string[]): Array<{ 'Fn::Sub': string }> {
  if (regions.length === 0) throw new Error('At least one region is required');
  if (prefixes.length === 0) throw new Error('At least one pipeline prefix is required');
  const all = prefixes.includes('*');
  const out: Array<{ 'Fn::Sub': string }> = [];
  for (const region of regions) {
    for (const prefix of all ? ['*'] : prefixes) {
      const name = prefix === '*' ? '*' : `${prefix}*`;
      out.push({ 'Fn::Sub': `arn:\${AWS::Partition}:codepipeline:${region}:\${AWS::AccountId}:${name}` });
    }
  }
  return out;
}

/** The CodePipeline state-change detail-types reporting forwards (pipeline, stage and action). */
export const CODEPIPELINE_EVENT_DETAIL_TYPES = [
  'CodePipeline Pipeline Execution State Change',
  'CodePipeline Stage Execution State Change',
  'CodePipeline Action Execution State Change',
] as const;

/**
 * The reporting rule's event pattern: CodePipeline state changes of the
 * allowlisted pipelines only (EventBridge prefix matching on detail.pipeline),
 * so a pipeline the platform does not own never reaches it. `'*'` = every
 * pipeline of the account.
 */
export function reportingEventPattern(prefixes: string[]): Record<string, unknown> {
  if (prefixes.length === 0) throw new Error('At least one pipeline prefix is required');
  const pattern: Record<string, unknown> = { 'source': ['aws.codepipeline'], 'detail-type': [...CODEPIPELINE_EVENT_DETAIL_TYPES] };
  if (!prefixes.includes('*')) pattern.detail = { pipeline: prefixes.map((prefix) => ({ prefix })) };
  return pattern;
}

/**
 * Every name in a connector's stacks ends with this: `-<connector id>` for a
 * connector with a runner (registered first, so its id exists), `-<orgId>` for
 * a reporting-only one (one per account and organization).
 */
export function connectorNameSuffix(a: { runnerId?: string; orgId: string }): string {
  return `-${a.runnerId || a.orgId}`;
}

/** The forwarder stack's name in each extra region. */
export function forwarderStackName(nameSuffix: string): string {
  return `pipeline-builder-forwarder${nameSuffix}`;
}

/** The forwarder base template. */
export function loadForwarderBaseTemplate(): Record<string, any> {
  return JSON.parse(readFileSync(path.join(__dirname, '../templates/forwarder-stack.json'), 'utf-8'));
}

/** The forwarder for this connector: the same filtered pattern as the home rule. */
export function buildForwarderTemplate(prefixes: string[], base: Record<string, any> = loadForwarderBaseTemplate()): Record<string, any> {
  const tpl = JSON.parse(JSON.stringify(base)) as Record<string, any>;
  tpl.Resources.ForwardRule.Properties.EventPattern = reportingEventPattern(prefixes);
  return tpl;
}

/**
 * The stack policy `setup-account` sets before every update: the runner's
 * endpoint (Function URL or API), the deploy grant key and the reporting
 * queues may never be REPLACED (a new endpoint would orphan the registered
 * URL; a new queue would drop its waiting events), and the parts this run
 * keeps enabled may not be DELETED. Turning a part off may delete its own.
 * `locked` (set after a self-upgrade connector is deployed and its code
 * uploaded) adds {@link selfUpgradeLockStatement}: the upgrade job may change
 * anything but the self-upgrade machinery; a human's next setup-account run sets
 * the unlocked policy first.
 */
export function accountStackPolicy(
  a: { runner: boolean; reporting: boolean; apiGateway: boolean; deploy: boolean; selfUpgrade?: boolean },
  opts: { locked?: boolean } = {},
): { Statement: Array<Record<string, unknown>> } {
  const id = (r: string) => `LogicalResourceId/${r}`;
  const endpoint = a.apiGateway ? ['RunnerApi'] : ['FunctionUrl'];
  const selfUpgrade = a.runner && !!a.selfUpgrade;
  const guarded = [
    ...(a.runner ? endpoint : []),
    ...(a.runner && a.deploy ? ['DeployGrantKey'] : []),
    ...(a.reporting ? ['EventQueue', 'EventDeadLetterQueue'] : []),
    ...(selfUpgrade ? SELF_UPGRADE_PROTECTED : []),
  ];
  const neverReplaced = ['FunctionUrl', 'RunnerApi', 'DeployGrantKey', 'EventQueue', 'EventDeadLetterQueue'];
  return {
    Statement: [
      { Effect: 'Allow', Principal: '*', Action: 'Update:*', Resource: '*' },
      { Effect: 'Deny', Principal: '*', Action: 'Update:Replace', Resource: neverReplaced.map(id) },
      ...(guarded.length > 0 ? [{ Effect: 'Deny', Principal: '*', Action: 'Update:Delete', Resource: guarded.map(id) }] : []),
      ...(selfUpgrade && opts.locked ? [selfUpgradeLockStatement()] : []),
    ],
  };
}

/**
 * The policy narrowed to the resources the stack ACTUALLY has. CloudFormation
 * validates a stack policy against the stack's live resources and refuses the
 * whole policy when it names one that does not exist ("Unknown logical id ...
 * stack policies can only be applied to logical ids referenced in the
 * template"). The template's endpoint, grant key and queues are CONDITIONAL —
 * a Function URL install has no RunnerApi, a reporting-off one no EventQueue —
 * so {@link accountStackPolicy}'s ids are cut to `present` here, and a Deny left
 * with no resources goes (a statement needs at least one). Before an update
 * that adds a part, that part is not yet present, so it is unguarded for that
 * one update only: the next run's policy covers it.
 */
export function restrictStackPolicy(
  policy: { Statement: Array<Record<string, unknown>> },
  present: Iterable<string>,
): { Statement: Array<Record<string, unknown>> } {
  const ids = new Set([...present].map((r) => `LogicalResourceId/${r}`));
  return {
    Statement: policy.Statement.flatMap((st) => {
      if (!Array.isArray(st.Resource)) return [st];
      const kept = (st.Resource as string[]).filter((r) => ids.has(r));
      return kept.length > 0 ? [{ ...st, Resource: kept }] : [];
    }),
  };
}

/** Load the base template (src/templates in tests, dist/templates once built). */
export function loadAccountBaseTemplate(): Record<string, any> {
  return JSON.parse(readFileSync(path.join(__dirname, '../templates/account-stack.json'), 'utf-8'));
}

/** The runner template for this install: the base with PipelineActions scoped to regions x prefixes. */
export function buildAccountTemplate(opts: AccountTemplateOptions, base: Record<string, any> = loadAccountBaseTemplate()): Record<string, any> {
  const tpl = JSON.parse(JSON.stringify(base)) as Record<string, any>;
  const statements = tpl.Resources.RunnerRole.Properties.Policies[0].PolicyDocument.Statement as Array<Record<string, any>>;
  const actions = statements.find((s) => s.Sid === 'PipelineActions');
  if (!actions) throw new Error('account-stack.json has no PipelineActions statement');
  actions.Action = [...RUNNER_PIPELINE_ACTIONS];
  actions.Resource = pipelineActionResources(opts.regions, opts.prefixes);
  for (const [sid, resources] of Object.entries(runnerSourceResources(opts.regions))) {
    const st = statements.find((s) => s.Sid === sid);
    if (!st) throw new Error(`account-stack.json's RunnerRole has no ${sid} statement`);
    st.Resource = resources;
  }
  const listSources = statements.find((s) => s.Sid === 'ListSourceConnections');
  if (!listSources) throw new Error('account-stack.json has no ListSourceConnections statement');
  listSources.Action = [...RUNNER_SOURCE_LIST_ACTIONS];
  statements.find((s) => s.Sid === 'ReadSourceConnections')!.Action = [...RUNNER_SOURCE_READ_ACTIONS];
  const deployBuild = statements.find((s) => s['Fn::If']?.[1]?.Sid === 'DeployBuild');
  if (!deployBuild) throw new Error('account-stack.json has no DeployBuild statement');
  deployBuild['Fn::If'][1].Action = [...RUNNER_DEPLOY_BUILD_ACTIONS];
  // The deploy job's role: the CDK bootstrap roles, bootstrap version and secrets
  // of exactly the allowlisted regions (a cross product CloudFormation cannot express).
  const deployStatements = tpl.Resources.DeployRole.Properties.Policies[0].PolicyDocument.Statement as Array<Record<string, any>>;
  for (const [sid, resources] of Object.entries(deployRoleResources(opts.regions))) {
    const st = deployStatements.find((s) => s.Sid === sid);
    if (!st) throw new Error(`account-stack.json's DeployRole has no ${sid} statement`);
    st.Resource = resources;
  }
  // The inspect build's collector reads the analyzer's own file list (api-core): rendered here, never copied.
  const inspect = tpl.Resources.InspectProject;
  if (!inspect) throw new Error('account-stack.json has no InspectProject');
  inspect.Properties.Source.BuildSpec = inspectBuildspec();
  const eventStatements = (tpl.Resources.EventsRole.Properties.Policies[0].PolicyDocument.Statement as Array<Record<string, any>>)
    .map((s) => (s['Fn::If'] ? s['Fn::If'][1] : s) as Record<string, any>);
  for (const [sid, resources] of Object.entries(eventsRoleResources(opts.regions, opts.prefixes))) {
    const st = eventStatements.find((s) => s.Sid === sid);
    if (!st) throw new Error(`account-stack.json's EventsRole has no ${sid} statement`);
    st.Resource = resources;
  }
  // The connector boundary: the same allowlist, so an upgrade can never widen a connector role past it.
  const boundary = tpl.Resources.ConnectorBoundaryPolicy;
  if (!boundary) throw new Error('account-stack.json has no ConnectorBoundaryPolicy');
  const overflow = opts.selfUpgrade ? connectorBoundaryOverflow(opts.prefixes) : null;
  if (overflow) throw new Error(`Self-upgrade: ${overflow}.`);
  boundary.Properties.PolicyDocument.Statement = connectorBoundaryStatements(opts.prefixes);
  if (opts.apiGateway) keyApiDeployment(tpl, opts.allowIps ?? []);
  tpl.Resources.EventRule.Properties.EventPattern = reportingEventPattern(opts.prefixes);
  return tpl;
}

/**
 * A REST API's resource policy takes effect only once the API is DEPLOYED, and
 * CloudFormation creates an `AWS::ApiGateway::Deployment` only when its logical
 * id is new. So the deployment is renamed after a hash of the allowlist: a
 * changed `--allow-ip` gets a new deployment (and the stage moves to it) instead
 * of an updated policy that never applies.
 */
function keyApiDeployment(tpl: Record<string, any>, allowIps: string[]): void {
  const hash = createHash('sha256').update([...allowIps].sort().join(',')).digest('hex').slice(0, 12);
  const id = `RunnerApiDeployment${hash}`;
  const resources = tpl.Resources as Record<string, any>;
  resources[id] = resources.RunnerApiDeployment;
  delete resources.RunnerApiDeployment;
  resources.RunnerApiStage.Properties.DeploymentId = { Ref: id };
}

/** `--parameter-overrides` for `aws cloudformation deploy` (Key=Value strings). */
export function accountStackParameters(p: AccountStackParamsInput): string[] {
  const runner = p.runner !== false;
  const params: Record<string, string> = {
    RunnerId: runner ? (p.runnerId ?? '') : '',
    PlatformBaseUrl: p.platformBaseUrl,
    EntryPoint: p.apiGateway ? 'api-gateway' : 'function-url',
    AllowedRegions: p.regions.join(','),
    AllowedPipelinePrefixes: p.prefixes.includes('*') ? '*' : p.prefixes.join(','),
    PipelinePrefix: p.prefixes.includes('*') ? '' : p.prefixes[0]!,
    NameSuffix: connectorNameSuffix({ runnerId: runner ? p.runnerId : undefined, orgId: p.orgId }),
    PipelineManagerVersion: p.version,
    // Always explicit: `aws cloudformation deploy` keeps an existing stack's value
    // for an omitted parameter, so "omitted" would mean "whatever was set last".
    EnableRunner: runner ? 'true' : 'false',
    EnableReporting: p.reporting ? 'true' : 'false',
    OrgId: p.orgId,
    ReportingSecretName: p.reporting ? (p.reportingSecretName ?? '') : '',
    DoraEnabled: p.dora ? 'true' : 'false',
    AlarmTopicArn: p.reporting ? (p.alarmTopicArn ?? '') : '',
    RenewSecretNames: (p.renewSecretNames ?? []).join(','),
    PermissionsBoundaryArn: p.permissionsBoundaryArn ?? '',
  };
  if (p.apiGateway && p.allowIps && p.allowIps.length > 0) params.AllowedIps = p.allowIps.join(',');
  if (p.apiGateway) {
    const waf = p.waf !== false;
    params.EnableWaf = waf ? 'true' : 'false';
    if (waf) params.WafRateLimit = String(p.wafRateLimit ?? DEFAULT_WAF_RATE_LIMIT);
  }
  // Explicit for the same reason: a re-run without --deploy turns deploys OFF
  // (and removes the deploy project, role, log group and key) rather than keeping them.
  params.EnableDeploy = runner && p.deploy ? 'true' : 'false';
  if (runner && p.deploy) {
    params.RegistryPullHost = p.deploy.registryPullHost;
    params.RegistryCredentialSecretName = p.deploy.registryCredentialSecretName;
    params.CdkQualifier = p.deploy.cdkQualifier ?? DEFAULT_CDK_QUALIFIER;
    params.DeployTimeoutMinutes = String(p.deploy.timeoutMinutes ?? DEPLOY_BUILD_TIMEOUT_MINUTES.default);
    params.DeployConcurrency = String(p.deploy.concurrency ?? DEPLOY_CONCURRENCY.default);
  }
  // Always explicit too: a re-run without --self-upgrade removes the machinery and clears the job pin.
  const su = runner ? p.selfUpgrade : undefined;
  params.EnableSelfUpgrade = su ? 'true' : 'false';
  params.TemplateBucket = su?.templateBucket ?? '';
  params.UpgradeJobKey = su?.jobKey ?? '';
  params.UpgradeJobSha256 = su?.jobSha256 ?? '';
  params.SelfUpgradeMinReleaseAgeHours = String(su?.minReleaseAgeHours ?? SELF_UPGRADE_MIN_RELEASE_AGE_HOURS.default);
  return Object.entries(params).map(([k, v]) => `${k}=${v}`);
}
