// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from '@jest/globals';

import { PUBLISHER_HANDLE_MAX, PUBLISHER_HANDLE_MIN } from '../src/types/ecosystem.js';
import { PIPELINE_MAX_STAGES, PIPELINE_MAX_STEPS_PER_STAGE } from '../src/types/pipeline-naming.js';
import { PipelineCreateSchema, PipelineUpdateSchema } from '../src/validation/pipeline-schemas.js';

const basePipeline = (step: Record<string, unknown>) => ({
  project: 'demo',
  organization: 'acme',
  props: {
    project: 'demo',
    organization: 'acme',
    synth: { plugin: { name: 'cdk-synth' } },
    stages: [{ stageName: 'Build', alias: 'BuildAndPackage', steps: [step] }],
  },
});

describe('StageStepSchema guard', () => {
  it('accepts a valid step (plugin + metadata + position + preCommands)', () => {
    const result = PipelineCreateSchema.safeParse(basePipeline({
      plugin: { name: 'java', metadata: { JAVA_VERSION: '25', GRADLE_TASK: 'assemble' } },
      position: 'pre',
      preCommands: ['echo before'],
      postCommands: ['echo after'],
      timeout: 30,
    }));
    expect(result.success).toBe(true);
  });

  it('rejects a top-level `commands` field with a helpful message', () => {
    const result = PipelineCreateSchema.safeParse(basePipeline({
      plugin: { name: 'java' },
      commands: ['./gradlew assemble'],
    }));
    expect(result.success).toBe(false);
    if (!result.success) {
      const issue = result.error.issues.find(i => i.path.includes('commands'));
      expect(issue).toBeDefined();
      expect(issue!.message).toMatch(/not a step field/);
      expect(issue!.message).toMatch(/preCommands\/postCommands|GRADLE_TASK/);
    }
  });
});

// The step fields the synth reads (pipeline-core stepPlanInputs) are held to
// exactly what it accepts, so a value the synth would refuse is refused at
// create/update instead: a scalar is accepted (CodeBuild runs it as a string),
// null means absent, anything else is refused.
describe('StageStepSchema: step fields the synth reads', () => {
  const step = (fields: Record<string, unknown>) => basePipeline({ plugin: { name: 'java' }, ...fields });
  const ok = (fields: Record<string, unknown>) => PipelineCreateSchema.safeParse(step(fields)).success;
  const synthOk = (fields: Record<string, unknown>) => PipelineCreateSchema.safeParse({
    ...basePipeline({ plugin: { name: 'java' } }),
    props: { ...basePipeline({ plugin: { name: 'java' } }).props, synth: { plugin: { name: 'cdk-synth' }, ...fields } },
  }).success;

  it.each(['preInstallCommands', 'postInstallCommands', 'preCommands', 'postCommands'])('%s: scalars or null, nothing else', (field) => {
    expect(ok({ [field]: ['echo a', 8080, true] })).toBe(true);
    expect(ok({ [field]: null })).toBe(true);
    expect(ok({ [field]: 'echo a' })).toBe(false);
    expect(ok({ [field]: [{ run: 'x' }] })).toBe(false);
    expect(ok({ [field]: [null] })).toBe(false);
    expect(synthOk({ [field]: [['nested']] })).toBe(false);
    expect(synthOk({ [field]: ['echo a', 1] })).toBe(true);
  });

  it('env: an object of scalars (a null value is dropped), nothing else', () => {
    expect(ok({ env: { PORT: 8080, DEBUG: true, NAME: 'x', GONE: null } })).toBe(true);
    expect(ok({ env: null })).toBe(true);
    expect(ok({ env: ['PORT=1'] })).toBe(false);
    expect(ok({ env: 'PORT=1' })).toBe(false);
    expect(ok({ env: { PORT: { value: 1 } } })).toBe(false);
    expect(synthOk({ env: { A: [1] } })).toBe(false);
    expect(synthOk({ env: { A: 1 } })).toBe(true);
  });

  it('timeout: a number, or a string that reads as one', () => {
    for (const t of [30, '30', ' 7.5 ', '', '   ', null, 0, '0']) expect({ t, ok: ok({ timeout: t }) }).toEqual({ t, ok: true });
    for (const t of ['thirty', '30m', true, [30], { minutes: 30 }, -5, '-5']) expect({ t, ok: ok({ timeout: t }) }).toEqual({ t, ok: false });
  });

  it('failureBehavior: one of fail, warn, ignore (or null)', () => {
    for (const f of ['fail', 'warn', 'ignore', null]) expect({ f, ok: ok({ failureBehavior: f }) }).toEqual({ f, ok: true });
    for (const f of ['skip', 'FAIL', true]) expect({ f, ok: ok({ failureBehavior: f }) }).toEqual({ f, ok: false });
  });
});

