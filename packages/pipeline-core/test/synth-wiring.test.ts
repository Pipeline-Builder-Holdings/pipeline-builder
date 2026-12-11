// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Synth wiring, asserted against the real synthesized template: per-plugin
 * rows (pluginType, output directory, …) are set per test, the rest of
 * PipelineBuilder → StageBuilder → createCodeBuildStep runs for real.
 */

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { App, Stack } from 'aws-cdk-lib';
import { Annotations, Match, Template } from 'aws-cdk-lib/assertions';
import { TEST_REGISTRY, bootstrapFixture } from './helpers/bootstrap-fixture.js';
import { apiCoreMock } from './helpers/mock-api-core.js';
import type { BuilderProps } from '../src/pipeline/pipeline-builder.js';

jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock());

/** Per-test overrides of a plugin row, by plugin name. */
const rowOverrides = new Map<string, Record<string, unknown>>();

jest.unstable_mockModule('../src/pipeline/plugin-lookup.js', async () => {
  const row = (name: string) => ({
    id: `id-${name}`,
    orgId: 'org-a',
    name,
    version: '1.0.0',
    metadata: {},
    pluginType: 'CodeBuildStep',
    computeType: 'SMALL',
    timeout: null,
    failureBehavior: 'fail',
    secrets: [],
    primaryOutputDirectory: name === 'cdk-synth' ? 'cdk.out' : null,
    env: {},
    buildArgs: {},
    installCommands: [],
    commands: [`echo ${name}`],
    buildType: 'metadata_only',
    imageDigest: null,
    category: 'unknown',
    ...(rowOverrides.get(name) ?? {}),
  });
  class PluginLookup {
    plugin(ref: { name: string }) { return row(ref.name); }
    bootstrap() { return row('cdk-synth'); }
  }
  return { PluginLookup };
});

const { PipelineBuilder } = await import('../src/pipeline/pipeline-builder.js');

function synth(props: Partial<BuilderProps>): Template {
  const stack = new Stack(new App(), 'PbWiringStack');
  new PipelineBuilder(stack, 'Pb', {
    project: 'shop',
    organization: 'acme',
    orgId: 'org-a',
    registry: TEST_REGISTRY,
    resolvedBootstrap: bootstrapFixture(),
    resolvedPlugins: { 'cdk-synth-alias': {} } as never,
    synth: {
      source: { type: 'github', options: { repo: 'acme/shop', branch: 'main' } },
      plugin: { name: 'cdk-synth' },
    },
    ...props,
  } as BuilderProps);
  return Template.fromStack(stack);
}

/** The CodeBuild project whose buildspec runs `echo <name>`. */
function projectFor(template: Template, name: string): any {
  const projects = Object.values(template.findResources('AWS::CodeBuild::Project')) as any[];
  const p = projects.find((pr) => JSON.stringify(pr.Properties.Source?.BuildSpec ?? '').includes(`echo ${name}`));
  if (!p) throw new Error(`no project runs "echo ${name}"`);
  return p;
}

function buildSpecOf(project: any): any {
  return JSON.parse(project.Properties.Source.BuildSpec);
}

beforeEach(() => rowOverrides.clear());

const BUILD_DIST = { stageName: 'Build', stageAlias: 'Build-alias', pluginName: 'build', pluginAlias: 'build-alias', outputDirectory: 'dist' };

