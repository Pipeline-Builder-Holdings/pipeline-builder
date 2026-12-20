// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `infra setup-account`: flag validation; the ORDER of every flow — list the
 * account's runner stacks, register a pending runner, deploy ONCE with its id
 * (stack pipeline-builder-runner-<runnerId>, label as a tag), PATCH the endpoint
 * (the platform pings), update in place, delete; one runner per AWS account per
 * org (refuse a second of the same org, warn beside another org's, ask beside a
 * parent's shared runner); the signing-key check and --generate-key; step-up on
 * every platform write; the operator-facing messages for the platform's
 * refusals; the events-stack check and --with-events; the bundle SHA-256; and a
 * dry run that makes no call at all.
 */

import { describe, it, expect, jest } from '@jest/globals';

// The dry-run CLI test must prove nothing is spawned: every child_process entry point records and throws.
const realCp = await import('node:child_process');
const cpCalls: string[] = [];
const trap = (what: string) => (...a: unknown[]) => { cpCalls.push(`${what} ${String(a[0])}`); throw new Error(`dry run called ${what}`); };
const cpMock = { ...realCp, execFileSync: trap('execFileSync'), execSync: trap('execSync'), spawn: trap('spawn') };
jest.unstable_mockModule('child_process', () => ({ ...cpMock, default: cpMock }));

const {
  setupAccountFlow, removeAccountFlow, setupAccount, removeAccount, explainRunnerError,
  runnersUnavailableMessage, NO_ORG_KEY_MESSAGE, KEY_UNREADABLE_MESSAGE, classifyAccountRunners, prefixesOverlap, SETUP_ACCOUNT_HELP,
  RENEWABLE_LEAVES, RETAINED_RESOURCES,
} = await import('../src/commands/setup-account.js');
const { planAccount, describePlan, prefixesFromPipelineNames } = await import('../src/commands/setup-account-plan.js');
const { runnerStackInfo, scanRegionStacks } = await import('../src/commands/setup-account-deps.js');
type AccountDeps = import('../src/commands/setup-account-deps.js').AccountDeps;
type RunnerStackInfo = import('../src/commands/setup-account-deps.js').RunnerStackInfo;

const ENDPOINT = 'https://abc123.lambda-url.us-east-1.on.aws/';
const SHA = 'a'.repeat(64);
const JOB_SHA = 'b'.repeat(64);

/** An ApiError-shaped refusal (the CLI client rejects with `status` + `response.data`). */
const refused = (status: number, data: Record<string, unknown>) => Object.assign(new Error(String(data.message ?? status)), { status, response: { status, data } });

const keySummary = (kid: string) => ({ kid, state: 'active', createdAt: '2026-11-01T00:00:00Z', createdBy: 'u1', activatesAt: '2026-11-01T00:00:00Z', retireAfter: null, ageDays: 18 });
/** An own-mode root org with an active key: the ordinary case. */
const ACTIVE_KEY = {
  mode: 'own',
  isRootOrg: true,
  active: keySummary('kid-active-123456'),
  next: null,
  retiring: null,
  rotation: 'none',
  inheritedFrom: null,
  inheritingTeams: 0,
  inheritingTeamNames: [],
  inheritingRunners: 1,
  transition: null,
  unreadable: false,
  maxAgeDays: 365,
};
const NO_KEY = { ...ACTIVE_KEY, active: null, inheritingRunners: 0 };

/** A runner stack in the account. */
const stack = (runnerId: string, over: Partial<RunnerStackInfo> = {}): RunnerStackInfo => ({
  stackName: `pipeline-builder-runner-${runnerId}`, region: 'us-east-1', runnerId, prefixes: ['acme-'], ...over,
});

function fakeDeps(opts: {
  /** The account's connector stacks with a runner (what listRunnerStacks finds). */
  stacks?: RunnerStackInfo[];
  /** Regions (other than home) already holding this connector's forwarder. */
  forwarders?: string[];
  /** Secrets that exist (default: every org credential). */
  secrets?: string[];
  /** The home region's CDK bootstrap bucket (default present). */
  bucket?: string | null;
  /** A reporting-only connector's stack already exists. */
  reportingStack?: boolean;
  own?: Array<Record<string, unknown>>;
  inherited?: Array<Record<string, unknown>>;
  signingKey?: Record<string, unknown> | null;
  available?: boolean;
  unavailableReason?: string;
  getError?: unknown;
  patchError?: unknown;
  patchStatus?: string;
  testResult?: Record<string, unknown>;
  names?: string[];
  deleteError?: unknown;
  keyDeleteError?: unknown;
  storedKey?: { keyId: string; serviceAccountId: string } | null;
  confirm?: boolean;
  /** The account's enabled regions (EC2 DescribeRegions), or the error reading them. */
  enabledRegions?: string[] | Error;
  /** CDK bootstrap version per region (missing = not bootstrapped). */
  bootstrap?: Record<string, number>;
  /** Stack status per stack name (default CREATE_COMPLETE for a deployed stack). */
  stackStatus?: Record<string, string>;
} = {}) {
  const calls: string[] = [];
  const detail: Record<string, unknown[]> = {};
  const warnings: string[] = [];
  const questions: string[] = [];
  const rec = (name: string, d?: unknown) => { calls.push(name); (detail[name] ??= []).push(d); };
  const deployed = new Set((opts.stacks ?? []).map((s) => s.stackName));
  if (opts.reportingStack) deployed.add('pipeline-builder-reporting-org-1');
  const bootstrapped: Record<string, number> = { ...(opts.bootstrap ?? { 'us-east-1': 28, 'eu-west-2': 28 }) };
  let stepUps = 0;
  const deps: AccountDeps = {
    platformBaseUrl: 'https://platform.example',
    stepUp: async () => { stepUps += 1; rec('stepUp'); return `su-${stepUps}`; },
    platform: {
      async get(url) {
        rec(`GET ${url}`);
        if (opts.getError) throw opts.getError;
        return {
          data: {
            available: opts.available ?? true,
            unavailableReason: opts.unavailableReason ?? null,
            platformEgressIps: null,
            own: opts.own ?? [],
            inherited: opts.inherited ?? [],
            signingKey: opts.signingKey === undefined ? ACTIVE_KEY : opts.signingKey,
          },
        } as any;
      },
      async post(url, data, headers) {
        rec(`POST ${url}`, { data, headers });
        // Like the real platform: a key may retire a SIBLING, never itself.
        if (url === '/api/auth/key/revoke') throw refused(400, { message: 'A key cannot revoke itself', code: 'SELF_REVOKE_REFUSED' });
        if (url.endsWith('/test')) return { data: opts.testResult ?? { ok: true, outcome: 'pong' } } as any;
        if (url.endsWith('/signing-key')) return { data: { ...NO_KEY, active: keySummary('kid-generated-abcdef') } } as any;
        return { data: { runner: { id: 'run-1', orgId: 'org-1', label: (data as any).label, status: 'pending' } } } as any;
      },
      async put(url, data, headers) {
        rec(`PUT ${url}`, { data, headers });
        return { data: { defaultRunnerId: (data as any).runnerId, defaultExplicit: true } } as any;
      },
      async patch(url, data, headers) {
        rec(`PATCH ${url}`, { data, headers });
        if (opts.patchError) throw opts.patchError;
        return { data: { runner: { id: 'run-1', status: opts.patchStatus ?? 'active' } } } as any;
      },
      async delete(url, headers) {
        rec(`DELETE ${url}`, { headers });
        if (url.includes('/service-accounts/')) {
          if (opts.keyDeleteError) throw opts.keyDeleteError;
          return {} as any;
        }
        if (opts.deleteError) throw opts.deleteError;
        return {} as any;
      },
    },
    async deployStack(a) { deployed.add(a.stackName); rec('deployStack', a); },
    async describeStack(name) {
      rec(`describeStack ${name}`);
      if (!deployed.has(name)) return undefined;
      return { status: opts.stackStatus?.[name] ?? 'CREATE_COMPLETE', outputs: { EndpointUrl: ENDPOINT, FunctionName: 'fn-runner', EventsFunctionName: 'fn-events', RenewFunctionName: 'fn-renew' }, parameters: {} };
    },
    async setStackPolicy(name, policy, region) { rec('setStackPolicy', { name, policy, region }); },
    async forwarderRegions(name, regions) { rec('forwarderRegions', { name, regions }); return (opts.forwarders ?? []).filter((r) => regions.includes(r)); },
    async accountId() { return '111111111111'; },
    async bootstrapBucket(region) { rec('bootstrapBucket', region); return opts.bucket === null ? undefined : (opts.bucket ?? 'cdk-hnb659fds-assets-111111111111-us-east-1'); },
    async readStoredKey(name, region) {
      rec('readStoredKey', { name, region });
      return opts.storedKey === null ? undefined : (opts.storedKey ?? { keyId: 'key-9', serviceAccountId: 'sa-9' });
    },
    // Recorded in `detail` only: the flows' call order below stays about the platform and the stacks.
    async enabledRegions(region) {
      (detail.enabledRegions ??= []).push(region);
      if (opts.enabledRegions instanceof Error) throw opts.enabledRegions;
      return opts.enabledRegions ?? ['us-east-1'];
    },
    async listRunnerStacks(regions, required) { rec('listRunnerStacks', { regions, required }); return opts.stacks ?? []; },
    async deleteStack(name, region) { deployed.delete(name); delete opts.stackStatus?.[name]; rec('deleteStack', { name, region }); },
    async uploadCode(fn, _region, bundle) { rec('uploadCode', `${bundle}:${fn}`); },
    upgradeJobSha256: () => JOB_SHA,
    async uploadUpgradeJob(a) { rec('uploadUpgradeJob', a); },
    async registeredPipelineNames() { rec('registry'); return opts.names ?? ['acme-app-pipeline', 'acme-web-pipeline']; },
    bundleSha256: () => SHA,
    async confirm(q) { questions.push(q); return opts.confirm ?? false; },
    warn: (m) => { warnings.push(m); },
    async organizationId() { rec('organizationId'); return 'org-1'; },
    async bootstrapVersion(region, qualifier) { rec('bootstrapVersion', { region, qualifier }); return bootstrapped[region]; },
    async runBootstrap(region, qualifier) { rec('runBootstrap', { region, qualifier }); bootstrapped[region] = 28; },
    async secretExists(name, region) {
      rec('secretExists', { name, region });
      return (opts.secrets ?? ['platform', 'reporting-ingest', 'registry-push', 'pipeline-registry-write'].map((l) => `pipeline-builder/org-1/${l}`)).includes(name);
    },
  };
  return { deps, calls, detail, warnings, questions };
}

const basePlan = (over: Record<string, unknown> = {}) => planAccount({ region: 'us-east-1', allowedPrefixes: 'acme-', ...over });

describe('planAccount', () => {
  it('defaults: runner and reporting on, the home region first, no name (kept / defaulted)', () => {
    const p = basePlan({ regions: 'eu-west-2,us-east-1' });
    expect(p).toMatchObject({ runner: true, reporting: true, region: 'us-east-1', regions: ['us-east-1', 'eu-west-2'], prefixes: ['acme-'], permissionsBoundaryArn: '' });
    expect(p.name).toBeUndefined();
  });

  it('a free-text name is trimmed; a name with control characters is refused', () => {
    expect(basePlan({ name: '  Prod — US East  ' }).name).toBe('Prod — US East');
    expect(() => basePlan({ name: 'bad\nname' })).toThrow(/--name must be 1-64 characters/);
  });

  it('prefixes and regions follow the platform\'s own rules (api-core): up to 100 characters, the CodePipeline name limit', () => {
    expect(basePlan({ allowedPrefixes: 'a'.repeat(100) }).prefixes).toEqual(['a'.repeat(100)]);
    expect(() => basePlan({ allowedPrefixes: 'a'.repeat(101) })).toThrow(/not a valid CodePipeline name prefix/);
    expect(() => basePlan({ allowedPrefixes: 'bad prefix' })).toThrow(/not a valid CodePipeline name prefix/);
    expect(() => basePlan({ region: 'us-east' })).toThrow(/not an AWS region/);
  });

  it('--no-runner and --no-reporting leave nothing; runner-only flags need the request handler', () => {
    expect(() => basePlan({ runner: false, reporting: false })).toThrow(/leave nothing/);
    for (const flag of [{ apiGateway: true, allowIp: ['1.2.3.4/32'] }, { deploy: true }, { name: 'x' }, { generateKey: true }, { account: 'x' }, { default: true }]) {
      expect(() => basePlan({ runner: false, ...flag })).toThrow(/needs the request handler/);
    }
    expect(() => basePlan({ dora: true, reporting: false })).toThrow(/--dora needs reporting/);
  });

  it('--alarm-topic takes an SNS topic ARN, needs reporting, and reaches the stack parameters', async () => {
    expect(basePlan({}).alarmTopicArn).toBe('');
    expect(basePlan({ alarmTopic: 'arn:aws:sns:us-east-1:111111111111:pages' }).alarmTopicArn).toBe('arn:aws:sns:us-east-1:111111111111:pages');
    expect(() => basePlan({ alarmTopic: 'arn:aws:sqs:us-east-1:111111111111:q' })).toThrow(/--alarm-topic/);
    expect(() => basePlan({ alarmTopic: 'arn:aws:sns:us-east-1:111111111111:pages', reporting: false })).toThrow(/--alarm-topic needs reporting/);
    const { accountStackParameters } = await import('../src/utils/account-template.js');
    const params = accountStackParameters({ orgId: 'o', platformBaseUrl: 'https://p', version: '1', regions: ['us-east-1'], prefixes: ['a-'], reporting: true, alarmTopicArn: 'arn:aws:sns:us-east-1:111111111111:pages' } as never);
    expect(params).toContain('AlarmTopicArn=arn:aws:sns:us-east-1:111111111111:pages');
  });

  it("'*' needs --yes; the boundary must be a policy ARN; deploy options need --deploy", () => {
    expect(() => basePlan({ allowedPrefixes: '*' })).toThrow(/--yes/);
    expect(basePlan({ allowedPrefixes: '*', yes: true }).prefixes).toEqual(['*']);
    expect(() => basePlan({ permissionsBoundary: 'nope' })).toThrow(/--permissions-boundary/);
    expect(basePlan({ permissionsBoundary: 'arn:aws:iam::111111111111:policy/b' }).permissionsBoundaryArn).toBe('arn:aws:iam::111111111111:policy/b');
    expect(() => basePlan({ deployTimeout: 30 })).toThrow(/--deploy-timeout applies only with --deploy/);
  });

  it('the dry run names the stack, the reporting pattern, the forwarders and the steps', () => {
    const d = describePlan(basePlan({ regions: 'us-east-1,eu-west-2' }), SHA) as any;
    expect(d.stackName).toBe('pipeline-builder-runner-<connectorId>');
    expect(d.reporting.forwarders).toEqual(['eu-west-2']);
    expect(d.reporting.eventPattern.detail).toEqual({ pipeline: [{ prefix: 'acme-' }] });
    expect(d.steps.join('\n')).toMatch(/reporting-ingest secret[\s\S]*CDK bootstrap bucket[\s\S]*register a pending connector[\s\S]*set the stack policy[\s\S]*forwarder/);
    expect((describePlan(basePlan({ runner: false })) as any).stackName).toBe('pipeline-builder-reporting-<orgId>');
    expect((describePlan(basePlan({ default: true })) as any).steps.at(-1)).toMatch(/default connector/);
    expect((describePlan(basePlan()) as any).steps.join('\n')).not.toMatch(/default connector/);
  });
});

describe('setup-account: a new connector', () => {
  it('checks the reporting credential and the template bucket, registers (default name), deploys via the bucket, sets the policy, uploads every Lambda, PATCHes the endpoint', async () => {
    const f = fakeDeps();
    const r = await setupAccountFlow(basePlan(), f.deps);
    const registered = (f.detail['POST /api/pipelines/runners'] as any[])[0];
    expect(registered.data).toEqual({ label: '111111111111 · us-east-1', regions: ['us-east-1'] });
    const deploy = (f.detail.deployStack as any[])[0];
    expect(deploy).toMatchObject({ stackName: 'pipeline-builder-runner-run-1', region: 'us-east-1', s3Bucket: 'cdk-hnb659fds-assets-111111111111-us-east-1' });
    expect(deploy.parameters).toEqual(expect.arrayContaining(['EnableRunner=true', 'EnableReporting=true', 'OrgId=org-1', 'NameSuffix=-run-1',
      'ReportingSecretName=pipeline-builder/org-1/reporting-ingest',
      'RenewSecretNames=pipeline-builder/org-1/platform,pipeline-builder/org-1/reporting-ingest,pipeline-builder/org-1/registry-push,pipeline-builder/org-1/pipeline-registry-write']));
    expect(deploy.template.Resources.EventRule.Properties.EventPattern.detail).toEqual({ pipeline: [{ prefix: 'acme-' }] });
    // A new stack gets its policy right after it is created.
    expect(f.calls.indexOf('setStackPolicy')).toBeGreaterThan(f.calls.indexOf('deployStack'));
    expect(f.calls.filter((c) => c === 'uploadCode')).toHaveLength(3);
    expect(f.detail.uploadCode).toEqual(['runner:fn-runner', 'events:fn-events', 'renew:fn-renew']);
    expect(f.calls).toContain('PATCH /api/pipelines/runners/run-1');
    expect(r).toMatchObject({ action: 'created', runnerId: 'run-1', name: '111111111111 · us-east-1', reporting: { enabled: true, forwarders: [], removedForwarders: [] } });
    expect(RENEWABLE_LEAVES).toEqual(['platform', 'reporting-ingest', 'registry-push', 'pipeline-registry-write']);
  });

  it('--default makes the connector the org default once it is set up (step-up); without it nothing is set', async () => {
    const f = fakeDeps();
    const r = await setupAccountFlow(basePlan({ default: true }), f.deps);
    const put = (f.detail['PUT /api/pipelines/runners/default'] as any[])[0];
    expect(put.data).toEqual({ runnerId: 'run-1' });
    expect(put.headers).toEqual(expect.objectContaining({ 'X-Step-Up-Token': expect.stringMatching(/^su-/) }));
    expect(f.calls.indexOf('PUT /api/pipelines/runners/default')).toBeGreaterThan(f.calls.indexOf('PATCH /api/pipelines/runners/run-1'));
    expect(r).toMatchObject({ default: true });
    const plain = fakeDeps();
    expect(await setupAccountFlow(basePlan(), plain.deps)).not.toHaveProperty('default');
    expect(plain.calls).not.toContain('PUT /api/pipelines/runners/default');
  });

  it('a stack left in ROLLBACK_COMPLETE by a failed first create is deleted (with a warning) and created again', async () => {
    // CloudFormation can't update a ROLLBACK_COMPLETE stack: without this every re-run failed until it was deleted by hand.
    const name = 'pipeline-builder-reporting-org-1';
    const f = fakeDeps({ reportingStack: true, stackStatus: { [name]: 'ROLLBACK_COMPLETE' } });
    const r = await setupAccountFlow(basePlan({ runner: false }), f.deps);
    const del = f.calls.indexOf('deleteStack');
    expect(del).toBeGreaterThan(-1);
    expect(f.detail.deleteStack![0]).toEqual({ name, region: 'us-east-1' });
    expect(del).toBeLessThan(f.calls.indexOf('deployStack'));
    // Created again: the policy is set after the create, never on the failed stack.
    expect(f.calls.indexOf('setStackPolicy')).toBeGreaterThan(f.calls.indexOf('deployStack'));
    expect(f.warnings.join('\n')).toMatch(/ROLLBACK_COMPLETE/);
    expect(r.action).toBe('created');
  });

  it('a stack left in REVIEW_IN_PROGRESS (its first change set was never executed) has no resources: created, its policy set after', async () => {
    const own = [{ id: 'run-1', label: '111111111111 · us-east-1', status: 'pending' }];
    const name = 'pipeline-builder-runner-run-1';
    const { deps, calls } = fakeDeps({ own, stacks: [stack('run-1')], stackStatus: { [name]: 'REVIEW_IN_PROGRESS' } });
    await setupAccountFlow(basePlan({ yes: true }), deps);
    const steps = calls.filter((c) => c === 'setStackPolicy' || c === 'deployStack');
    expect(steps).toEqual(['deployStack', 'setStackPolicy']);
  });

  it('refuses reporting without the reporting-ingest credential, before anything is created', async () => {
    const f = fakeDeps({ secrets: [] });
    await expect(setupAccountFlow(basePlan(), f.deps)).rejects.toThrow(/store-token --scope reporting:ingest --region us-east-1/);
    expect(f.calls).not.toContain('deployStack');
    expect(f.calls.some((c) => c.startsWith('POST'))).toBe(false);
  });

  it('refuses without a template bucket (the template is over the inline limit) unless --bootstrap', async () => {
    const f = fakeDeps({ bucket: null });
    await expect(setupAccountFlow(basePlan(), f.deps)).rejects.toThrow(/no CDK bootstrap bucket[\s\S]*--bootstrap/);
    expect(f.calls).not.toContain('deployStack');
    const b = fakeDeps({ bucket: null });
    await expect(setupAccountFlow(basePlan({ bootstrap: true }), b.deps)).rejects.toThrow(/no CDK bootstrap bucket/);
    expect(b.calls).toContain('runBootstrap');
  });

  it('resumes the pending connector an interrupted install in THIS account left (its name is the one this run would give)', async () => {
    const f = fakeDeps({ own: [{ id: 'run-p', label: '111111111111 · us-east-1', status: 'pending' }] });
    const r = await setupAccountFlow(basePlan(), f.deps);
    expect(f.calls).not.toContain('POST /api/pipelines/runners');
    expect((f.detail.deployStack as any[])[0].stackName).toBe('pipeline-builder-runner-run-p');
    expect(r).toMatchObject({ runnerId: 'run-p', action: 'updated' });
  });

  it('never adopts a pending connector of ANOTHER install (another account\'s default name, or another --name): registers its own', async () => {
    // An install in account 222222222222 was interrupted after registering; this
    // account must not take over its id (both stacks would answer for one connector).
    const other = { id: 'run-p', label: '222222222222 · us-east-1', status: 'pending' };
    const f = fakeDeps({ own: [other] });
    const r = await setupAccountFlow(basePlan(), f.deps);
    expect(f.calls).toContain('POST /api/pipelines/runners');
    expect((f.detail.deployStack as any[])[0].stackName).toBe('pipeline-builder-runner-run-1');
    expect(r).toMatchObject({ runnerId: 'run-1', action: 'created' });

    const named = fakeDeps({ own: [{ ...other, label: 'Staging' }] });
    await setupAccountFlow(basePlan({ name: 'Prod' }), named.deps);
    expect(named.calls).toContain('POST /api/pipelines/runners');
    // Naming it is how to resume it on purpose.
    const resumed = fakeDeps({ own: [{ ...other, label: 'Staging' }] });
    expect((await setupAccountFlow(basePlan({ name: 'Staging' }), resumed.deps)).runnerId).toBe('run-p');
  });

  it('a --name names the new connector', async () => {
    const f = fakeDeps();
    await setupAccountFlow(basePlan({ name: 'Prod — US East' }), f.deps);
    expect((f.detail['POST /api/pipelines/runners'] as any[])[0].data.label).toBe('Prod — US East');
  });
});

describe('setup-account: reporting in the other regions', () => {
  it('deploys a forwarder in each extra region and deletes the forwarder of a region dropped from --regions', async () => {
    const f = fakeDeps({ enabledRegions: ['us-east-1', 'eu-west-2', 'ap-south-1'], forwarders: ['ap-south-1'] });
    const r = await setupAccountFlow(basePlan({ regions: 'us-east-1,eu-west-2' }), f.deps);
    const fwd = (f.detail.deployStack as any[]).find((d) => d.stackName === 'pipeline-builder-forwarder-run-1');
    expect(fwd).toMatchObject({ region: 'eu-west-2', parameters: ['HomeRegion=us-east-1', 'NameSuffix=-run-1', 'PermissionsBoundaryArn='] });
    expect(fwd.template.Resources.ForwardRule.Properties.EventPattern.detail).toEqual({ pipeline: [{ prefix: 'acme-' }] });
    expect(f.detail.deleteStack).toEqual([{ name: 'pipeline-builder-forwarder-run-1', region: 'ap-south-1' }]);
    expect(r.reporting).toEqual({ enabled: true, forwarders: ['eu-west-2'], removedForwarders: ['ap-south-1'] });
  });

  it('gives a forwarder deploy no template bucket: the home region\'s bucket is not addressable from another region, and the template fits inline', async () => {
    const { deps, detail } = fakeDeps();
    await setupAccountFlow(basePlan({ regions: 'us-east-1,eu-west-2' }), deps);
    const [home, forwarder] = detail.deployStack as Array<{ region: string; s3Bucket?: string; template: unknown }>;
    expect(home).toMatchObject({ region: 'us-east-1', s3Bucket: 'cdk-hnb659fds-assets-111111111111-us-east-1' });
    expect(forwarder!.region).toBe('eu-west-2');
    expect(forwarder!.s3Bucket).toBeUndefined();
    expect(Buffer.byteLength(JSON.stringify(forwarder!.template))).toBeLessThan(51_200);
  });

  it('--no-reporting removes every forwarder and uploads no events handler', async () => {
    const f = fakeDeps({ enabledRegions: ['us-east-1', 'eu-west-2'], forwarders: ['eu-west-2'] });
    await setupAccountFlow(basePlan({ regions: 'us-east-1,eu-west-2', reporting: false }), f.deps);
    expect(f.detail.deleteStack).toEqual([{ name: 'pipeline-builder-forwarder-run-1', region: 'eu-west-2' }]);
    expect((f.detail.uploadCode as string[]).some((u) => u.startsWith('events:'))).toBe(false);
    expect((f.detail.deployStack as any[])[0].parameters).toContain('EnableReporting=false');
  });
});

describe('setup-account: updating this organization\'s connector', () => {
  const mine = { stacks: [stack('run-1')], own: [{ id: 'run-1', label: 'Prod', status: 'active', regions: ['us-east-1'], functionUrl: ENDPOINT }] };

  it('finds it whatever its name: sets the policy BEFORE the update, redeploys, test-pings; no registration', async () => {
    const f = fakeDeps(mine);
    const r = await setupAccountFlow(basePlan(), f.deps);
    expect(f.calls.some((c) => c === 'POST /api/pipelines/runners')).toBe(false);
    expect(f.calls.indexOf('setStackPolicy')).toBeLessThan(f.calls.indexOf('deployStack'));
    const policy = (f.detail.setStackPolicy as any[])[0].policy;
    expect(policy.Statement).toContainEqual(expect.objectContaining({ Effect: 'Deny', Action: 'Update:Replace' }));
    expect(f.calls).toContain('POST /api/pipelines/runners/run-1/test');
    expect(r).toMatchObject({ action: 'updated', runnerId: 'run-1', name: 'Prod' });
  });

  it('--name renames it (free text, step-up PATCH)', async () => {
    const f = fakeDeps(mine);
    await setupAccountFlow(basePlan({ name: 'Production (EU)' }), f.deps);
    expect((f.detail['PATCH /api/pipelines/runners/run-1'] as any[])[0].data).toEqual({ label: 'Production (EU)' });
  });

  it('--account must name this account\'s connector (by id or name, ignoring case)', async () => {
    await expect(setupAccountFlow(basePlan({ account: 'other' }), fakeDeps(mine).deps)).rejects.toThrow(/is "Prod" \(run-1/);
    await expect(setupAccountFlow(basePlan({ account: 'prod' }), fakeDeps(mine).deps)).resolves.toMatchObject({ action: 'updated' });
    await expect(setupAccountFlow(basePlan({ account: 'run-1' }), fakeDeps(mine).deps)).resolves.toMatchObject({ action: 'updated' });
  });

  describe('a re-run that would change a setting it does not name (setup-account re-states the connector)', () => {
    // The stack as an earlier run left it: API Gateway behind WAF, a permissions
    // boundary, reporting off, deploys off.
    const set = {
      EntryPoint: 'api-gateway',
      AllowedIps: '203.0.113.0/24',
      EnableWaf: 'true',
      WafRateLimit: '1000',
      EnableReporting: 'false',
      DoraEnabled: 'false',
      PermissionsBoundaryArn: 'arn:aws:iam::123456789012:policy/boundary',
      EnableDeploy: 'false',
    };
    const configured = { ...mine, stacks: [stack('run-1', { parameters: set })] };

    it('asks before applying, naming each setting before → after; nothing changes when declined', async () => {
      const f = fakeDeps(configured);
      await expect(setupAccountFlow(basePlan(), f.deps)).rejects.toThrow(/Not updated.*--yes/s);
      const warned = f.warnings.join('\n');
      expect(warned).toMatch(/EntryPoint: api-gateway → function-url \(--api-gateway\)/);
      expect(warned).toMatch(/PermissionsBoundaryArn: arn:aws:iam::123456789012:policy\/boundary → \(none\) \(--permissions-boundary\)/);
      expect(warned).toMatch(/EnableReporting: false → true \(--no-reporting\)/);
      expect(f.questions).toHaveLength(1);
      expect(f.calls).not.toContain('deployStack');
      expect(f.calls.some((c) => c.startsWith('PATCH') || c.startsWith('POST'))).toBe(false);
    });

    it('applies when confirmed, or with --yes', async () => {
      await expect(setupAccountFlow(basePlan(), fakeDeps({ ...configured, confirm: true }).deps)).resolves.toMatchObject({ action: 'updated' });
      const f = fakeDeps(configured);
      await expect(setupAccountFlow(basePlan({ yes: true }), f.deps)).resolves.toMatchObject({ action: 'updated' });
      expect(f.questions).toEqual([]);
    });

    it('a run that re-states every setting asks nothing', async () => {
      const f = fakeDeps(configured);
      await setupAccountFlow(basePlan({
        apiGateway: true, allowIp: ['203.0.113.0/24'], reporting: false, permissionsBoundary: 'arn:aws:iam::123456789012:policy/boundary',
      }), f.deps);
      expect(f.questions).toEqual([]);
      expect(f.calls).toContain('deployStack');
    });
  });

  it('a connector that lives in another region of the account is updated there', async () => {
    const f = fakeDeps({ stacks: [stack('run-1', { region: 'eu-west-2' })], own: mine.own, enabledRegions: ['us-east-1', 'eu-west-2'] });
    await expect(setupAccountFlow(basePlan(), f.deps)).rejects.toThrow(/lives in stack pipeline-builder-runner-run-1 in eu-west-2/);
    expect(f.calls).not.toContain('deployStack');
  });
});

describe('setup-account --no-runner (reporting only)', () => {
  it('no platform registration: stack and names carry the organization', async () => {
    const f = fakeDeps();
    const r = await setupAccountFlow(basePlan({ runner: false }), f.deps);
    expect(f.calls.some((c) => c.startsWith('GET') || c.startsWith('POST') || c.startsWith('PATCH'))).toBe(false);
    const deploy = (f.detail.deployStack as any[])[0];
    expect(deploy.stackName).toBe('pipeline-builder-reporting-org-1');
    expect(deploy.parameters).toEqual(expect.arrayContaining(['EnableRunner=false', 'RunnerId=', 'NameSuffix=-org-1']));
    expect((f.detail.uploadCode as string[]).some((u) => u.startsWith('runner:'))).toBe(false);
    expect(r).toMatchObject({ action: 'created', stackName: 'pipeline-builder-reporting-org-1', runner: false });
    expect(r.runnerId).toBeUndefined();
  });
});

describe('remove-account', () => {
  const mine = { stacks: [stack('run-1')], own: [{ id: 'run-1', label: 'Prod', status: 'active', regions: ['us-east-1'] }], enabledRegions: ['us-east-1', 'eu-west-2'], forwarders: ['eu-west-2'] };

  it('revokes the connector (step-up) FIRST, then the reporting key, then the forwarders and the home stack; lists what is kept', async () => {
    const f = fakeDeps(mine);
    const r = await removeAccountFlow(basePlan(), f.deps);
    const order = f.calls.filter((c) => /^(DELETE|deleteStack)/.test(c));
    expect(order).toEqual([
      'DELETE /api/pipelines/runners/run-1', 'DELETE /api/organization/org-1/service-accounts/sa-9/keys/key-9', 'deleteStack', 'deleteStack',
    ]);
    expect(f.detail.deleteStack).toEqual([
      { name: 'pipeline-builder-forwarder-run-1', region: 'eu-west-2' }, { name: 'pipeline-builder-runner-run-1', region: 'us-east-1' },
    ]);
    expect(r).toMatchObject({ action: 'removed', runnerId: 'run-1', name: 'Prod', retained: [...RETAINED_RESOURCES] });
  });

  it('revokes the stored reporting key through the org\'s key route with the operator\'s session — a key cannot revoke itself', async () => {
    const f = fakeDeps(mine);
    await removeAccountFlow(basePlan(), f.deps);
    expect(f.calls).not.toContain('POST /api/auth/key/revoke');
    expect(f.detail.readStoredKey).toEqual([{ name: 'pipeline-builder/org-1/reporting-ingest', region: 'us-east-1' }]);
    // The org route needs no step-up (revoking only removes access): one step-up, for the connector.
    expect(f.calls.filter((c) => c === 'stepUp')).toHaveLength(1);
  });

  it('a stored key the platform no longer has (404) is warned about, and the stacks are still removed', async () => {
    const f = fakeDeps({ ...mine, keyDeleteError: refused(404, { message: 'gone', code: 'NOT_FOUND' }) });
    await removeAccountFlow(basePlan(), f.deps);
    expect(f.warnings.join('\n')).toMatch(/already revoked/);
    expect(f.calls.filter((c) => c === 'deleteStack')).toHaveLength(2);
  });

  it('any other refusal of the key revoke stops before a stack is deleted', async () => {
    const f = fakeDeps({ ...mine, keyDeleteError: refused(403, { message: 'nope', code: 'FORBIDDEN' }) });
    await expect(removeAccountFlow(basePlan(), f.deps)).rejects.toThrow();
    expect(f.calls).not.toContain('deleteStack');
  });

  it('a secret without the key\'s ids is warned about, not revoked', async () => {
    const f = fakeDeps({ ...mine, storedKey: null });
    await removeAccountFlow(basePlan(), f.deps);
    expect(f.calls.some((c) => c.includes('/service-accounts/'))).toBe(false);
    expect(f.warnings.join('\n')).toMatch(/held no key to revoke/);
  });

  it('never deletes the stack of a connector the platform still has (any refusal but its own NOT_FOUND)', async () => {
    const f = fakeDeps({ ...mine, deleteError: refused(403, { message: 'nope', code: 'FORBIDDEN' }) });
    await expect(removeAccountFlow(basePlan(), f.deps)).rejects.toThrow();
    expect(f.calls).not.toContain('deleteStack');
    const gone = fakeDeps({ ...mine, deleteError: refused(404, { message: 'gone', code: 'NOT_FOUND' }) });
    await removeAccountFlow(basePlan(), gone.deps);
    expect(gone.calls).toContain('deleteStack');
  });

  it('--no-runner removes the reporting-only connector', async () => {
    const f = fakeDeps({ reportingStack: true });
    const r = await removeAccountFlow(basePlan({ runner: false }), f.deps);
    expect(f.detail.deleteStack).toEqual([{ name: 'pipeline-builder-reporting-org-1', region: 'us-east-1' }]);
    expect(r.stackName).toBe('pipeline-builder-reporting-org-1');
  });

  it('with no stack here, revokes only the pending connector THIS account\'s interrupted install would have registered', async () => {
    const own = [
      { id: 'run-other', label: '222222222222 · us-east-1', status: 'pending' },
      { id: 'run-mine', label: '111111111111 · us-east-1', status: 'pending' },
    ];
    const { deps } = fakeDeps({ own });
    expect((await removeAccountFlow(basePlan(), deps)).runnerId).toBe('run-mine');
  });

  it('never takes a pending connector of another install without --account; --account names it', async () => {
    const own = [{ id: 'run-other', label: '222222222222 · us-east-1', status: 'pending' }];
    const { deps, calls } = fakeDeps({ own });
    await expect(removeAccountFlow(basePlan(), deps)).rejects.toThrow(/"222222222222 · us-east-1".*--account/s);
    expect(calls.some((c) => c.startsWith('DELETE'))).toBe(false);
    expect((await removeAccountFlow(basePlan({ account: 'run-other' }), deps)).runnerId).toBe('run-other');
  });

  it('nothing of this organization here is an error', async () => {
    await expect(removeAccountFlow(basePlan(), fakeDeps().deps)).rejects.toThrow(/No connector of your organization/);
  });
});

describe('helpers', () => {
  it('classifyAccountRunners, prefixesOverlap, runnerStackInfo', () => {
    const list = { own: [{ id: 'a', label: 'A' }], inherited: [{ id: 'b', label: 'B' }], signingKey: null } as any;
    const sorted = classifyAccountRunners([stack('a'), stack('b'), stack('c')], list);
    expect([sorted.own.length, sorted.inherited.length, sorted.foreign.length]).toEqual([1, 1, 1]);
    expect(prefixesOverlap(['acme-'], ['acme-web-'])).toBe(true);
    expect(prefixesOverlap(['acme-'], ['ops-'])).toBe(false);
    expect(runnerStackInfo({ StackName: 'pipeline-builder-runner-r', StackStatus: 'CREATE_COMPLETE', CreationTime: new Date(), Parameters: [{ ParameterKey: 'RunnerId', ParameterValue: 'r' }, { ParameterKey: 'AllowedPipelinePrefixes', ParameterValue: 'acme-' }] } as any, 'us-east-1'))
      .toEqual({
        stackName: 'pipeline-builder-runner-r', region: 'us-east-1', runnerId: 'r', prefixes: ['acme-'], parameters: { RunnerId: 'r', AllowedPipelinePrefixes: 'acme-' },
      });
    expect(prefixesFromPipelineNames(['acme-app-pipeline'])).toEqual(['acme-']);
  });

  it('scanRegionStacks: a region it must cover fails the scan; another unreadable one is warned and skipped', async () => {
    const warned: string[] = [];
    const out = await scanRegionStacks(['us-east-1', 'sa-east-1'], ['us-east-1'], async (r) => {
      if (r === 'sa-east-1') throw new Error('denied');
      return [stack('a', { region: r })];
    }, (m) => warned.push(m));
    expect(out).toHaveLength(1);
    expect(warned).toHaveLength(1);
    await expect(scanRegionStacks(['us-east-1'], ['us-east-1'], async () => { throw new Error('denied'); }, () => {})).rejects.toThrow();
  });

  it('the help states the rule', () => {
    expect(SETUP_ACCOUNT_HELP).toMatch(/One account connector per AWS account per organization/);
    expect(SETUP_ACCOUNT_HELP).toMatch(/--account <id or name>/);
  });
});

describe('signing key', () => {
  it('a root org with no key yet: the platform creates it with the first runner (no extra call)', async () => {
    const f = fakeDeps({ signingKey: NO_KEY });
    const r = await setupAccountFlow(basePlan(), f.deps);
    expect(r.signingKey).toEqual({ origin: 'with-first-runner', kid: null });
    expect(f.calls).not.toContain('POST /api/pipelines/runners/signing-key');
  });

  it('no key and no new registration (an update): refused before deploying, pointing to --generate-key and the dashboard', async () => {
    const f = fakeDeps({ signingKey: NO_KEY, stacks: [stack('run-1')], own: [{ id: 'run-1', label: 'default', status: 'active', functionUrl: ENDPOINT }] });
    await expect(setupAccountFlow(basePlan(), f.deps)).rejects.toThrow(NO_ORG_KEY_MESSAGE);
    expect(NO_ORG_KEY_MESSAGE).toMatch(/--generate-key.*Organization → Account connectors/s);
    expect(f.calls).not.toContain('deployStack');
  });

  // The platform's ensureOrgKeyForFirstRunner creates an own-mode team's key on
  // its first registration, exactly as for a root org; the CLI used to refuse.
  it('a sub-organization in own mode with no key: the platform creates its key with the first runner', async () => {
    const f = fakeDeps({ signingKey: { ...NO_KEY, isRootOrg: false } });
    const r = await setupAccountFlow(basePlan(), f.deps);
    expect(r.signingKey).toEqual({ origin: 'with-first-runner', kid: null });
    expect(f.calls).toContain('POST /api/pipelines/runners');
    expect(f.calls).not.toContain('POST /api/pipelines/runners/signing-key');
  });

  it('a sub-organization in own mode with no key and no new registration (an update) is refused', async () => {
    const f = fakeDeps({ signingKey: { ...NO_KEY, isRootOrg: false }, stacks: [stack('run-1')], own: [{ id: 'run-1', label: 'default', status: 'active', functionUrl: ENDPOINT }] });
    await expect(setupAccountFlow(basePlan(), f.deps)).rejects.toThrow(NO_ORG_KEY_MESSAGE);
    expect(f.calls).not.toContain('deployStack');
  });

  it('--generate-key creates it (step-up) before the runner is registered', async () => {
    const f = fakeDeps({ signingKey: { ...NO_KEY, isRootOrg: false } });
    const r = await setupAccountFlow(basePlan({ generateKey: true }), f.deps);
    // After the read-only checks (org, account scan, reporting credential, template bucket): the key, then the registration.
    const writes = f.calls.filter((c) => c === 'stepUp' || c.startsWith('POST'));
    expect(writes.slice(0, 4)).toEqual(['stepUp', 'POST /api/pipelines/runners/signing-key', 'stepUp', 'POST /api/pipelines/runners']);
    expect(f.calls.indexOf('bootstrapBucket')).toBeLessThan(f.calls.indexOf('POST /api/pipelines/runners/signing-key'));
    expect((f.detail['POST /api/pipelines/runners/signing-key']![0] as any).headers).toEqual({ 'X-Step-Up-Token': 'su-1' });
    expect(r.signingKey).toEqual({ origin: 'generated', kid: 'kid-generated-abcdef' });
  });

  it('--generate-key that loses a race (409 RUNNER_KEY_EXISTS: the key was just created elsewhere) carries on with that key', async () => {
    const f = fakeDeps({ signingKey: { ...NO_KEY, isRootOrg: false } });
    const post = f.deps.platform.post.bind(f.deps.platform);
    f.deps.platform.post = (async (url: string, data?: unknown, headers?: Record<string, string>) => {
      if (url.endsWith('/signing-key')) throw refused(409, { error: { code: 'RUNNER_KEY_EXISTS' } });
      return post(url, data, headers);
    }) as typeof f.deps.platform.post;
    const r = await setupAccountFlow(basePlan({ generateKey: true }), f.deps);
    expect(r.signingKey).toEqual({ origin: 'existing', kid: null });
    expect(f.calls).toContain('POST /api/pipelines/runners');
  });

  it('--generate-key is a no-op when the org already has a key', async () => {
    const f = fakeDeps();
    expect((await setupAccountFlow(basePlan({ generateKey: true }), f.deps)).signingKey).toEqual({ origin: 'existing', kid: 'kid-active-123456' });
    expect(f.calls).not.toContain('POST /api/pipelines/runners/signing-key');
  });

  it("an inheriting team uses its parent's key", async () => {
    const f = fakeDeps({ signingKey: { ...NO_KEY, mode: 'inherit', isRootOrg: false, inheritedFrom: { orgId: 'p', orgName: 'Acme Corp', activeKid: 'kid-parent', rotation: 'none' } } });
    expect((await setupAccountFlow(basePlan(), f.deps)).signingKey).toEqual({ origin: 'inherited', kid: 'kid-parent', inheritedFrom: 'Acme Corp' });
  });

  // The platform's ensureOrgKeyForFirstRunner creates the PARENT's key when an
  // inheriting team registers its first runner; the CLI used to refuse first.
  it("an inheriting team whose parent has no key: the platform creates the parent's key with this runner", async () => {
    const f = fakeDeps({ signingKey: { ...NO_KEY, mode: 'inherit', isRootOrg: false, inheritedFrom: { orgId: 'p', orgName: 'Acme Corp', activeKid: null, rotation: 'none' } } });
    const r = await setupAccountFlow(basePlan(), f.deps);
    expect(r.signingKey).toEqual({ origin: 'with-first-runner', kid: null, inheritedFrom: 'Acme Corp' });
    expect(f.calls).toContain('POST /api/pipelines/runners');
    expect(f.calls).not.toContain('POST /api/pipelines/runners/signing-key');
  });

  it("an inheriting team whose parent has no key, with --generate-key: still the parent's key with the runner (the team can't generate one)", async () => {
    const f = fakeDeps({ signingKey: { ...NO_KEY, mode: 'inherit', isRootOrg: false, inheritedFrom: { orgId: 'p', orgName: 'Acme Corp', activeKid: null, rotation: 'none' } } });
    const r = await setupAccountFlow(basePlan({ generateKey: true }), f.deps);
    expect(r.signingKey).toEqual({ origin: 'with-first-runner', kid: null, inheritedFrom: 'Acme Corp' });
    expect(f.calls).not.toContain('POST /api/pipelines/runners/signing-key');
  });

  it('an inheriting team whose parent has no key and no new registration (an update) is told to ask the parent', async () => {
    const f = fakeDeps({
      signingKey: { ...NO_KEY, mode: 'inherit', isRootOrg: false, inheritedFrom: { orgId: 'p', orgName: 'Acme Corp', activeKid: null, rotation: 'none' } },
      stacks: [stack('run-1')],
      own: [{ id: 'run-1', label: 'default', status: 'active', functionUrl: ENDPOINT }],
    });
    await expect(setupAccountFlow(basePlan(), f.deps)).rejects.toThrow(/"Acme Corp", which has no key yet.*Use our own key/s);
    expect(f.calls).not.toContain('deployStack');
  });

  it('an unreadable key stops before anything is created', async () => {
    const f = fakeDeps({ signingKey: { ...ACTIVE_KEY, unreadable: true } });
    await expect(setupAccountFlow(basePlan(), f.deps)).rejects.toThrow(KEY_UNREADABLE_MESSAGE);
    expect(f.calls).not.toContain('POST /api/pipelines/runners');
  });

  it('the result names key ids only', async () => {
    const r = await setupAccountFlow(basePlan(), fakeDeps().deps);
    expect(JSON.stringify(r)).not.toMatch(/PRIVATE KEY|private_key|privateKey|pem/i);
  });
});


describe('platform refusals', () => {
  it('an ordinary 403 (no org_settings:write) is rethrown as-is, before touching AWS', async () => {
    const e = refused(403, { message: 'Missing permission org_settings:write', code: 'INSUFFICIENT_PERMISSIONS' });
    expect(() => explainRunnerError(e)).toThrow(e);
    const f = fakeDeps({ getError: e });
    await expect(setupAccountFlow(basePlan(), f.deps)).rejects.toBe(e);
    expect(f.calls).toEqual(['organizationId', 'GET /api/pipelines/runners']);
  });

  it('a 409 RUNNERS_UNAVAILABLE names its details.reason (a key-service outage is not a pause)', () => {
    const body = (reason?: string) => refused(409, { code: 'RUNNERS_UNAVAILABLE', message: 'x', ...(reason ? { details: { reason } } : {}) });
    expect(() => explainRunnerError(body('key_service'))).toThrow(runnersUnavailableMessage('key_service'));
    expect(() => explainRunnerError(body('paused'))).toThrow(runnersUnavailableMessage('paused'));
    expect(() => explainRunnerError(body())).toThrow(runnersUnavailableMessage(null));
  });

  it('available:false names the reason, before touching AWS', async () => {
    const f = fakeDeps({ available: false, unavailableReason: 'paused' });
    await expect(setupAccountFlow(basePlan(), f.deps)).rejects.toThrow(runnersUnavailableMessage('paused'));
    expect(runnersUnavailableMessage('paused')).toMatch(/paused/);
    expect(runnersUnavailableMessage('encryption_not_configured')).toMatch(/secret encryption/);
    expect(runnersUnavailableMessage('key_service')).toBe("Runs can't be signed right now because the key service is unreachable. Queued runs retry automatically.");
    expect(runnersUnavailableMessage('key_service')).not.toMatch(/paused/);
    expect(f.calls).toEqual(['organizationId', 'GET /api/pipelines/runners']);
  });

  it('422 RUNNER_PING_FAILED on the PATCH → the runner stays pending; check its logs and re-run', async () => {
    const f = fakeDeps({ patchError: refused(422, { message: 'no pong', error: { code: 'RUNNER_PING_FAILED' } }) });
    await expect(setupAccountFlow(basePlan(), f.deps)).rejects.toThrow(/RUNNER_PING_FAILED.*stays pending.*pipeline-builder-runner-<connectorId>.*re-run setup-account/s);
    expect((f.detail.deployStack as any[])).toHaveLength(1);
  });

  it('409 RUNNER_KEY_MISSING on the PATCH points to --generate-key and the dashboard', async () => {
    const f = fakeDeps({ patchError: refused(409, { error: { code: 'RUNNER_KEY_MISSING' } }) });
    await expect(setupAccountFlow(basePlan(), f.deps)).rejects.toThrow(NO_ORG_KEY_MESSAGE);
  });

  it('409 RUNNER_PENDING / RUNNER_KEY_UNREADABLE / RUNNERS_UNAVAILABLE are explained', () => {
    expect(() => explainRunnerError(refused(409, { errorCode: 'RUNNER_PENDING' }))).toThrow(/still pending/);
    expect(() => explainRunnerError(refused(409, { error: { code: 'RUNNER_KEY_UNREADABLE' } }))).toThrow(KEY_UNREADABLE_MESSAGE);
    expect(() => explainRunnerError(refused(409, { error: { code: 'RUNNERS_UNAVAILABLE' } }))).toThrow(/unavailable/);
  });
});


describe('the CLI', () => {
  it('setup-account --dry-run prints the plan as JSON and makes no AWS or platform call', async () => {
    const { Command } = await import('commander');
    const program = new Command();
    program.exitOverride();
    setupAccount(program.command('infra'));
    removeAccount(program.command('infra2'));
    const out: string[] = [];
    const log = jest.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { out.push(a.join(' ')); });
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation((() => { throw new Error('dry run called fetch'); }) as never);
    const savedToken = process.env.PLATFORM_TOKEN;
    delete process.env.PLATFORM_TOKEN;
    cpCalls.length = 0;
    try {
      await program.parseAsync(['node', 'pm', 'infra', 'setup-account', '--region', 'us-east-1', '--regions', 'us-east-1,eu-west-2',
        '--allowed-prefixes', 'acme-', '--name', 'Prod — US East', '--dry-run', '--json']);
    } finally {
      log.mockRestore();
      fetchSpy.mockRestore();
      if (savedToken !== undefined) process.env.PLATFORM_TOKEN = savedToken;
    }
    expect(JSON.parse(out.join('\n'))).toMatchObject({
      success: true,
      dryRun: true,
      regions: ['us-east-1', 'eu-west-2'],
      pipelinePrefixes: ['acme-'],
      name: 'Prod — US East',
      entryPoint: 'function-url',
      stackName: 'pipeline-builder-runner-<connectorId>',
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(cpCalls).toEqual([]);
  });

  it('the commands have the connector flags; the old ones are gone', async () => {
    const { Command } = await import('commander');
    const program = new Command();
    const infra = program.command('infra');
    setupAccount(infra);
    removeAccount(infra);
    const setup = infra.commands.find((c) => c.name() === 'setup-account')!;
    const flags = setup.options.map((o) => o.long);
    for (const f of ['--name', '--account', '--no-runner', '--no-reporting', '--deploy', '--permissions-boundary', '--allowed-prefixes', '--regions', '--region']) {expect(flags).toContain(f);}
    for (const f of ['--label', '--with-events', '--enable-deploy', '--pipeline-prefix', '--delete', '--deploy-permissions-boundary']) expect(flags).not.toContain(f);
    expect(infra.commands.map((c) => c.name())).toEqual(['setup-account', 'remove-account']);
  });

  it('nothing tells an operator to run a command or flag that does not exist (setup-runner, --enable-deploy, --pipeline-prefix)', async () => {
    const { readFileSync, readdirSync } = await import('node:fs');
    const { join, dirname } = await import('node:path');
    const { fileURLToPath } = await import('node:url');
    const src = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
    const files = (readdirSync(src, { recursive: true }) as string[]).filter((f) => /\.(ts|json)$/.test(f));
    const stale = files.flatMap((f) => (/setup-runner|--enable-deploy|--pipeline-prefix/.test(readFileSync(join(src, f), 'utf-8')) ? [f] : []));
    expect(stale).toEqual([]);
  });

  it("the deploy panel's widening command (prefix_mismatch) is one setup-account accepts: known flags, --deploy kept, the connector and every region named", async () => {
    const { Command } = await import('commander');
    const { DEPLOY_SETUP_COMMAND, prefixAllowlistFix } = await import('@pipeline-builder/api-core/pipeline-runners');
    const runnerId = '3f0e2b1c-8d4a-4f6e-9a7b-1c2d3e4f5a6b';
    const fix = prefixAllowlistFix({
      runnerId, awsAccountId: null, homeRegion: 'eu-west-2', regions: ['us-east-1', 'eu-west-2'], prefixes: ['acme-shop'], capabilities: ['deploy:1'], pipelineName: 'acme-web-pipeline', runnerOrganization: 'acme',
    });
    if (fix?.kind !== 'widen') throw new Error('expected a widening command');
    const program = new Command();
    setupAccount(program.command('infra'));
    const setup = program.commands[0]!.commands.find((c) => c.name() === 'setup-account')!;
    const words = fix.command.split(' ');
    expect(words.slice(0, 3).join(' ')).toBe(DEPLOY_SETUP_COMMAND.split(' ').slice(0, 3).join(' '));
    const parsed = setup.parseOptions(words.slice(3));
    expect(parsed).toEqual({ operands: [], unknown: [] });
    const opts = setup.opts();
    expect(opts).toMatchObject({ deploy: true, region: 'eu-west-2', regions: 'eu-west-2,us-east-1', account: runnerId, allowedPrefixes: 'acme-shop,acme-', reporting: false });
    const plan = planAccount({ region: opts.region, regions: opts.regions, account: opts.account, allowedPrefixes: opts.allowedPrefixes, deploy: opts.deploy, reporting: opts.reporting });
    expect(plan).toMatchObject({ region: 'eu-west-2', regions: ['eu-west-2', 'us-east-1'], prefixes: ['acme-shop', 'acme-'], account: runnerId, reporting: false });
    expect(plan.deploy).toBeTruthy();
  });
});

const { upgradeJobKey, selfUpgradeLockStatement, SELF_UPGRADE_PROTECTED, SELF_UPGRADE_MAX_PREFIXES } = await import('../src/utils/account-template.js');

describe('setup-account --self-upgrade', () => {
  const lock = () => selfUpgradeLockStatement();
  const policies = (f: ReturnType<typeof fakeDeps>) => (f.detail.setStackPolicy as any[]).map((d) => d.policy);
  const locked = (policy: any) => policy.Statement.some((st: any) => JSON.stringify(st) === JSON.stringify(lock()));

  it('plans: needs the runner; the minimum release age needs it, 0-720 hours, default 24', () => {
    expect(basePlan({ selfUpgrade: true }).selfUpgrade).toEqual({ minReleaseAgeHours: 24 });
    expect(basePlan({ selfUpgrade: true, selfUpgradeMinReleaseAge: '0' }).selfUpgrade).toEqual({ minReleaseAgeHours: 0 });
    expect(basePlan({ selfUpgrade: true, selfUpgradeMinReleaseAge: 720 }).selfUpgrade).toEqual({ minReleaseAgeHours: 720 });
    expect(() => basePlan({ selfUpgrade: true, selfUpgradeMinReleaseAge: 721 })).toThrow(/--self-upgrade-min-release-age "721" must be a whole number, 0-720/);
    expect(() => basePlan({ selfUpgradeMinReleaseAge: 12 })).toThrow(/--self-upgrade-min-release-age applies only with --self-upgrade/);
    expect(() => basePlan({ runner: false, selfUpgrade: true })).toThrow(/--self-upgrade needs the request handler/);
    expect(basePlan().selfUpgrade).toBeUndefined();
  });

  it('refuses --self-upgrade with more allowed prefixes than the connector boundary fits, up front (no call of any kind)', async () => {
    const longest = (n: number) => Array.from({ length: n }, (_, i) => `${'p'.repeat(96)}${String(i).padStart(4, '0')}`).join(',');
    expect(basePlan({ selfUpgrade: true, allowedPrefixes: longest(SELF_UPGRADE_MAX_PREFIXES) }).prefixes).toHaveLength(SELF_UPGRADE_MAX_PREFIXES);
    expect(() => basePlan({ selfUpgrade: true, allowedPrefixes: longest(SELF_UPGRADE_MAX_PREFIXES + 1) }))
      .toThrow(new RegExp(`--self-upgrade: ${SELF_UPGRADE_MAX_PREFIXES + 1} allowed prefixes do not fit the connector boundary.*6,144.*at most ${SELF_UPGRADE_MAX_PREFIXES}`));
    // Without --self-upgrade there is no boundary to fit.
    expect(basePlan({ allowedPrefixes: longest(SELF_UPGRADE_MAX_PREFIXES + 1) }).prefixes).toHaveLength(SELF_UPGRADE_MAX_PREFIXES + 1);
  });

  it('the dry run says what is created and when the policy is locked', () => {
    const d = describePlan(basePlan({ selfUpgrade: true })) as any;
    expect(d.selfUpgrade).toMatchObject({ enabled: true, project: 'pipeline-builder-runner-upgrade-<connectorId>', minReleaseAgeHours: 24, protected: [...SELF_UPGRADE_PROTECTED] });
    const steps = d.steps.join('\n');
    expect(steps).toMatch(/upload the upgrade job script[\s\S]*set the stack policy, then deploy[\s\S]*upload the request handler[\s\S]*lock the stack policy/);
    expect((describePlan(basePlan()) as any).selfUpgrade).toBe(false);
  });

  it('a new connector: uploads the pinned job BEFORE the deploy, passes the bucket, key and sha256, and locks the policy after the code is uploaded', async () => {
    const f = fakeDeps();
    const r = await setupAccountFlow(basePlan({ selfUpgrade: true, selfUpgradeMinReleaseAge: 48 }), f.deps);
    const bucket = 'cdk-hnb659fds-assets-111111111111-us-east-1';
    const key = upgradeJobKey('run-1', JOB_SHA);
    expect(key).toBe(`pipeline-builder-account/upgrade-job/run-1/${JOB_SHA}.js`);
    expect(f.detail.uploadUpgradeJob).toEqual([{ bucket, key, region: 'us-east-1' }]);
    expect(f.calls.indexOf('uploadUpgradeJob')).toBeLessThan(f.calls.indexOf('deployStack'));
    const deploy = (f.detail.deployStack as any[])[0];
    expect(deploy.parameters).toEqual(expect.arrayContaining([
      'EnableSelfUpgrade=true', `TemplateBucket=${bucket}`, `UpgradeJobKey=${key}`, `UpgradeJobSha256=${JOB_SHA}`, 'SelfUpgradeMinReleaseAgeHours=48',
    ]));
    // Created → unlocked policy; then, once every function runs the new code, the lock.
    const ps = policies(f);
    expect(ps.map(locked)).toEqual([false, true]);
    const lastUpload = f.calls.lastIndexOf('uploadCode');
    expect(f.calls.lastIndexOf('setStackPolicy')).toBeGreaterThan(lastUpload);
    expect(r.selfUpgrade).toEqual({ enabled: true, project: 'pipeline-builder-runner-upgrade-run-1', jobSha256: JOB_SHA, minReleaseAgeHours: 48 });
  });

  it('an update: the UNLOCKED policy before (a human may change the machinery), the lock after', async () => {
    const f = fakeDeps({ stacks: [stack('run-1')], own: [{ id: 'run-1', label: 'Prod', status: 'active', functionUrl: ENDPOINT }] });
    await setupAccountFlow(basePlan({ selfUpgrade: true }), f.deps);
    expect(policies(f).map(locked)).toEqual([false, true]);
    expect(f.calls.indexOf('setStackPolicy')).toBeLessThan(f.calls.indexOf('deployStack'));
  });

  it('without --self-upgrade: no job upload, EnableSelfUpgrade=false explicit, never a lock; a connector that had it is asked before turning it off', async () => {
    const f = fakeDeps();
    const r = await setupAccountFlow(basePlan(), f.deps);
    expect(f.calls).not.toContain('uploadUpgradeJob');
    expect((f.detail.deployStack as any[])[0].parameters).toEqual(expect.arrayContaining(['EnableSelfUpgrade=false', 'UpgradeJobKey=', 'UpgradeJobSha256=']));
    expect(policies(f).some(locked)).toBe(false);
    expect(r.selfUpgrade).toEqual({ enabled: false });
    const had = fakeDeps({ stacks: [stack('run-1', { parameters: { EnableSelfUpgrade: 'true', SelfUpgradeMinReleaseAgeHours: '24' } })], own: [{ id: 'run-1', label: 'Prod', status: 'active', functionUrl: ENDPOINT }] });
    await expect(setupAccountFlow(basePlan(), had.deps)).rejects.toThrow(/Not updated/);
    expect(had.warnings.join('\n')).toMatch(/EnableSelfUpgrade: true → false \(--self-upgrade\)/);
  });

  it('--deploy --self-upgrade without --permissions-boundary is warned about (the boundary must allow the CDK bootstrap roles)', async () => {
    const f = fakeDeps();
    await setupAccountFlow(basePlan({ selfUpgrade: true, deploy: true }), f.deps);
    expect(f.warnings.join('\n')).toMatch(/--self-upgrade with --deploy and no --permissions-boundary/);
    const g = fakeDeps();
    await setupAccountFlow(basePlan({ selfUpgrade: true, deploy: true, permissionsBoundary: 'arn:aws:iam::111111111111:policy/b' }), g.deps);
    expect(g.warnings.join('\n')).not.toMatch(/--self-upgrade with --deploy/);
  });

  it('the CLI has the flags, and the dashboard\'s upgrade command is one setup-account accepts', async () => {
    const { Command } = await import('commander');
    const { runnerUpgradeCommand } = await import('@pipeline-builder/api-core/pipeline-runners');
    const program = new Command();
    setupAccount(program.command('infra'));
    const setup = program.commands[0]!.commands.find((c) => c.name() === 'setup-account')!;
    const flags = setup.options.map((o) => o.long);
    expect(flags).toEqual(expect.arrayContaining(['--self-upgrade', '--self-upgrade-min-release-age']));
    const runnerId = '3f0e2b1c-8d4a-4f6e-9a7b-1c2d3e4f5a6b';
    const cmd = runnerUpgradeCommand({ runnerId, region: 'us-east-1', targetVersion: '9.9.9', selfUpgrade: true, prefixes: ['acme-'], capabilities: ['deploy:1', 'events:1'] })!;
    const words = cmd.split(' ');
    expect(words.slice(2, 4)).toEqual(['infra', 'setup-account']);
    expect(setup.parseOptions(words.slice(4))).toEqual({ operands: [], unknown: [] });
    expect(setup.opts()).toMatchObject({ selfUpgrade: true, deploy: true, account: runnerId });
  });
});
