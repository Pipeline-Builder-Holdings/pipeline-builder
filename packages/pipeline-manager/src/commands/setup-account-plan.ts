// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `infra setup-account`'s plan: the flags checked and resolved into an
 * {@link AccountPlan}, and the dry run's description of it. Pure: no AWS call,
 * no platform call.
 */

import {
  AWS_REGION_PATTERN, DEPLOY_BUILD_TIMEOUT_MINUTES, derivedPipelineIdentity, MIN_CDK_BOOTSTRAP_VERSION, normalizeRunnerLabel, PIPELINE_PREFIX_PATTERN,
  reportingStackName, runnerJwksPath, runnerLabelError, runnerStackName, upgradeProjectName,
} from '@pipeline-builder/api-core/pipeline-runners';
import {
  CDK_BOOTSTRAP_ROLE_KINDS, connectorBoundaryOverflow, DEFAULT_CDK_QUALIFIER, DEFAULT_WAF_RATE_LIMIT, DEPLOY_CONCURRENCY, DEPLOY_TIMEOUT_MAX_MINUTES, forwarderStackName,
  pipelineActionResources, reportingEventPattern, RUNNER_PIPELINE_ACTIONS, SELF_UPGRADE_MIN_RELEASE_AGE_HOURS, SELF_UPGRADE_PROTECTED,
  UPGRADE_JOB_BUNDLE, upgradeJobKey, WAF_RATE_LIMIT_MAX, WAF_RATE_LIMIT_MIN,
} from '../utils/account-template.js';
import { ValidationError } from '../utils/error-handler.js';

export interface AccountPlanInput {
  /** `--name`: the connector's free-text name (a new connector: default `<account id> · <home region>`). */
  name?: string;
  /** `--account <id or name>`: the connector to update (default: this organization's connector in the account). */
  account?: string;
  /** `--region`: the home region (the stack's). */
  region: string;
  regions?: string;
  /** `--allowed-prefixes`. */
  allowedPrefixes?: string;
  /** commander's `--no-runner` (true unless given). */
  runner?: boolean;
  /** commander's `--no-reporting` (true unless given). */
  reporting?: boolean;
  /** `--dora`: DORA lead time in-account (reporting). */
  dora?: boolean;
  apiGateway?: boolean;
  allowIp?: string[];
  /** commander's `--no-waf` (true unless given). */
  waf?: boolean;
  /** `--waf-rate-limit <n>` as typed. */
  wafRateLimit?: string | number;
  /** `--generate-key`: create the org's signing key (step-up) when it has none. */
  generateKey?: boolean;
  /** `--default`: make this connector the organization's default (step-up) once it is set up. */
  default?: boolean;
  yes?: boolean;
  /** `--permissions-boundary`: an IAM permissions boundary for EVERY role. */
  permissionsBoundary?: string;
  /** `--alarm-topic`: the SNS topic the reporting alarms notify. */
  alarmTopic?: string;
  /** `--bootstrap`: `cdk bootstrap` the home region (the template bucket) and, with --deploy, every allowlisted region that needs it. */
  bootstrap?: boolean;
  /** `--deploy` and its options (each needs it). */
  deploy?: boolean;
  requireBootstrap?: boolean;
  cdkQualifier?: string;
  deployTimeout?: string | number;
  deployConcurrency?: string | number;
  registryPullHost?: string;
  /** `--self-upgrade`: platform-triggered upgrades of this connector (needs the runner). */
  selfUpgrade?: boolean;
  /** `--self-upgrade-min-release-age <hours>` as typed (needs --self-upgrade). */
  selfUpgradeMinReleaseAge?: string | number;
}

/** The self-upgrade half of a plan (`--self-upgrade`). */
export interface SelfUpgradePlan {
  minReleaseAgeHours: number;
}

/** The deploy half of a plan (`--deploy`). */
export interface RunnerDeployPlan {
  qualifier: string;
  timeoutMinutes: number;
  concurrency: number;
  requireBootstrap: boolean;
  bootstrap: boolean;
  registryPullHost?: string;
}