describe('PluginOptionsSchema guard', () => {
  it('accepts a version range through filter', () => {
    const result = PipelineCreateSchema.safeParse(basePipeline({
      plugin: { name: 'jest', alias: 'unit', filter: { version: '^1' }, metadata: { NODE_ENV: 'test' } },
    }));
    expect(result.success).toBe(true);
  });

  it('rejects a top-level `version` on a step plugin reference', () => {
    const result = PipelineCreateSchema.safeParse(basePipeline({ plugin: { name: 'jest', version: '1.0.0' } }));
    expect(result.success).toBe(false);
    if (!result.success) {
      const issue = result.error.issues.find(i => i.path.join('.') === 'props.stages.0.steps.0.plugin.version');
      expect(issue?.message).toMatch(/filter: \{ version/);
    }
  });

  it('accepts a `publisher` on a plugin reference (installed listings)', () => {
    const result = PipelineCreateSchema.safeParse(basePipeline({
      plugin: { publisher: 'acme', name: 'terraform-plan', filter: { version: '^1' } },
    }));
    expect(result.success).toBe(true);
    if (result.success) {
      expect((result.data.props.stages?.[0] as { steps: Array<{ plugin: Record<string, unknown> }> }).steps[0]!.plugin.publisher).toBe('acme');
    }
  });

  it.each(['Acme', 'acme_corp', '-acme', 'a'.repeat(40)])('rejects the malformed publisher handle %s', (publisher) => {
    const result = PipelineCreateSchema.safeParse(basePipeline({ plugin: { publisher, name: 'jest' } }));
    expect(result.success).toBe(false);
  });

  it('holds a publisher handle to the handle length bounds', () => {
    const parses = (publisher: string) => PipelineCreateSchema.safeParse(basePipeline({ plugin: { publisher, name: 'jest' } })).success;
    expect(parses('x'.repeat(PUBLISHER_HANDLE_MIN))).toBe(true);
    expect(parses('x'.repeat(PUBLISHER_HANDLE_MAX))).toBe(true);
    expect(parses('x'.repeat(PUBLISHER_HANDLE_MIN - 1))).toBe(false);
    expect(parses('x'.repeat(PUBLISHER_HANDLE_MAX + 1))).toBe(false);
  });

  it('applies to the synth plugin too', () => {
    const body = basePipeline({ plugin: { name: 'jest' } });
    (body.props.synth.plugin as Record<string, unknown>).version = '1.0.0';
    const result = PipelineCreateSchema.safeParse(body);
    expect(result.success).toBe(false);
  });
});

describe('StageSchema', () => {
  it('refuses a stage whose CodePipeline name CodePipeline rejects, naming the fix', () => {
    const body = basePipeline({ plugin: { name: 'mypy' } });
    const stage = body.props.stages[0] as Record<string, unknown>;
    stage.stageName = 'Type Check';
    delete stage.alias;
    const result = PipelineCreateSchema.safeParse(body);
    expect(result.success).toBe(false);
    if (!result.success) {
      const issue = result.error.issues.find((i) => i.path.join('.') === 'props.stages.0.stageName');
      expect(issue?.message).toContain('rename the stage (for example "Type-Check")');
    }
  });

  it('keeps a stage\'s `environment` (DORA deploy attribution) through parsing', () => {
    const body = basePipeline({ plugin: { name: 'cdk-deploy' } });
    (body.props.stages[0] as Record<string, unknown>).environment = 'production';
    const result = PipelineCreateSchema.safeParse(body);
    expect(result.success).toBe(true);
    if (result.success) {
      expect((result.data.props.stages?.[0] as Record<string, unknown>).environment).toBe('production');
    }
  });
});

/**
 * Reserved tag keys are refused at the schema, not silently dropped.
 *
 * `props.tags` carries TENANCY and attribution: the events Lambda reads
 * `pb.pipeline-id` and `pb.deploys` off the stack to decide whose reports an
 * execution belongs to, and `OrgId` drives cost attribution. A caller able to set
 * them could point another org's executions at its own pipeline.
 *
 * This is the EARLY-FEEDBACK half of the defence — `PipelineBuilder` drops them
 * again at synth, because the construct can be used directly without the API. The
 * schema exists so a caller learns WHICH key was refused instead of wondering why
 * its tag vanished.
 */
describe('reserved props.tags keys', () => {
  const withTags = (tags: Record<string, string>) => ({
    project: 'demo',
    organization: 'acme',
    props: {
      project: 'demo',
      organization: 'acme',
      synth: { plugin: { name: 'cdk-synth' } },
      tags,
    },
  });

  it('accepts ordinary cost-allocation tags', () => {
    const result = PipelineCreateSchema.safeParse(withTags({ team: 'payments', costCenter: 'cc-42' }));
    expect(result.success).toBe(true);
  });

  it.each(['OrgId', 'pipeline-builder', 'project', 'organization'])('refuses the reserved key %s', (key) => {
    const result = PipelineCreateSchema.safeParse(withTags({ [key]: 'x' }));
    expect([key, result.success]).toEqual([key, false]);
  });

  it('refuses reserved keys case-insensitively', () => {
    // AWS tag keys are case-sensitive, so `orgid` would be a DIFFERENT tag — but
    // accepting it invites confusion about which one attribution reads.
    expect(PipelineCreateSchema.safeParse(withTags({ orgid: 'x' })).success).toBe(false);
  });

  it.each(['pb.deploys', 'pb.pipeline-id', 'pb.anything-added-later'])('refuses the pb. prefix: %s', (key) => {
    const result = PipelineCreateSchema.safeParse(withTags({ [key]: 'x' }));
    expect([key, result.success]).toEqual([key, false]);
  });

  it('refuses the aws: prefix, which CloudFormation rejects anyway', () => {
    expect(PipelineCreateSchema.safeParse(withTags({ 'aws:cloudformation:stack-name': 'x' })).success).toBe(false);
  });

  it('names the offending key in the error, so the caller can fix it', () => {
    const result = PipelineCreateSchema.safeParse(withTags({ OrgId: 'attacker-org' }));
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(JSON.stringify(result.error.issues)).toContain('OrgId');
    }
  });

  it('refuses the whole body when ONE of several tags is reserved', () => {
    // Partial acceptance would silently drop the reserved key and report success.
    expect(PipelineCreateSchema.safeParse(withTags({ team: 'payments', OrgId: 'x' })).success).toBe(false);
  });

  it('accepts a config with no tags at all', () => {
    const result = PipelineCreateSchema.safeParse({
      project: 'demo',
      organization: 'acme',
      props: { project: 'demo', organization: 'acme', synth: { plugin: { name: 'cdk-synth' } } },
    });
    expect(result.success).toBe(true);
  });
});

