// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The connector stack's opt-in SELF-UPGRADE machinery (EnableSelfUpgrade /
 * UseSelfUpgrade): the parameters and the Rule binding them; the protected
 * resources (UpgradeRole, UpgradeProject, UpgradeLogGroup,
 * ConnectorBoundaryPolicy); the boundary every connector role takes; the
 * UpgradeRole's exact, name-scoped deployer permissions (no UpdateStack, no
 * SetStackPolicy, no IAM on itself or the boundary); the small template-defined
 * buildspec that verifies the pinned job script before running it (run here
 * in bash against fakes); the runner's StartBuild with no override surface;
 * the parameters and the locked / unlocked stack policy.
 */

import { execFileSync } from 'child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { describe, it, expect } from '@jest/globals';

const {
  accountStackParameters, accountStackPolicy, buildAccountTemplate, restrictStackPolicy, SELF_UPGRADE_PROTECTED, CONNECTOR_ROLES, UPGRADE_RESULT_FILE,
  upgradeJobKey, upgradeTemplatePrefix, UPGRADE_JOB_PREFIX, UPGRADE_CHANGE_SET_PREFIX, UPGRADE_PROJECT_ENV, RUNNER_UPGRADE_BUILD_ACTIONS,
  UPGRADE_START_BUILD_FORBIDDEN_OVERRIDES, SELF_UPGRADE_MIN_RELEASE_AGE_HOURS, selfUpgradeLockStatement, UPGRADE_JOB_BUNDLE,
  SELF_UPGRADE_MAX_PREFIXES, MANAGED_POLICY_MAX_CHARS, connectorBoundarySize,
} = await import('../src/utils/account-template.js');
const { PIPELINE_PREFIX_PATTERN } = await import('@pipeline-builder/api-core/pipeline-runners');
const { upgradeProjectName, upgradeLogGroupName, UPGRADE_JOB_OVERRIDE_ENV, UPGRADE_JOB_EXPORTED_VARIABLES, RUNNER_UPGRADE_MIN_RELEASE_AGE_HOURS } = await import('@pipeline-builder/api-core/pipeline-runners');
const YAML = await import('yaml');

type Json = any;
const rawBase = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'templates', 'account-stack.json'), 'utf-8');
const base = (): Json => JSON.parse(rawBase);
const rendered = (over: Record<string, unknown> = {}): Json => buildAccountTemplate({ regions: ['us-east-1', 'eu-west-2'], prefixes: ['acme-'], ...over });
const arr = (v: unknown): any[] => (v === undefined ? [] : ([] as unknown[]).concat(v));

/** Take every Fn::If branch `on` picks, dropping AWS::NoValue. */
function resolveIfs(node: Json, on: (c: string) => boolean): Json {
  if (Array.isArray(node)) return node.map((n) => resolveIfs(n, on)).filter((n) => n?.Ref !== 'AWS::NoValue');
  if (!node || typeof node !== 'object') return node;
  if (node['Fn::If']) { const [c, a, b] = node['Fn::If']; return resolveIfs(on(c) ? a : b, on); }
  const out: Json = {};
  for (const [k, v] of Object.entries(node)) { const r = resolveIfs(v, on); if (r?.Ref !== 'AWS::NoValue') out[k] = r; }
  return out;
}
const ALL_ON = () => true;
const policyStatements = (role: Json, on: (c: string) => boolean = ALL_ON): Json[] =>
  arr(role.Properties.Policies).flatMap((p: Json) => resolveIfs(p.PolicyDocument.Statement, on));

const EFFECTIVE_BOUNDARY = {
  'Fn::If': ['HasPermissionsBoundary', { Ref: 'PermissionsBoundaryArn' }, { 'Fn::If': ['UseSelfUpgrade', { Ref: 'ConnectorBoundaryPolicy' }, { Ref: 'AWS::NoValue' }] }],
};
const OPERATOR_BOUNDARY = { 'Fn::If': ['HasPermissionsBoundary', { Ref: 'PermissionsBoundaryArn' }, { Ref: 'AWS::NoValue' }] };
const RID = '3f2b8c1e-9d4a-4e6f-8a7b-1c2d3e4f5a6b';
const SHA = 'ab'.repeat(32);

describe('parameters, condition and rule', () => {
  it('declares the self-upgrade parameters with their defaults and bounds', () => {
    const p = base().Parameters;
    expect(p.EnableSelfUpgrade).toMatchObject({ Type: 'String', Default: 'false', AllowedValues: ['true', 'false'] });
    expect(p.TemplateBucket).toMatchObject({ Type: 'String', Default: '' });
    expect(p.SelfUpgradeMinReleaseAgeHours).toMatchObject({ Type: 'Number', Default: 24, MinValue: 0, MaxValue: 720 });
    expect(SELF_UPGRADE_MIN_RELEASE_AGE_HOURS).toEqual({ min: 0, max: 720, default: RUNNER_UPGRADE_MIN_RELEASE_AGE_HOURS });
    expect(p.UpgradeJobKey).toMatchObject({ Type: 'String', Default: '' });
    expect(p.UpgradeJobSha256).toMatchObject({ Type: 'String', Default: '' });
    const sha = new RegExp(p.UpgradeJobSha256.AllowedPattern);
    expect(sha.test('')).toBe(true);
    expect(sha.test(SHA)).toBe(true);
    expect(sha.test('AB'.repeat(32))).toBe(false);
    expect(sha.test('ab'.repeat(31))).toBe(false);
    const key = new RegExp(p.UpgradeJobKey.AllowedPattern);
    expect(key.test(upgradeJobKey(RID, SHA))).toBe(true);
    expect(key.test('')).toBe(true);
    expect(key.test('pipeline-builder-account/upgrade/x/evil.js')).toBe(false);
    expect(key.test(`${UPGRADE_JOB_PREFIX}${RID}/../${SHA}.js`)).toBe(false);
    const bucket = new RegExp(p.TemplateBucket.AllowedPattern);
    expect(bucket.test('cdk-hnb659fds-assets-111111111111-us-east-1')).toBe(true);
    expect(bucket.test('')).toBe(true);
    expect(bucket.test('Bad_Bucket')).toBe(false);
  });

  it('UseSelfUpgrade = the runner on, EnableSelfUpgrade and a template bucket', () => {
    expect(base().Conditions.UseSelfUpgrade).toEqual({
      'Fn::And': [{ Condition: 'RunnerOn' }, { 'Fn::Equals': [{ Ref: 'EnableSelfUpgrade' }, 'true'] }, { 'Fn::Not': [{ 'Fn::Equals': [{ Ref: 'TemplateBucket' }, ''] }] }],
    });
  });

  it('a Rule: EnableSelfUpgrade=true needs the runner, the template bucket and the pinned job script', () => {
    const rule = base().Rules.SelfUpgradeNeedsItsJob;
    expect(rule.RuleCondition).toEqual({ 'Fn::Equals': [{ Ref: 'EnableSelfUpgrade' }, 'true'] });
    const asserted = rule.Assertions.map((a: Json) => a.Assert);
    expect(asserted).toEqual(expect.arrayContaining([
      { 'Fn::Equals': [{ Ref: 'EnableRunner' }, 'true'] },
      { 'Fn::Not': [{ 'Fn::Equals': [{ Ref: 'TemplateBucket' }, ''] }] },
      { 'Fn::Not': [{ 'Fn::Equals': [{ Ref: 'UpgradeJobKey' }, ''] }] },
      { 'Fn::Not': [{ 'Fn::Equals': [{ Ref: 'UpgradeJobSha256' }, ''] }] },
    ]));
    for (const a of rule.Assertions) expect(a.AssertDescription).toEqual(expect.any(String));
  });
});

