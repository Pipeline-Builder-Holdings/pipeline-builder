// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The runner's SELF-UPGRADE actions (upgrade / upgrade_status, opt-in with
 * EnableSelfUpgrade): the capability it advertises, the version refusal
 * against the version compiled into the bundle, the idempotent StartBuild
 * (token = jti, own-build scan, another running build), only the job's two
 * override env names, and the ownership checks and fixed vocabularies of
 * upgrade_status — every AWS / HTTP dependency faked.
 */

import { describe, it, expect } from '@jest/globals';
import {
  UPGRADE_CAPABILITY, UPGRADE_JOB_ENV, UPGRADE_JOB_OVERRIDE_ENV, upgradeProjectName,
} from '@pipeline-builder/api-core/pipeline-runners';
import { awsError, claims, clock, fakeFetch, fakeSender, makeKey, signJws, type SentCommand, INSPECT_CONFIG } from './helpers/runner-fixtures.js';

const { createRunner, configFromEnv, accountFromFunctionArn } = await import('../src/lambda/runner-handler.js');
const { upgradeConfigFromEnv } = await import('../src/lambda/runner-upgrade.js');
const { COMPILED_VERSION } = await import('../src/lambda/compiled-version.js');
type RunnerConfig = import('../src/lambda/runner-handler.js').RunnerConfig;

const ACCOUNT = '123456789012';
const FN_ARN = `arn:aws:lambda:us-east-1:${ACCOUNT}:function:pipeline-builder-runner-runner-1`;
const key = makeKey('k1');
const PROJECT = upgradeProjectName('runner-1');
const BUILD = (uuid = '0f3b8c1e-9d4a-4e6f-8a7b-1c2d3e4f5a6b') => `${PROJECT}:${uuid}`;
const STARTED = BUILD('11111111-2222-4333-8444-555555555555');

type Responder = (name: string, input: any, region?: string) => unknown;

interface BuildFake { id: string; projectName?: string; buildStatus?: string; env?: Record<string, string>; exported?: Record<string, string>; phases?: Array<{ phaseType: string; phaseStatus?: string }> }
const asBuild = (b: BuildFake) => ({
  id: b.id,
  projectName: b.projectName ?? PROJECT,
  buildStatus: b.buildStatus ?? 'IN_PROGRESS',
  environment: { environmentVariables: Object.entries(b.env ?? {}).map(([name, value]) => ({ name, value, type: 'PLAINTEXT' })) },
  ...(b.exported ? { exportedEnvironmentVariables: Object.entries(b.exported).map(([name, value]) => ({ name, value })) } : {}),
  ...(b.phases ? { phases: b.phases } : {}),
});

function codebuildFake(builds: BuildFake[] = [], opts: { start?: () => unknown } = {}): Responder {
  return (name, input) => {
    if (name === 'ListBuildsForProjectCommand') return { ids: builds.map((b) => b.id) };
    if (name === 'BatchGetBuildsCommand') {
      const found = (input.ids as string[]).map((id) => builds.find((b) => b.id === id)).filter(Boolean) as BuildFake[];
      return { builds: found.map(asBuild) };
    }
    if (name === 'StartBuildCommand') return opts.start ? opts.start() : { build: { id: STARTED } };
    throw new Error(`unexpected codebuild ${name}`);
  };
}