const QUALIFIER_RE = /^[A-Za-z0-9]{1,10}$/;
const BOUNDARY_RE = /^arn:[a-z-]+:iam::\d{12}:policy\/.+$/;
/** An SNS topic ARN, as the account stack's AlarmTopicArn parameter accepts it. */
const SNS_TOPIC_RE = /^arn:[a-z-]+:sns:[a-z0-9-]+:\d{12}:[A-Za-z0-9_-]{1,256}$/;
const PULL_HOST_RE = /^[A-Za-z0-9.-]+(:[0-9]{1,5})?$/;

export interface AccountPlan {
  /** The typed name (trimmed), or undefined = keep / default. */
  name?: string;
  /** `--account`: the connector to update, by id or name. */
  account?: string;
  /** Where the stack lives (the home region). */
  region: string;
  /** Where the runner may act and reporting covers. */
  regions: string[];
  /**
   * The regions the account scan MUST cover (the home region, then every
   * --regions region): listed first, and an unreadable one fails the scan.
   */
  scanRegions: string[];
  /** Explicit prefixes, or undefined = derive from the org's registered pipeline names. */
  prefixes?: string[];
  runner: boolean;
  reporting: boolean;
  dora: boolean;
  apiGateway: boolean;
  allowIps: string[];
  waf: boolean;
  wafRateLimit: number;
  generateKey: boolean;
  /** --default: make the connector the org's default once it is set up. */
  makeDefault: boolean;
  /** --yes: confirms '*' prefixes, installing beside a parent organization's shared runner, and an update changing settings it does not name. */
  yes: boolean;
  /** '' = none. */
  permissionsBoundaryArn: string;
  /** The SNS topic the reporting alarms notify; '' = none. */
  alarmTopicArn: string;
  /** --bootstrap. */
  bootstrap: boolean;
  /** The CDK bootstrap qualifier of the home region's template bucket (and the deploy regions'). */
  qualifier: string;
  deploy?: RunnerDeployPlan;
  selfUpgrade?: SelfUpgradePlan;
}

const IPV4_CIDR_RE = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}\/(3[0-2]|[12]?\d)$/;
const IPV6_CIDR_RE = /^[0-9a-fA-F:]{2,39}\/(12[0-8]|1[01]\d|[1-9]?\d)$/;

export const csv = (v: string | undefined): string[] => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);

