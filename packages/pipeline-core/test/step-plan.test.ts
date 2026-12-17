// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The CDK-free step plan: the inputs, env and commands a plugin step runs with,
 * shared by the CodeBuild step builder and by anything that explains a step
 * (Ask). What Ask reads is imported from the package ROOT, so the test also pins
 * that the root exports it; the builder's own pieces come from the module.
 */

import { describe, expect, it, jest } from '@jest/globals';
import { apiCoreMock } from './helpers/mock-api-core.js';

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock());

const {
  buildStepCommands, builtStepKind, builtStepTimeoutMinutes, explainBuiltStepEnv, stepCommandOverrideKeys, stepMetadataOverrideKeys, stepPlanInputs,
  SECURITY_REPORT_KEY_ENV, SECURITY_REPORT_UPLOAD_ENV, STEP_BOOTSTRAP_CMD,
} = await import('../src/index.js');
const { STEP_METADATA_NAMESPACE, stepMetadataKey } = await import('../src/core/metadata-config.js');
const {
  buildStepEnv, PIPELINE_DEFAULT_ENV, pipelineDefaultEnv, requiredStepSecrets, STEP_ACTION_ENV, stepOutputDirectory, stepUploadsReports,
} = await import('../src/core/step-plan.js');

/** The explained rows by name. */
const byName = (rows: Array<{ name: string }>) => Object.fromEntries(rows.map((r) => [r.name, r]));
/** The rows a step sets itself (not the pipeline-wide platform env alone). */
const stepRows = <R extends { setBy: string[] }>(rows: R[]) => rows.filter((r) => !(r.setBy.length === 1 && r.setBy[0] === 'platform'));
const PLATFORM_NAMES = Object.keys(PIPELINE_DEFAULT_ENV);
/** Metadata as pipelines write it (objects and lists, which MetaDataType does not type). */
const md = (o: Record<string, unknown>) => o as never;

describe('buildStepEnv', () => {
  it('merges plugin env, then non-CDK metadata, then the step env (last wins)', () => {
    const env = buildStepEnv(
      { env: { A: 'plugin', B: 'plugin', C: 'plugin' } },
      { 'B': 'meta', 'aws:cdk:codebuild:timeout': 30, 'N': 3 },
      { C: 'step', D: 'step' },
    );
    expect(env).toEqual({ A: 'plugin', B: 'meta', C: 'step', N: '3', D: 'step' });
  });

  it('handles no plugin env and no step env', () => {
    expect(buildStepEnv({}, {})).toEqual({});
  });
});

describe('buildStepCommands', () => {
  it('orders install and build commands around the plugin commands, each after the bootstrap', () => {
    const plan = buildStepCommands(
      { installCommands: ['plugin-install'], commands: ['plugin-build'] },
      { preInstallCommands: ['pre-install'], postInstallCommands: ['post-install'], preCommands: ['pre'], postCommands: ['post'] },
    );
    expect(plan.installCommands).toEqual([STEP_BOOTSTRAP_CMD, 'pre-install', 'plugin-install', 'post-install']);
    expect(plan.commands).toEqual([STEP_BOOTSTRAP_CMD, 'pre', 'plugin-build', 'post']);
  });

  it('wraps only the build commands for failureBehavior', () => {
    const plan = buildStepCommands({ installCommands: ['i'], commands: ['b'] }, undefined, 'ignore');
    expect(plan.installCommands).toEqual([STEP_BOOTSTRAP_CMD, 'i']);
    expect(plan.commands[0]).toBe(STEP_BOOTSTRAP_CMD);
    expect(plan.commands.slice(1)).not.toEqual(['b']);
    expect(plan.commands.slice(1).join('\n')).toContain('b');
  });

  it('an exemption gate wraps the build commands instead of failureBehavior', () => {
    const plan = buildStepCommands({ commands: ['scan'] }, undefined, 'fail', { id: 'ex-1', expiresAt: '2030-01-01T00:00:00Z' });
    expect(plan.commands.slice(1).join('\n')).toContain('ex-1');
  });

  it('a plugin with an output directory creates it first in install, before the pipeline\'s pre-install commands', () => {
    const plan = buildStepCommands({ primaryOutputDirectory: 'trivy-reports', installCommands: ['i'] }, { preInstallCommands: ['pre-install'] });
    expect(plan.installCommands).toEqual([STEP_BOOTSTRAP_CMD, 'mkdir -p "trivy-reports" && touch "trivy-reports/.gitkeep"', 'pre-install', 'i']);
    expect(plan.commands).toEqual([STEP_BOOTSTRAP_CMD]);
  });

  it.each([['a glob (the whole workspace)', '**/*'], ['the workspace itself', '.'], ['none', null], ['empty', '']])(
    'creates no output directory for %s', (_label, dir) => {
      expect(buildStepCommands({ primaryOutputDirectory: dir }).installCommands).toEqual([STEP_BOOTSTRAP_CMD]);
    });

  it('a plugin without commands still gets the bootstrap', () => {
    expect(buildStepCommands({})).toEqual({ installCommands: [STEP_BOOTSTRAP_CMD], commands: [STEP_BOOTSTRAP_CMD] });
  });
});