/**
 * `isActive` is declared on the create schema. It used to be stripped — the schema
 * is strict-by-default — so the CLI's `--no-active` was silently dropped and every
 * pipeline came up active. There is deliberately no `isDefault`:
 * `pipeline_project_org_unique` allows one pipeline per (project, organization,
 * org), so the row created in a slot IS that slot's default and a `false` could
 * not be honoured.
 */
describe('create-time lifecycle flags', () => {
  const body = (over: Record<string, unknown>) => ({
    project: 'demo',
    organization: 'acme',
    props: { project: 'demo', organization: 'acme', synth: { plugin: { name: 'cdk-synth' } } },
    ...over,
  });

  it('keeps isActive: false instead of stripping it', () => {
    const result = PipelineCreateSchema.safeParse(body({ isActive: false }));
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.isActive).toBe(false);
  });

  it('leaves isActive undefined when not sent, so the service default applies', () => {
    const result = PipelineCreateSchema.safeParse(body({}));
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.isActive).toBeUndefined();
  });

  it('does not carry an isDefault field', () => {
    const result = PipelineCreateSchema.safeParse(body({ isDefault: false }));
    expect(result.success).toBe(true);
    if (result.success) expect('isDefault' in result.data).toBe(false);
  });
});

describe('create-time plugin security fixes election (remediationUpgrades)', () => {
  const props = { project: 'demo', organization: 'acme', synth: { plugin: { name: 'cdk-synth' } } };
  const body = (over: Record<string, unknown>) => ({ project: 'demo', organization: 'acme', props, ...over });

  it.each(['inherit', 'off', 'propose', 'apply'])('keeps a valid election (%s) at the top level', (election) => {
    const result = PipelineCreateSchema.safeParse(body({ remediationUpgrades: election }));
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.remediationUpgrades).toBe(election);
  });

  it('leaves it undefined when not sent, so an upsert keeps the stored election', () => {
    const result = PipelineCreateSchema.safeParse(body({}));
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.remediationUpgrades).toBeUndefined();
  });

  it('refuses a value outside the catalog', () => {
    const result = PipelineCreateSchema.safeParse(body({ remediationUpgrades: 'auto' }));
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues[0]!.path).toEqual(['remediationUpgrades']);
  });

  it('refuses it inside props: it is a platform setting, never a synth prop', () => {
    const result = PipelineCreateSchema.safeParse(body({ props: { ...props, remediationUpgrades: 'off' } }));
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]!.path).toEqual(['props', 'remediationUpgrades']);
      expect(result.error.issues[0]!.message).toMatch(/top level/);
    }
    expect(PipelineUpdateSchema.safeParse({ props: { ...props, remediationUpgrades: 'off' } }).success).toBe(false);
  });
});

