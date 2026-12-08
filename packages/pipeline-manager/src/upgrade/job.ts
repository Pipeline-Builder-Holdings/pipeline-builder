// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The account connector's SELF-UPGRADE job: what the stack's upgrade CodeBuild
 * project runs (bundled into dist/lambda/runner-upgrade-job.js; setup-account
 * pins it in the template bucket by sha256 and the buildspec verifies that
 * before `node <file>`). It runs with UpgradeRole's own credentials and talks
 * to AWS only through the `aws` CLI (argument arrays, never a shell) and to
 * nothing but https://registry.npmjs.org.
 *
 * Stages (api-core RUNNER_UPGRADE_STAGES), each written to
 * {@link UPGRADE_RESULT_FILE} as it STARTS (`PB_UPGRADE_STAGE=<stage>`), so a
 * crash leaves the last stage; the end adds `PB_UPGRADE_RESULT=<code>` (a
 * RUNNER_UPGRADE_RESULT_CODES value, never a message). Exit 0 on OK /
 * DRY_RUN_OK, 1 otherwise.
 *
 * 1. starting — every input validated (a malformed trusted input, or a job
 *    script that is not the pinned one: UPGRADE_JOB_TAMPERED).
 * 2. resolving — own stack *_COMPLETE (UPGRADE_STACK_BUSY), the stack policy
 *    lock (UPGRADE_STACK_POLICY_MISSING), the packument: exact version exists,
 *    stable, newer than the stack's PipelineManagerVersion, older than
 *    MIN_RELEASE_AGE_HOURS.
 * 3. verifying — tarball from registry.npmjs.org, sha512 = dist.integrity,
 *    registry ECDSA signature, npm provenance (provenance.ts); then only the
 *    package.json (protocol), the renderer and the three handler bundles.
 * 4. rendering — the NEW release's renderer, sandboxed: node's permission
 *    model (read only its own file; no child processes, workers or addons),
 *    an empty environment (no AWS credentials), 60 s, 2 MB of output.
 * 5. validating — template-guard.ts; the template to S3 under
 *    pipeline-builder-account/upgrade/<runner id>/; change set
 *    `pb-upgrade-<request id[0:8]>` keeping every parameter but
 *    PipelineManagerVersion; the described changes checked. A dry run
 *    (PB_DRY_RUN=true) prints them, deletes the change set: DRY_RUN_OK.
 * 6. updating_stack — execute, wait for UPDATE_COMPLETE (else UPGRADE_STACK_FAILED).
 * 7. updating_code — each existing function's code from the release (3 tries,
 *    else UPGRADE_CODE_FAILED). Then done / OK.
 */

import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  AWS_REGION_PATTERN, isNewerStableVersion, isStableSemver, SELF_UPGRADE_PACKAGE, SELF_UPGRADE_PROTOCOL, UPGRADE_JOB_ENV,
  UPGRADE_RESULT_DRY_RUN_OK, UPGRADE_RESULT_OK,
  type RunnerUpgradeErrorCode, type RunnerUpgradeResultCode, type RunnerUpgradeStage,
} from '@pipeline-builder/api-core/pipeline-runners';
import { attestationsUrlOf, checkProvenance } from './provenance.js';
import { extractTarGz, TarError } from './tar.js';
import { checkChangeSet, guardTemplate, stackPolicyLocked } from './template-guard.js';
import { RENDER_PROTOCOL } from './template-options.js';
import { zipOne } from './zip.js';
import {
  SELF_UPGRADE_MIN_RELEASE_AGE_HOURS, UPGRADE_CHANGE_SET_PREFIX, UPGRADE_RESULT_FILE, upgradeJobKey, upgradeTemplatePrefix,
} from '../utils/account-template.js';
import { integrityOfBuffer, NPM_KEYS_URL, parseRegistryKeys, signatureValid } from '../utils/npm-verify.js';

export const REGISTRY = 'https://registry.npmjs.org/';
const PACKUMENT_URL = `${REGISTRY}${SELF_UPGRADE_PACKAGE.replace('/', '%2f')}`;