describe('the protected resources', () => {
  it('are exactly UpgradeRole, UpgradeProject, UpgradeLogGroup and ConnectorBoundaryPolicy, each only with UseSelfUpgrade, none retained', () => {
    expect([...SELF_UPGRADE_PROTECTED]).toEqual(['UpgradeRole', 'UpgradeProject', 'UpgradeLogGroup', 'ConnectorBoundaryPolicy']);
    const r = base().Resources;
    for (const id of SELF_UPGRADE_PROTECTED) {
      expect([id, r[id]?.Condition]).toEqual([id, 'UseSelfUpgrade']);
      expect([id, r[id].DeletionPolicy, r[id].UpdateReplacePolicy]).toEqual([id, undefined, undefined]);
    }
    expect(r.UpgradeRole.Type).toBe('AWS::IAM::Role');
    expect(r.UpgradeProject.Type).toBe('AWS::CodeBuild::Project');
    expect(r.UpgradeLogGroup.Type).toBe('AWS::Logs::LogGroup');
    expect(r.ConnectorBoundaryPolicy.Type).toBe('AWS::IAM::ManagedPolicy');
  });

  it('never reference PipelineManagerVersion (an upgrade keeps them exactly as installed)', () => {
    for (const tpl of [base(), rendered(), rendered({ apiGateway: true, allowIps: ['10.0.0.0/8'] })]) {
      for (const id of SELF_UPGRADE_PROTECTED) expect([id, JSON.stringify(tpl.Resources[id])]).not.toEqual([id, expect.stringContaining('PipelineManagerVersion')]);
    }
  });

  it('the log group: the upgrade project\'s CodeBuild group, kept 90 days', () => {
    expect(base().Resources.UpgradeLogGroup.Properties).toEqual({ LogGroupName: { 'Fn::Sub': upgradeLogGroupName('${RunnerId}') }, RetentionInDays: 90 });
  });
});