describe('ShellStep plugins', () => {
  it('REGRESSION: registers a ShellStep output so a later step can take it as inputArtifact', () => {
    rowOverrides.set('build', { pluginType: 'ShellStep', primaryOutputDirectory: 'dist' });
    const t = synth({
      stages: [
        { stageName: 'Build', steps: [{ plugin: { name: 'build' } }] },
        { stageName: 'Test', steps: [{ plugin: { name: 'test' }, inputArtifact: BUILD_DIST }] },
      ],
    });
    // The build step publishes `dist` as an artifact the test step reads.
    const buildSpec = buildSpecOf(projectFor(t, 'build'));
    expect(buildSpec.artifacts?.['base-directory']).toBe('dist');
  });

  it('REGRESSION: hands a ShellStep its additional input artifacts', () => {
    rowOverrides.set('build', { primaryOutputDirectory: 'dist' });
    rowOverrides.set('test', { pluginType: 'ShellStep' });
    const t = synth({
      stages: [
        { stageName: 'Build', steps: [{ plugin: { name: 'build' } }] },
        { stageName: 'Test', steps: [{ plugin: { name: 'test' }, additionalInputArtifacts: [{ artifact: BUILD_DIST, directory: 'extra' }] }] },
      ],
    });
    const install = JSON.stringify(buildSpecOf(projectFor(t, 'test')).phases.install.commands);
    expect(install).toContain("'extra'");
  });

  it('REGRESSION: promotes a ShellStep with a timeout so the timeout applies', () => {
    rowOverrides.set('test', { pluginType: 'ShellStep' });
    const t = synth({ stages: [{ stageName: 'Test', steps: [{ plugin: { name: 'test' }, timeout: 15 }] }] });
    expect(projectFor(t, 'test').Properties.TimeoutInMinutes).toBe(15);
  });

  it('REGRESSION: promotes a ShellStep with build-environment metadata so it applies', () => {
    rowOverrides.set('test', { pluginType: 'ShellStep' });
    const t = synth({
      stages: [{ stageName: 'Test', steps: [{ plugin: { name: 'test' }, metadata: { 'aws:cdk:codebuild:buildenvironment:privileged': 'true' } as never }] }],
    });
    expect(projectFor(t, 'test').Properties.Environment.PrivilegedMode).toBe(true);
  });
});

describe('codebuildstep metadata (tenant JSON, never CDK objects)', () => {
  const withMeta = (metadata: Record<string, unknown>) => synth({
    stages: [{ stageName: 'Build', steps: [{ plugin: { name: 'build' }, metadata: metadata as never }] }],
  });

  it.each([[30], ['30']])('REGRESSION: a metadata timeout of %j minutes synthesizes (was a toMinutes crash)', (timeout) => {
    const t = withMeta({ 'aws:cdk:pipelines:codebuildstep:timeout': timeout });
    expect(projectFor(t, 'build').Properties.TimeoutInMinutes).toBe(30);
  });

  it('refuses a metadata timeout that is not a whole number of minutes', () => {
    expect(() => withMeta({ 'aws:cdk:pipelines:codebuildstep:timeout': 'soon' })).toThrow(/timeout must be a positive whole number/);
  });

  it.each([
    [{ cache: { paths: ['/root/.npm/**/*'] } }],
    [JSON.stringify({ cache: { paths: ['/root/.npm/**/*'] } })],
  ])('REGRESSION: a metadata partialBuildSpec merges and keeps the /bin/sh pin (%#)', (spec) => {
    const t = withMeta({ 'aws:cdk:pipelines:codebuildstep:partialbuildspec': spec });
    const bs = buildSpecOf(projectFor(t, 'build'));
    expect(bs.cache).toEqual({ paths: ['/root/.npm/**/*'] });
    expect(bs.env.shell).toBe('/bin/sh');
  });

  it.each([
    [{ type: 'local', modes: ['LOCAL_SOURCE_CACHE'] }],
    [JSON.stringify({ type: 'local', modes: ['LOCAL_SOURCE_CACHE'] })],
  ])('REGRESSION: a metadata local cache synthesizes (was a _bind crash) (%#)', (cache) => {
    const t = withMeta({ 'aws:cdk:pipelines:codebuildstep:cache': cache });
    expect(projectFor(t, 'build').Properties.Cache).toEqual({ Type: 'LOCAL', Modes: ['LOCAL_SOURCE_CACHE'] });
  });

  it('a metadata s3 cache points the project at that bucket', () => {
    const t = withMeta({ 'aws:cdk:pipelines:codebuildstep:cache': { type: 's3', bucketName: 'build-cache', prefix: 'npm' } });
    expect(projectFor(t, 'build').Properties.Cache).toEqual({ Type: 'S3', Location: 'build-cache/npm' });
  });

  it('refuses an unknown cache type', () => {
    expect(() => withMeta({ 'aws:cdk:pipelines:codebuildstep:cache': { type: 'disk' } })).toThrow(/cache.type must be/);
  });

  it('REGRESSION: a metadata buildEnvironment object merges instead of dropping secrets, env and image', () => {
    rowOverrides.set('build', { secrets: [{ name: 'NPM_TOKEN', required: true }], env: { LOG_LEVEL: 'debug' } });
    const t = withMeta({ 'aws:cdk:pipelines:codebuildstep:buildenvironment': { computeType: 'LARGE' } });
    const env = projectFor(t, 'build').Properties.Environment;
    expect(env.ComputeType).toBe('BUILD_GENERAL1_LARGE');
    const vars = Object.fromEntries(env.EnvironmentVariables.map((v: any) => [v.Name, v]));
    expect(vars.NPM_TOKEN).toEqual({ Name: 'NPM_TOKEN', Type: 'SECRETS_MANAGER', Value: 'pipeline-builder/org-a/NPM_TOKEN' });
    expect(vars.LOG_LEVEL.Value).toBe('debug');
  });

  it.each([
    [{ 'aws:cdk:codebuild:buildenvironment:buildimage': 'node:20' }],
    [{ 'aws:cdk:pipelines:codebuildstep:buildenvironment': { buildImage: 'node:20' } }],
    // A JSON object is just as unpinned as a string: no metadata form can name a verified image.
    [{ 'aws:cdk:codebuild:buildenvironment:buildimage': { imageId: 'node:20' } }],
    [{ 'aws:cdk:pipelines:codebuildstep:buildenvironment': { buildImage: { imageId: 'node:20', type: 'LINUX_CONTAINER' } } }],
  ])('REGRESSION: refuses any buildImage from metadata (a step runs only on a signed, digest-pinned image) (%#)', (metadata) => {
    expect(() => withMeta(metadata)).toThrow(/metadata cannot set buildImage/);
  });

  it('REGRESSION: an object-valued metadata env var is exported as JSON, not "[object Object]"', () => {
    const t = withMeta({ HELM_VALUES: { replicas: 2 } });
    const vars = projectFor(t, 'build').Properties.Environment.EnvironmentVariables;
    expect(vars).toContainEqual({ Name: 'HELM_VALUES', Type: 'PLAINTEXT', Value: '{"replicas":2}' });
  });
});