describe('props.role (RoleConfigSchema)', () => {
  const SUB = { 'token.actions.githubusercontent.com:sub': 'repo:acme/app:ref:refs/heads/main' };
  const withRole = (role: unknown) => ({
    project: 'demo',
    organization: 'acme',
    props: { project: 'demo', organization: 'acme', synth: { plugin: { name: 'cdk-synth' } }, role },
  });
  const parse = (role: unknown) => PipelineCreateSchema.safeParse(withRole(role));
  const messages = (role: unknown): string[] => {
    const r = parse(role);
    return r.success ? [] : r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
  };
  const oidc = (extra: Record<string, unknown> = {}) => ({
    type: 'oidc',
    options: { issuer: 'https://token.actions.githubusercontent.com', conditions: SUB, ...extra },
  });

  // The exact shapes frontend/src/types/props-assembly.ts sends.
  it.each([
    ['roleArn', { type: 'roleArn', options: { roleArn: 'arn:aws:iam::123456789012:role/Deploy', mutable: false } }],
    ['roleName', { type: 'roleName', options: { roleName: 'Deploy', mutable: true } }],
    ['oidc by issuer', { type: 'oidc', options: { issuer: 'https://token.actions.githubusercontent.com', clientIds: ['sts.amazonaws.com'], conditions: SUB, roleName: 'Gh', description: 'd' } }],
    ['oidc by provider', { type: 'oidc', options: { providerArn: 'arn:aws:iam::123456789012:oidc-provider/token.actions.githubusercontent.com', conditions: SUB } }],
  ])('accepts %s', (_name, role) => {
    expect(messages(role)).toEqual([]);
  });

  it('accepts scoped inline statements, a wide Deny and a non-admin managed policy', () => {
    expect(messages(oidc({
      policyStatements: [
        { actions: ['s3:GetObject'], resources: ['arn:aws:s3:::b/*'] },
        { actions: ['s3:*'], resources: ['arn:aws:s3:::b', 'arn:aws:s3:::b/*'] },
        { effect: 'Deny', actions: ['*'], resources: ['*'] },
      ],
      managedPolicyArns: ['arn:aws:iam::aws:policy/ReadOnlyAccess'],
    }))).toEqual([]);
  });

  it('rejects an unknown role type and a free-form object', () => {
    expect(parse({ type: 'admin', options: {} }).success).toBe(false);
    // A codebuild.amazonaws.com-trust role cannot be the pipeline role (CodePipeline assumes it).
    expect(parse({ type: 'codeBuildDefault', options: {} }).success).toBe(false);
    expect(parse({ arn: 'x' }).success).toBe(false);
  });

  it('rejects unknown option fields and unsupported statement keys (strict)', () => {
    expect(parse({ type: 'roleArn', options: { roleArn: 'arn:aws:iam::1:role/x', extra: 1 } }).success).toBe(false);
    expect(messages(oidc({ policyStatements: [{ actions: ['s3:GetObject'], resources: ['*'], notAction: ['iam:*'] }] })).length).toBeGreaterThan(0);
  });

  it('requires an ARN/name for the lookup variants', () => {
    expect(parse({ type: 'roleArn', options: { roleArn: '' } }).success).toBe(false);
    expect(parse({ type: 'roleName', options: {} }).success).toBe(false);
  });

  it.each([
    ['Action *', { policyStatements: [{ actions: ['*'], resources: ['arn:aws:s3:::b'] }] }, 'policyStatements.0.actions.0'],
    ['Action *:*', { policyStatements: [{ actions: ['*:*'], resources: ['arn:aws:s3:::b'] }] }, 'policyStatements.0.actions.0'],
    ['iam:* on *', { policyStatements: [{ actions: ['s3:GetObject', 'iam:*'], resources: ['*'] }] }, 'policyStatements.0.actions.1'],
    ['explicit Allow s3:* on *', { policyStatements: [{ effect: 'Allow', actions: ['s3:*'], resources: ['*'] }] }, 'policyStatements.0.actions.0'],
    ['AdministratorAccess', { managedPolicyArns: ['arn:aws:iam::aws:policy/AdministratorAccess'] }, 'managedPolicyArns.0'],
    ['PowerUserAccess (GovCloud)', { managedPolicyArns: ['arn:aws-us-gov:iam::aws:policy/PowerUserAccess'] }, 'managedPolicyArns.0'],
    ['IAMFullAccess', { managedPolicyArns: ['arn:aws:iam::aws:policy/IAMFullAccess'] }, 'managedPolicyArns.0'],
  ])('refuses %s without allowBroadPermissions', (_name, extra, path) => {
    const out = messages(oidc(extra));
    expect(out.some((m) => m.startsWith(`props.role.options.${path}:`) && /allowBroadPermissions: true/.test(m))).toBe(true);
    // ...and accepts it once the caller opts in explicitly.
    expect(messages(oidc({ ...extra, allowBroadPermissions: true }))).toEqual([]);
    expect(messages(oidc({ ...extra, allowBroadPermissions: false })).length).toBeGreaterThan(0);
  });

  it('does not treat a customer policy that merely shares the name as AWS-managed admin', () => {
    expect(messages(oidc({ managedPolicyArns: ['arn:aws:iam::123456789012:policy/AdministratorAccess'] }))).toEqual([]);
  });

  it('mirrors the synth-time OIDC trust rules (one provider source, a scoped :sub)', () => {
    expect(messages({ type: 'oidc', options: { conditions: SUB } }).join()).toMatch(/providerArn or issuer/);
    expect(messages(oidc({ providerArn: 'arn:aws:iam::1:oidc-provider/x' })).join()).toMatch(/not both/);
    expect(messages({ type: 'oidc', options: { issuer: 'https://token.actions.githubusercontent.com' } }).join()).toMatch(/:sub/);
    expect(messages({ type: 'oidc', options: { issuer: 'https://token.actions.githubusercontent.com', conditionsLike: { 'token.actions.githubusercontent.com:sub': '*' } } }).join()).toMatch(/bare '\*'/);
    expect(messages(oidc({ maxSessionDuration: 60 })).length).toBeGreaterThan(0);
  });

  it.each([
    ['a bare wildcard among scoped values (any-of)', ['repo:acme/app:*', '*']],
    ['repo:* (every repository)', 'repo:*'],
    ['repo:*:ref:refs/heads/main (main of every repository)', 'repo:*:ref:refs/heads/main'],
    ['project_path:*', 'project_path:*'],
  ])('REGRESSION: refuses an unscoped :sub — %s — exactly as synth does', (_name, sub) => {
    const out = messages({
      type: 'oidc',
      options: { issuer: 'https://token.actions.githubusercontent.com', conditionsLike: { 'token.actions.githubusercontent.com:sub': sub } },
    });
    expect(out.join()).toMatch(/matches every subject/);
  });

  it('accepts an owner-scoped wildcard sub', () => {
    expect(messages({
      type: 'oidc',
      options: { issuer: 'https://token.actions.githubusercontent.com', conditionsLike: { 'token.actions.githubusercontent.com:sub': 'repo:acme/*' } },
    })).toEqual([]);
  });
});