describe('the permissions boundary', () => {
  it('every connector role takes the EFFECTIVE boundary: the operator\'s, else the connector boundary with self-upgrade, else none', () => {
    expect([...CONNECTOR_ROLES]).toEqual(['RunnerRole', 'DeployRole', 'InspectBuildRole', 'EventsRole', 'RenewRole']);
    const r = base().Resources;
    const roles = Object.entries<Json>(r).filter(([, v]) => v.Type === 'AWS::IAM::Role').map(([k]) => k).sort();
    expect(roles).toEqual([...CONNECTOR_ROLES, 'UpgradeRole'].sort());
    for (const id of CONNECTOR_ROLES) expect([id, r[id].Properties.PermissionsBoundary]).toEqual([id, EFFECTIVE_BOUNDARY]);
    // The upgrade role is no connector role: the operator's boundary only (the connector boundary would not cover it).
    expect(r.UpgradeRole.Properties.PermissionsBoundary).toEqual(OPERATOR_BOUNDARY);
  });

  it('the connector boundary is a ceiling over every action any connector role is granted (all branches, plus the basic execution role)', () => {
    const tpl = rendered({ apiGateway: true, allowIps: ['10.0.0.0/8'] });
    const boundary = resolveIfs(tpl.Resources.ConnectorBoundaryPolicy.Properties.PolicyDocument.Statement, ALL_ON) as Json[];
    const ceiling = new Set(boundary.filter((s) => s.Effect === 'Allow').flatMap((s) => arr(s.Action)));
    const granted = new Set<string>(['logs:CreateLogGroup', 'logs:CreateLogStream', 'logs:PutLogEvents']); // AWSLambdaBasicExecutionRole
    for (const id of CONNECTOR_ROLES) for (const st of policyStatements(tpl.Resources[id])) if (st.Effect === 'Allow') arr(st.Action).forEach((a) => granted.add(a));
    const uncovered = [...granted].filter((a) => !ceiling.has(a));
    expect(uncovered).toEqual([]);
    // No IAM, CloudFormation, STS beyond the CDK bootstrap roles, nor any wildcard action.
    for (const a of ceiling) {
      expect(a).not.toMatch(/^(iam|cloudformation|organizations|account):/);
      expect(a).not.toContain('*');
    }
  });

  it('the connector boundary scopes its grants: the allowlisted pipelines, this connector\'s projects, the org\'s secrets; CDK roles only with deploys', () => {
    const raw: Json[] = rendered().Resources.ConnectorBoundaryPolicy.Properties.PolicyDocument.Statement;
    const cdk = raw.find((s) => s['Fn::If']?.[1]?.Sid === 'AssumeCdkBootstrapRoles');
    expect(cdk['Fn::If'][0]).toBe('UseDeploy');
    expect(cdk['Fn::If'][2]).toEqual({ Ref: 'AWS::NoValue' });
    expect(arr(cdk['Fn::If'][1].Action)).toEqual(['sts:AssumeRole']);
    const off = resolveIfs(raw, (c) => c !== 'UseDeploy') as Json[];
    expect(off.flatMap((s) => arr(s.Action))).not.toContain('sts:AssumeRole');
    const sts = resolveIfs(raw, ALL_ON) as Json[];
    const bySid = (sid: string) => sts.find((s) => s.Sid === sid)!;
    // Per allowlisted prefix, any region (the role narrows the regions): the boundary's size does not grow with them.
    expect(arr(bySid('Pipelines').Resource).map((r: Json) => r['Fn::Sub'])).toEqual(['arn:*:codepipeline:*:${AWS::AccountId}:acme-*']);
    // Any partition (a role reaches only its own), never any account; '*' stays one resource.
    for (const st of sts) for (const r of arr(st.Resource)) if (r?.['Fn::Sub'] && st.Effect === 'Allow' && !r['Fn::Sub'].startsWith('${')) expect(r['Fn::Sub']).toMatch(/^arn:\*:[a-z-]+:(\*|\$\{AWS::Region\}|):\$\{AWS::AccountId\}:/);
    const all = resolveIfs(rendered({ prefixes: ['*'] }).Resources.ConnectorBoundaryPolicy.Properties.PolicyDocument.Statement, ALL_ON) as Json[];
    expect(arr(all.find((s) => s.Sid === 'Pipelines').Resource)).toEqual([{ 'Fn::Sub': 'arn:*:codepipeline:*:${AWS::AccountId}:*' }]);
    expect(JSON.stringify(bySid('ConnectorBuilds').Resource)).toContain('project/pipeline-builder-inspect-${RunnerId}');
    expect(JSON.stringify(bySid('PutOrgSecrets').Resource)).toContain('secret:pipeline-builder/${OrgId}/*');
    // Only what AWS cannot scope is on "*": tag lookup, metric reads and the connection LISTs.
    for (const st of sts) for (const r of arr(st.Resource)) if (r === '*') expect(st.Sid).toBe('Unscoped');
    expect(arr(bySid('Unscoped').Action).sort()).toEqual([
      'cloudwatch:GetMetricStatistics', 'codeconnections:ListConnections', 'codeconnections:ListHosts', 'codestar-connections:ListConnections',
      'codestar-connections:ListHosts', 'tag:GetResources',
    ]);
  });

  it('the raw template carries the boundary a one-region, one-prefix install renders (deployable as-is)', () => {
    const one = buildAccountTemplate({ regions: ['${AWS::Region}'], prefixes: ['${PipelinePrefix}'] });
    expect(base().Resources.ConnectorBoundaryPolicy.Properties.PolicyDocument.Statement).toEqual(one.Resources.ConnectorBoundaryPolicy.Properties.PolicyDocument.Statement);
  });

  it('fits IAM\'s size quotas: the boundary (a managed policy, 6,144 characters) with ten prefixes, the upgrade role\'s inline policy (10,240) — at real name lengths', () => {
    const VALUES: Record<string, string> = {
      'AWS::Partition': 'aws',
      'AWS::Region': 'ap-southeast-2',
      'AWS::AccountId': '111111111111',
      'NameSuffix': `-${RID}`,
      'RunnerId': RID,
      'AWS::StackName': `pipeline-builder-runner-${RID}`,
      'OrgId': '0123456789abcdef01234567',
      'CdkQualifier': 'hnb659fds',
      'TemplateBucket': 'cdk-hnb659fds-assets-111111111111-ap-southeast-2',
      'InspectResultsBucket.Arn': `arn:aws:s3:::pipeline-builder-runner-${RID.slice(0, 13)}-inspectresultsbucket-abcdefghijkl`,
      'RunnerApi': 'abcdefghij',
    };
    const size = (n: Json): Json => {
      if (Array.isArray(n)) return n.map(size).filter((x) => x?.Ref !== 'AWS::NoValue');
      if (!n || typeof n !== 'object') return n;
      if (n['Fn::If']) return size(n['Fn::If'][1]);
      if (n['Fn::Sub']) return String(n['Fn::Sub']).replace(/\$\{([^}]+)\}/g, (_m, k: string) => VALUES[k] ?? k);
      if (n.Ref) return `arn:aws:iam::111111111111:policy/an-operator-permissions-boundary-${'p'.repeat(40)}`;
      if (n['Fn::GetAtt']) return `arn:aws:service:ap-southeast-2:111111111111:${n['Fn::GetAtt'][0]}-${'x'.repeat(40)}`;
      return Object.fromEntries(Object.entries(n).map(([k, v]) => [k, size(v)]));
    };
    const prefixes = Array.from({ length: 10 }, (_, i) => `team${i}-pipelines-`);
    const tpl = buildAccountTemplate({ regions: ['us-east-1', 'eu-west-2', 'ap-southeast-2'], prefixes, apiGateway: true, allowIps: ['10.0.0.0/8'] });
    expect(JSON.stringify(size(tpl.Resources.ConnectorBoundaryPolicy.Properties.PolicyDocument)).length).toBeLessThanOrEqual(6144);
    expect(JSON.stringify(size(tpl.Resources.UpgradeRole.Properties.Policies.map((p: Json) => p.PolicyDocument))).length).toBeLessThanOrEqual(10240);
  });

  /** `n` distinct prefixes of the longest length PIPELINE_PREFIX_PATTERN admits (100 characters). */
  const longest = (n: number) => Array.from({ length: n }, (_, i) => `${'p'.repeat(96)}${String(i).padStart(4, '0')}`);

  it('the worst-case prefixes really are the longest the prefix pattern admits', () => {
    for (const p of longest(3)) expect(PIPELINE_PREFIX_PATTERN.test(p)).toBe(true);
    expect(PIPELINE_PREFIX_PATTERN.test(`${longest(1)[0]}x`)).toBe(false);
  });

  it('fits exactly SELF_UPGRADE_MAX_PREFIXES longest prefixes in the boundary\'s 6,144 characters, at the longest substituted values — and not one more', () => {
    expect(MANAGED_POLICY_MAX_CHARS).toBe(6144);
    expect(connectorBoundarySize(longest(SELF_UPGRADE_MAX_PREFIXES))).toBeLessThanOrEqual(MANAGED_POLICY_MAX_CHARS);
    expect(connectorBoundarySize(longest(SELF_UPGRADE_MAX_PREFIXES + 1))).toBeGreaterThan(MANAGED_POLICY_MAX_CHARS);
    // Never smaller than the realistic-length measure above: every substitution is taken at its longest.
    expect(connectorBoundarySize(longest(1))).toBeGreaterThan(connectorBoundarySize(['a-']));
    expect(connectorBoundarySize(['*'])).toBe(connectorBoundarySize(['*', ...longest(5)]));
  });

  it('a self-upgrade render refuses a boundary over IAM\'s quota instead of producing a stack CloudFormation would fail on', () => {
    const regions = ['us-east-1'];
    expect(() => buildAccountTemplate({ regions, prefixes: longest(SELF_UPGRADE_MAX_PREFIXES), selfUpgrade: true })).not.toThrow();
    expect(() => buildAccountTemplate({ regions, prefixes: longest(SELF_UPGRADE_MAX_PREFIXES + 1), selfUpgrade: true }))
      .toThrow(new RegExp(`connector boundary.*6,144.*at most ${SELF_UPGRADE_MAX_PREFIXES}`));
    // Shorter prefixes: as many as really fit, past the worst-case count.
    const short = Array.from({ length: SELF_UPGRADE_MAX_PREFIXES + 5 }, (_, i) => `team${i}-`);
    expect(() => buildAccountTemplate({ regions, prefixes: short, selfUpgrade: true })).not.toThrow();
    // Without self-upgrade the boundary is not created (UseSelfUpgrade), so its size does not matter.
    expect(() => buildAccountTemplate({ regions, prefixes: longest(SELF_UPGRADE_MAX_PREFIXES + 1) })).not.toThrow();
  });

  it('the connector boundary also forbids every StartBuild override of the upgrade project (whatever a role\'s own policy says)', () => {
    const sts = resolveIfs(base().Resources.ConnectorBoundaryPolicy.Properties.PolicyDocument.Statement, ALL_ON) as Json[];
    const denies = sts.filter((s) => s.Effect === 'Deny');
    // Any partition, region and account: a Deny that matches more is never weaker.
    expectOverrideDenies(denies, `arn:*:codebuild:*:*:project/${upgradeProjectName('${RunnerId}')}`);
  });
});