describe('stepOutputDirectory — the CodeBuild artifact base-directory', () => {
  it('turns a glob into the workspace root', () => {
    expect(stepOutputDirectory('**/*')).toBe('.');
    expect(stepOutputDirectory('build/*')).toBe('.');
    expect(stepOutputDirectory('out?')).toBe('.');
  });

  it('keeps a plain directory and passes "no directory" through', () => {
    expect(stepOutputDirectory('trivy-reports')).toBe('trivy-reports');
    expect(stepOutputDirectory('.')).toBe('.');
    expect(stepOutputDirectory(null)).toBeUndefined();
    expect(stepOutputDirectory(undefined)).toBeUndefined();
    expect(stepOutputDirectory('')).toBeUndefined();
  });
});

describe('explainBuiltStepEnv — the plan layers', () => {
  it('lists every source that set a name, in merge order, with the winning value', () => {
    const rows = stepRows(explainBuiltStepEnv({
      plugin: { env: { A: 'plugin', B: 'plugin', C: 'plugin' }, buildType: 'metadata_only' },
      metadata: { 'B': 'meta', 'C': 'meta', 'aws:cdk:codebuild:timeout': 30 },
      env: { C: 'step', D: 'step' },
    }));
    expect(rows).toEqual([
      { name: 'A', value: 'plugin', setBy: ['plugin'] },
      { name: 'B', value: 'meta', setBy: ['plugin', 'metadata'], metadataKey: 'B' },
      { name: 'C', value: 'step', setBy: ['plugin', 'metadata', 'step'] },
      { name: 'D', value: 'step', setBy: ['step'] },
      { name: 'PIPELINE_EXECUTION_ID', value: STEP_ACTION_ENV.PIPELINE_EXECUTION_ID, setBy: ['build'] },
    ]);
  });

  it('agrees with buildStepEnv on every plan value', () => {
    const plugin = { env: { X: '1', Y: '2' }, metadata: { W: 'cat' } };
    const metadata = { Y: 'm', Z: true };
    const custom = { X: 's' };
    const env = buildStepEnv(plugin, { ...plugin.metadata, ...metadata }, custom);
    const explained = explainBuiltStepEnv({ plugin: { ...plugin, buildType: 'metadata_only' }, metadata, env: custom })
      .filter((r) => !['platform', 'build'].includes(r.setBy.at(-1)!));
    expect(Object.fromEntries(explained.map((r) => [r.name, r.value]))).toEqual(env);
  });
});

// What the step builder (createCodeBuildStep) adds on top of the plan's env:
// the required Secrets Manager secrets, the report-upload key when the step opts
// in, and the action env. pipeline-helpers builds from these same exports.
describe('the env the step builder adds', () => {
  it('names the action env every step gets', () => {
    expect(STEP_ACTION_ENV).toEqual({ PIPELINE_EXECUTION_ID: '#{codepipeline.PipelineExecutionId}' });
  });

  it('injects only REQUIRED secrets, and the report key only when the step opts in', () => {
    expect(requiredStepSecrets({ secrets: [{ name: 'A', required: true }, { name: 'B', required: false }] })).toEqual([{ name: 'A', required: true }]);
    expect(requiredStepSecrets({})).toEqual([]);
    expect(stepUploadsReports({ [SECURITY_REPORT_UPLOAD_ENV]: 'true' })).toBe(true);
    expect(stepUploadsReports({ [SECURITY_REPORT_UPLOAD_ENV]: 'yes' })).toBe(false);
    expect(SECURITY_REPORT_KEY_ENV).toBe('PB_SECURITY_REPORT_KEY');
  });

  it('explains the built env: plan layers, then secrets (never a value, each saying whose), then the action env', () => {
    const rows = stepRows(explainBuiltStepEnv({
      plugin: { env: { TOKEN: 'plugin-default', PIPELINE_EXECUTION_ID: 'x' }, secrets: [{ name: 'TOKEN', required: true }, { name: 'OPT', required: false }] },
      env: { [SECURITY_REPORT_UPLOAD_ENV]: 'true' },
    }));
    expect(rows).toEqual([
      { name: 'TOKEN', value: '', setBy: ['plugin', 'secret'], secret: 'plugin-secret' },
      { name: 'PIPELINE_EXECUTION_ID', value: '#{codepipeline.PipelineExecutionId}', setBy: ['plugin', 'build'] },
      { name: SECURITY_REPORT_UPLOAD_ENV, value: 'true', setBy: ['step'] },
      { name: SECURITY_REPORT_KEY_ENV, value: '', setBy: ['secret'], secret: 'report-key' },
    ]);
  });

  it('adds no report key without the opt-in; a manual approval step has no env', () => {
    expect(stepRows(explainBuiltStepEnv({ plugin: {} })).map((r) => r.name)).toEqual(['PIPELINE_EXECUTION_ID']);
    expect(explainBuiltStepEnv({ plugin: { pluginType: 'ManualApprovalStep', env: { A: 'a' } } })).toEqual([]);
  });
});

