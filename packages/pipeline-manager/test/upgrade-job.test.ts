// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The connector's self-upgrade job (src/upgrade/job.ts), end to end against a
 * fake `aws` CLI and a fake registry: every refusal and result code, the
 * stage/result file a crash leaves behind, idempotency, the monotonic version
 * and release-age gates, and the dry run.
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from '@jest/globals';
import { UPGRADE_JOB_OVERRIDE_ENV } from '@pipeline-builder/api-core/pipeline-runners';
import {
  attestationsDoc, attestationsUrl, distFor, KEYS_JSON, KEYS_URL, PACKUMENT_URL, tarballUrl, tarEntry, tgz, type ProvenanceOver,
} from './helpers/upgrade-fixtures.js';
import { AwsCliError, permissionFlag, runUpgradeJob, systemDeps, type JobDeps } from '../src/upgrade/job.js';
import { renderAccountTemplate } from '../src/upgrade/template-options.js';
import { zipOne } from '../src/upgrade/zip.js';
import {
  accountStackParameters, accountStackPolicy, buildAccountTemplate, loadAccountBaseTemplate, UPGRADE_PROJECT_ENV, upgradeJobKey,
} from '../src/utils/account-template.js';

const RUNNER_ID = '7d1f0c3e-1111-4222-8333-944455556666';
const REQUEST_ID = '0f6c2b9a-3d4e-4f5a-8b6c-7d8e9f0a1b2c';
const JOB_SHA = 'ab'.repeat(32);
const ACCOUNT = '111122223333';
const STACK = `pipeline-builder-runner-${RUNNER_ID}`;
const BUCKET = `cdk-hnb659fds-assets-${ACCOUNT}-us-east-1`;
const CURRENT = '6.5.25';
const TARGET = '6.5.26';
const NOW = new Date('2026-12-08T12:00:00Z');
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();

const base = loadAccountBaseTemplate();
const plan = {
  regions: ['us-east-1'],
  prefixes: ['team-'],
  runnerId: RUNNER_ID,
  orgId: 'org-1',
  platformBaseUrl: 'https://api.example.com',
  version: CURRENT,
  reporting: true,
  reportingSecretName: 'pipeline-builder/org-1/reporting',
  renewSecretNames: ['pipeline-builder/org-1/runner'],
  selfUpgrade: { templateBucket: BUCKET, jobKey: upgradeJobKey(RUNNER_ID, JOB_SHA), jobSha256: JOB_SHA },
};
const LIVE_TEMPLATE = buildAccountTemplate(plan, base);
const liveParams = (): Record<string, string> => {
  const given = Object.fromEntries(accountStackParameters(plan).map((s) => [s.slice(0, s.indexOf('=')), s.slice(s.indexOf('=') + 1)]));
  const out: Record<string, string> = {};
  for (const [k, p] of Object.entries(base.Parameters as Record<string, { Default?: unknown }>)) {
    if (k in given) out[k] = given[k]!;
    else if (p.Default !== undefined) out[k] = String(p.Default);
  }
  return out;
};
const LOCKED = JSON.stringify(accountStackPolicy({ runner: true, reporting: true, apiGateway: false, deploy: false, selfUpgrade: true }, { locked: true }));
const UNLOCKED = JSON.stringify(accountStackPolicy({ runner: true, reporting: true, apiGateway: false, deploy: false, selfUpgrade: true }, { locked: false }));

const RENDER_JS = 'export {}; // renderer bundle';
const HANDLERS = { runner: 'export const handler = "runner";', events: 'export const handler = "events";', renew: 'export const handler = "renew";' };

function releaseTarball(over: { pkg?: Record<string, unknown>; omit?: string } = {}): Buffer {
  const files: Record<string, string> = {
    'package/package.json': JSON.stringify(over.pkg ?? { name: '@pipeline-builder/pipeline-manager', version: TARGET, pipelineBuilder: { selfUpgradeProtocol: 1 } }),
    'package/dist/lambda/account-template-render.js': RENDER_JS,
    'package/dist/lambda/runner-handler.js': HANDLERS.runner,
    'package/dist/lambda/events-handler.js': HANDLERS.events,
    'package/dist/lambda/token-renew-handler.js': HANDLERS.renew,
    'package/README.md': 'readme',
  };
  if (over.omit) delete files[over.omit];
  return tgz(...Object.entries(files).map(([name, data]) => tarEntry({ name, data })));
}