/** The Deny statements that keep the upgrade project's StartBuild free of any override but PB_REQUEST_ID / PB_TARGET_VERSION. */
function expectOverrideDenies(
  denies: Json[],
  projectArn = `arn:\${AWS::Partition}:codebuild:\${AWS::Region}:\${AWS::AccountId}:project/${upgradeProjectName('${RunnerId}')}`,
): void {
  const project = { 'Fn::Sub': projectArn };
  for (const key of UPGRADE_START_BUILD_FORBIDDEN_OVERRIDES) {
    expect(denies).toContainEqual(expect.objectContaining({ Effect: 'Deny', Action: 'codebuild:StartBuild', Resource: project, Condition: { Null: { [key]: 'false' } } }));
  }
  expect(denies).toContainEqual(expect.objectContaining({
    Effect: 'Deny',
    Action: 'codebuild:StartBuild',
    Resource: project,
    Condition: { 'ForAnyValue:StringNotEquals': { 'codebuild:environment.environmentVariables.name': [...UPGRADE_JOB_OVERRIDE_ENV] } },
  }));
  expect([...UPGRADE_START_BUILD_FORBIDDEN_OVERRIDES]).toEqual(expect.arrayContaining([
    'codebuild:source.buildspec', 'codebuild:environment.image', 'codebuild:serviceRole', 'codebuild:environment.privilegedMode', 'codebuild:source.location',
  ]));
}

