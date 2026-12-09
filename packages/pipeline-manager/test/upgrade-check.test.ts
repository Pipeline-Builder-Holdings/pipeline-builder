// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `infra upgrade-check`: a DRY RUN of the connector's self-upgrade with the
 * operator's own AWS credentials — finds the connector stack, requires
 * EnableSelfUpgrade, starts the upgrade project with PB_DRY_RUN=true (plus a
 * fresh PB_REQUEST_ID and the target: --version or npm's latest stable), polls
 * the build, and reports its exported stage / result, the build log's tail
 * (where the job prints the change summary) and the console link.
 */

import { describe, it, expect } from '@jest/globals';

const { upgradeCheckFlow, upgradeCheck, latestStableFromPackument, UPGRADE_CHECK_LOG_LINES } = await import('../src/commands/upgrade-check.js');
type UpgradeCheckDeps = import('../src/commands/upgrade-check.js').UpgradeCheckDeps;
const { upgradeProjectName, RUNNER_UPGRADE_DEADLINE_MS } = await import('@pipeline-builder/api-core/pipeline-runners');

const RID = '3f2b8c1e-9d4a-4e6f-8a7b-1c2d3e4f5a6b';
const REQ = '11111111-2222-4333-8444-555555555555';
const BUILD = `${upgradeProjectName(RID)}:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee`;

function fake(opts: {
  parameters?: Record<string, string>;
  stack?: boolean;
  states?: Array<{ status: string; stage?: string; result?: string }>;
  latest?: string;
  log?: string[];
} = {}) {
  const calls: string[] = [];
  const started: Array<{ projectName: string; region: string; env: Record<string, string> }> = [];
  const states = [...(opts.states ?? [{ status: 'IN_PROGRESS' }, { status: 'SUCCEEDED', stage: 'done', result: 'DRY_RUN_OK' }])];
  let clock = 0;
  const deps: UpgradeCheckDeps = {
    async resolveRunnerId(account) { calls.push(`resolve ${account}`); return account === 'Prod' ? RID : account; },
    async findStack(runnerId, region) {
      calls.push(`find ${runnerId} ${region}`);
      if (opts.stack === false) return undefined;
      return {
        stackName: `pipeline-builder-runner-${runnerId}`,
        region: 'eu-west-2',
        parameters: { EnableSelfUpgrade: 'true', PipelineManagerVersion: '1.0.0', ...opts.parameters },
      };
    },
    async latestStableVersion() { calls.push('latest'); return opts.latest ?? '1.2.0'; },
    async startBuild(a) { calls.push('start'); started.push(a); return BUILD; },
    async getBuild(id, region) {
      calls.push(`get ${id} ${region}`);
      const s = states.length > 1 ? states.shift()! : states[0]!;
      return {
        status: s.status,
        exported: { ...(s.stage ? { PB_UPGRADE_STAGE: s.stage } : {}), ...(s.result ? { PB_UPGRADE_RESULT: s.result } : {}) },
        logGroup: '/aws/codebuild/x',
        logStream: 'stream-1',
        deepLink: 'https://console.aws.amazon.com/cloudwatch/home#logsV2:x',
      };
    },
    async logTail(a) { calls.push(`log ${a.group} ${a.stream} ${a.limit}`); return opts.log ?? ['Change set pb-upgrade-11111111:', '  Modify RunnerFunction (no replacement)']; },
    async sleep(ms) { clock += ms; },
    requestId: () => REQ,
    now: () => clock,
  };
  return { deps, calls, started };
}

describe('upgradeCheckFlow', () => {
  it('starts the upgrade project as a DRY RUN with exactly PB_REQUEST_ID / PB_TARGET_VERSION / PB_DRY_RUN, in the stack\'s region', async () => {
    const f = fake();
    const r = await upgradeCheckFlow({ account: RID, version: '1.1.0', region: 'us-east-1' }, f.deps);
    expect(f.started).toEqual([{ projectName: upgradeProjectName(RID), region: 'eu-west-2', env: { PB_REQUEST_ID: REQ, PB_TARGET_VERSION: '1.1.0', PB_DRY_RUN: 'true' } }]);
    expect(f.calls).not.toContain('latest');
    expect(r).toMatchObject({
      ok: true,
      runnerId: RID,
      stackName: `pipeline-builder-runner-${RID}`,
      region: 'eu-west-2',
      buildId: BUILD,
      currentVersion: '1.0.0',
      targetVersion: '1.1.0',
      buildStatus: 'SUCCEEDED',
      stage: 'done',
      result: 'DRY_RUN_OK',
      consoleUrl: expect.stringContaining('console.aws.amazon.com'),
      log: ['Change set pb-upgrade-11111111:', '  Modify RunnerFunction (no replacement)'],
    });
    expect(f.calls).toContain(`log /aws/codebuild/x stream-1 ${UPGRADE_CHECK_LOG_LINES}`);
  });

  it('without --version, targets npm\'s latest stable release; a connector name resolves to its id', async () => {
    const f = fake({ latest: '2.0.0' });
    const r = await upgradeCheckFlow({ account: 'Prod', region: 'us-east-1' }, f.deps);
    expect(f.calls.slice(0, 2)).toEqual(['resolve Prod', `find ${RID} us-east-1`]);
    expect(f.started[0]!.env.PB_TARGET_VERSION).toBe('2.0.0');
    expect(r.targetVersion).toBe('2.0.0');
  });

  it('refuses a version that is not stable x.y.z, before any AWS call', async () => {
    for (const v of ['1.2', '1.2.3-rc.1', 'v1.2.3', 'latest']) {
      const f = fake();
      await expect(upgradeCheckFlow({ account: RID, version: v, region: 'us-east-1' }, f.deps)).rejects.toThrow(/--version .* stable x\.y\.z/);
      expect(f.calls).toEqual([]);
    }
  });

  it('needs the connector stack and EnableSelfUpgrade on it', async () => {
    await expect(upgradeCheckFlow({ account: RID, region: 'us-east-1' }, fake({ stack: false }).deps)).rejects.toThrow(/No connector stack .* in this AWS account/);
    const off = fake({ parameters: { EnableSelfUpgrade: 'false' } });
    await expect(upgradeCheckFlow({ account: RID, region: 'us-east-1' }, off.deps)).rejects.toThrow(/Self-upgrade is not enabled .* setup-account .*--self-upgrade/);
    expect(off.started).toEqual([]);
  });

  it('a failed dry run reports the job\'s code, its headline, and the log', async () => {
    const f = fake({ states: [{ status: 'FAILED', stage: 'validating', result: 'UPGRADE_TEMPLATE_REFUSED' }], log: ['refused: UpgradeRole changed'] });
    const r = await upgradeCheckFlow({ account: RID, version: '1.1.0', region: 'us-east-1' }, f.deps);
    expect(r).toMatchObject({ ok: false, stage: 'validating', result: 'UPGRADE_TEMPLATE_REFUSED', title: expect.stringMatching(/may not change/), log: ['refused: UpgradeRole changed'] });
  });

  it('a build that succeeded without DRY_RUN_OK is not ok, and an unknown exported code is dropped', async () => {
    const r = await upgradeCheckFlow({ account: RID, version: '1.1.0', region: 'us-east-1' }, fake({ states: [{ status: 'SUCCEEDED', stage: 'done', result: 'rm -rf' }] }).deps);
    expect(r).toMatchObject({ ok: false, result: null });
  });

  it('gives up waiting after the upgrade deadline (the build keeps running; the console link says where)', async () => {
    const f = fake({ states: [{ status: 'IN_PROGRESS' }] });
    const r = await upgradeCheckFlow({ account: RID, version: '1.1.0', region: 'us-east-1', pollMs: 60_000 }, f.deps);
    expect(r).toMatchObject({ ok: false, buildStatus: 'IN_PROGRESS', timedOut: true });
    expect(f.calls.filter((c) => c.startsWith('get')).length).toBeGreaterThanOrEqual(Math.floor(RUNNER_UPGRADE_DEADLINE_MS / 60_000));
  });
});

describe('latestStableFromPackument', () => {
  it('npm\'s latest dist-tag, only when it is stable', () => {
    expect(latestStableFromPackument({ 'dist-tags': { latest: '6.5.25' } })).toBe('6.5.25');
    expect(() => latestStableFromPackument({ 'dist-tags': { latest: '7.0.0-rc.1' } })).toThrow(/not a stable release/);
    expect(() => latestStableFromPackument({})).toThrow(/no latest/);
  });
});

describe('the CLI', () => {
  it('infra upgrade-check takes --account (required), --version and --region', async () => {
    const { Command } = await import('commander');
    const program = new Command();
    const infra = program.command('infra');
    upgradeCheck(infra);
    const cmd = infra.commands.find((c) => c.name() === 'upgrade-check')!;
    expect(cmd).toBeTruthy();
    const account = cmd.options.find((o) => o.long === '--account')!;
    expect(account.mandatory).toBe(true);
    expect(cmd.options.map((o) => o.long)).toEqual(expect.arrayContaining(['--account', '--version', '--region', '--profile', '--json']));
  });

  it('is registered under infra in the CLI', async () => {
    const { readFileSync } = await import('node:fs');
    const { join, dirname } = await import('node:path');
    const { fileURLToPath } = await import('node:url');
    const cli = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'cli.ts'), 'utf-8');
    expect(cli).toMatch(/upgradeCheck\(infra\)/);
  });
});