// P1: the pipeline-wide env every CodeBuild project inherits, and the metadata
// doors that override the plan's env in the built step.
describe('explainBuiltStepEnv — the pipeline-wide env and the metadata env doors', () => {
  it('lists the pipeline-wide env first (values never read here), and a step value wins over it', () => {
    const rows = byName(explainBuiltStepEnv({ plugin: { env: { PIPELINE_ID: 'mine' } } }));
    expect(rows.PLATFORM_BASE_URL).toEqual({ name: 'PLATFORM_BASE_URL', value: '', setBy: ['platform'] });
    expect(rows.PB_IMAGE_REGISTRY).toMatchObject({ setBy: ['platform'], when: expect.stringMatching(/registry/) });
    expect(rows.PIPELINE_ID).toEqual({ name: 'PIPELINE_ID', value: 'mine', setBy: ['platform', 'plugin'] });
  });

  it('pipelineDefaultEnv sets only the described names that have a value', () => {
    expect(pipelineDefaultEnv({ PLATFORM_BASE_URL: 'https://p', PIPELINE_ID: undefined, PLATFORM_SECRET_NAME: '' })).toEqual({ PLATFORM_BASE_URL: { value: 'https://p' } });
    const all = Object.fromEntries(PLATFORM_NAMES.map((n) => [n, 'v']));
    expect(Object.keys(pipelineDefaultEnv(all))).toEqual(PLATFORM_NAMES);
  });

  it('a codebuild:buildenvironment:environmentvariables value replaces the plan value (the finding\'s case)', () => {
    const rows = byName(explainBuiltStepEnv({ plugin: { env: { A: 'p' } }, metadata: md({ 'aws:cdk:codebuild:buildenvironment:environmentvariables': { A: { value: 'm' } } }) }));
    expect(rows.A).toEqual({ name: 'A', value: 'm', setBy: ['plugin', 'metadata-env'], metadataKey: 'aws:cdk:codebuild:buildenvironment:environmentvariables' });
  });

  it('applies the CodeBuildStep doors in build order: buildenvironment object, the key, secrets, then codebuildstep:env over all but the action env', () => {
    const rows = byName(explainBuiltStepEnv({
      plugin: { env: { A: 'p', B: 'p', S: 'p' }, secrets: [{ name: 'S', required: true }, { name: 'T', required: true }] },
      metadata: md({
        'aws:cdk:pipelines:codebuildstep:buildenvironment': JSON.stringify({ environmentVariables: { A: { value: 'obj' }, B: { value: 'obj' }, S: { value: 'redirect' } } }),
        'aws:cdk:codebuild:buildenvironment:environmentvariables': { B: { value: 'key' }, REF: { value: 'arn:x', type: 'SECRETS_MANAGER' } },
        'aws:cdk:pipelines:codebuildstep:env': { T: 'plain', PIPELINE_EXECUTION_ID: 'nope' },
      }),
    }));
    expect(rows.A).toMatchObject({ value: 'obj', setBy: ['plugin', 'metadata-env'], metadataKey: 'aws:cdk:pipelines:codebuildstep:buildenvironment' });
    expect(rows.B).toMatchObject({ value: 'key', setBy: ['plugin', 'metadata-env', 'metadata-env'], metadataKey: 'aws:cdk:codebuild:buildenvironment:environmentvariables' });
    // A required secret is injected after the project doors: metadata cannot redirect it.
    expect(rows.S).toEqual({ name: 'S', value: '', setBy: ['plugin', 'metadata-env', 'secret'], secret: 'plugin-secret' });
    expect(rows.REF).toEqual({ name: 'REF', value: '', setBy: ['metadata-env'], metadataKey: 'aws:cdk:codebuild:buildenvironment:environmentvariables', secret: 'metadata-reference' });
    // The action env overrides the project env, a secret included.
    expect(rows.T).toEqual({ name: 'T', value: 'plain', setBy: ['secret', 'metadata-env'], metadataKey: 'aws:cdk:pipelines:codebuildstep:env' });
    expect(rows.PIPELINE_EXECUTION_ID).toMatchObject({ value: STEP_ACTION_ENV.PIPELINE_EXECUTION_ID, setBy: ['metadata-env', 'build'] });
  });

  it('a ShellStep reads only shellstep:env, and a codebuildstep door makes it a CodeBuildStep', () => {
    const shell = { pluginType: 'ShellStep', buildType: 'metadata_only', env: { A: 'p' } };
    const rows = byName(explainBuiltStepEnv({ plugin: shell, metadata: md({ 'aws:cdk:pipelines:shellstep:env': { A: 's' } }) }));
    expect(rows.A).toMatchObject({ value: 's', setBy: ['plugin', 'metadata-env'], metadataKey: 'aws:cdk:pipelines:shellstep:env' });
    expect(builtStepKind({ plugin: shell })).toBe('shell');
    const promoted = { plugin: shell, metadata: md({ 'aws:cdk:pipelines:codebuildstep:env': { A: 'c' }, 'aws:cdk:pipelines:shellstep:env': { A: 's' } }) };
    expect(builtStepKind(promoted)).toBe('codebuild');
    expect(byName(explainBuiltStepEnv(promoted)).A).toMatchObject({ value: 'c', metadataKey: 'aws:cdk:pipelines:codebuildstep:env' });
  });

  it('refuses a door that is not a JSON object, as the build does', () => {
    expect(() => explainBuiltStepEnv({ plugin: {}, metadata: { 'aws:cdk:pipelines:codebuildstep:env': 'not json' } })).toThrow(/must be a JSON object/);
  });
});