describe('synth.metadata stays on the synth step', () => {
  it('REGRESSION: synth-step metadata does not reach stage steps', () => {
    const t = synth({
      global: { SHARED: 'yes' },
      synth: {
        source: { type: 'github', options: { repo: 'acme/shop', branch: 'main' } },
        plugin: { name: 'cdk-synth' },
        metadata: {
          'aws:cdk:codebuild:buildenvironment:privileged': true,
          'SYNTH_ONLY': 'yes',
        },
      },
      stages: [{ stageName: 'Build', steps: [{ plugin: { name: 'build' } }] }],
    } as Partial<BuilderProps>);
    const build = projectFor(t, 'build').Properties.Environment;
    expect(build.PrivilegedMode).toBe(false);
    const names = build.EnvironmentVariables.map((v: any) => v.Name);
    expect(names).toContain('SHARED');
    expect(names).not.toContain('SYNTH_ONLY');
    // ...and the synth step itself still gets it.
    const synthEnv = projectFor(t, 'cdk-synth').Properties.Environment;
    expect(synthEnv.PrivilegedMode).toBe(true);
    expect(synthEnv.EnvironmentVariables.map((v: any) => v.Name)).toContain('SYNTH_ONLY');
  });
});

describe('stage step inputs', () => {
  it('REGRESSION: refuses two additional inputs mounted at the same directory (one was silently dropped)', () => {
    rowOverrides.set('a', { primaryOutputDirectory: 'dist' });
    rowOverrides.set('b', { primaryOutputDirectory: 'dist' });
    const key = (n: string) => ({ ...BUILD_DIST, pluginName: n, pluginAlias: `${n}-alias` });
    expect(() => synth({
      stages: [
        { stageName: 'Build', steps: [{ plugin: { name: 'a' } }, { plugin: { name: 'b' } }] },
        { stageName: 'Test', steps: [{ plugin: { name: 'test' }, additionalInputArtifacts: [{ artifact: key('a') }, { artifact: key('b') }] }] },
      ],
    })).toThrow(/mounts two additional input artifacts at "dist"/);
  });
});

describe('docs/cdk-usage.md "Artifact Passing Between Steps" example', () => {
  const stages = (stageAlias: string) => [
    { stageName: 'Build', steps: [{ plugin: { name: 'nodejs', alias: 'build-app' } }] },
    {
      stageName: 'Deploy',
      steps: [{
        plugin: { name: 'cdk-deploy' },
        inputArtifact: { stageName: 'Build', stageAlias, pluginName: 'nodejs', pluginAlias: 'build-app', outputDirectory: 'dist' },
      }],
    },
  ];

  it('the stage segment is `<stageName>-alias` for a stage without an alias', () => {
    rowOverrides.set('nodejs', { primaryOutputDirectory: 'dist' });
    expect(() => synth({ stages: stages('Build') })).toThrow(/No artifact registered for "Build:Build:nodejs:build-app:dist"/);
    expect(() => synth({ stages: stages('Build-alias') })).not.toThrow();
  });
});