describe('findBroadRolePermissions', () => {
  it('returns nothing for empty / scoped options', async () => {
    const { findBroadRolePermissions } = await import('../src/validation/pipeline-schemas.js');
    expect(findBroadRolePermissions({})).toEqual([]);
    expect(findBroadRolePermissions({ policyStatements: [{ actions: ['logs:*'], resources: ['arn:aws:logs:*:*:log-group:/x:*'] }] })).toEqual([]);
  });
});

// A pipeline's description and keywords are returned on every list row; they
// were unbounded here while a template (which instantiates into a pipeline)
// caps them at 2000 characters and 50 keywords of 64.
describe('pipeline description / keywords bounds', () => {
  const create = (over: Record<string, unknown>) => PipelineCreateSchema.safeParse({ ...basePipeline({ plugin: { name: 'jest' } }), ...over });
  const update = (over: Record<string, unknown>) => PipelineUpdateSchema.safeParse(over);

  it.each([
    ['a description over 2000 characters', { description: 'd'.repeat(2001) }],
    ['more than 50 keywords', { keywords: Array.from({ length: 51 }, (_, i) => `k${i}`) }],
    ['a keyword over 64 characters', { keywords: ['k'.repeat(65)] }],
  ])('refuses %s on create and update', (_label, over) => {
    expect(create(over).success).toBe(false);
    expect(update(over).success).toBe(false);
  });

  it('accepts values at the bounds', () => {
    const over = { description: 'd'.repeat(2000), keywords: Array.from({ length: 50 }, () => 'k'.repeat(64)) };
    expect(create(over).success).toBe(true);
    expect(update(over).success).toBe(true);
  });
});