/** Validate the flags into a plan. Throws ValidationError naming the flag. */
export function planAccount(input: AccountPlanInput): AccountPlan {
  let name: string | undefined;
  if (input.name !== undefined) {
    if (runnerLabelError(input.name)) throw new ValidationError(`--name ${runnerLabelError(input.name)!.replace(/^name /, '')}`, 'name');
    name = normalizeRunnerLabel(input.name);
  }
  if (!AWS_REGION_PATTERN.test(input.region)) throw new ValidationError(`--region "${input.region}" is not an AWS region`, 'region');
  const regions = input.regions ? csv(input.regions) : [input.region];
  if (regions.length === 0) throw new ValidationError('--regions needs at least one region', 'regions');
  for (const r of regions) if (!AWS_REGION_PATTERN.test(r)) throw new ValidationError(`--regions: "${r}" is not an AWS region`, 'regions');
  // The home region leads: it holds the stack, the reporting queue and the template bucket.
  const ordered = [input.region, ...regions.filter((r) => r !== input.region)];

  const runner = input.runner !== false;
  const reporting = input.reporting !== false;
  if (!runner && !reporting) throw new ValidationError('--no-runner and --no-reporting leave nothing to set up', 'runner');

  let prefixes: string[] | undefined;
  if (input.allowedPrefixes !== undefined) {
    prefixes = csv(input.allowedPrefixes);
    if (prefixes.length === 0) throw new ValidationError('--allowed-prefixes needs at least one prefix', 'allowed-prefixes');
    if (prefixes.includes('*')) {
      if (!input.yes) {
        throw new ValidationError(
          "--allowed-prefixes '*' lets the connector act on (and report) EVERY pipeline in the allowed regions — confirm with --yes", 'yes');
      }
      prefixes = ['*'];
    } else {
      for (const p of prefixes) if (p === '*' || !PIPELINE_PREFIX_PATTERN.test(p)) throw new ValidationError(`--allowed-prefixes "${p}" is not a valid CodePipeline name prefix`, 'allowed-prefixes');
    }
  }

  const allowIps = input.allowIp ?? [];
  const apiGateway = !!input.apiGateway;
  if (!runner) {
    const stray: Array<[string, unknown]> = [
      ['--api-gateway', apiGateway || undefined], ['--allow-ip', allowIps.length || undefined], ['--waf-rate-limit', input.wafRateLimit],
      ['--generate-key', input.generateKey || undefined], ['--deploy', input.deploy || undefined], ['--name', input.name], ['--account', input.account],
      ['--default', input.default || undefined], ['--self-upgrade', input.selfUpgrade || undefined],
    ];
    const s = stray.find(([, v]) => v !== undefined);
    if (s) throw new ValidationError(`${s[0]} needs the request handler (it applies to a registered connector; drop --no-runner)`, 'runner');
  }
  if (apiGateway && allowIps.length === 0) throw new ValidationError('--api-gateway needs at least one --allow-ip <cidr> (the platform\'s egress IPs)', 'allow-ip');
  if (!apiGateway && allowIps.length > 0) throw new ValidationError('--allow-ip applies only with --api-gateway', 'allow-ip');
  for (const ip of allowIps) if (!IPV4_CIDR_RE.test(ip) && !IPV6_CIDR_RE.test(ip)) throw new ValidationError(`--allow-ip "${ip}" is not a CIDR`, 'allow-ip');

  const wafWanted = input.waf !== false;
  let wafRateLimit = DEFAULT_WAF_RATE_LIMIT;
  if (input.wafRateLimit !== undefined) {
    if (!apiGateway) throw new ValidationError('--waf-rate-limit applies only with --api-gateway (a Function URL has no WAF)', 'waf-rate-limit');
    if (!wafWanted) throw new ValidationError('--waf-rate-limit and --no-waf contradict each other', 'waf-rate-limit');
    const raw = String(input.wafRateLimit).trim();
    const n = Number(raw);
    if (!/^\d+$/.test(raw) || n < WAF_RATE_LIMIT_MIN || n > WAF_RATE_LIMIT_MAX) {
      throw new ValidationError(`--waf-rate-limit "${input.wafRateLimit}" must be a whole number of requests per 5 minutes per IP, ${WAF_RATE_LIMIT_MIN}-${WAF_RATE_LIMIT_MAX}`, 'waf-rate-limit');
    }
    wafRateLimit = n;
  }
  const boundary = input.permissionsBoundary ?? '';
  if (boundary && !BOUNDARY_RE.test(boundary)) throw new ValidationError(`--permissions-boundary "${boundary}" is not an IAM policy ARN`, 'permissions-boundary');
  if (input.dora && !reporting) throw new ValidationError('--dora needs reporting (drop --no-reporting)', 'dora');
  const alarmTopic = (input.alarmTopic ?? '').trim();
  if (alarmTopic && !reporting) throw new ValidationError('--alarm-topic needs reporting (drop --no-reporting)', 'alarm-topic');
  if (alarmTopic && !SNS_TOPIC_RE.test(alarmTopic)) throw new ValidationError(`--alarm-topic "${alarmTopic}" is not an SNS topic ARN`, 'alarm-topic');
  const qualifier = input.cdkQualifier ?? DEFAULT_CDK_QUALIFIER;
  if (!QUALIFIER_RE.test(qualifier)) throw new ValidationError(`--cdk-qualifier "${qualifier}" must be 1-10 letters or digits (cdk bootstrap --qualifier)`, 'cdk-qualifier');
  const deploy = planDeploy(input, qualifier);
  if (input.selfUpgradeMinReleaseAge !== undefined && !input.selfUpgrade) {
    throw new ValidationError('--self-upgrade-min-release-age applies only with --self-upgrade', 'self-upgrade');
  }
  const selfUpgrade: SelfUpgradePlan | undefined = input.selfUpgrade ? {
    minReleaseAgeHours: wholeNumber(input.selfUpgradeMinReleaseAge, '--self-upgrade-min-release-age',
      SELF_UPGRADE_MIN_RELEASE_AGE_HOURS.min, SELF_UPGRADE_MIN_RELEASE_AGE_HOURS.max, SELF_UPGRADE_MIN_RELEASE_AGE_HOURS.default),
  } : undefined;
  if (selfUpgrade && prefixes) assertSelfUpgradePrefixesFit(prefixes);

  return {
    ...(name !== undefined ? { name } : {}),
    ...(input.account !== undefined ? { account: input.account.trim() } : {}),
    region: input.region,
    regions: ordered,
    scanRegions: ordered,
    ...(prefixes ? { prefixes } : {}),
    runner,
    reporting,
    dora: !!input.dora,
    apiGateway,
    allowIps,
    waf: apiGateway && wafWanted,
    wafRateLimit,
    generateKey: !!input.generateKey,
    makeDefault: !!input.default,
    yes: !!input.yes,
    permissionsBoundaryArn: boundary,
    alarmTopicArn: alarmTopic,
    bootstrap: !!input.bootstrap,
    qualifier,
    ...(deploy ? { deploy } : {}),
    ...(selfUpgrade ? { selfUpgrade } : {}),
  };
}