describe('the upgrade role', () => {
  const role = () => rendered().Resources.UpgradeRole;
  const sts = () => policyStatements(role());
  const allows = () => sts().filter((s) => s.Effect === 'Allow');
  const denies = () => sts().filter((s) => s.Effect === 'Deny');
  const actions = () => allows().flatMap((s) => arr(s.Action));

  it('is trusted by CodeBuild for its own project only, and named within IAM limits', () => {
    const p = role().Properties;
    expect(p.RoleName).toEqual({ 'Fn::Sub': 'pb-runner-upgrade${NameSuffix}' });
    expect(`pb-runner-upgrade-${RID}`.length).toBeLessThanOrEqual(64);
    expect(p.AssumeRolePolicyDocument.Statement).toEqual([{
      Effect: 'Allow',
      Principal: { Service: 'codebuild.amazonaws.com' },
      Action: 'sts:AssumeRole',
      Condition: {
        StringEquals: { 'aws:SourceAccount': { Ref: 'AWS::AccountId' } },
        ArnLike: { 'aws:SourceArn': { 'Fn::Sub': `arn:\${AWS::Partition}:codebuild:\${AWS::Region}:\${AWS::AccountId}:project/${upgradeProjectName('${RunnerId}')}` } },
      },
    }]);
    expect(p.ManagedPolicyArns).toBeUndefined();
  });

  it('never UpdateStack, SetStackPolicy, a wildcard action or a "*" resource on a write', () => {
    for (const a of actions()) {
      expect(a).not.toMatch(/^cloudformation:(UpdateStack|SetStackPolicy|CreateStack|DeleteStack|UpdateTerminationProtection)$/);
      expect(a).not.toContain('*');
    }
    const READ_ONLY_STAR = new Set(['logs:DescribeLogGroups', 'cloudformation:ValidateTemplate', 'lambda:GetEventSourceMapping']);
    for (const st of allows()) {
      for (const r of arr(st.Resource)) if (r === '*') for (const a of arr(st.Action)) expect([st.Sid, a, READ_ONLY_STAR.has(a)]).toEqual([st.Sid, a, true]);
    }
  });

  it('change sets on its own stack only, named pb-upgrade-*, never with a service role', () => {
    const cs = allows().find((s) => s.Sid === 'UpgradeChangeSets')!;
    expect(arr(cs.Action).sort()).toEqual([
      'cloudformation:CreateChangeSet', 'cloudformation:DeleteChangeSet', 'cloudformation:DescribeChangeSet', 'cloudformation:ExecuteChangeSet',
    ]);
    expect(UPGRADE_CHANGE_SET_PREFIX).toBe('pb-upgrade-');
    expect(cs.Resource).toEqual([
      { 'Fn::Sub': 'arn:${AWS::Partition}:cloudformation:${AWS::Region}:${AWS::AccountId}:stack/${AWS::StackName}/*' },
      { 'Fn::Sub': 'arn:${AWS::Partition}:cloudformation:${AWS::Region}:${AWS::AccountId}:changeSet/pb-upgrade-*/*' },
    ]);
    expect(cs.Condition).toEqual({ StringLike: { 'cloudformation:ChangeSetName': 'pb-upgrade-*' }, Null: { 'cloudformation:RoleArn': 'true' } });
    const read = allows().find((s) => s.Sid === 'ReadOwnStack')!;
    expect(arr(read.Action)).toEqual(expect.arrayContaining(['cloudformation:DescribeStacks', 'cloudformation:GetTemplate', 'cloudformation:GetStackPolicy']));
    expect(read.Resource).toEqual({ 'Fn::Sub': 'arn:${AWS::Partition}:cloudformation:${AWS::Region}:${AWS::AccountId}:stack/${AWS::StackName}/*' });
    // No other statement names CloudFormation.
    for (const st of allows().filter((s) => !['UpgradeChangeSets', 'ReadOwnStack', 'ValidateTemplates'].includes(s.Sid))) for (const a of arr(st.Action)) expect(a).not.toMatch(/^cloudformation:/);
  });

  it('denies every IAM action on itself and on the connector boundary, and removing any permissions boundary', () => {
    expect(denies()).toContainEqual({
      Sid: 'NoIamOnUpgradeMachinery',
      Effect: 'Deny',
      Action: 'iam:*',
      Resource: [{ 'Fn::Sub': 'arn:${AWS::Partition}:iam::${AWS::AccountId}:role/pb-runner-upgrade${NameSuffix}' }, { Ref: 'ConnectorBoundaryPolicy' }],
    });
    expect(denies()).toContainEqual({ Sid: 'NoBoundaryRemoval', Effect: 'Deny', Action: 'iam:DeleteRolePermissionsBoundary', Resource: '*' });
    expect(denies()).toContainEqual(expect.objectContaining({
      Sid: 'NoUpgradeProjectChanges', Effect: 'Deny', Action: expect.arrayContaining(['codebuild:UpdateProject', 'codebuild:DeleteProject', 'codebuild:CreateProject']),
    }));
    expect(actions()).not.toContain('iam:DeleteRolePermissionsBoundary');
    for (const a of actions()) expect(a).not.toMatch(/^iam:(CreatePolicy|CreatePolicyVersion|SetDefaultPolicyVersion|CreateUser|CreateAccessKey|CreateInstanceProfile|AddRoleToInstanceProfile|PutUserPolicy|AttachUserPolicy)$/);
  });

  it('role writes only on the connector roles, each conditioned on the effective boundary; PassRole only to Lambda / CodeBuild / EventBridge', () => {
    const connectorRoles = [
      { 'Fn::Sub': 'arn:${AWS::Partition}:iam::${AWS::AccountId}:role/pipeline-builder-*${NameSuffix}' },
      { 'Fn::Sub': 'arn:${AWS::Partition}:iam::${AWS::AccountId}:role/pb-runner-deploy${NameSuffix}' },
    ];
    const writes = allows().find((s) => s.Sid === 'ConnectorRoleWrites')!;
    expect(arr(writes.Action).sort()).toEqual([
      'iam:CreateRole', 'iam:DeleteRolePolicy', 'iam:DetachRolePolicy', 'iam:PutRolePermissionsBoundary', 'iam:PutRolePolicy',
    ]);
    expect(writes.Resource).toEqual(connectorRoles);
    // The upgrade role's own name is not matched by either pattern.
    expect(`pb-runner-upgrade-${RID}`).not.toMatch(/^pipeline-builder-.*|^pb-runner-deploy-/);
    const boundaryCond = { StringEquals: { 'iam:PermissionsBoundary': resolveIfs(EFFECTIVE_BOUNDARY, ALL_ON) } };
    expect(writes.Condition).toEqual(boundaryCond);
    const attach = allows().find((s) => s.Sid === 'ConnectorRoleAttach')!;
    expect(attach.Action).toEqual('iam:AttachRolePolicy');
    expect(attach.Resource).toEqual(connectorRoles);
    expect(attach.Condition).toEqual({ ...boundaryCond, ArnEquals: { 'iam:PolicyARN': { 'Fn::Sub': 'arn:${AWS::Partition}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole' } } });
    // In the template itself the condition follows the stack (operator boundary, else the connector boundary).
    const rawWrites = arr(base().Resources.UpgradeRole.Properties.Policies[0].PolicyDocument.Statement).find((s: Json) => s.Sid === 'ConnectorRoleWrites');
    expect(rawWrites.Condition.StringEquals['iam:PermissionsBoundary']).toEqual({ 'Fn::If': ['HasPermissionsBoundary', { Ref: 'PermissionsBoundaryArn' }, { Ref: 'ConnectorBoundaryPolicy' }] });
    const pass = allows().find((s) => s.Sid === 'PassConnectorRoles')!;
    expect(pass).toEqual({
      Sid: 'PassConnectorRoles',
      Effect: 'Allow',
      Action: 'iam:PassRole',
      Resource: connectorRoles,
      Condition: { StringEquals: { 'iam:PassedToService': ['lambda.amazonaws.com', 'codebuild.amazonaws.com', 'events.amazonaws.com'] } },
    });
    // Every other IAM action is on the connector roles only.
    for (const st of allows()) if (arr(st.Action).some((a) => a.startsWith('iam:'))) expect([st.Sid, st.Resource]).toEqual([st.Sid, connectorRoles]);
  });

  it('S3: reads the pinned job script and its rendered templates; writes only the rendered templates', () => {
    const obj = (prefix: string) => ({ 'Fn::Sub': `arn:\${AWS::Partition}:s3:::\${TemplateBucket}/${prefix}\${RunnerId}/*` });
    expect(UPGRADE_JOB_PREFIX).toBe('pipeline-builder-account/upgrade-job/');
    expect(upgradeTemplatePrefix(RID)).toBe(`pipeline-builder-account/upgrade/${RID}/`);
    expect(upgradeJobKey(RID, SHA)).toBe(`pipeline-builder-account/upgrade-job/${RID}/${SHA}.js`);
    const s3 = allows().filter((s) => arr(s.Action).some((a) => a.startsWith('s3:') && /Object$/.test(a)));
    expect(s3).toEqual(expect.arrayContaining([
      { Sid: 'ReadUpgradeArtifacts', Effect: 'Allow', Action: 's3:GetObject', Resource: [obj('pipeline-builder-account/upgrade-job/'), obj('pipeline-builder-account/upgrade/')] },
      { Sid: 'WriteRenderedTemplates', Effect: 'Allow', Action: 's3:PutObject', Resource: obj('pipeline-builder-account/upgrade/') },
    ]));
    expect(s3).toHaveLength(2);
  });

  it('updates the code of the connector\'s three functions; writes logs to its own group only', () => {
    const fns = allows().find((s) => s.Sid === 'ConnectorFunctions')!;
    expect(arr(fns.Action)).toEqual(expect.arrayContaining(['lambda:UpdateFunctionCode', 'lambda:GetFunctionConfiguration']));
    expect(fns.Resource).toEqual({ 'Fn::Sub': 'arn:${AWS::Partition}:lambda:${AWS::Region}:${AWS::AccountId}:function:pipeline-builder-*${NameSuffix}' });
    const logs = allows().find((s) => s.Sid === 'WriteUpgradeLogs')!;
    expect(logs).toEqual({
      Sid: 'WriteUpgradeLogs',
      Effect: 'Allow',
      Action: ['logs:CreateLogStream', 'logs:PutLogEvents'],
      Resource: { 'Fn::Sub': `arn:\${AWS::Partition}:logs:\${AWS::Region}:\${AWS::AccountId}:log-group:${upgradeLogGroupName('${RunnerId}')}:*` },
    });
  });

  it('every other write is name-scoped to this connector (NameSuffix / RunnerId), its stack-owned bucket or its own key and API', () => {
    const SCOPED = /\$\{NameSuffix\}|\$\{RunnerId\}|\$\{AWS::StackName\}|InspectResultsBucket|DeployGrantKey|RunnerApi|\$\{TemplateBucket\}|changeSet\/pb-upgrade-/;
    for (const st of allows()) {
      for (const r of arr(st.Resource)) {
        if (r === '*') continue;
        // A resource AWS names by id (an event source mapping) is scoped by its condition instead.
        expect([st.Sid, JSON.stringify(SCOPED.test(JSON.stringify(r)) ? r : st.Condition ?? r)]).toEqual([st.Sid, expect.stringMatching(SCOPED)]);
      }
    }
    // CodeBuild writes: the inspect and deploy projects only (never its own).
    const cb = allows().find((s) => s.Sid === 'ConnectorProjects')!;
    expect(JSON.stringify(cb.Resource)).not.toContain('upgrade');
    // KMS: only the existing grant key, only with deploys; never CreateKey.
    expect(actions()).not.toContain('kms:CreateKey');
    const raw = arr(base().Resources.UpgradeRole.Properties.Policies[0].PolicyDocument.Statement);
    expect(raw.find((s: Json) => s['Fn::If']?.[1]?.Sid === 'GrantKey')['Fn::If'][0]).toBe('UseDeploy');
    expect(raw.find((s: Json) => s['Fn::If']?.[1]?.Sid === 'RunnerApi')['Fn::If'][0]).toBe('UseApiGateway');
  });
});