describe('StageSchema: each step label unique within its stage', () => {
  const withSteps = (steps: Array<Record<string, unknown>>) => ({
    project: 'demo',
    organization: 'acme',
    props: {
      project: 'demo',
      organization: 'acme',
      synth: { plugin: { name: 'cdk-synth' } },
      stages: [{ stageName: 'Security', steps }, { stageName: 'Other', steps: [{ plugin: { name: 'npm-audit' } }] }],
    },
  });

  it('refuses two steps sharing `<stage>/<alias ?? name>`, pointing at the second', () => {
    for (const steps of [
      [{ plugin: { name: 'npm-audit' } }, { plugin: { name: 'npm-audit' } }],
      [{ plugin: { name: 'snyk', alias: 'scan' } }, { plugin: { name: 'npm-audit', alias: 'scan' } }],
      [{ plugin: { name: 'npm-audit', alias: 'npm-audit' } }, { plugin: { name: 'npm-audit' } }],
    ]) {
      const result = PipelineCreateSchema.safeParse(withSteps(steps));
      expect(result.success).toBe(false);
      const issue = result.error!.issues.find((i) => /appears twice/.test(i.message));
      expect(issue?.path).toEqual(['props', 'stages', 0, 'steps', 1, 'plugin', 'alias']);
      expect(issue?.message).toMatch(/Security\/(npm-audit|scan)/);
    }
  });

  it('accepts the same plugin twice with distinct aliases, under another publisher, or in another stage', () => {
    expect(PipelineCreateSchema.safeParse(withSteps([
      { plugin: { name: 'npm-audit' } },
      { plugin: { name: 'npm-audit', alias: 'npm-audit-prod' } },
      { plugin: { name: 'npm-audit', publisher: 'acme' } },
    ])).success).toBe(true);
  });
});

describe('CodePipeline structural limits (stages per pipeline, steps per stage)', () => {
  const steps = (n: number) => Array.from({ length: n }, (_, i) => ({ plugin: { name: 'npm-audit', alias: `s${i}` } }));
  const withStages = (stages: unknown[]) => ({ ...basePipeline({ plugin: { name: 'x' } }), props: { ...basePipeline({ plugin: { name: 'x' } }).props, stages } });
  const issueAt = (body: unknown, path: string) => {
    const r = PipelineCreateSchema.safeParse(body);
    return r.success ? undefined : r.error.issues.find((i) => i.path.join('.') === path);
  };

  it(`accepts ${PIPELINE_MAX_STAGES} stages and ${PIPELINE_MAX_STEPS_PER_STAGE} steps in a stage`, () => {
    expect(PIPELINE_MAX_STAGES).toBe(45);
    expect(PIPELINE_MAX_STEPS_PER_STAGE).toBe(49);
    const stages = Array.from({ length: PIPELINE_MAX_STAGES }, (_, i) => ({ stageName: `S${i}`, steps: steps(1) }));
    expect(PipelineCreateSchema.safeParse(withStages(stages)).success).toBe(true);
    expect(PipelineCreateSchema.safeParse(withStages([{ stageName: 'Big', steps: steps(PIPELINE_MAX_STEPS_PER_STAGE) }])).success).toBe(true);
  });

  it('refuses one stage too many, naming the limit', () => {
    const stages = Array.from({ length: PIPELINE_MAX_STAGES + 1 }, (_, i) => ({ stageName: `S${i}`, steps: steps(1) }));
    expect(issueAt(withStages(stages), 'props.stages')?.message).toMatch(/at most 45 stages.*CodePipeline allows 50/);
  });

  it('refuses 51 steps in one stage, naming the limit', () => {
    expect(issueAt(withStages([{ stageName: 'Big', steps: steps(51) }]), 'props.stages.0.steps')?.message).toMatch(/at most 49 steps.*50 actions/);
  });
});