const wholeNumber = (raw: string | number | undefined, flag: string, min: number, max: number, fallback: number): number => {
  if (raw === undefined) return fallback;
  const t = String(raw).trim();
  const n = Number(t);
  if (!/^\d+$/.test(t) || n < min || n > max) throw new ValidationError(`${flag} "${raw}" must be a whole number, ${min}-${max}`, flag.slice(2));
  return n;
};

function planDeploy(input: AccountPlanInput, qualifier: string): RunnerDeployPlan | undefined {
  const given: Array<[string, unknown]> = [
    ['--require-bootstrap', input.requireBootstrap || undefined],
    ['--deploy-timeout', input.deployTimeout], ['--deploy-concurrency', input.deployConcurrency], ['--registry-pull-host', input.registryPullHost],
  ];
  if (!input.deploy) {
    const stray = given.find(([, v]) => v !== undefined);
    if (stray) throw new ValidationError(`${stray[0]} applies only with --deploy`, 'deploy');
    return undefined;
  }
  if (input.registryPullHost !== undefined && !PULL_HOST_RE.test(input.registryPullHost)) {
    throw new ValidationError(`--registry-pull-host "${input.registryPullHost}" must be a host or host:port`, 'registry-pull-host');
  }
  return {
    qualifier,
    timeoutMinutes: wholeNumber(input.deployTimeout, '--deploy-timeout', DEPLOY_BUILD_TIMEOUT_MINUTES.min, DEPLOY_TIMEOUT_MAX_MINUTES, DEPLOY_BUILD_TIMEOUT_MINUTES.default),
    concurrency: wholeNumber(input.deployConcurrency, '--deploy-concurrency', DEPLOY_CONCURRENCY.min, DEPLOY_CONCURRENCY.max, DEPLOY_CONCURRENCY.default),
    requireBootstrap: !!input.requireBootstrap,
    bootstrap: !!input.bootstrap,
    ...(input.registryPullHost !== undefined ? { registryPullHost: input.registryPullHost } : {}),
  };
}

/**
 * The org's default pipeline-name prefix, from its registered pipeline names:
 * its pipeline ORGANIZATION IDENTITY + `-`.
 *  - A top-level org's runner gets `<root>-`, which every team identity
 *    (`<root>-<team>`) also starts with — so a runner the root SHARES with its
 *    teams admits their pipelines. No other root's names start with it (slugs
 *    hold no `-`: `acme-` never matches `acmecorp-…`).
 *  - A team's own runner gets `<root>-<team>-`: that team's pipelines only
 *    (`acme-front-` never matches `acme-frontend-…`).
 *
 * Only DERIVED names count. A custom name (`pipelineName` set by hand) says
 * nothing reliable about the org, so it is ignored — it can never widen the
 * prefix (a team's custom `acme-x-pipeline` does not turn its runner into the
 * root's). When names of a team and of its root both appear, the team's (more
 * specific) wins, for the same reason. Two different identities at the same
 * level cannot both be one org's: refused, asking for `--allowed-prefixes`.
 * Returns [] when no registered name is a derived one.
 */
export function prefixesFromPipelineNames(names: string[]): string[] {
  const identities = new Set<string>();
  for (const n of names) {
    const identity = derivedPipelineIdentity(n);
    if (identity) identities.add(identity);
  }
  if (identities.size === 0) return [];
  const level = Math.max(...[...identities].map((i) => i.split('-').length));
  const candidates = [...identities].filter((i) => i.split('-').length === level).sort();
  if (candidates.length > 1) {
    throw new ValidationError(
      `Could not derive a pipeline-name prefix: your registered pipelines name more than one organization identity (${candidates.join(', ')}). `
      + 'Pass --allowed-prefixes <prefix>.', 'allowed-prefixes');
  }
  return [`${candidates[0]}-`];
}