interface World {
  env: Record<string, string | undefined>;
  stackStatus: string;
  /** Statuses describe-stacks returns after execute-change-set, in order (last repeats). */
  updateStatuses: string[];
  params: Record<string, string>;
  policy: string | null;
  changeSetStatus: { Status: string; StatusReason?: string };
  changes: unknown[];
  existingChangeSet: boolean;
  functions: Set<string>;
  /** update-function-code failures to throw before succeeding, per function. */
  codeFailures: Record<string, number>;
  /** throw from this aws subcommand. */
  crashOn?: string;
  tarball: Buffer;
  packument: Record<string, unknown>;
  attestations: unknown;
  fetchStatus: Record<string, number>;
  fetchThrows: boolean;
  renderer: (input: string) => { status: number | null; stdout: string };
  selfSha: string | null;
}

const fnName = (kind: string) => `pipeline-builder-${kind}-${RUNNER_ID}`;

function world(opts: Partial<World> & { publishedHoursAgo?: number; dist?: Parameters<typeof distFor>[2]; provenance?: ProvenanceOver } = {}): World {
  const { env: envOver, publishedHoursAgo, dist, provenance, ...over } = opts;
  const tarball = over.tarball ?? releaseTarball();
  return {
    env: {
      STACK_NAME: STACK,
      TEMPLATE_BUCKET: BUCKET,
      MIN_RELEASE_AGE_HOURS: '24',
      UPGRADE_JOB_KEY: upgradeJobKey(RUNNER_ID, JOB_SHA),
      UPGRADE_JOB_SHA256: JOB_SHA,
      RUNNER_FUNCTION_NAME: fnName('runner'),
      EVENTS_FUNCTION_NAME: fnName('events'),
      RENEW_FUNCTION_NAME: fnName('renew'),
      PB_RUNNER_ID: RUNNER_ID,
      AWS_REGION: 'us-east-1',
      PB_REQUEST_ID: REQUEST_ID,
      PB_TARGET_VERSION: TARGET,
      ...envOver,
    },
    stackStatus: 'UPDATE_COMPLETE',
    updateStatuses: ['UPDATE_IN_PROGRESS', 'UPDATE_COMPLETE_CLEANUP_IN_PROGRESS', 'UPDATE_COMPLETE'],
    params: liveParams(),
    policy: LOCKED,
    changeSetStatus: { Status: 'CREATE_COMPLETE' },
    changes: [{ Type: 'Resource', ResourceChange: { Action: 'Modify', LogicalResourceId: 'RenewFunction', ResourceType: 'AWS::Lambda::Function', Replacement: 'False' } }],
    existingChangeSet: false,
    functions: new Set([fnName('runner'), fnName('events'), fnName('renew')]),
    codeFailures: {},
    tarball,
    packument: {
      'name': '@pipeline-builder/pipeline-manager',
      'dist-tags': { latest: TARGET },
      'versions': {
        [CURRENT]: { name: '@pipeline-builder/pipeline-manager', version: CURRENT, dist: distFor(CURRENT, Buffer.from('old')) },
        [TARGET]: { name: '@pipeline-builder/pipeline-manager', version: TARGET, dist: distFor(TARGET, tarball, dist) },
      },
      'time': { [CURRENT]: hoursAgo(200), [TARGET]: hoursAgo(publishedHoursAgo ?? 72) },
    },
    attestations: attestationsDoc(TARGET, tarball, provenance),
    fetchStatus: {},
    fetchThrows: false,
    renderer: (input) => ({ status: 0, stdout: JSON.stringify(renderAccountTemplate(JSON.parse(input), base)) }),
    selfSha: JOB_SHA,
    ...over,
  };
}

interface Run {
  result: string;
  stage: string;
  exitCode: number;
  calls: string[][];
  fetched: string[];
  writes: string[];
  logs: string[];
  temps: Record<string, Buffer>;
}