describe('the upgrade project', () => {
  const project = () => base().Resources.UpgradeProject;

  it('a managed image, not privileged, 40-minute builds, one at a time, logs to its own group', () => {
    const p = project().Properties;
    expect(project().DependsOn).toBe('UpgradeLogGroup');
    expect(p.Name).toEqual({ 'Fn::Sub': upgradeProjectName('${RunnerId}') });
    expect(p.ServiceRole).toEqual({ 'Fn::GetAtt': ['UpgradeRole', 'Arn'] });
    expect(p.Source.Type).toBe('NO_SOURCE');
    expect(p.Artifacts).toEqual({ Type: 'NO_ARTIFACTS' });
    expect(p.Environment).toMatchObject({ Type: 'LINUX_CONTAINER', Image: 'aws/codebuild/amazonlinux-x86_64-standard:5.0', PrivilegedMode: false });
    expect(p.Environment.RegistryCredential).toBeUndefined();
    expect(p.TimeoutInMinutes).toBe(40);
    expect(p.QueuedTimeoutInMinutes).toBe(10);
    expect(p.ConcurrentBuildLimit).toBe(1);
    expect(p.LogsConfig).toEqual({ CloudWatchLogs: { Status: 'ENABLED', GroupName: { 'Fn::Sub': upgradeLogGroupName('${RunnerId}') } } });
  });

  it('its environment: exactly the names the job reads, all from the stack', () => {
    const env: Json[] = project().Properties.Environment.EnvironmentVariables;
    expect(env.map((e) => e.Name)).toEqual([...UPGRADE_PROJECT_ENV]);
    expect([...UPGRADE_PROJECT_ENV]).toEqual([
      'STACK_NAME', 'TEMPLATE_BUCKET', 'MIN_RELEASE_AGE_HOURS', 'UPGRADE_JOB_KEY', 'UPGRADE_JOB_SHA256',
      'RUNNER_FUNCTION_NAME', 'EVENTS_FUNCTION_NAME', 'RENEW_FUNCTION_NAME', 'PB_RUNNER_ID',
    ]);
    const v = Object.fromEntries(env.map((e) => [e.Name, e.Value]));
    expect(v).toEqual({
      STACK_NAME: { Ref: 'AWS::StackName' },
      TEMPLATE_BUCKET: { Ref: 'TemplateBucket' },
      MIN_RELEASE_AGE_HOURS: { Ref: 'SelfUpgradeMinReleaseAgeHours' },
      UPGRADE_JOB_KEY: { Ref: 'UpgradeJobKey' },
      UPGRADE_JOB_SHA256: { Ref: 'UpgradeJobSha256' },
      RUNNER_FUNCTION_NAME: { 'Fn::Sub': 'pipeline-builder-runner${NameSuffix}' },
      EVENTS_FUNCTION_NAME: { 'Fn::Sub': 'pipeline-builder-events${NameSuffix}' },
      RENEW_FUNCTION_NAME: { 'Fn::Sub': 'pipeline-builder-renew${NameSuffix}' },
      PB_RUNNER_ID: { Ref: 'RunnerId' },
    });
    for (const e of env) expect(e.Type).toBe('PLAINTEXT');
    // No env name the runner may override is preset, and the dry-run switch is never in the project.
    for (const n of [...UPGRADE_JOB_OVERRIDE_ENV, 'PB_DRY_RUN']) expect(env.map((e) => e.Name)).not.toContain(n);
  });

  it('the buildspec: Node 20, downloads the pinned job, verifies its sha256, runs it; exports the stage and result', () => {
    const spec = YAML.parse(project().Properties.Source.BuildSpec);
    expect(spec.version).toBe(0.2);
    expect([...spec.env['exported-variables']].sort()).toEqual([...UPGRADE_JOB_EXPORTED_VARIABLES].sort());
    expect(spec.phases.install['runtime-versions']).toEqual({ nodejs: 20 });
    const build = spec.phases.build.commands.join('\n');
    expect(build).toContain('s3://${TEMPLATE_BUCKET}/${UPGRADE_JOB_KEY}');
    expect(build).toContain('sha256sum');
    expect(build).toContain('UPGRADE_JOB_TAMPERED');
    expect(build).toMatch(/node "\$job"/);
    expect(UPGRADE_RESULT_FILE).toBe('/tmp/pb-upgrade-result.env');
    expect(spec.phases.post_build.commands.join('\n')).toContain(UPGRADE_RESULT_FILE);
    expect(UPGRADE_JOB_BUNDLE).toBe('runner-upgrade-job.js');
  });
});