describe('the built step: kind, command overrides, timeout', () => {
  const shell = { pluginType: 'ShellStep', buildType: 'metadata_only', name: 'p', version: '1' };
  it.each([
    ['its own image', { plugin: { ...shell, buildType: 'build_image' } }],
    ['a required secret', { plugin: { ...shell, secrets: [{ name: 'S', required: true }] } }],
    ['the report opt-in', { plugin: shell, env: { [SECURITY_REPORT_UPLOAD_ENV]: 'true' } }],
    ['a timeout', { plugin: shell, timeout: 10 }],
    ['a step network', { plugin: shell, network: { type: 'vpcId', options: { vpcId: 'vpc-1' } } }],
    ['ec2:network metadata', { plugin: shell, metadata: { 'aws:cdk:ec2:network:vpcid': 'vpc-1' } }],
    ['build-environment metadata', { plugin: shell, metadata: { 'aws:cdk:codebuild:buildenvironment:privileged': true } }],
  ])('a ShellStep plugin is built as a CodeBuildStep for %s', (_label, step) => {
    expect(builtStepKind(step as never)).toBe('codebuild');
  });

  it('without an org no secret can be named, so secrets alone do not promote (the builder passes its orgId)', () => {
    expect(builtStepKind({ plugin: { ...shell, secrets: [{ name: 'S', required: true }] }, orgId: null })).toBe('shell');
  });

  it('names only the command-replacing keys of the step\'s own path', () => {
    const metadata = md({ 'aws:cdk:pipelines:shellstep:commands': ['s'], 'aws:cdk:pipelines:codebuildstep:installcommands': ['c'] });
    expect(stepCommandOverrideKeys({ plugin: { pluginType: 'CodeBuildStep' }, metadata })).toEqual(['aws:cdk:pipelines:codebuildstep:installcommands']);
    expect(stepCommandOverrideKeys({ plugin: { ...shell, metadata: md({ 'aws:cdk:pipelines:shellstep:commands': ['s'] }) } })).toEqual(['aws:cdk:pipelines:shellstep:commands']);
    expect(stepCommandOverrideKeys({ plugin: { pluginType: 'ManualApprovalStep' }, metadata })).toEqual([]);
  });

  it('a metadata timeout replaces the programmatic one; a ShellStep has none', () => {
    expect(builtStepTimeoutMinutes({ plugin: {}, timeout: 20 })).toBe(20);
    expect(builtStepTimeoutMinutes({ plugin: {}, timeout: 20, metadata: { 'aws:cdk:pipelines:codebuildstep:timeout': '90' } })).toBe(90);
    expect(builtStepTimeoutMinutes({ plugin: shell })).toBeUndefined();
  });

  it('lists the aws:cdk:* keys the built step carries, the plugin\'s and the pipeline\'s', () => {
    expect(stepMetadataOverrideKeys({ plugin: { metadata: md({ 'aws:cdk:pipelines:codebuildstep:cache': '{}', 'P': 'p' }) }, metadata: md({ 'aws:cdk:codebuild:buildenvironment:privileged': true, 'M': 'm' }) }))
      .toEqual(['aws:cdk:pipelines:codebuildstep:cache', 'aws:cdk:codebuild:buildenvironment:privileged']);
  });

  it('builds metadata keys as the builder reads them', () => {
    expect(stepMetadataKey(STEP_METADATA_NAMESPACE.CODE_BUILD_STEP, 'installCommands')).toBe('aws:cdk:pipelines:codebuildstep:installcommands');
  });
});