async function run(w: World): Promise<Run> {
  const calls: string[][] = [];
  const fetched: string[] = [];
  const writes: string[] = [];
  const logs: string[] = [];
  const temps: Record<string, Buffer> = {};
  let changeSet = w.existingChangeSet;
  let executed = false;
  let pollIndex = 0;
  const failures = { ...w.codeFailures };
  const deps: JobDeps = {
    env: w.env,
    now: () => NOW,
    sleep: async () => undefined,
    log: (l) => { logs.push(l); },
    writeResult: (c) => { writes.push(c); },
    writeTemp: (name, data) => { const p = `/tmp/fake/${name}`; temps[p] = Buffer.from(data); return p; },
    selfSha256: () => w.selfSha,
    runRenderer: (bundle, input) => {
      expect(bundle.toString()).toBe(RENDER_JS);
      return w.renderer(input);
    },
    fetch: async (url) => {
      fetched.push(url);
      if (w.fetchThrows) throw new Error('ENOTFOUND');
      const status = w.fetchStatus[url] ?? 200;
      if (status !== 200) return { status, body: Buffer.from('') };
      if (url === PACKUMENT_URL) return { status, body: Buffer.from(JSON.stringify(w.packument)) };
      if (url === KEYS_URL) return { status, body: Buffer.from(KEYS_JSON) };
      if (url === tarballUrl(TARGET)) return { status, body: w.tarball };
      if (url === attestationsUrl(TARGET)) return { status, body: Buffer.from(JSON.stringify(w.attestations)) };
      return { status: 404, body: Buffer.from('') };
    },
    aws: (args) => {
      calls.push([...args]);
      const cmd = `${args[0]} ${args[1]}`;
      if (w.crashOn === cmd) throw new AwsCliError('An error occurred (AccessDenied)');
      const arg = (flag: string) => args[args.indexOf(flag) + 1];
      switch (cmd) {
        case 'cloudformation describe-stacks': {
          const status = executed ? w.updateStatuses[Math.min(pollIndex++, w.updateStatuses.length - 1)]! : w.stackStatus;
          return JSON.stringify({
            Stacks: [{
              StackName: STACK,
              StackStatus: status,
              StackId: `arn:aws:cloudformation:us-east-1:${ACCOUNT}:stack/${STACK}/abc`,
              Parameters: Object.entries(w.params).map(([ParameterKey, ParameterValue]) => ({ ParameterKey, ParameterValue })),
            }],
          });
        }
        case 'cloudformation get-stack-policy': return JSON.stringify(w.policy === null ? {} : { StackPolicyBody: w.policy });
        case 'cloudformation get-template': return JSON.stringify({ TemplateBody: LIVE_TEMPLATE });
        case 's3api put-object': return JSON.stringify({ ETag: '"x"' });
        case 'cloudformation delete-change-set':
          if (!changeSet) throw new AwsCliError('An error occurred (ChangeSetNotFound) when calling the DeleteChangeSet operation');
          changeSet = false;
          return '';
        case 'cloudformation create-change-set':
          if (changeSet) throw new AwsCliError('An error occurred (AlreadyExistsException)');
          changeSet = true;
          return JSON.stringify({ Id: 'arn:cs' });
        case 'cloudformation describe-change-set':
          return JSON.stringify({ ...w.changeSetStatus, ExecutionStatus: w.changeSetStatus.Status === 'CREATE_COMPLETE' ? 'AVAILABLE' : 'UNAVAILABLE', Changes: w.changes });
        case 'cloudformation execute-change-set': executed = true; return '';
        case 'lambda get-function-configuration': {
          const name = arg('--function-name')!;
          if (!w.functions.has(name)) throw new AwsCliError('An error occurred (ResourceNotFoundException) when calling the GetFunctionConfiguration operation');
          return JSON.stringify({ FunctionName: name, LastUpdateStatus: 'Successful', State: 'Active' });
        }
        case 'lambda update-function-code': {
          const name = arg('--function-name')!;
          if ((failures[name] ?? 0) > 0) { failures[name]!--; throw new AwsCliError('An error occurred (ResourceConflictException)'); }
          return JSON.stringify({ FunctionName: name });
        }
        default: throw new Error(`unexpected aws call: ${args.join(' ')}`);
      }
    },
  };
  const r = await runUpgradeJob(deps);
  return { ...r, calls, fetched, writes, logs, temps };
}