/** Release files the job reads (all else in the tarball is ignored). */
const FILES = {
  packageJson: 'package/package.json',
  renderer: 'package/dist/lambda/account-template-render.js',
  runner: 'package/dist/lambda/runner-handler.js',
  events: 'package/dist/lambda/events-handler.js',
  renew: 'package/dist/lambda/token-renew-handler.js',
} as const;

/** The functions whose code the job replaces: env name of the function → release bundle. */
const FUNCTIONS = [
  ['RUNNER_FUNCTION_NAME', FILES.runner],
  ['EVENTS_FUNCTION_NAME', FILES.events],
  ['RENEW_FUNCTION_NAME', FILES.renew],
] as const;

const LIMITS = {
  packumentBytes: 64 * 1024 * 1024,
  tarballBytes: 64 * 1024 * 1024,
  smallBytes: 4 * 1024 * 1024,
  renderTimeoutMs: 60_000,
  renderOutputBytes: 2 * 1024 * 1024,
  stackPollMs: 15_000,
  stackDeadlineMs: 35 * 60_000,
  changeSetPollMs: 5_000,
  changeSetDeadlineMs: 5 * 60_000,
  functionPollMs: 3_000,
  functionDeadlineMs: 3 * 60_000,
  codeAttempts: 3,
} as const;

/** Stack states an update may start from. */
const UPDATABLE = new Set(['CREATE_COMPLETE', 'UPDATE_COMPLETE', 'UPDATE_ROLLBACK_COMPLETE', 'IMPORT_COMPLETE', 'IMPORT_ROLLBACK_COMPLETE']);
const UPDATING = new Set(['UPDATE_IN_PROGRESS', 'UPDATE_COMPLETE_CLEANUP_IN_PROGRESS']);
const NO_CHANGES = /didn't contain changes|No updates are to be performed/i;