describe('pipeline name', () => {
  it('REGRESSION: a blank pipelineName falls back to the default name (CodePipeline refused "")', () => {
    const t = synth({ pipelineName: '' } as Partial<BuilderProps>);
    const names = Object.values(t.findResources('AWS::CodePipeline::Pipeline')).map((p: any) => p.Properties.Name);
    expect(names).toEqual([expect.stringMatching(/acme.*shop|shop.*acme/)]);
  });
});

describe('scan-step exemptions (PipelineBuilder → StageBuilder → the step build)', () => {
  const future = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString();
  const exemption = (over: Record<string, unknown> = {}) => ({
    id: 'ex-1',
    stepKey: 'Security/scan',
    plugin: 'npm-audit',
    pluginName: 'npm-audit',
    pluginVersion: '1.0.0',
    pluginDigest: null,
    expiresAt: future,
    requestedBy: 'u-req',
    approvedBy: 'u-app',
    approval: 'two_person',
    ...over,
  });
  const security = { category: 'security' };
  const buildCommands = (t: Template, name: string) => JSON.stringify(buildSpecOf(projectFor(t, name)).phases.build.commands);
  const warnings = (stack: Stack, id: string) => Annotations.fromStack(stack).findWarning('*', Match.stringLikeRegexp(id));

  function synthWith(stepExemptions: unknown[], steps: unknown[]): { t: Template; stack: Stack } {
    const stack = new Stack(new App(), 'PbExemptStack');
    new PipelineBuilder(stack, 'Pb', {
      project: 'shop',
      organization: 'acme',
      orgId: 'org-a',
      registry: TEST_REGISTRY,
      resolvedBootstrap: bootstrapFixture(),
      resolvedPlugins: { 'cdk-synth-alias': {} } as never,
      synth: { source: { type: 'github', options: { repo: 'acme/shop', branch: 'main' } }, plugin: { name: 'cdk-synth' } },
      stages: [{ stageName: 'Security', steps }],
      stepExemptions,
    } as unknown as BuilderProps);
    return { t: Template.fromStack(stack), stack };
  }

  it('hands the exemption to the step: its build carries the expiry gate, and no other step does', () => {
    rowOverrides.set('npm-audit', security);
    rowOverrides.set('trivy', security);
    const { t, stack } = synthWith([exemption()], [
      { plugin: { name: 'npm-audit', alias: 'scan' } },
      { plugin: { name: 'trivy' } },
    ]);
    const audit = buildCommands(t, 'npm-audit');
    expect(audit).toContain(`export EXEMPT_UNTIL=${Math.floor(Date.parse(future) / 1000)}`);
    expect(audit).toContain('exemption ex-1');
    expect(buildCommands(t, 'trivy')).not.toContain('EXEMPT_UNTIL');
    expect(warnings(stack, 'EXEMPT')).toHaveLength(1);
  });

  it('a plugin swapped under the same step key is NOT exempted, and the synth says why', () => {
    rowOverrides.set('snyk', security);
    const { t, stack } = synthWith([exemption()], [{ plugin: { name: 'snyk', alias: 'scan' } }]);
    expect(buildCommands(t, 'snyk')).not.toContain('EXEMPT_UNTIL');
    const w = warnings(stack, 'does NOT apply');
    expect(w).toHaveLength(1);
    expect(JSON.stringify(w[0].entry.data)).toContain('now runs snyk, not npm-audit');
  });

  it('a new version or a different image of the same plugin is NOT exempted', () => {
    rowOverrides.set('npm-audit', { ...security, version: '1.0.1' });
    const v = synthWith([exemption()], [{ plugin: { name: 'npm-audit', alias: 'scan' } }]);
    expect(buildCommands(v.t, 'npm-audit')).not.toContain('EXEMPT_UNTIL');
    expect(JSON.stringify(warnings(v.stack, 'does NOT apply')[0].entry.data)).toContain('npm-audit@1.0.1, not 1.0.0');

    rowOverrides.set('npm-audit', { ...security, imageDigest: `sha256:${'b'.repeat(64)}` });
    const d = synthWith([exemption({ pluginDigest: `sha256:${'a'.repeat(64)}` })], [{ plugin: { name: 'npm-audit', alias: 'scan' } }]);
    expect(buildCommands(d.t, 'npm-audit')).not.toContain('EXEMPT_UNTIL');
  });
});
