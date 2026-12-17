// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The explanation against the build: what `explainBuiltStepEnv` says a step's
 * env is must be what `createCodeBuildStep` actually hands CDK — every name of
 * the project env and the action env, every plaintext value, every Secrets
 * Manager reference — for a CodeBuildStep and a ShellStep. The metadata reads
 * are the real ones; only the CDK constructs are captured.
 */

import { describe, expect, it, jest } from '@jest/globals';
import { apiCoreMock } from './helpers/mock-api-core.js';

const mockCodeBuildStep = jest.fn();
const mockShellStep = jest.fn();

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock());
jest.unstable_mockModule('aws-cdk-lib', () => ({
  Duration: Object.assign(class {}, { minutes: jest.fn((m: number) => ({ m })), seconds: jest.fn() }),
  SecretValue: { plainText: jest.fn((v: string) => v) },
  CustomResource: jest.fn(),
  RemovalPolicy: { DESTROY: 'DESTROY', RETAIN: 'RETAIN' },
  Stack: jest.fn(),
  Tags: { of: jest.fn(() => ({ add: jest.fn() })) },
  Token: { isUnresolved: jest.fn(() => false) },
}));
jest.unstable_mockModule('aws-cdk-lib/aws-codebuild', () => ({
  ComputeType: { SMALL: 'SMALL' },
  BuildEnvironmentVariableType: { PLAINTEXT: 'PLAINTEXT', SECRETS_MANAGER: 'SECRETS_MANAGER' },
  LinuxBuildImage: {},
  BuildSpec: { fromObject: jest.fn((o: unknown) => o) },
  Cache: {},
  LocalCacheMode: {},
}));
jest.unstable_mockModule('aws-cdk-lib/pipelines', () => ({ CodeBuildStep: mockCodeBuildStep, ShellStep: mockShellStep, ManualApprovalStep: jest.fn(), FileSet: class {} }));
jest.unstable_mockModule('aws-cdk-lib/aws-iam', () => ({ Effect: {}, PolicyStatement: class {} }));
jest.unstable_mockModule('constructs', () => ({ Construct: jest.fn() }));

const { createCodeBuildStep } = await import('../src/core/pipeline-helpers.js');
const { explainBuiltStepEnv } = await import('../src/core/step-plan.js');
const { SECURITY_REPORT_UPLOAD_ENV } = await import('../src/core/security-reports.js');

type EnvVar = { value: string; type?: string };
type Plugin = Record<string, unknown>;

const plugin = (over: Plugin = {}): Plugin => ({
  name: 'p',
  version: '1.0.0',
  pluginType: 'CodeBuildStep',
  buildType: 'metadata_only',
  commands: ['echo'],
  computeType: 'SMALL',
  metadata: { CATALOG: 'cat' },
  env: { P: 'plugin', SHARED: 'plugin' },
  secrets: [],
  ...over,
});

/** Build the step; return the env CDK receives, the action env winning over the project env. */
function built(p: Plugin, metadata: Record<string, unknown>, env: Record<string, string>): Map<string, EnvVar> {
  mockCodeBuildStep.mockClear();
  mockShellStep.mockClear();
  createCodeBuildStep({ id: 's', orgId: 'org-1', plugin: p, metadata, env, scope: undefined, defaultBuildImage: 'img', pipelineScope: { pipeline: {} } } as never);
  const out = new Map<string, EnvVar>();
  if (mockShellStep.mock.calls.length) {
    for (const [k, v] of Object.entries((mockShellStep.mock.calls[0]![1] as { env: Record<string, string> }).env)) out.set(k, { value: v });
    return out;
  }
  const props = mockCodeBuildStep.mock.calls[0]![1] as { env: Record<string, string>; buildEnvironment: { environmentVariables: Record<string, EnvVar> } };
  for (const [k, v] of Object.entries(props.buildEnvironment.environmentVariables)) out.set(k, v);
  for (const [k, v] of Object.entries(props.env)) out.set(k, { value: v });
  return out;
}

/** The explanation, without the pipeline-wide env (set by the pipeline's codeBuildDefaults, not by the step). */
function explained(p: Plugin, metadata: Record<string, unknown>, env: Record<string, string>) {
  return explainBuiltStepEnv({ plugin: p as never, metadata: metadata as never, env, orgId: 'org-1' }, 's')
    .filter((r) => !(r.setBy.length === 1 && r.setBy[0] === 'platform'));
}

function expectParity(p: Plugin, metadata: Record<string, unknown>, env: Record<string, string>): void {
  const actual = built(p, metadata, env);
  const rows = explained(p, metadata, env);
  expect(rows.map((r) => r.name).sort()).toEqual([...actual.keys()].sort());
  for (const r of rows) {
    const v = actual.get(r.name)!;
    const reference = v.type !== undefined && v.type !== 'PLAINTEXT';
    expect({ name: r.name, reference, value: reference ? '' : v.value }).toEqual({ name: r.name, reference: r.secret !== undefined, value: r.value });
  }
}