const has = (r: Run, cmd: string) => r.calls.some((c) => `${c[0]} ${c[1]}` === cmd);
const callOf = (r: Run, cmd: string) => r.calls.find((c) => `${c[0]} ${c[1]}` === cmd)!;

describe('a successful upgrade', () => {
  it('resolves, verifies, renders, validates, updates the stack and the code, and reports OK', async () => {
    const r = await run(world());
    expect([r.result, r.stage, r.exitCode]).toEqual(['OK', 'done', 0]);
    // The stage file at every stage start (a crash leaves the last), then the result.
    expect(r.writes).toEqual([
      'PB_UPGRADE_STAGE=starting\n', 'PB_UPGRADE_STAGE=resolving\n', 'PB_UPGRADE_STAGE=verifying\n', 'PB_UPGRADE_STAGE=rendering\n',
      'PB_UPGRADE_STAGE=validating\n', 'PB_UPGRADE_STAGE=updating_stack\n', 'PB_UPGRADE_STAGE=updating_code\n',
      'PB_UPGRADE_STAGE=done\n', 'PB_UPGRADE_STAGE=done\nPB_UPGRADE_RESULT=OK\n',
    ]);
  });

  it('talks to registry.npmjs.org only', async () => {
    const r = await run(world());
    expect(r.fetched.every((u) => u.startsWith('https://registry.npmjs.org/'))).toBe(true);
    expect(r.fetched).toEqual(expect.arrayContaining([PACKUMENT_URL, KEYS_URL, tarballUrl(TARGET), attestationsUrl(TARGET)]));
  });

  it('uploads the guarded template under the runner prefix (bucket owner pinned) and creates the change set with its own credentials', async () => {
    const r = await run(world());
    const put = callOf(r, 's3api put-object');
    expect(put).toEqual(expect.arrayContaining(['--bucket', BUCKET, '--key', `pipeline-builder-account/upgrade/${RUNNER_ID}/${REQUEST_ID}.json`, '--expected-bucket-owner', ACCOUNT]));
    const create = callOf(r, 'cloudformation create-change-set');
    expect(create).toEqual(expect.arrayContaining(['--stack-name', STACK, '--change-set-name', 'pb-upgrade-0f6c2b9a', '--change-set-type', 'UPDATE',
      '--template-url', `https://${BUCKET}.s3.us-east-1.amazonaws.com/pipeline-builder-account/upgrade/${RUNNER_ID}/${REQUEST_ID}.json`]));
    expect(create).not.toContain('--role-arn');
    expect(r.calls.some((c) => c.includes('update-stack') || c.includes('set-stack-policy'))).toBe(false);
    // Every previous parameter kept, only the version moves.
    const paramsFile = create[create.indexOf('--parameters') + 1]!.replace(/^file:\/\//, '');
    const params = JSON.parse(r.temps[paramsFile]!.toString()) as Array<Record<string, unknown>>;
    expect(params).toContainEqual({ ParameterKey: 'PipelineManagerVersion', ParameterValue: TARGET });
    expect(params).toContainEqual({ ParameterKey: 'UpgradeJobSha256', UsePreviousValue: true });
    expect(params.filter((p) => p.ParameterValue !== undefined)).toHaveLength(1);
    // The uploaded template keeps the machinery exactly as deployed.
    const body = JSON.parse(r.temps[put[put.indexOf('--body') + 1]!]!.toString()) as Record<string, any>;
    expect(body.Resources.UpgradeRole).toEqual(LIVE_TEMPLATE.Resources.UpgradeRole);
  });

  it('updates each existing function with a zip of its handler as index.mjs', async () => {
    const r = await run(world());
    const updates = r.calls.filter((c) => c[1] === 'update-function-code');
    expect(updates.map((c) => c[c.indexOf('--function-name') + 1])).toEqual([fnName('runner'), fnName('events'), fnName('renew')]);
    const zipPath = updates[0]![updates[0]!.indexOf('--zip-file') + 1]!.replace(/^fileb:\/\//, '');
    expect(r.temps[zipPath]).toEqual(zipOne('index.mjs', Buffer.from(HANDLERS.runner)));
  });

  it('skips functions the stack does not have (reporting or renewal off)', async () => {
    const w = world();
    w.functions = new Set([fnName('runner')]);
    const r = await run(w);
    expect(r.result).toBe('OK');
    expect(r.calls.filter((c) => c[1] === 'update-function-code')).toHaveLength(1);
  });

  it('retries a failed code update and succeeds within three attempts', async () => {
    const r = await run(world({ codeFailures: { [fnName('events')]: 2 } }));
    expect(r.result).toBe('OK');
  });

  it('a release with no stack changes skips the update and still ships the code', async () => {
    const r = await run(world({ changeSetStatus: { Status: 'FAILED', StatusReason: "The submitted information didn't contain changes. Submit different information to create a change set." } }));
    expect(r.result).toBe('OK');
    expect(has(r, 'cloudformation execute-change-set')).toBe(false);
    expect(has(r, 'cloudformation delete-change-set')).toBe(true);
    expect(r.calls.filter((c) => c[1] === 'update-function-code')).toHaveLength(3);
  });

  it('takes the release age gate from MIN_RELEASE_AGE_HOURS (0 = any age)', async () => {
    expect((await run(world({ publishedHoursAgo: 1, env: { MIN_RELEASE_AGE_HOURS: '0' } }))).result).toBe('OK');
  });
});

describe('the job environment', () => {
  it('is exactly the upgrade project\'s environment (account-template UPGRADE_PROJECT_ENV) plus the runner\'s overrides and CodeBuild\'s region', () => {
    const names = Object.keys(world().env).filter((k) => !(UPGRADE_JOB_OVERRIDE_ENV as readonly string[]).includes(k) && k !== 'AWS_REGION');
    expect(names.sort()).toEqual([...UPGRADE_PROJECT_ENV].sort());
  });

  it.each([...UPGRADE_PROJECT_ENV].filter((k) => !k.endsWith('_FUNCTION_NAME')))('refuses to run without %s', async (name) => {
    expect((await run(world({ env: { [name]: undefined } }))).result).toBe('UPGRADE_JOB_TAMPERED');
  });
});

describe('idempotency', () => {
  it('a re-run of the same request replaces a change set an earlier attempt left behind', async () => {
    const r = await run(world({ existingChangeSet: true }));
    expect(r.result).toBe('OK');
    const del = r.calls.findIndex((c) => c[1] === 'delete-change-set');
    const create = r.calls.findIndex((c) => c[1] === 'create-change-set');
    expect(del).toBeGreaterThan(-1);
    expect(del).toBeLessThan(create);
  });

  it('a re-run after the stack already reached the target is UPGRADE_NOT_NEWER and changes nothing', async () => {
    const w = world();
    w.params.PipelineManagerVersion = TARGET;
    const r = await run(w);
    expect(r.result).toBe('UPGRADE_NOT_NEWER');
    expect(has(r, 'cloudformation create-change-set')).toBe(false);
  });
});

describe('the dry run', () => {
  it('stops after describing the change set: prints the changes, deletes the change set, DRY_RUN_OK', async () => {
    const r = await run(world({ env: { PB_DRY_RUN: 'true' } }));
    expect([r.result, r.stage, r.exitCode]).toEqual(['DRY_RUN_OK', 'done', 0]);
    expect(has(r, 'cloudformation execute-change-set')).toBe(false);
    expect(has(r, 'lambda update-function-code')).toBe(false);
    expect(r.calls.filter((c) => c[1] === 'delete-change-set')).toHaveLength(2);
    expect(r.logs.join('\n')).toMatch(/Modify\s+RenewFunction\s+AWS::Lambda::Function/);
    expect(r.writes.at(-1)).toBe('PB_UPGRADE_STAGE=done\nPB_UPGRADE_RESULT=DRY_RUN_OK\n');
  });

  it('without a target version checks the registry\'s latest', async () => {
    const r = await run(world({ env: { PB_DRY_RUN: 'true', PB_TARGET_VERSION: '' } }));
    expect(r.result).toBe('DRY_RUN_OK');
    expect(r.logs.join('\n')).toContain(TARGET);
  });

  it('applies every gate a real upgrade does', async () => {
    expect((await run(world({ env: { PB_DRY_RUN: 'true' }, publishedHoursAgo: 2 }))).result).toBe('UPGRADE_RELEASE_TOO_NEW');
  });

  it('a real upgrade must name its target', async () => {
    expect((await run(world({ env: { PB_TARGET_VERSION: '' } }))).result).toBe('UPGRADE_PRERELEASE_REFUSED');
  });
});

describe('refusals', () => {
  const cases: Array<[string, string, string, () => World]> = [
    ['a malformed stack name in the job environment', 'UPGRADE_JOB_TAMPERED', 'starting', () => world({ env: { STACK_NAME: 'x; rm -rf /' } })],
    ['a malformed bucket', 'UPGRADE_JOB_TAMPERED', 'starting', () => world({ env: { TEMPLATE_BUCKET: 'Bad_Bucket' } })],
    ['a min release age out of range', 'UPGRADE_JOB_TAMPERED', 'starting', () => world({ env: { MIN_RELEASE_AGE_HOURS: '9999' } })],
    ['a request id that is not a uuid', 'UPGRADE_JOB_TAMPERED', 'starting', () => world({ env: { PB_REQUEST_ID: '../../x' } })],
    ['a job script whose hash is not the pinned one', 'UPGRADE_JOB_TAMPERED', 'starting', () => world({ selfSha: 'cd'.repeat(32) })],
    ['a job key that is not the pinned script\'s', 'UPGRADE_JOB_TAMPERED', 'starting', () => world({ env: { UPGRADE_JOB_KEY: 'pipeline-builder-account/upgrade-job/other.js' } })],
    ['a pre-release target', 'UPGRADE_PRERELEASE_REFUSED', 'starting', () => world({ env: { PB_TARGET_VERSION: '6.5.26-rc.1' } })],
    ['a stack mid-update', 'UPGRADE_STACK_BUSY', 'resolving', () => world({ stackStatus: 'UPDATE_IN_PROGRESS' })],
    ['a stack that cannot be described', 'UPGRADE_STACK_BUSY', 'resolving', () => world({ crashOn: 'cloudformation describe-stacks' })],
    ['the unlocked stack policy', 'UPGRADE_STACK_POLICY_MISSING', 'resolving', () => world({ policy: UNLOCKED })],
    ['no stack policy', 'UPGRADE_STACK_POLICY_MISSING', 'resolving', () => world({ policy: null })],
    ['an unreachable registry', 'UPGRADE_REGISTRY_UNREACHABLE', 'resolving', () => world({ fetchThrows: true })],
    ['a registry error', 'UPGRADE_REGISTRY_UNREACHABLE', 'resolving', () => world({ fetchStatus: { [PACKUMENT_URL]: 503 } })],
    ['a version the registry does not have', 'UPGRADE_VERSION_NOT_FOUND', 'resolving', () => world({ env: { PB_TARGET_VERSION: '6.5.99' } })],
    ['the version already installed', 'UPGRADE_NOT_NEWER', 'resolving', () => world({ env: { PB_TARGET_VERSION: CURRENT } })],
    ['a downgrade', 'UPGRADE_NOT_NEWER', 'resolving', () => { const w = world(); w.params.PipelineManagerVersion = '6.6.0'; return w; }],
    ['a release younger than the minimum age', 'UPGRADE_RELEASE_TOO_NEW', 'resolving', () => world({ publishedHoursAgo: 23 })],
    ['a tarball served from another host', 'UPGRADE_INTEGRITY_FAILED', 'verifying', () => {
      const w = world();
      ((w.packument.versions as Record<string, any>)[TARGET].dist as Record<string, unknown>).tarball = 'https://evil.example/pm.tgz';
      return w;
    }],
    ['a tarball that does not match dist.integrity', 'UPGRADE_INTEGRITY_FAILED', 'verifying', () => world({ dist: { integrity: `sha512-${Buffer.alloc(64).toString('base64')}` } })],
    ['a bad registry signature', 'UPGRADE_SIGNATURE_FAILED', 'verifying', () => world({ dist: { sig: Buffer.from('x'.repeat(24)).toString('base64') } })],
    ['signing keys out of reach', 'UPGRADE_REGISTRY_UNREACHABLE', 'verifying', () => world({ fetchStatus: { [KEYS_URL]: 500 } })],
    ['a release without a provenance attestation', 'UPGRADE_PROVENANCE_FAILED', 'verifying', () => world({ dist: { attestations: false } })],
    ['provenance from another repository', 'UPGRADE_PROVENANCE_FAILED', 'verifying', () => world({ provenance: { repository: 'https://github.com/someone/fork' } })],
    ['provenance from another workflow', 'UPGRADE_PROVENANCE_FAILED', 'verifying', () => world({ provenance: { path: '.github/workflows/other.yml' } })],
    ['an attestation the registry no longer serves', 'UPGRADE_PROVENANCE_FAILED', 'verifying', () => world({ fetchStatus: { [attestationsUrl(TARGET)]: 404 } })],
    ['another self-upgrade protocol', 'UPGRADE_PROTOCOL_MISMATCH', 'verifying', () => world({ tarball: releaseTarball({ pkg: { name: '@pipeline-builder/pipeline-manager', version: TARGET, pipelineBuilder: { selfUpgradeProtocol: 2 } } }) })],
    ['a package.json naming another version', 'UPGRADE_PROTOCOL_MISMATCH', 'verifying', () => world({ tarball: releaseTarball({ pkg: { name: '@pipeline-builder/pipeline-manager', version: '6.5.27', pipelineBuilder: { selfUpgradeProtocol: 1 } } }) })],
    ['a release without the renderer', 'UPGRADE_PROTOCOL_MISMATCH', 'verifying', () => world({ tarball: releaseTarball({ omit: 'package/dist/lambda/account-template-render.js' }) })],
    ['a renderer that exits non-zero', 'UPGRADE_RENDER_FAILED', 'rendering', () => world({ renderer: () => ({ status: 1, stdout: '' }) })],
    ['a renderer that times out', 'UPGRADE_RENDER_FAILED', 'rendering', () => world({ renderer: () => ({ status: null, stdout: '' }) })],
    ['a renderer that prints garbage', 'UPGRADE_RENDER_FAILED', 'rendering', () => world({ renderer: () => ({ status: 0, stdout: 'not json' }) })],
    ['a renderer that answers another protocol', 'UPGRADE_RENDER_FAILED', 'rendering', () => world({ renderer: () => ({ status: 0, stdout: JSON.stringify({ protocol: 2, template: { Resources: {} } }) }) })],
    ['a rendered template the guard refuses (an IAM user)', 'UPGRADE_TEMPLATE_REFUSED', 'validating', () => world({
      renderer: (input) => {
        const out = renderAccountTemplate(JSON.parse(input), base);
        (out.template.Resources as Record<string, unknown>).Backdoor = { Type: 'AWS::IAM::User', Properties: {} };
        return { status: 0, stdout: JSON.stringify(out) };
      },
    })],
    ['a new parameter without a default', 'UPGRADE_NEEDS_OPERATOR', 'validating', () => world({
      renderer: (input) => {
        const out = renderAccountTemplate(JSON.parse(input), base);
        (out.template.Parameters as Record<string, unknown>).Required = { Type: 'String' };
        return { status: 0, stdout: JSON.stringify(out) };
      },
    })],
    ['a change set touching the machinery', 'UPGRADE_TEMPLATE_REFUSED', 'validating', () => world({ changes: [{ Type: 'Resource', ResourceChange: { Action: 'Modify', LogicalResourceId: 'UpgradeRole', Replacement: 'False' } }] })],
    ['a change set replacing the Function URL', 'UPGRADE_TEMPLATE_REFUSED', 'validating', () => world({ changes: [{ Type: 'Resource', ResourceChange: { Action: 'Modify', LogicalResourceId: 'FunctionUrl', Replacement: 'True' } }] })],
    ['a change set CloudFormation could not create', 'UPGRADE_TEMPLATE_REFUSED', 'validating', () => world({ changeSetStatus: { Status: 'FAILED', StatusReason: 'Template format error' } })],
    ['a stack update that rolls back', 'UPGRADE_STACK_FAILED', 'updating_stack', () => world({ updateStatuses: ['UPDATE_IN_PROGRESS', 'UPDATE_ROLLBACK_IN_PROGRESS', 'UPDATE_ROLLBACK_COMPLETE'] })],
    ['a code update failing three times', 'UPGRADE_CODE_FAILED', 'updating_code', () => world({ codeFailures: { [fnName('runner')]: 3 } })],
  ];

  it.each(cases)('%s → %s', async (_label, code, stage, make) => {
    const r = await run(make());
    expect([r.result, r.stage, r.exitCode]).toEqual([code, stage, 1]);
    expect(r.writes.at(-1)).toBe(`PB_UPGRADE_STAGE=${stage}\nPB_UPGRADE_RESULT=${code}\n`);
  });

  it('deletes the change set it created when the change set is refused', async () => {
    const r = await run(world({ changes: [{ Type: 'Resource', ResourceChange: { Action: 'Modify', LogicalResourceId: 'UpgradeProject', Replacement: 'False' } }] }));
    expect(r.result).toBe('UPGRADE_TEMPLATE_REFUSED');
    expect(has(r, 'cloudformation execute-change-set')).toBe(false);
    expect(r.calls.filter((c) => c[1] === 'delete-change-set')).toHaveLength(2);
  });

  it('an unexpected failure mid-stage reports that stage with its failure code', async () => {
    const r = await run(world({ crashOn: 'cloudformation get-template' }));
    expect([r.result, r.stage]).toEqual(['UPGRADE_TEMPLATE_REFUSED', 'validating']);
  });
});

describe('zipOne', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pm-zip-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('writes a zip that unzip reads back byte for byte', () => {
    const data = Buffer.from('export const handler = async () => "ok";\n'.repeat(50));
    writeFileSync(join(dir, 'a.zip'), zipOne('index.mjs', data));
    expect(execFileSync('unzip', ['-p', join(dir, 'a.zip'), 'index.mjs'])).toEqual(data);
    expect(execFileSync('unzip', ['-Z1', join(dir, 'a.zip')]).toString().trim()).toBe('index.mjs');
  });
});

describe('the renderer sandbox (systemDeps().runRenderer, a real node child)', () => {
  const sandbox = systemDeps({ AWS_REGION: 'us-east-1', AWS_SECRET_ACCESS_KEY: 'x'.repeat(24) }).runRenderer;
  const js = (src: string) => Buffer.from(src);

  it('feeds stdin and returns stdout', () => {
    const r = sandbox(js('let s = ""; process.stdin.on("data", (d) => { s += d; }); process.stdin.on("end", () => process.stdout.write(s.toUpperCase()));'), 'abc');
    expect(r).toEqual({ status: 0, stdout: 'ABC' });
  });

  it('gives it no environment (no AWS credentials)', () => {
    // (macOS adds __CF_USER_TEXT_ENCODING to every process; nothing of ours gets through.)
    const keys = JSON.parse(sandbox(js('process.stdout.write(JSON.stringify(Object.keys(process.env)));'), '').stdout) as string[];
    expect(keys.filter((k) => k !== '__CF_USER_TEXT_ENCODING')).toEqual([]);
  });

  it('denies reading anything but its own file, and spawning processes', () => {
    expect(sandbox(js('import { readFileSync } from "node:fs"; readFileSync("/etc/hosts");'), '').status).not.toBe(0);
    expect(sandbox(js('import { execSync } from "node:child_process"; execSync("true");'), '').status).not.toBe(0);
  });

  it('kills a renderer that floods its output', () => {
    // 3 MB in one write: over the 2 MB cap without the child itself running out of memory.
    expect(sandbox(js('process.stdout.write("x".repeat(3 << 20));'), '').status).toBeNull();
  });

  it('uses --permission from Node 23 and --experimental-permission before (the build image runs Node 20)', () => {
    expect(permissionFlag('20.18.1')).toBe('--experimental-permission');
    expect(permissionFlag('22.12.0')).toBe('--experimental-permission');
    expect(permissionFlag('26.14.0')).toBe('--permission');
  });
});