// P3: the step's inputs from the pipeline, one derivation for synth and Ask.
describe('stepPlanInputs', () => {
  const inherited = { G: 'global', D: 'defaults' };
  it('a stage step: inherited ← plugin-ref metadata ← step metadata; failureBehavior and timeout step, else plugin', () => {
    const plan = stepPlanInputs(inherited, {
      stage: {
        plugin: { metadata: { D: 'ref', R: 'ref' } },
        metadata: { R: 'step' },
        env: { E: 'e', N: 3 },
        preCommands: ['pre', 7],
        failureBehavior: 'warn',
      },
    }, { category: 'build', failureBehavior: 'fail', timeout: 30 });
    expect(plan).toEqual({
      metadata: { G: 'global', D: 'ref', R: 'step' },
      customization: { preInstallCommands: undefined, postInstallCommands: undefined, preCommands: ['pre', '7'], postCommands: undefined, env: { E: 'e', N: '3' } },
      authoredFailureBehavior: 'warn',
      failureBehavior: 'warn',
      timeout: 30,
    });
  });

  // Stored pipeline JSON is not typed: a scalar is the string CodeBuild reads,
  // anything else stops the synth naming the step (never silently dropped).
  it('reads scalars as the strings the build runs with, and a numeric-string timeout as minutes', () => {
    const plan = stepPlanInputs({}, { stage: { env: { PORT: 8080, ON: true, NONE: null }, postCommands: ['a', 1], timeout: '30' } }, {}, 'Build/x');
    expect(plan.customization.env).toEqual({ PORT: '8080', ON: 'true' });
    expect(plan.customization.postCommands).toEqual(['a', '1']);
    expect(plan.timeout).toBe(30);
  });

  it('a blank timeout string is no timeout, not zero minutes', () => {
    expect(stepPlanInputs({}, { stage: { timeout: '   ' } }, { timeout: 45 }, 'Build/x').timeout).toBe(45);
  });

  it.each([
    ['an env value that is an object', { env: { A: { x: 1 } } }, /Build\/x.*env\.A/],
    ['env that is not an object', { env: ['A'] }, /Build\/x.*env/],
    ['a command that is an object', { preCommands: [{ run: 'x' }] }, /Build\/x.*preCommands/],
    ['commands that are not a list', { postInstallCommands: 'npm ci' }, /Build\/x.*postInstallCommands/],
    ['a timeout that is not a number', { timeout: 'soon' }, /Build\/x.*timeout/],
    ['a negative timeout', { timeout: '-5' }, /Build\/x.*timeout/],
    ['an unknown failureBehavior', { failureBehavior: 'WARN' }, /Build\/x.*failureBehavior/],
  ])('refuses %s, naming the step', (_label, stage, message) => {
    expect(() => stepPlanInputs({}, { stage }, {}, 'Build/x')).toThrow(message);
  });

  it('a fail-only category runs as fail whatever was authored', () => {
    expect(stepPlanInputs({}, { stage: { failureBehavior: 'ignore' } }, { category: 'security' }).failureBehavior).toBe('fail');
  });

  it('the synth step: inherited ← synth metadata, its customization and network; no failureBehavior or timeout', () => {
    const plan = stepPlanInputs(inherited, { synth: { metadata: { S: 's' }, env: { CDK: 'prod' }, network: { type: 'vpcId' } } }, { failureBehavior: 'warn', timeout: 30 });
    expect(plan).toEqual({
      metadata: { G: 'global', D: 'defaults', S: 's' },
      customization: { preInstallCommands: undefined, postInstallCommands: undefined, preCommands: undefined, postCommands: undefined, env: { CDK: 'prod' } },
      network: { type: 'vpcId' },
    });
  });
});