const METADATA_DOORS = {
  'SHARED': 'meta',
  'aws:cdk:pipelines:codebuildstep:buildenvironment': JSON.stringify({ environmentVariables: { OBJ: { value: 'obj' }, SHARED: { value: 'obj' }, SECRET_A: { value: 'redirect' } } }),
  'aws:cdk:codebuild:buildenvironment:environmentvariables': { KEY: { value: 'key' }, OBJ: { value: 'key' }, REF: { value: 'arn:x', type: 'SECRETS_MANAGER' } },
  'aws:cdk:pipelines:codebuildstep:env': { ACT: 'act', SECRET_B: 'plain' },
};

describe('explainBuiltStepEnv agrees with createCodeBuildStep', () => {
  it('a CodeBuildStep: plan env, every metadata door, required (not optional) secrets, the report key, the action env', () => {
    const p = plugin({ secrets: [{ name: 'SECRET_A', required: true }, { name: 'SECRET_B', required: true }, { name: 'OPT', required: false }] });
    expectParity(p, METADATA_DOORS, { STEP: 'step', [SECURITY_REPORT_UPLOAD_ENV]: 'true' });
  });

  it('a ShellStep (nothing promotes it): plan env, the shellstep:env door, the action env', () => {
    const p = plugin({ pluginType: 'ShellStep', secrets: [{ name: 'OPT', required: false }] });
    const metadata = { 'SHARED': 'meta', 'aws:cdk:pipelines:shellstep:env': { DOOR: 'door', SHARED: 'door' } };
    built(p, metadata, {});
    expect(mockShellStep).toHaveBeenCalledTimes(1);
    expectParity(p, metadata, { STEP: 'step' });
  });

  it('an action-env door\'s `type` is not a reference: the action env carries the value as plaintext', () => {
    const typed = { value: 'arn:secret', type: 'SECRETS_MANAGER' };
    expectParity(plugin(), { 'aws:cdk:pipelines:codebuildstep:env': { ACT: typed } }, {});
    const shell = plugin({ pluginType: 'ShellStep', secrets: [] });
    const metadata = { 'aws:cdk:pipelines:shellstep:env': { ACT: typed } };
    built(shell, metadata, {});
    expect(mockShellStep).toHaveBeenCalledTimes(1);
    expectParity(shell, metadata, {});
  });

  it('a ShellStep plugin whose image the build cannot resolve stays a ShellStep (nothing else promotes it)', () => {
    // No construct scope: the builder resolves no plugin image, so the image does not promote it.
    const p = plugin({ pluginType: 'ShellStep', buildType: 'build_image', imageDigest: `sha256:${'a'.repeat(64)}`, imageRepository: 'org-1/p', secrets: [] });
    built(p, {}, {});
    expect(mockShellStep).toHaveBeenCalledTimes(1);
    expect(mockCodeBuildStep).not.toHaveBeenCalled();
  });

  it('a ShellStep promoted by its metadata: the CodeBuildStep doors, not the shellstep one', () => {
    const p = plugin({ pluginType: 'ShellStep' });
    const metadata = { ...METADATA_DOORS, 'aws:cdk:pipelines:shellstep:env': { IGNORED: 'x' } };
    built(p, metadata, {});
    expect(mockCodeBuildStep).toHaveBeenCalledTimes(1);
    expectParity(p, metadata, {});
  });
});

// Found by the parity above: the builder itself mishandled two env doors.
describe('createCodeBuildStep — metadata env doors merge', () => {
  it('a ShellStep\'s shellstep:env merges, keeping the plan env and the execution id', () => {
    mockShellStep.mockClear();
    createCodeBuildStep({ id: 's', plugin: plugin({ pluginType: 'ShellStep', metadata: {} }), metadata: { 'aws:cdk:pipelines:shellstep:env': { X: 'm' } }, scope: undefined, defaultBuildImage: 'img', pipelineScope: { pipeline: {} } } as never);
    expect((mockShellStep.mock.calls[0]![1] as { env: unknown }).env).toEqual({ P: 'plugin', SHARED: 'plugin', X: 'm', PIPELINE_EXECUTION_ID: '#{codepipeline.PipelineExecutionId}' });
  });

  it('a JSON-string codebuild:buildenvironment:environmentvariables is read as its map', () => {
    mockCodeBuildStep.mockClear();
    createCodeBuildStep({ id: 's', plugin: plugin({ metadata: {} }), metadata: { 'aws:cdk:codebuild:buildenvironment:environmentvariables': '{"X":{"value":"m"}}' }, scope: undefined, defaultBuildImage: 'img', pipelineScope: { pipeline: {} } } as never);
    const vars = (mockCodeBuildStep.mock.calls[0]![1] as { buildEnvironment: { environmentVariables: Record<string, unknown> } }).buildEnvironment.environmentVariables;
    expect(vars).toEqual({ P: { value: 'plugin' }, SHARED: { value: 'plugin' }, X: { value: 'm' } });
  });
});