function setup(opts: { config?: Partial<RunnerConfig>; codebuild?: Responder } = {}) {
  const c = clock();
  const aws: SentCommand[] = [];
  const logs: Array<{ level: string; msg: string; data?: Record<string, unknown> }> = [];
  const f = fakeFetch({ '/api/pipelines/runner/runners/runner-1/jwks.json': () => ({ status: 200, body: { keys: [key.jwk] } }) });
  const config: RunnerConfig = {
    runnerId: 'runner-1',
    platformBaseUrl: 'https://platform.example',
    inspectConnection: INSPECT_CONFIG,
    allowedRegions: ['us-east-1'],
    allowedPrefixes: ['acme-'],
    version: '6.5.24',
    deploy: { enabled: false },
    upgrade: { enabled: true, projectName: PROJECT },
    ...opts.config,
  };
  const runner = createRunner(config, {
    fetch: f.fn,
    now: c.now,
    tagging: (region) => fakeSender(() => { throw new Error('no pipeline lookup for an upgrade'); }, aws, region),
    codepipeline: (region) => fakeSender(() => { throw new Error('no CodePipeline call'); }, aws, region),
    codebuild: () => fakeSender(opts.codebuild ?? codebuildFake(), aws, 'stack'),
    kms: () => fakeSender(() => { throw new Error('no KMS call'); }, aws),
    s3: () => fakeSender(() => { throw new Error('no S3 call'); }, aws),
    codeconnections: (region) => fakeSender(() => { throw new Error('no source action here'); }, aws, region),
    secrets: (region) => fakeSender(() => { throw new Error('no source action here'); }, aws, region),
    sqs: () => { throw new Error('no SQS'); },
    ssm: () => { throw new Error('no SSM'); },
    github: async () => { throw new Error('no GitHub read here'); },
    log: (level, msg, data) => { logs.push({ level, msg, ...(data ? { data } : {}) }); },
  });
  const account = accountFromFunctionArn(FN_ARN)!;
  const send = (cl: Record<string, unknown>, jti = 'up-1') => runner.process(signJws(key, claims({ pipelineId: undefined, ...cl, jti })), { account });
  const upgrade = (targetVersion = '6.5.25', jti = 'up-1') => send({ action: 'upgrade', upgrade: { targetVersion } }, jti);
  const status = (buildId = BUILD(), requestId = 'up-0', jti = 'st-1') => send({ action: 'upgrade_status', upgradeStatus: { requestId, buildId } }, jti);
  return { aws, logs, runner, send, upgrade, status };
}

const names = (aws: SentCommand[]) => aws.map((a) => a.name);

describe('upgrade configuration', () => {
  const base = { PLATFORM_BASE_URL: 'https://p', ALLOWED_REGIONS: 'us-east-1', ALLOWED_PIPELINE_PREFIXES: 'a-', RUNNER_ID: 'runner-1', INSPECT_PROJECT_NAME: 'pipeline-builder-inspect-runner-1', INSPECT_RESULTS_BUCKET: 'results', AWS_REGION: 'us-east-1' };

  it('off unless UPGRADE_ENABLED is exactly true', () => {
    expect(upgradeConfigFromEnv({}, 'runner-1')).toEqual({ enabled: false });
    expect(upgradeConfigFromEnv({ UPGRADE_ENABLED: 'false', UPGRADE_PROJECT_NAME: PROJECT }, 'runner-1')).toEqual({ enabled: false });
    expect(configFromEnv(base).upgrade).toEqual({ enabled: false });
  });

  it('on: needs UPGRADE_PROJECT_NAME, and it must be this runner\'s upgrade project', () => {
    expect(upgradeConfigFromEnv({ UPGRADE_ENABLED: 'true', UPGRADE_PROJECT_NAME: ` ${PROJECT} ` }, 'runner-1')).toEqual({ enabled: true, projectName: PROJECT });
    expect(configFromEnv({ ...base, UPGRADE_ENABLED: 'true', UPGRADE_PROJECT_NAME: PROJECT }).upgrade).toEqual({ enabled: true, projectName: PROJECT });
    expect(() => upgradeConfigFromEnv({ UPGRADE_ENABLED: 'true' }, 'runner-1')).toThrow(/UPGRADE_PROJECT_NAME/);
    expect(() => upgradeConfigFromEnv({ UPGRADE_ENABLED: 'true', UPGRADE_PROJECT_NAME: upgradeProjectName('runner-2') }, 'runner-1')).toThrow(/UPGRADE_PROJECT_NAME/);
  });

  it('the version every reply reports is the one compiled into the bundle, never an env value', () => {
    expect(configFromEnv({ ...base, RUNNER_VERSION: '99.0.0' }).version).toBe(COMPILED_VERSION);
    expect(COMPILED_VERSION).toMatch(/^\d+\.\d+\.\d+/);
  });
});

describe('ping', () => {
  it('advertises upgrade:1 only when self-upgrade is enabled', async () => {
    expect((await setup().send({ action: 'ping' }, 'p1')).body).toMatchObject({ outcome: 'pong', capabilities: [UPGRADE_CAPABILITY], runnerVersion: '6.5.24' });
    expect((await setup({ config: { upgrade: { enabled: false } } }).send({ action: 'ping' }, 'p1')).body).toMatchObject({ capabilities: [] });
  });
});