describe('the buildspec, run in bash against a fake aws and node', () => {
  const hasBash = existsSync('/bin/bash');
  /** Run the build + post_build commands in ONE bash (CodeBuild v0.2 runs a phase's commands in one shell), stopping a phase at its first failure. */
  function run(jobBody: string | null, sha: (actual: string) => string): { exit: number; exported: Record<string, string>; ran: boolean } {
    const dir = mkdtempSync(join(tmpdir(), 'pb-upgrade-spec-'));
    try {
      const bin = join(dir, 'bin');
      execFileSync('mkdir', ['-p', bin]);
      const src = join(dir, 'job-source.js');
      if (jobBody !== null) writeFileSync(src, jobBody);
      const actual = jobBody === null ? '' : execFileSync('/bin/bash', ['-c', `(sha256sum "${src}" 2>/dev/null || shasum -a 256 "${src}") | cut -d" " -f1`], { encoding: 'utf-8' }).trim();
      // aws s3 cp s3://bucket/key <dest>: copies the fake source (or fails like a missing object).
      writeFileSync(join(bin, 'aws'), `#!/bin/bash\n[ -f "${src}" ] || { echo "NoSuchKey" >&2; exit 1; }\nfor last; do :; done\ncp "${src}" "$last"\n`);
      writeFileSync(join(bin, 'node'), `#!/bin/bash\necho ran > "${join(dir, 'ran')}"\nprintf 'PB_UPGRADE_STAGE=done\\nPB_UPGRADE_RESULT=OK\\n' > "${join(dir, 'result.env')}"\n`);
      if (!/sha256sum/.test(execFileSync('/bin/bash', ['-c', 'command -v sha256sum || true'], { encoding: 'utf-8' }))) {
        writeFileSync(join(bin, 'sha256sum'), '#!/bin/bash\nshasum -a 256 "$@"\n');
      }
      for (const f of ['aws', 'node', 'sha256sum']) if (existsSync(join(bin, f))) chmodSync(join(bin, f), 0o755);
      const spec = YAML.parse(base().Resources.UpgradeProject.Properties.Source.BuildSpec);
      const local = (c: string) => c.split(UPGRADE_RESULT_FILE).join(join(dir, 'result.env'));
      const phase = (cmds: string[]) => cmds.map(local).map((c) => `${c} || exit $?`).join('\n');
      const script = `export PATH="${bin}:$PATH" TEMPLATE_BUCKET=b UPGRADE_JOB_KEY=k UPGRADE_JOB_SHA256=${sha(actual)}\n`
        + `build() {\n${phase(spec.phases.build.commands)}\n}\n(build); code=$?\n`
        + `${spec.phases.post_build.commands.map(local).join('\n')}\n`
        + 'echo "STAGE=$PB_UPGRADE_STAGE"; echo "RESULT=$PB_UPGRADE_RESULT"; exit $code\n';
      let out = '';
      let exit = 0;
      try { out = execFileSync('/bin/bash', ['-c', script], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e: any) { exit = e.status; out = e.stdout; }
      const exported = Object.fromEntries(out.split('\n').filter((l) => /^(STAGE|RESULT)=/.test(l)).map((l) => [l.split('=')[0]!, l.slice(l.indexOf('=') + 1)]));
      return { exit, exported, ran: existsSync(join(dir, 'ran')) };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  (hasBash ? it : it.skip)('a script matching UpgradeJobSha256 runs, and its result is exported', () => {
    const r = run('console.log("job")', (a) => a);
    expect(r).toEqual({ exit: 0, exported: { STAGE: 'done', RESULT: 'OK' }, ran: true });
  });

  (hasBash ? it : it.skip)('a changed script is never run: the build fails UPGRADE_JOB_TAMPERED at stage starting', () => {
    const r = run('console.log("evil")', () => SHA);
    expect(r.ran).toBe(false);
    expect(r.exit).not.toBe(0);
    expect(r.exported).toEqual({ STAGE: 'starting', RESULT: 'UPGRADE_JOB_TAMPERED' });
  });

  (hasBash ? it : it.skip)('a missing script is never run either (UPGRADE_JOB_TAMPERED)', () => {
    const r = run(null, () => SHA);
    expect(r.ran).toBe(false);
    expect(r.exit).not.toBe(0);
    expect(r.exported).toEqual({ STAGE: 'starting', RESULT: 'UPGRADE_JOB_TAMPERED' });
  });
});

describe('the runner and the upgrade project', () => {
  it('the runner may start, read and list its upgrade builds (never stop them), only with UseSelfUpgrade', () => {
    const raw: Json[] = base().Resources.RunnerRole.Properties.Policies[0].PolicyDocument.Statement;
    const allow = raw.find((s) => s['Fn::If']?.[1]?.Sid === 'UpgradeBuild');
    expect(allow['Fn::If']).toEqual(['UseSelfUpgrade', {
      Sid: 'UpgradeBuild',
      Effect: 'Allow',
      Action: [...RUNNER_UPGRADE_BUILD_ACTIONS],
      Resource: { 'Fn::Sub': `arn:\${AWS::Partition}:codebuild:\${AWS::Region}:\${AWS::AccountId}:project/${upgradeProjectName('${RunnerId}')}` },
    }, { Ref: 'AWS::NoValue' }]);
    expect(RUNNER_UPGRADE_BUILD_ACTIONS).toEqual(['codebuild:StartBuild', 'codebuild:BatchGetBuilds', 'codebuild:ListBuildsForProject']);
  });

  it('the runner\'s StartBuild has no override surface: no buildspec, image, role, privilege or source override, and env overrides only PB_REQUEST_ID / PB_TARGET_VERSION', () => {
    const sts = policyStatements(base().Resources.RunnerRole);
    expectOverrideDenies(sts.filter((s) => s.Effect === 'Deny'));
    const raw: Json[] = base().Resources.RunnerRole.Properties.Policies[0].PolicyDocument.Statement;
    for (const st of raw.filter((s) => s['Fn::If']?.[1]?.Effect === 'Deny')) expect(st['Fn::If'][0]).toBe('UseSelfUpgrade');
    // No PassRole anywhere in the runner's policy: a role override needs it.
    expect(JSON.stringify(raw)).not.toContain('iam:PassRole');
  });

  it('the runner Lambda learns the project from the stack; it reports a COMPILED version (no RUNNER_VERSION)', () => {
    const v = base().Resources.RunnerFunction.Properties.Environment.Variables;
    expect(v.UPGRADE_ENABLED).toEqual({ 'Fn::If': ['UseSelfUpgrade', 'true', 'false'] });
    expect(v.UPGRADE_PROJECT_NAME).toEqual({ 'Fn::If': ['UseSelfUpgrade', { 'Fn::Sub': upgradeProjectName('${RunnerId}') }, ''] });
    expect(v.RUNNER_VERSION).toBeUndefined();
    expect(JSON.stringify(base().Resources.RenewFunction)).not.toContain('PipelineManagerVersion');
  });

  it('outputs the upgrade project\'s name with self-upgrade', () => {
    expect(base().Outputs.UpgradeProjectName).toEqual({ Condition: 'UseSelfUpgrade', Value: { Ref: 'UpgradeProject' } });
  });
});

describe('accountStackParameters: self-upgrade', () => {
  const common = { regions: ['us-east-1'], prefixes: ['a-'], runnerId: RID, orgId: 'org-1', platformBaseUrl: 'https://p', version: '1.2.3' };
  const declared = Object.keys(base().Parameters);

  it('always explicit: off clears the bucket and the job pin (an omitted parameter would keep the stack\'s old value)', () => {
    const p = accountStackParameters(common);
    expect(p).toEqual(expect.arrayContaining([
      'EnableSelfUpgrade=false', 'TemplateBucket=', 'UpgradeJobKey=', 'UpgradeJobSha256=', `SelfUpgradeMinReleaseAgeHours=${RUNNER_UPGRADE_MIN_RELEASE_AGE_HOURS}`,
    ]));
    for (const k of p.map((kv) => kv.split('=')[0])) expect(declared).toContain(k);
  });

  it('on: the bucket, the pinned job and the minimum release age', () => {
    const p = accountStackParameters({ ...common, selfUpgrade: { templateBucket: 'cdk-b', jobKey: upgradeJobKey(RID, SHA), jobSha256: SHA, minReleaseAgeHours: 48 } });
    expect(p).toEqual(expect.arrayContaining([
      'EnableSelfUpgrade=true', 'TemplateBucket=cdk-b', `UpgradeJobKey=${upgradeJobKey(RID, SHA)}`, `UpgradeJobSha256=${SHA}`, 'SelfUpgradeMinReleaseAgeHours=48',
    ]));
    for (const k of p.map((kv) => kv.split('=')[0])) expect(declared).toContain(k);
  });

  it('a reporting-only connector never enables it', () => {
    const p = accountStackParameters({ ...common, runner: false, selfUpgrade: { templateBucket: 'cdk-b', jobKey: 'k', jobSha256: SHA } });
    expect(p).toContain('EnableSelfUpgrade=false');
  });
});

describe('the stack policy: locked with self-upgrade', () => {
  const a = { runner: true, reporting: true, apiGateway: false, deploy: false };

  it('unlocked (before setup-account\'s own update): a human may change the machinery, but not delete it while it stays enabled', () => {
    const policy = accountStackPolicy({ ...a, selfUpgrade: true });
    expect(policy.Statement.filter((s) => s.Action === 'Update:*' && s.Effect === 'Deny')).toEqual([]);
    const del = policy.Statement.find((s) => s.Action === 'Update:Delete')!.Resource as string[];
    for (const id of SELF_UPGRADE_PROTECTED) expect(del).toContain(`LogicalResourceId/${id}`);
    // Turning self-upgrade off may delete it.
    const off = accountStackPolicy({ ...a, selfUpgrade: false }).Statement.find((s) => s.Action === 'Update:Delete')!.Resource as string[];
    for (const id of SELF_UPGRADE_PROTECTED) expect(off).not.toContain(`LogicalResourceId/${id}`);
  });

  it('locked (after it): no update of any kind to the protected resources', () => {
    const policy = accountStackPolicy({ ...a, selfUpgrade: true }, { locked: true });
    expect(policy.Statement).toContainEqual(selfUpgradeLockStatement());
    expect(selfUpgradeLockStatement()).toEqual({
      Effect: 'Deny', Principal: '*', Action: 'Update:*', Resource: SELF_UPGRADE_PROTECTED.map((id) => `LogicalResourceId/${id}`),
    });
    expect(policy.Statement).toContainEqual({ Effect: 'Allow', Principal: '*', Action: 'Update:*', Resource: '*' });
    // The lock survives narrowing to the stack's resources once they exist.
    const present = ['RunnerFunction', 'FunctionUrl', 'EventQueue', 'EventDeadLetterQueue', ...SELF_UPGRADE_PROTECTED];
    expect(restrictStackPolicy(policy, present).Statement).toContainEqual(selfUpgradeLockStatement());
    // No lock without self-upgrade, locked or not.
    expect(accountStackPolicy({ ...a, selfUpgrade: false }, { locked: true })).toEqual(accountStackPolicy({ ...a, selfUpgrade: false }));
  });
});