/** The stack name and JWKS path before the runner id is known (dry run, help). */
export const STACK_NAME_PATTERN = runnerStackName('<connectorId>');
export const JWKS_PATH_PATTERN = runnerJwksPath('RUNNER_ID').replace('RUNNER_ID', '<connectorId>');

/** Where the account scan looks, as the dry run says it. */
const scanScope = (plan: AccountPlan): string =>
  `every enabled region of the account (EC2 DescribeRegions; ${plan.scanRegions.join(', ')} always)`;

/** The extra regions that get a reporting forwarder. */
export const forwarderRegions = (plan: AccountPlan): string[] => (plan.reporting ? plan.regions.filter((r) => r !== plan.region) : []);

/** What a dry run prints. No call of any kind is made to build it. */
export function describePlan(plan: AccountPlan, bundleSha256?: string): Record<string, unknown> {
  const stackName = plan.runner ? STACK_NAME_PATTERN : reportingStackName('<orgId>');
  const steps = [
    ...(plan.runner ? [`list the account's connector stacks in ${scanScope(plan)}: one connector per AWS account per organization`] : []),
    ...(plan.deploy ? [
      `check the organization's registry-push secret (pipeline-builder/<orgId>/registry-push) in ${plan.region}: refused without it`,
      `check the CDK bootstrap (qualifier ${plan.deploy.qualifier}, version ${MIN_CDK_BOOTSTRAP_VERSION}+) in ${plan.regions.join(', ')}: `
        + (plan.deploy.bootstrap ? 'bootstrap the regions that need it' : plan.deploy.requireBootstrap ? 'refused when one is missing' : 'warned when one is missing'),
    ] : []),
    ...(plan.reporting ? [`check the organization's reporting-ingest secret (pipeline-builder/<orgId>/reporting-ingest) in ${plan.region}: refused without it`] : []),
    `find the CDK bootstrap bucket in ${plan.region} to upload the template to${plan.bootstrap ? ' (bootstrap the region if it has none)' : ''}`,
    ...(plan.runner ? [
      ...(plan.generateKey ? ['generate the organization\'s connector signing key if it has none (step-up)'] : []),
      'register a pending connector with the platform (step-up), or find this organization\'s connector in the account',
    ] : []),
    ...(plan.selfUpgrade ? [`upload the upgrade job script (${UPGRADE_JOB_BUNDLE}, pinned by its sha256) to the template bucket`] : []),
    `set the stack policy, then deploy stack ${stackName}`,
    ...[plan.runner ? 'the request handler' : null, plan.reporting ? 'the events handler' : null, 'the key renewal (when a credential exists)']
      .filter((x): x is string => x !== null).map((x) => `upload ${x}`),
    ...(plan.selfUpgrade ? [`lock the stack policy: no update of ${SELF_UPGRADE_PROTECTED.join(', ')} until a person re-runs setup-account`] : []),
    ...forwarderRegions(plan).map((r) => `deploy the reporting forwarder ${forwarderStackName('<suffix>')} in ${r}`),
    ...(plan.reporting ? ['delete the forwarders of regions no longer in --regions'] : []),
    ...(plan.runner ? [
      `read the ${plan.apiGateway ? 'API Gateway' : 'Function URL'} endpoint from the stack (never printed)`,
      'send the endpoint to the platform (step-up) — it pings the connector, and a pong makes it active — or test-ping it when unchanged',
      ...(plan.makeDefault ? ["make it the organization's default connector (step-up)"] : []),
    ] : []),
  ];
  return {
    stackName,
    ...(plan.name ? { name: plan.name } : plan.runner ? { name: '(kept, or <account id> · <home region> for a new connector)' } : {}),
    region: plan.region,
    regions: plan.regions,
    pipelinePrefixes: plan.prefixes ?? '(derived from your org\'s registered pipeline names at setup)',
    runner: plan.runner,
    reporting: plan.reporting ? { dora: plan.dora, alarmTopic: plan.alarmTopicArn || '(none: the alarms show in the CloudWatch console only)', eventPattern: plan.prefixes ? reportingEventPattern(plan.prefixes) : '(filtered to the derived prefixes)', forwarders: forwarderRegions(plan) } : false,
    permissionsBoundary: plan.permissionsBoundaryArn || '(none)',
    ...(plan.runner ? {
      entryPoint: plan.apiGateway ? 'api-gateway' : 'function-url',
      ...(plan.apiGateway ? { allowIps: plan.allowIps } : {}),
      ...(plan.apiGateway ? { waf: plan.waf ? { rateLimit: plan.wafRateLimit, per: '5 minutes per source IP', action: 'block' } : 'disabled (--no-waf)' } : {}),
      iam: {
        'tag:GetResources': '*',
        [RUNNER_PIPELINE_ACTIONS.join(', ')]: plan.prefixes
          ? pipelineActionResources(plan.regions, plan.prefixes).map((r) => r['Fn::Sub'])
          : '(one ARN per region x derived prefix)',
      },
      jwksUrl: `<platform>${JWKS_PATH_PATTERN}`,
    } : {}),
    ...(bundleSha256 ? { bundleSha256 } : {}),
    ...(plan.deploy ? { deploy: describeDeploy(plan, plan.deploy) } : {}),
    ...(plan.runner ? { selfUpgrade: plan.selfUpgrade ? describeSelfUpgrade(plan.selfUpgrade) : false } : {}),
    steps,
  };
}