const PATTERNS = {
  STACK_NAME: /^[A-Za-z][A-Za-z0-9-]{0,127}$/,
  TEMPLATE_BUCKET: /^(?!xn--)[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/,
  FUNCTION: /^[A-Za-z0-9_-]{1,64}$/,
  RUNNER_ID: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
  REQUEST_ID: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
  SHA256: /^[0-9a-f]{64}$/,
  HOURS: /^(?:0|[1-9]\d{0,3})$/,
};

/** An `aws` CLI failure (its stderr). */
export class AwsCliError extends Error {
  constructor(readonly stderr: string) {
    super(stderr.trim().split('\n').pop() ?? 'aws CLI failed');
    this.name = 'AwsCliError';
  }
}

/** The process seams: injectable so tests never touch AWS, the registry or a real sandbox. */
export interface JobDeps {
  env: Readonly<Record<string, string | undefined>>;
  /** `aws <args> --region <r> --output json` → stdout; throws {@link AwsCliError}. */
  aws: (args: readonly string[]) => string;
  /** GET `url` (≤ `maxBytes`); throws on a network failure. */
  fetch: (url: string, maxBytes: number) => Promise<{ status: number; body: Buffer }>;
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
  /** Replace the result file's content. */
  writeResult: (content: string) => void;
  /** Write a scratch file, returning its path. */
  writeTemp: (name: string, data: Buffer | string) => string;
  /** Run the release's renderer sandboxed with `input` on stdin; status null = killed (timeout / output cap). */
  runRenderer: (bundle: Buffer, input: string) => { status: number | null; stdout: string };
  /** sha256 (hex) of the running job script, null when unreadable. */
  selfSha256: () => string | null;
  log: (line: string) => void;
}

export interface JobOutcome {
  result: RunnerUpgradeResultCode;
  stage: RunnerUpgradeStage;
  exitCode: number;
}

class JobFailure extends Error {
  constructor(readonly code: RunnerUpgradeErrorCode, message: string) { super(message); }
}
const fail = (code: RunnerUpgradeErrorCode, message: string): never => { throw new JobFailure(code, message); };

/** What an UNEXPECTED error in each stage is reported as (explicit refusals carry their own code). */
const STAGE_FAILURE: Record<RunnerUpgradeStage, RunnerUpgradeErrorCode> = {
  starting: 'UPGRADE_JOB_TAMPERED',
  resolving: 'UPGRADE_REGISTRY_UNREACHABLE',
  verifying: 'UPGRADE_INTEGRITY_FAILED',
  rendering: 'UPGRADE_RENDER_FAILED',
  validating: 'UPGRADE_TEMPLATE_REFUSED',
  updating_stack: 'UPGRADE_STACK_FAILED',
  updating_code: 'UPGRADE_CODE_FAILED',
  done: 'UPGRADE_CODE_FAILED',
};

interface Inputs {
  stackName: string;
  bucket: string;
  minAgeHours: number;
  runnerId: string;
  region: string;
  requestId: string;
  target: string | null;
  dryRun: boolean;
  functions: Array<{ name: string; file: string }>;
}

type Obj = Record<string, any>;
const json = (s: string, what: string): Obj => {
  try {
    const v = JSON.parse(s) as unknown;
    if (v && typeof v === 'object') return v as Obj;
  } catch { /* fall through */ }
  throw new Error(`${what} is not JSON`);
};

/** Run the job. Never throws: every failure is a result code. */
export async function runUpgradeJob(deps: JobDeps): Promise<JobOutcome> {
  let stage: RunnerUpgradeStage = 'starting';
  const enter = (s: RunnerUpgradeStage) => {
    stage = s;
    deps.writeResult(`${UPGRADE_JOB_ENV.stage}=${s}\n`);
    deps.log(`[upgrade] ${s}`);
  };
  const finish = (result: RunnerUpgradeResultCode): JobOutcome => {
    deps.writeResult(`${UPGRADE_JOB_ENV.stage}=${stage}\n${UPGRADE_JOB_ENV.result}=${result}\n`);
    deps.log(`[upgrade] result ${result}`);
    return { result, stage, exitCode: result === UPGRADE_RESULT_OK || result === UPGRADE_RESULT_DRY_RUN_OK ? 0 : 1 };
  };
  try {
    enter('starting');
    const inputs = readInputs(deps);
    const result = await upgrade(deps, inputs, enter);
    return finish(result);
  } catch (e) {
    if (e instanceof JobFailure) {
      deps.log(`[upgrade] ${e.code}: ${e.message}`);
      return finish(e.code);
    }
    deps.log(`[upgrade] unexpected failure in ${stage}: ${(e as Error).message}`);
    return finish(STAGE_FAILURE[stage]);
  }
}

function readInputs(deps: JobDeps): Inputs {
  const env = deps.env;
  const need = (name: string, pattern: RegExp): string => {
    const v = env[name] ?? '';
    if (!pattern.test(v)) fail('UPGRADE_JOB_TAMPERED', `${name} is missing or malformed`);
    return v;
  };
  const stackName = need('STACK_NAME', PATTERNS.STACK_NAME);
  const bucket = need('TEMPLATE_BUCKET', PATTERNS.TEMPLATE_BUCKET);
  const minAgeHours = Number(need('MIN_RELEASE_AGE_HOURS', PATTERNS.HOURS));
  if (minAgeHours < SELF_UPGRADE_MIN_RELEASE_AGE_HOURS.min || minAgeHours > SELF_UPGRADE_MIN_RELEASE_AGE_HOURS.max) {
    fail('UPGRADE_JOB_TAMPERED', 'MIN_RELEASE_AGE_HOURS is out of range');
  }
  const runnerId = need('PB_RUNNER_ID', PATTERNS.RUNNER_ID);
  const region = need('AWS_REGION', AWS_REGION_PATTERN);
  const requestId = need(UPGRADE_JOB_ENV.requestId, PATTERNS.REQUEST_ID);
  const jobSha = need('UPGRADE_JOB_SHA256', PATTERNS.SHA256);
  if (env.UPGRADE_JOB_KEY !== upgradeJobKey(runnerId, jobSha)) fail('UPGRADE_JOB_TAMPERED', 'UPGRADE_JOB_KEY is not the pinned job script');
  if (deps.selfSha256() !== jobSha) fail('UPGRADE_JOB_TAMPERED', 'the running job script is not the pinned one');
  const functions = FUNCTIONS.flatMap(([name, file]) => {
    const v = env[name] ?? '';
    if (v === '') return [];
    if (!PATTERNS.FUNCTION.test(v)) fail('UPGRADE_JOB_TAMPERED', `${name} is malformed`);
    return [{ name: v, file }];
  });
  const dryRun = env[UPGRADE_JOB_ENV.dryRun] === 'true';
  const rawTarget = env[UPGRADE_JOB_ENV.targetVersion] ?? '';
  // Only a dry run may leave the target to the registry's `latest`.
  if (rawTarget === '' && !dryRun) fail('UPGRADE_PRERELEASE_REFUSED', `${UPGRADE_JOB_ENV.targetVersion} is not set`);
  if (rawTarget !== '' && !isStableSemver(rawTarget)) fail('UPGRADE_PRERELEASE_REFUSED', `${rawTarget} is not a stable x.y.z release`);
  return { stackName, bucket, minAgeHours, runnerId, region, requestId, target: rawTarget || null, dryRun, functions };
}

/** registry.npmjs.org only, over https, by exact prefix. */
async function registryGet(deps: JobDeps, url: string, maxBytes: number): Promise<{ status: number; body: Buffer }> {
  if (!url.startsWith(REGISTRY)) throw new Error(`refusing a non-registry URL: ${url}`);
  try {
    return await deps.fetch(url, maxBytes);
  } catch (e) {
    return fail('UPGRADE_REGISTRY_UNREACHABLE', `GET ${url}: ${(e as Error).message}`);
  }
}

async function upgrade(deps: JobDeps, inp: Inputs, enter: (s: RunnerUpgradeStage) => void): Promise<RunnerUpgradeResultCode> {
  const S = ['--stack-name', inp.stackName];
  const changeSetName = `${UPGRADE_CHANGE_SET_PREFIX}${inp.requestId.slice(0, 8)}`;

  // ── resolving ──────────────────────────────────────────────────────────────
  enter('resolving');
  const describe = () => {
    try {
      const stack = json(deps.aws(['cloudformation', 'describe-stacks', ...S]), 'describe-stacks').Stacks?.[0] as Obj | undefined;
      if (!stack) throw new Error('no such stack');
      return stack;
    } catch (e) {
      return fail('UPGRADE_STACK_BUSY', `could not describe ${inp.stackName}: ${(e as Error).message}`);
    }
  };
  const stack = describe();
  if (!UPDATABLE.has(stack.StackStatus)) fail('UPGRADE_STACK_BUSY', `${inp.stackName} is ${String(stack.StackStatus)}`);
  const arn = /^arn:(aws[a-z-]*):cloudformation:[^:]+:(\d{12}):stack\//.exec(String(stack.StackId ?? ''));
  if (!arn) throw new Error('the stack id is not a stack ARN');
  const [, partition, account] = arn as unknown as [string, string, string];
  const params = new Map<string, string>();
  for (const p of (stack.Parameters ?? []) as Obj[]) if (typeof p.ParameterKey === 'string') params.set(p.ParameterKey, String(p.ParameterValue ?? ''));
  const current = params.get('PipelineManagerVersion') ?? '';

  let policy: unknown;
  try {
    policy = json(deps.aws(['cloudformation', 'get-stack-policy', ...S]), 'get-stack-policy').StackPolicyBody;
  } catch (e) {
    fail('UPGRADE_STACK_POLICY_MISSING', `could not read the stack policy: ${(e as Error).message}`);
  }
  if (!stackPolicyLocked(policy)) fail('UPGRADE_STACK_POLICY_MISSING', 'the stack policy does not lock the self-upgrade machinery');

  const pk = await registryGet(deps, PACKUMENT_URL, LIMITS.packumentBytes);
  if (pk.status !== 200) fail('UPGRADE_REGISTRY_UNREACHABLE', `the registry answered ${pk.status} for the packument`);
  let packument: Obj;
  try { packument = json(pk.body.toString('utf8'), 'the packument'); } catch { return fail('UPGRADE_REGISTRY_UNREACHABLE', 'the packument is not JSON'); }
  const target = inp.target ?? packument['dist-tags']?.latest;
  if (!isStableSemver(target)) return fail('UPGRADE_PRERELEASE_REFUSED', `the registry's latest (${String(target)}) is not a stable release`);
  deps.log(`[upgrade] ${SELF_UPGRADE_PACKAGE} ${current || '(unknown)'} → ${target}${inp.dryRun ? ' (dry run)' : ''}`);
  const manifest = packument.versions?.[target] as Obj | undefined;
  if (!manifest || manifest.name !== SELF_UPGRADE_PACKAGE || manifest.version !== target) fail('UPGRADE_VERSION_NOT_FOUND', `${target} is not on the registry`);
  if (!isNewerStableVersion(target, current)) fail('UPGRADE_NOT_NEWER', `${target} is not newer than the installed ${current}`);
  const published = Date.parse(String(packument.time?.[target] ?? ''));
  if (Number.isNaN(published)) fail('UPGRADE_VERSION_NOT_FOUND', `the registry has no publish time for ${target}`);
  const ageMs = deps.now().getTime() - published;
  if (ageMs < inp.minAgeHours * 3_600_000) {
    fail('UPGRADE_RELEASE_TOO_NEW', `${target} was published ${Math.max(0, Math.floor(ageMs / 3_600_000))} h ago; the minimum age is ${inp.minAgeHours} h`);
  }

  // ── verifying ──────────────────────────────────────────────────────────────
  enter('verifying');
  const dist = (manifest!.dist ?? {}) as Obj;
  const tarballUrl = String(dist.tarball ?? '');
  if (!tarballUrl.startsWith(REGISTRY)) fail('UPGRADE_INTEGRITY_FAILED', `the tarball is not served by ${REGISTRY}`);
  const integrity = typeof dist.integrity === 'string' && dist.integrity.startsWith('sha512-') ? dist.integrity : fail('UPGRADE_INTEGRITY_FAILED', 'no sha512 dist.integrity');
  const tb = await registryGet(deps, tarballUrl, LIMITS.tarballBytes);
  if (tb.status !== 200) fail('UPGRADE_REGISTRY_UNREACHABLE', `the registry answered ${tb.status} for the tarball`);
  const tarball = tb.body;
  if (integrityOfBuffer(tarball) !== integrity) fail('UPGRADE_INTEGRITY_FAILED', 'the tarball does not match dist.integrity');

  const keysRes = await registryGet(deps, NPM_KEYS_URL, LIMITS.smallBytes);
  const keys = keysRes.status === 200 ? parseRegistryKeys(keysRes.body.toString('utf8'), new Date(published)) : null;
  if (!keys) fail('UPGRADE_REGISTRY_UNREACHABLE', 'could not read npm\'s signing keys');
  const signatures = Array.isArray(dist.signatures) ? (dist.signatures as Array<{ keyid: string; sig: string }>) : [];
  if (!signatureValid({ version: target, integrity, signatures }, keys!, SELF_UPGRADE_PACKAGE)) fail('UPGRADE_SIGNATURE_FAILED', 'no valid registry signature');

  const attUrl = attestationsUrlOf(dist, target);
  if (!attUrl) fail('UPGRADE_PROVENANCE_FAILED', `${target} has no provenance attestation on the registry`);
  const att = await registryGet(deps, attUrl!, LIMITS.smallBytes);
  if (att.status === 404) fail('UPGRADE_PROVENANCE_FAILED', 'the registry has no attestations document');
  if (att.status !== 200) fail('UPGRADE_REGISTRY_UNREACHABLE', `the registry answered ${att.status} for the attestations`);
  let attDoc: unknown = null;
  try { attDoc = JSON.parse(att.body.toString('utf8')); } catch { attDoc = null; }
  const verdict = checkProvenance(attDoc, { version: target, tarballSha512Hex: createHash('sha512').update(tarball).digest('hex') });
  if (!verdict.ok) fail('UPGRADE_PROVENANCE_FAILED', verdict.reason);

  let files: Map<string, Buffer>;
  try {
    files = extractTarGz(tarball, Object.values(FILES));
  } catch (e) {
    return fail('UPGRADE_INTEGRITY_FAILED', e instanceof TarError ? e.message : 'the tarball could not be read');
  }
  let pkg: Obj = {};
  try { pkg = json(files.get(FILES.packageJson)?.toString('utf8') ?? '', 'package.json'); } catch { pkg = {}; }
  if (pkg.name !== SELF_UPGRADE_PACKAGE || pkg.version !== target || pkg.pipelineBuilder?.selfUpgradeProtocol !== SELF_UPGRADE_PROTOCOL) {
    fail('UPGRADE_PROTOCOL_MISMATCH', `${target} does not speak self-upgrade protocol ${SELF_UPGRADE_PROTOCOL}`);
  }
  for (const f of Object.values(FILES)) if (!files.has(f)) fail('UPGRADE_PROTOCOL_MISMATCH', `${target} has no ${f}`);

  // ── rendering ──────────────────────────────────────────────────────────────
  enter('rendering');
  const newParams: Record<string, string> = Object.fromEntries(params);
  newParams.PipelineManagerVersion = target;
  const rendered = deps.runRenderer(files.get(FILES.renderer)!, JSON.stringify({ protocol: RENDER_PROTOCOL, parameters: newParams }));
  if (rendered.status !== 0) fail('UPGRADE_RENDER_FAILED', `the renderer ${rendered.status === null ? 'was killed (timeout or output cap)' : `exited ${rendered.status}`}`);
  let out: Obj;
  try { out = json(rendered.stdout, 'the renderer output'); } catch { return fail('UPGRADE_RENDER_FAILED', 'the renderer output is not JSON'); }
  if (out.protocol !== RENDER_PROTOCOL || !out.template || typeof out.template !== 'object' || typeof out.template.Resources !== 'object') {
    fail('UPGRADE_RENDER_FAILED', 'the renderer answered another protocol or no template');
  }

  // ── validating ─────────────────────────────────────────────────────────────
  enter('validating');
  const body = json(deps.aws(['cloudformation', 'get-template', ...S, '--template-stage', 'Original']), 'get-template').TemplateBody;
  const live = typeof body === 'string' ? json(body, 'the live template') : (body as Obj);
  const guarded = guardTemplate(out.template as Obj, live, params.keys());
  if (!guarded.ok) fail(guarded.code, guarded.reason);
  const template = (guarded as { template: Obj }).template;

  const key = `${upgradeTemplatePrefix(inp.runnerId)}${inp.requestId}.json`;
  const templateFile = deps.writeTemp('template.json', JSON.stringify(template));
  deps.aws(['s3api', 'put-object', '--bucket', inp.bucket, '--key', key, '--body', templateFile, '--content-type', 'application/json', '--expected-bucket-owner', account]);
  const host = partition === 'aws-cn' ? 'amazonaws.com.cn' : 'amazonaws.com';
  const templateUrl = `https://${inp.bucket}.s3.${inp.region}.${host}/${key}`;

  const changeSetParams = Object.keys((template.Parameters ?? {}) as Obj).flatMap((k): Array<{ ParameterKey: string; ParameterValue?: string; UsePreviousValue?: boolean }> => {
    if (k === 'PipelineManagerVersion') return [{ ParameterKey: k, ParameterValue: target }];
    if (params.has(k)) return [{ ParameterKey: k, UsePreviousValue: true }];
    return []; // new, with a default (the guard refused one without)
  });
  const paramsFile = deps.writeTemp('parameters.json', JSON.stringify(changeSetParams));
  const CS = [...S, '--change-set-name', changeSetName];
  const deleteChangeSet = () => {
    try {
      deps.aws(['cloudformation', 'delete-change-set', ...CS]);
    } catch (e) {
      if (!(e instanceof AwsCliError && /ChangeSetNotFound|does not exist/.test(e.stderr))) throw e;
    }
  };
  // Idempotent: an earlier attempt of this request may have left its change set.
  deleteChangeSet();
  deps.aws(['cloudformation', 'create-change-set', ...CS, '--change-set-type', 'UPDATE', '--template-url', templateUrl,
    '--parameters', `file://${paramsFile}`, '--capabilities', 'CAPABILITY_IAM', 'CAPABILITY_NAMED_IAM',
    '--description', `pipeline-builder self-upgrade to ${target}`]);

  let cs: Obj = {};
  const changes: unknown[] = [];
  for (const started = deps.now().getTime(); ;) {
    cs = json(deps.aws(['cloudformation', 'describe-change-set', ...CS]), 'describe-change-set');
    if (cs.Status === 'CREATE_COMPLETE' || cs.Status === 'FAILED') break;
    if (deps.now().getTime() - started > LIMITS.changeSetDeadlineMs) fail('UPGRADE_TEMPLATE_REFUSED', 'the change set was not created in time');
    await deps.sleep(LIMITS.changeSetPollMs);
  }
  let noChanges = false;
  if (cs.Status === 'FAILED') {
    if (!NO_CHANGES.test(String(cs.StatusReason ?? ''))) {
      deleteChangeSet();
      fail('UPGRADE_TEMPLATE_REFUSED', `CloudFormation refused the change set: ${String(cs.StatusReason ?? 'no reason')}`);
    }
    noChanges = true;
  } else {
    changes.push(...((cs.Changes ?? []) as unknown[]));
    for (let page = cs; typeof page.NextToken === 'string';) {
      page = json(deps.aws(['cloudformation', 'describe-change-set', ...CS, '--next-token', page.NextToken]), 'describe-change-set');
      changes.push(...((page.Changes ?? []) as unknown[]));
    }
    const check = checkChangeSet(changes);
    if (!check.ok) {
      deleteChangeSet();
      fail(check.code, check.reason);
    }
  }

  if (inp.dryRun) {
    deps.log(noChanges ? '[upgrade] no stack changes' : `[upgrade] ${changes.length} stack change(s):`);
    for (const c of changes) {
      const rc = ((c as Obj).ResourceChange ?? {}) as Obj;
      deps.log(`  ${String(rc.Action).padEnd(7)} ${String(rc.LogicalResourceId).padEnd(32)} ${String(rc.ResourceType ?? '')}${rc.Replacement === 'True' ? '  (replacement)' : ''}`);
    }
    deleteChangeSet();
    enter('done');
    return UPGRADE_RESULT_DRY_RUN_OK;
  }

  // ── updating_stack ─────────────────────────────────────────────────────────
  enter('updating_stack');
  if (noChanges) {
    deps.log('[upgrade] the release changes no stack resources');
    deleteChangeSet();
  } else {
    deps.aws(['cloudformation', 'execute-change-set', ...CS]);
    for (const started = deps.now().getTime(); ;) {
      await deps.sleep(LIMITS.stackPollMs);
      const status = String(describe().StackStatus);
      if (status === 'UPDATE_COMPLETE') break;
      if (!UPDATING.has(status)) fail('UPGRADE_STACK_FAILED', `the stack update ended ${status}`);
      if (deps.now().getTime() - started > LIMITS.stackDeadlineMs) fail('UPGRADE_STACK_FAILED', 'the stack update did not finish in time');
    }
  }

  // ── updating_code ──────────────────────────────────────────────────────────
  enter('updating_code');
  for (const fn of inp.functions) {
    try {
      deps.aws(['lambda', 'get-function-configuration', '--function-name', fn.name]);
    } catch (e) {
      if (e instanceof AwsCliError && /ResourceNotFoundException/.test(e.stderr)) continue;
      fail('UPGRADE_CODE_FAILED', `could not read ${fn.name}: ${(e as Error).message}`);
    }
    const zip = deps.writeTemp(`${fn.name}.zip`, zipOne('index.mjs', files.get(fn.file)!));
    let done = false;
    for (let attempt = 1; attempt <= LIMITS.codeAttempts && !done; attempt++) {
      try {
        deps.aws(['lambda', 'update-function-code', '--function-name', fn.name, '--zip-file', `fileb://${zip}`]);
        done = await functionUpdated(deps, fn.name);
      } catch (e) {
        deps.log(`[upgrade] ${fn.name} code update attempt ${attempt} failed: ${(e as Error).message}`);
      }
      if (!done && attempt < LIMITS.codeAttempts) await deps.sleep(LIMITS.functionPollMs * attempt);
    }
    if (!done) fail('UPGRADE_CODE_FAILED', `${fn.name}'s code did not update`);
  }
  enter('done');
  return UPGRADE_RESULT_OK;
}

/** Wait for a function's LastUpdateStatus to settle: true on Successful. */
async function functionUpdated(deps: JobDeps, name: string): Promise<boolean> {
  for (const started = deps.now().getTime(); ;) {
    const cfg = json(deps.aws(['lambda', 'get-function-configuration', '--function-name', name]), 'get-function-configuration');
    if (cfg.LastUpdateStatus === 'Successful') return true;
    if (cfg.LastUpdateStatus === 'Failed') return false;
    if (deps.now().getTime() - started > LIMITS.functionDeadlineMs) return false;
    await deps.sleep(LIMITS.functionPollMs);
  }
}

/** Node's permission flag (stable as `--permission` from Node 23; the build image runs Node 20). */
export function permissionFlag(nodeVersion: string = process.versions.node): string {
  return Number(nodeVersion.split('.')[0]) >= 23 ? '--permission' : '--experimental-permission';
}

/** The real seams (the CodeBuild container). */
export function systemDeps(env: NodeJS.ProcessEnv = process.env): JobDeps {
  const scratch = mkdtempSync(join(tmpdir(), 'pb-upgrade-'));
  const region = env.AWS_REGION ?? '';
  return {
    env,
    aws: (args) => {
      try {
        return execFileSync('aws', [...args, '--region', region, '--output', 'json'], {
          encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (e) {
        const err = e as { stderr?: string | Buffer; message: string };
        throw new AwsCliError(String(err.stderr ?? '') || err.message);
      }
    },
    fetch: async (url, maxBytes) => {
      const res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(120_000), headers: { accept: 'application/json' } });
      if (!res.body) return { status: res.status, body: Buffer.alloc(0) };
      const chunks: Buffer[] = [];
      let total = 0;
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        total += chunk.length;
        if (total > maxBytes) throw new Error(`response over ${maxBytes} bytes`);
        chunks.push(Buffer.from(chunk));
      }
      return { status: res.status, body: Buffer.concat(chunks) };
    },
    now: () => new Date(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    writeResult: (content) => writeFileSync(UPGRADE_RESULT_FILE, content),
    writeTemp: (name, data) => {
      const p = join(scratch, name);
      writeFileSync(p, data);
      return p;
    },
    runRenderer: (bundle, input) => {
      // A directory of its own holding only the renderer; .mjs so node never
      // looks for a package.json to decide the module type.
      // realpath: node checks the permission against the resolved path (macOS /var → /private/var).
      const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pb-render-')));
      const file = join(dir, 'render.mjs');
      writeFileSync(file, bundle, { mode: 0o444 });
      const r = spawnSync(process.execPath, [permissionFlag(), `--allow-fs-read=${file}`, file], {
        input,
        env: {},
        encoding: 'utf8',
        timeout: LIMITS.renderTimeoutMs,
        maxBuffer: LIMITS.renderOutputBytes,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      if (r.stderr) process.stderr.write(r.stderr.slice(0, 4000));
      return { status: r.error ? null : r.status, stdout: r.stdout ?? '' };
    },
    selfSha256: () => {
      try { return createHash('sha256').update(readFileSync(process.argv[1] ?? '')).digest('hex'); } catch { return null; }
    },
    log: (line) => { process.stdout.write(`${line}\n`); },
  };
}

// `node runner-upgrade-job.js`: run, exit with the job's code.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void runUpgradeJob(systemDeps()).then((o) => process.exit(o.exitCode));
}