describe('upgrade', () => {
  it('starts the upgrade project with the jti as idempotency token and ONLY the two override env names', async () => {
    const t = setup();
    expect(await t.upgrade()).toEqual({ status: 200, body: { outcome: 'upgrading', buildId: STARTED, runnerVersion: '6.5.24' } });
    expect(names(t.aws)).toEqual(['ListBuildsForProjectCommand', 'StartBuildCommand']);
    const start = t.aws.find((a) => a.name === 'StartBuildCommand')!;
    expect(start.input).toEqual({
      projectName: PROJECT,
      idempotencyToken: 'up-1',
      environmentVariablesOverride: [
        { name: UPGRADE_JOB_ENV.requestId, value: 'up-1', type: 'PLAINTEXT' },
        { name: UPGRADE_JOB_ENV.targetVersion, value: '6.5.25', type: 'PLAINTEXT' },
      ],
    });
    expect(start.input.environmentVariablesOverride.map((v: { name: string }) => v.name)).toEqual([...UPGRADE_JOB_OVERRIDE_ENV]);
    expect(JSON.stringify(start.input)).not.toContain(UPGRADE_JOB_ENV.dryRun);
  });

  it('not enabled: UPGRADE_NOT_ENABLED, no AWS call', async () => {
    const t = setup({ config: { upgrade: { enabled: false } } });
    expect(await t.upgrade()).toEqual({ status: 403, body: { errorCode: 'UPGRADE_NOT_ENABLED', runnerVersion: '6.5.24' } });
    expect(t.aws).toEqual([]);
  });

  it('a target not newer than the compiled version: UPGRADE_VERSION_REFUSED, no AWS call', async () => {
    for (const v of ['6.5.24', '6.5.23', '6.4.99', '5.99.99']) {
      const t = setup();
      expect(await t.upgrade(v)).toEqual({ status: 409, body: { errorCode: 'UPGRADE_VERSION_REFUSED', runnerVersion: '6.5.24' } });
      expect(t.aws).toEqual([]);
    }
    // Compared numerically, not as strings.
    expect((await setup({ config: { version: '6.5.9' } }).upgrade('6.5.10')).body).toMatchObject({ outcome: 'upgrading' });
  });

  it('a runner whose own version is not stable refuses every target', async () => {
    const t = setup({ config: { version: '0.0.0-dev' } });
    expect((await t.upgrade('99.0.0')).body).toMatchObject({ errorCode: 'UPGRADE_VERSION_REFUSED' });
    expect(t.aws).toEqual([]);
  });

  it('this request\'s own build, in any state, is returned again (nothing started)', async () => {
    for (const buildStatus of ['IN_PROGRESS', 'SUCCEEDED', 'FAILED']) {
      const t = setup({ codebuild: codebuildFake([{ id: BUILD(), buildStatus, env: { PB_REQUEST_ID: 'up-1', PB_TARGET_VERSION: '6.5.25' } }]) });
      expect((await t.upgrade()).body).toEqual({ outcome: 'upgrading', buildId: BUILD(), runnerVersion: '6.5.24' });
      expect(names(t.aws)).not.toContain('StartBuildCommand');
    }
  });

  it('another request\'s running build: UPGRADE_IN_PROGRESS; a finished one does not block', async () => {
    const t = setup({ codebuild: codebuildFake([{ id: BUILD(), env: { PB_REQUEST_ID: 'up-0' } }]) });
    expect(await t.upgrade()).toEqual({ status: 409, body: { errorCode: 'UPGRADE_IN_PROGRESS', runnerVersion: '6.5.24' } });
    expect(names(t.aws)).not.toContain('StartBuildCommand');
    const done = setup({ codebuild: codebuildFake([{ id: BUILD(), buildStatus: 'FAILED', env: { PB_REQUEST_ID: 'up-0' } }]) });
    expect((await done.upgrade()).body).toMatchObject({ outcome: 'upgrading', buildId: STARTED });
  });

  it('the concurrent-build limit (a build the scan missed) is UPGRADE_IN_PROGRESS', async () => {
    const t = setup({ codebuild: codebuildFake([], { start: () => awsError('AccountLimitExceededException', 400) }) });
    expect((await t.upgrade()).body).toEqual({ errorCode: 'UPGRADE_IN_PROGRESS', runnerVersion: '6.5.24' });
  });

  it('StartBuild returning no build id is a RUNNER_ERROR', async () => {
    const t = setup({ codebuild: codebuildFake([], { start: () => ({}) }) });
    expect(await t.upgrade()).toEqual({ status: 500, body: { errorCode: 'RUNNER_ERROR' } });
  });
});