/** --self-upgrade creates the connector boundary, an IAM managed policy rendered from the allowlist: it must fit IAM's quota. */
export function assertSelfUpgradePrefixesFit(prefixes: string[]): void {
  const overflow = connectorBoundaryOverflow(prefixes);
  if (overflow) throw new ValidationError(`--self-upgrade: ${overflow} (--allowed-prefixes).`, 'allowed-prefixes');
}

/** The self-upgrade half of a dry run. */
function describeSelfUpgrade(su: SelfUpgradePlan): Record<string, unknown> {
  return {
    enabled: true,
    project: upgradeProjectName('<connectorId>'),
    minReleaseAgeHours: su.minReleaseAgeHours,
    protected: [...SELF_UPGRADE_PROTECTED],
    jobScript: `s3://<template bucket>/${upgradeJobKey('<connectorId>', '<sha256>')}`,
    trigger: 'an org admin\'s Upgrade click (step-up) on the platform: the connector starts the project; it installs only a newer, signed, provenance-attested release',
  };
}

/** The deploy half of a dry run: the project's settings and its role's exact IAM. */
function describeDeploy(plan: AccountPlan, d: RunnerDeployPlan): Record<string, unknown> {
  const sub = (s: string) => s.replace('${CdkQualifier}', d.qualifier);
  return {
    enabled: true,
    project: 'pipeline-builder-runner-deploy-<connectorId>',
    cdkQualifier: d.qualifier,
    timeoutMinutes: d.timeoutMinutes,
    concurrency: d.concurrency,
    registryPullHost: d.registryPullHost ?? '(the platform URL\'s host)',
    privileged: false,
    iam: {
      'sts:AssumeRole': plan.regions.flatMap((r) => CDK_BOOTSTRAP_ROLE_KINDS.map((k) => `arn:\${AWS::Partition}:iam::\${AWS::AccountId}:role/cdk-${sub('${CdkQualifier}')}-${k}-role-\${AWS::AccountId}-${r}`)),
      'ssm:GetParameter': plan.regions.map((r) => `arn:\${AWS::Partition}:ssm:${r}:\${AWS::AccountId}:parameter/cdk-bootstrap/${d.qualifier}/version`),
      'secretsmanager:DescribeSecret': plan.regions.map((r) => `arn:\${AWS::Partition}:secretsmanager:${r}:\${AWS::AccountId}:secret:pipeline-builder/*`),
      'secretsmanager:GetSecretValue': `arn:\${AWS::Partition}:secretsmanager:${plan.region}:\${AWS::AccountId}:secret:pipeline-builder/<orgId>/registry-push-??????`,
      'kms:Decrypt': 'the grant key only, under {runnerId, purpose: deploy-grant, requestId} — each ciphertext for its own request only (the request handler\'s role may only Encrypt)',
    },
  };
}