describe('upgrade_status', () => {
  const own = (over: Partial<BuildFake> = {}): BuildFake => ({ id: BUILD(), env: { PB_REQUEST_ID: 'up-0', PB_TARGET_VERSION: '6.5.25' }, ...over });

  it('answers the state, the exported stage and result code', async () => {
    const t = setup({ codebuild: codebuildFake([own({ buildStatus: 'IN_PROGRESS', exported: { PB_UPGRADE_STAGE: 'rendering' } })]) });
    expect(await t.status()).toEqual({ status: 200, body: { outcome: 'upgrade_status', buildState: 'in_progress', stage: 'rendering', resultCode: null, runnerVersion: '6.5.24' } });
    expect(names(t.aws)).toEqual(['BatchGetBuildsCommand']);
    expect(t.aws[0]!.input).toEqual({ ids: [BUILD()] });

    const done = setup({ codebuild: codebuildFake([own({ buildStatus: 'SUCCEEDED', exported: { PB_UPGRADE_STAGE: 'done', PB_UPGRADE_RESULT: 'OK' } })]) });
    expect((await done.status()).body).toMatchObject({ buildState: 'succeeded', stage: 'done', resultCode: 'OK' });

    const failed = setup({ codebuild: codebuildFake([own({ buildStatus: 'FAILED', exported: { PB_UPGRADE_STAGE: 'verifying', PB_UPGRADE_RESULT: 'UPGRADE_SIGNATURE_FAILED' } })]) });
    expect((await failed.status()).body).toMatchObject({ buildState: 'failed', stage: 'verifying', resultCode: 'UPGRADE_SIGNATURE_FAILED' });
  });

  it('anything outside the fixed vocabularies is dropped (never a message, log line or ARN)', async () => {
    const t = setup({ codebuild: codebuildFake([own({ buildStatus: 'FAILED', exported: { PB_UPGRADE_STAGE: 'arn:aws:iam::123456789012:role/x', PB_UPGRADE_RESULT: 'Error: something leaked' } })]) });
    expect((await t.status()).body).toMatchObject({ buildState: 'failed', stage: null, resultCode: null });
    // A deploy job code is not an upgrade code.
    const d = setup({ codebuild: codebuildFake([own({ buildStatus: 'FAILED', exported: { PB_UPGRADE_RESULT: 'DEPLOY_IMAGE_PULL_FAILED' } })]) });
    expect((await d.status()).body).toMatchObject({ resultCode: null });
  });

  it('a build that failed before the job ran (provisioning) is UPGRADE_REGISTRY_UNREACHABLE at stage starting', async () => {
    const t = setup({ codebuild: codebuildFake([own({ buildStatus: 'FAILED', phases: [{ phaseType: 'SUBMITTED', phaseStatus: 'SUCCEEDED' }, { phaseType: 'PROVISIONING', phaseStatus: 'FAILED' }] })]) });
    expect((await t.status()).body).toMatchObject({ buildState: 'failed', stage: 'starting', resultCode: 'UPGRADE_REGISTRY_UNREACHABLE' });
  });

  it('not enabled: UPGRADE_NOT_ENABLED, no AWS call', async () => {
    const t = setup({ config: { upgrade: { enabled: false } } });
    expect(await t.status()).toEqual({ status: 403, body: { errorCode: 'UPGRADE_NOT_ENABLED', runnerVersion: '6.5.24' } });
    expect(t.aws).toEqual([]);
  });

  it('another runner\'s upgrade project: RUNNER_REFUSED before any call', async () => {
    const t = setup();
    expect((await t.status(`${upgradeProjectName('runner-2')}:0f3b8c1e-9d4a-4e6f-8a7b-1c2d3e4f5a6b`)).body).toMatchObject({ errorCode: 'RUNNER_REFUSED' });
    expect(t.aws).toEqual([]);
  });

  it('no such build: UPGRADE_BUILD_NOT_FOUND', async () => {
    const t = setup({ codebuild: codebuildFake([]) });
    expect(await t.status()).toEqual({ status: 404, body: { errorCode: 'UPGRADE_BUILD_NOT_FOUND', runnerVersion: '6.5.24' } });
  });

  it('a build of another request id, or reported under another project: RUNNER_REFUSED', async () => {
    expect((await setup({ codebuild: codebuildFake([own({ env: { PB_REQUEST_ID: 'up-9' } })]) }).status()).body).toMatchObject({ errorCode: 'RUNNER_REFUSED' });
    expect((await setup({ codebuild: codebuildFake([own({ projectName: 'something-else' })]) }).status()).body).toMatchObject({ errorCode: 'RUNNER_REFUSED' });
  });
});
