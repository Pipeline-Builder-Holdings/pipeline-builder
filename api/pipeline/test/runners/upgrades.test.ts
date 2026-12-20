// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A connector's platform-triggered self-upgrade, end to end over the
 * in-memory runner fakes: every refusal before anything is signed (and
 * nothing stored for one), the one-in-flight reuse, the signed `upgrade`
 * (jti = the upgrade id), the runner's answers, the sweep's `upgrade_status`
 * poll (stage, success → the test ping's version check, a failed build, the
 * deadline, a lost build, transport blips), the completion audit and the
 * owning org's notice — and the busy / upgrading guards against deploys.
 */

import { describe, expect, it, jest } from '@jest/globals';
import {
  DEPLOY_JOB_PROTOCOL_VERSION, RUNNER_UPGRADE_DEADLINE_MS, RUNNER_UPGRADE_POLL_MS, RUNNER_UPGRADES_PER_HOUR, upgradeProjectName,
} from '@pipeline-builder/api-core/pipeline-runners';
import { planUndeploy } from '../../src/helpers/undeploy-on-purge.js';
import { upgradeDto } from '../../src/runners/admin.js';
import { deployTargets, startDeploy } from '../../src/runners/deploy-routing.js';
import { runSweep } from '../../src/runners/lifecycle.js';
import { RunnerRouteError } from '../../src/runners/routing.js';
import { listRunnerFleet, pollRunnerUpgrades, queuedUpgradeDto, readRunnerUpgrade, requestRunnerUpgrade } from '../../src/runners/upgrades.js';
import { claimsOf, ORG, PARENT, PIPE, reply, runnerRow, testDeps, type TestDeps } from '../helpers/runner-fakes.js';

const HOUR = 3_600_000;
const BUILD = (runnerId: string) => `${upgradeProjectName(runnerId)}:0f8fad5b-d9cb-469f-a165-70867728950e`;

/** An own, active, healthy, upgrade:1 connector on 1.0.0 whose org's target 1.1.0 was released 25 h ago. */
function setup(over: Partial<ReturnType<typeof runnerRow>> = {}): { deps: TestDeps; runner: ReturnType<typeof runnerRow> } {
  const deps = testDeps();
  const runner = runnerRow({ capabilities: ['upgrade:1', 'events:1'], version: '1.0.0', awsHomeRegion: 'us-east-1', ...over });
  deps.store.runners.set(runner.id, runner);
  deps.targets.set(ORG, { version: '1.1.0', releasedAt: new Date(deps.now() - 25 * HOUR) });
  return { deps, runner };
}

async function refusal(p: Promise<unknown>): Promise<RunnerRouteError> {
  const err = await p.then(() => null, (e: unknown) => e);
  if (!(err instanceof RunnerRouteError)) throw new Error(`expected a RunnerRouteError, got ${String(err)}`);
  return err;
}

const signed = (deps: TestDeps) => deps.fetchMock.mock.calls.map((c) => claimsOf(String(c[1].body)));

/** Request the upgrade; the runner answers `upgrading`. */
async function started(deps: TestDeps, runner: ReturnType<typeof runnerRow>) {
  deps.fetchMock.mockResolvedValueOnce(reply(200, { outcome: 'upgrading', buildId: BUILD(runner.id) }));
  return requestRunnerUpgrade(deps, ORG, 'user-1', runner.id);
}

describe('requestRunnerUpgrade', () => {
  it('stores the upgrade, signs ONE `upgrade` (jti = the upgrade id, the server-picked target) and records the build', async () => {
    const { deps, runner } = setup();
    const { upgrade, reused } = await started(deps, runner);
    expect(reused).toBe(false);
    const [claims] = signed(deps);
    expect(claims).toMatchObject({ action: 'upgrade', aud: runner.id, jti: upgrade.id, upgrade: { targetVersion: '1.1.0' }, requestedBy: 'user-1' });
    expect(claims).not.toHaveProperty('pipelineId');
    expect(deps.store.upgrades.get(upgrade.id)).toMatchObject({
      runnerId: runner.id,
      orgId: ORG,
      status: 'running',
      fromVersion: '1.0.0',
      targetVersion: '1.1.0',
      buildId: BUILD(runner.id),
      stage: 'starting',
      requestedBy: 'user-1',
      errorCode: null,
      finishedAt: null,
      nextPollAt: new Date(deps.now() + RUNNER_UPGRADE_POLL_MS),
      deadlineAt: new Date(deps.now() + RUNNER_UPGRADE_DEADLINE_MS),
    });
    expect(queuedUpgradeDto(deps.store.upgrades.get(upgrade.id)!, false)).toEqual({
      requestId: upgrade.id,
      status: 'running',
      fromVersion: '1.0.0',
      targetVersion: '1.1.0',
      stage: 'starting',
      errorCode: null,
      requestedAt: new Date(deps.now()).toISOString(),
      finishedAt: null,
      reused: false,
    });
  });

  it('an upgrade in flight is answered again (reused) — nothing signed, no rate-limit slot spent', async () => {
    const { deps, runner } = setup();
    const first = await started(deps, runner);
    const hit = jest.spyOn(deps.limiter, 'hit');
    const again = await requestRunnerUpgrade(deps, ORG, 'user-2', runner.id);
    expect(again).toMatchObject({ reused: true, upgrade: { id: first.upgrade.id } });
    expect(deps.fetchMock).toHaveBeenCalledTimes(1);
    expect(hit).not.toHaveBeenCalled();
  });

  it.each([
    ['another org\'s runner', { orgId: PARENT }, 'NOT_FOUND'],
    ['a revoked runner', { status: 'revoked' as const }, 'RUNNER_REVOKED'],
    ['a pending runner', { status: 'pending' as const, functionUrl: null }, 'RUNNER_PENDING'],
    ['an unreachable runner', { health: 'unreachable' as const }, 'RUNNER_UNREACHABLE'],
    ['a runner answering from another account', { accountMismatchId: '222222222222' }, 'RUNNER_ACCOUNT_CHANGED'],
    ['a runner without upgrade:1', { capabilities: ['deploy:1' as const] }, 'RUNNER_UPGRADE_UNSUPPORTED'],
    ['a runner already on the target', { version: '1.1.0' }, 'RUNNER_UP_TO_DATE'],
    ['a runner newer than the target', { version: '1.10.0' }, 'RUNNER_UP_TO_DATE'],
  ])('refuses %s (%s → %s) before anything is stored or signed', async (_name, over, code) => {
    const { deps, runner } = setup(over);
    const err = await refusal(requestRunnerUpgrade(deps, ORG, 'user-1', runner.id));
    expect(err.code).toBe(code);
    expect(deps.store.upgrades.size).toBe(0);
    expect(deps.fetchMock).not.toHaveBeenCalled();
  });

  it('refuses RUNNER_UPGRADE_TARGET_UNKNOWN when the org\'s toolchain names no stable version', async () => {
    const { deps, runner } = setup();
    deps.targets.set(ORG, null);
    expect((await refusal(requestRunnerUpgrade(deps, ORG, 'user-1', runner.id))).code).toBe('RUNNER_UPGRADE_TARGET_UNKNOWN');
  });

  it('refuses RUNNER_UPGRADE_TOO_NEW until the release is 24 h old (details.upgradeAvailableAt), then allows it', async () => {
    const { deps, runner } = setup();
    const releasedAt = new Date(deps.now() - 23 * HOUR);
    deps.targets.set(ORG, { version: '1.1.0', releasedAt });
    const err = await refusal(requestRunnerUpgrade(deps, ORG, 'user-1', runner.id));
    expect(err.code).toBe('RUNNER_UPGRADE_TOO_NEW');
    expect(err.status).toBe(409);
    expect(err.details).toMatchObject({ upgradeAvailableAt: new Date(releasedAt.getTime() + 24 * HOUR).toISOString() });
    deps.clock.t += HOUR;
    await expect(started(deps, runner)).resolves.toMatchObject({ reused: false });
  });

  it('refuses RUNNER_BUSY while a deploy / undeploy of the runner is in flight, or a connection inspection runs on it', async () => {
    const { deps, runner } = setup();
    const req = await deps.store.insertRequest({ orgId: ORG, pipelineId: PIPE, action: 'deploy', requestedBy: 'u', expiresAt: new Date(deps.now() + HOUR), runnerId: runner.id, status: 'deploying' });
    expect((await refusal(requestRunnerUpgrade(deps, ORG, 'user-1', runner.id))).code).toBe('RUNNER_BUSY');
    await deps.store.updateRequest(req.id, { status: 'deployed' });
    const token = await deps.activity.begin(runner.id, 60_000);
    expect((await refusal(requestRunnerUpgrade(deps, ORG, 'user-1', runner.id))).code).toBe('RUNNER_BUSY');
    await deps.activity.end(runner.id, token);
    await expect(started(deps, runner)).resolves.toMatchObject({ reused: false });
  });

  it('a deploy that lands between the check and the insert: the upgrade is withdrawn (never sent) and refused RUNNER_BUSY', async () => {
    const { deps, runner } = setup();
    const count = jest.spyOn(deps.store, 'countInFlightDeploys').mockResolvedValueOnce(0).mockResolvedValueOnce(1);
    expect((await refusal(requestRunnerUpgrade(deps, ORG, 'user-1', runner.id))).code).toBe('RUNNER_BUSY');
    expect(count).toHaveBeenCalledTimes(2);
    expect(deps.store.upgrades.size).toBe(0);
    expect(deps.fetchMock).not.toHaveBeenCalled();
  });

  it(`allows ${RUNNER_UPGRADES_PER_HOUR} upgrade requests per org per hour, failing closed (RUNNER_UPGRADE_RATE_LIMITED)`, async () => {
    const { deps, runner } = setup();
    const hit = jest.spyOn(deps.limiter, 'hit');
    for (let i = 0; i < RUNNER_UPGRADES_PER_HOUR; i++) {
      deps.fetchMock.mockResolvedValueOnce(reply(409, { errorCode: 'UPGRADE_IN_PROGRESS' }));
      await requestRunnerUpgrade(deps, ORG, 'user-1', runner.id);
    }
    const err = await refusal(requestRunnerUpgrade(deps, ORG, 'user-1', runner.id));
    expect(err.code).toBe('RUNNER_UPGRADE_RATE_LIMITED');
    expect(err.status).toBe(429);
    expect(hit).toHaveBeenLastCalledWith(`runner-upgrade:${ORG}`, RUNNER_UPGRADES_PER_HOUR, HOUR, { failClosed: true });
  });

  it('a runner refusal fails the upgrade with its code, audited and told to the org; UPGRADE_NOT_ENABLED drops the stored upgrade:1', async () => {
    const { deps, runner } = setup();
    deps.fetchMock.mockResolvedValueOnce(reply(403, { errorCode: 'UPGRADE_NOT_ENABLED' }));
    const { upgrade } = await requestRunnerUpgrade(deps, ORG, 'user-1', runner.id);
    expect(deps.store.upgrades.get(upgrade.id)).toMatchObject({ status: 'failed', errorCode: 'UPGRADE_NOT_ENABLED', finishedAt: new Date(deps.now()), nextPollAt: null });
    expect(deps.store.runners.get(runner.id)!.capabilities).toEqual(['events:1']);
    expect(deps.audits).toContainEqual(expect.objectContaining({
      action: 'pipeline.runner.upgrade.complete',
      actorId: 'system',
      orgId: ORG,
      targetType: 'pipeline_runner',
      targetId: runner.id,
      outcome: 'failure',
      details: expect.objectContaining({ requestId: upgrade.id, outcome: 'failed', errorCode: 'UPGRADE_NOT_ENABLED', fromVersion: '1.0.0', targetVersion: '1.1.0' }),
    }));
    expect(deps.notified).toEqual([expect.objectContaining({ recipientOrgId: ORG, priority: 'high', subject: expect.stringContaining('prod-account') })]);
  });

  it('a delivery that does not get through leaves it `requested`; the sweep delivers it again (same jti) until the runner answers', async () => {
    const { deps, runner } = setup();
    deps.fetchMock.mockRejectedValueOnce(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }));
    const { upgrade } = await requestRunnerUpgrade(deps, ORG, 'user-1', runner.id);
    expect(deps.store.upgrades.get(upgrade.id)).toMatchObject({ status: 'requested', nextPollAt: new Date(deps.now() + RUNNER_UPGRADE_POLL_MS) });
    deps.clock.t += RUNNER_UPGRADE_POLL_MS;
    deps.fetchMock.mockResolvedValueOnce(reply(200, { outcome: 'upgrading', buildId: BUILD(runner.id) }));
    await pollRunnerUpgrades(deps, deps.now());
    const [first, second] = signed(deps);
    expect(second).toMatchObject({ action: 'upgrade', jti: first!.jti, upgrade: { targetVersion: '1.1.0' } });
    expect(deps.store.upgrades.get(upgrade.id)).toMatchObject({ status: 'running', buildId: BUILD(runner.id) });
  });
});

describe('pollRunnerUpgrades (the sweep)', () => {
  async function running() {
    const ctx = setup();
    const { upgrade } = await started(ctx.deps, ctx.runner);
    ctx.deps.fetchMock.mockClear();
    ctx.deps.clock.t += RUNNER_UPGRADE_POLL_MS;
    return { ...ctx, id: upgrade.id };
  }
  const status = (buildState: string, stage: string | null, resultCode: string | null) => reply(200, { outcome: 'upgrade_status', buildState, stage, resultCode });

  it('reads a running build with a signed upgrade_status { requestId, buildId } and records its stage', async () => {
    const { deps, runner, id } = await running();
    deps.fetchMock.mockResolvedValueOnce(status('in_progress', 'verifying', null));
    expect(await pollRunnerUpgrades(deps, deps.now())).toEqual({ polled: 1, finished: 0 });
    const [claims] = signed(deps);
    expect(claims).toMatchObject({ action: 'upgrade_status', aud: runner.id, upgradeStatus: { requestId: id, buildId: BUILD(runner.id) }, requestedBy: 'system:runner-upgrade' });
    expect(claims!.jti).not.toBe(id);
    expect(deps.store.upgrades.get(id)).toMatchObject({ status: 'running', stage: 'verifying', nextPollAt: new Date(deps.now() + RUNNER_UPGRADE_POLL_MS) });
    // Not due again until then.
    expect(await pollRunnerUpgrades(deps, deps.now())).toEqual({ polled: 0, finished: 0 });
  });

  it('a succeeded build: the test ping must report the target — then succeeded (version stored, audited, the org told)', async () => {
    const { deps, runner, id } = await running();
    deps.fetchMock
      .mockResolvedValueOnce(status('succeeded', 'done', 'OK'))
      .mockResolvedValueOnce(reply(200, { outcome: 'pong', runnerVersion: '1.1.0', capabilities: ['upgrade:1', 'events:1'] }));
    expect(await pollRunnerUpgrades(deps, deps.now())).toEqual({ polled: 1, finished: 1 });
    expect(signed(deps).map((c) => c.action)).toEqual(['upgrade_status', 'ping']);
    expect(deps.store.upgrades.get(id)).toMatchObject({ status: 'succeeded', stage: 'done', errorCode: null, finishedAt: new Date(deps.now()) });
    expect(deps.store.runners.get(runner.id)!.version).toBe('1.1.0');
    expect(deps.audits).toContainEqual(expect.objectContaining({
      action: 'pipeline.runner.upgrade.complete',
      actorId: 'system',
      targetId: runner.id,
      details: expect.objectContaining({ requestId: id, outcome: 'succeeded', fromVersion: '1.0.0', targetVersion: '1.1.0', errorCode: null }),
    }));
    expect(deps.audits.find((a) => a.action === 'pipeline.runner.upgrade.complete')).not.toHaveProperty('outcome');
    expect(deps.notified).toEqual([expect.objectContaining({ recipientOrgId: ORG, priority: 'normal', subject: expect.stringContaining('1.1.0') })]);
  });

  it('a succeeded build whose runner still reports the old version fails UPGRADE_VERSION_NOT_REPORTED', async () => {
    const { deps, id } = await running();
    deps.fetchMock
      .mockResolvedValueOnce(status('succeeded', 'done', 'OK'))
      .mockResolvedValueOnce(reply(200, { outcome: 'pong', runnerVersion: '1.0.0', capabilities: ['upgrade:1'] }));
    await pollRunnerUpgrades(deps, deps.now());
    expect(deps.store.upgrades.get(id)).toMatchObject({ status: 'failed', errorCode: 'UPGRADE_VERSION_NOT_REPORTED' });
  });

  it('a succeeded build whose test ping does not get through is read again next poll (not failed)', async () => {
    const { deps, id } = await running();
    deps.fetchMock
      .mockResolvedValueOnce(status('succeeded', 'done', 'OK'))
      .mockRejectedValueOnce(new Error('timeout'));
    expect(await pollRunnerUpgrades(deps, deps.now())).toEqual({ polled: 1, finished: 0 });
    expect(deps.store.upgrades.get(id)).toMatchObject({ status: 'running', nextPollAt: new Date(deps.now() + RUNNER_UPGRADE_POLL_MS) });
  });

  it.each([
    ['failed', 'validating', 'UPGRADE_TEMPLATE_REFUSED', 'UPGRADE_TEMPLATE_REFUSED'],
    ['succeeded', 'verifying', 'UPGRADE_PROVENANCE_FAILED', 'UPGRADE_PROVENANCE_FAILED'],
    ['timed_out', 'updating_stack', null, 'UPGRADE_TIMED_OUT'],
    ['stopped', 'rendering', null, 'UPGRADE_JOB_ERROR'],
    ['failed', 'resolving', null, 'UPGRADE_JOB_ERROR'],
  ])('a %s build (stage %s, result %s) fails %s', async (buildState, stage, resultCode, errorCode) => {
    const { deps, id } = await running();
    deps.fetchMock.mockResolvedValueOnce(status(buildState, stage, resultCode));
    expect(await pollRunnerUpgrades(deps, deps.now())).toEqual({ polled: 1, finished: 1 });
    expect(deps.store.upgrades.get(id)).toMatchObject({ status: 'failed', stage, errorCode });
    expect(deps.notified).toEqual([expect.objectContaining({ priority: 'high' })]);
  });

  it('a build the runner no longer knows fails UPGRADE_BUILD_NOT_FOUND', async () => {
    const { deps, id } = await running();
    deps.fetchMock.mockResolvedValueOnce(reply(404, { errorCode: 'UPGRADE_BUILD_NOT_FOUND' }));
    await pollRunnerUpgrades(deps, deps.now());
    expect(deps.store.upgrades.get(id)).toMatchObject({ status: 'failed', errorCode: 'UPGRADE_BUILD_NOT_FOUND' });
  });

  it('a transport blip only reschedules; an unreachable runner is not asked; past the deadline it fails UPGRADE_TIMED_OUT', async () => {
    const { deps, runner, id } = await running();
    deps.fetchMock.mockRejectedValueOnce(new Error('timeout'));
    await pollRunnerUpgrades(deps, deps.now());
    expect(deps.store.upgrades.get(id)!.status).toBe('running');
    deps.store.runners.set(runner.id, { ...deps.store.runners.get(runner.id)!, health: 'unreachable' });
    deps.fetchMock.mockClear();
    deps.clock.t += RUNNER_UPGRADE_POLL_MS;
    await pollRunnerUpgrades(deps, deps.now());
    expect(deps.fetchMock).not.toHaveBeenCalled();
    expect(deps.store.upgrades.get(id)!.status).toBe('running');
    deps.clock.t += RUNNER_UPGRADE_DEADLINE_MS;
    expect(await pollRunnerUpgrades(deps, deps.now())).toEqual({ polled: 0, finished: 1 });
    expect(deps.store.upgrades.get(id)).toMatchObject({ status: 'failed', errorCode: 'UPGRADE_TIMED_OUT' });
    // Finished exactly once: a second sweep neither audits nor notifies again.
    await pollRunnerUpgrades(deps, deps.now());
    expect(deps.audits.filter((a) => a.action === 'pipeline.runner.upgrade.complete')).toHaveLength(1);
    expect(deps.notified).toHaveLength(1);
  });

  it('a revoked runner fails its upgrade RUNNER_REVOKED', async () => {
    const { deps, runner, id } = await running();
    deps.store.runners.set(runner.id, { ...deps.store.runners.get(runner.id)!, status: 'revoked' });
    await pollRunnerUpgrades(deps, deps.now());
    expect(deps.store.upgrades.get(id)).toMatchObject({ status: 'failed', errorCode: 'RUNNER_REVOKED' });
  });

  it('is a step of the runner sweep', async () => {
    const { deps, id } = await running();
    deps.fetchMock.mockResolvedValue(status('in_progress', 'updating_code', null));
    const counts = await runSweep(deps);
    expect(counts).toMatchObject({ upgradesPolled: 1, upgradesFinished: 0 });
    expect(deps.store.upgrades.get(id)!.stage).toBe('updating_code');
  });
});

describe('readRunnerUpgrade / upgradeDto', () => {
  it('the own runner\'s latest upgrade (any state); null with none; another org\'s runner is not found', async () => {
    const { deps, runner } = setup();
    expect(await readRunnerUpgrade(deps, ORG, runner.id)).toBeNull();
    const { upgrade } = await started(deps, runner);
    expect(await readRunnerUpgrade(deps, ORG, runner.id)).toEqual(upgradeDto(deps.store.upgrades.get(upgrade.id)!));
    expect((await refusal(readRunnerUpgrade(deps, PARENT, runner.id))).code).toBe('NOT_FOUND');
  });
});

describe('deploys while an upgrade is in flight', () => {
  it('a deploy routed to the upgrading runner is refused RUNNER_UPGRADING (409) before any rate-limit slot', async () => {
    const { deps, runner } = setup({ capabilities: ['upgrade:1', 'deploy:1'], pipelinePrefixes: ['*'], regions: ['us-east-1'] });
    await started(deps, runner);
    const hit = jest.spyOn(deps.limiter, 'hit');
    const err = await refusal(startDeploy(deps, {
      pipelineId: PIPE,
      orgId: ORG,
      pipelineName: 'acme-shop-pipeline',
      stackName: 'shop-acme',
      registered: false,
      toolchain: { releaseVersion: '1.2.0', imageDigest: `sha256:${'a'.repeat(64)}`, deployJobProtocol: DEPLOY_JOB_PROTOCOL_VERSION },
    }, { runnerId: runner.id, region: 'us-east-1' }, 'user-1'));
    expect(err.code).toBe('RUNNER_UPGRADING');
    expect(err.status).toBe(409);
    expect(hit).not.toHaveBeenCalled();
  });

  const FACTS = {
    pipelineId: PIPE,
    orgId: ORG,
    pipelineName: 'acme-shop-pipeline',
    stackName: 'shop-acme',
    registered: false,
    toolchain: { releaseVersion: '1.2.0', imageDigest: `sha256:${'a'.repeat(64)}`, deployJobProtocol: DEPLOY_JOB_PROTOCOL_VERSION },
  };
  const VIEWER = { canManageRunners: true, organization: 'acme' };

  it('the deploy targets list the upgrading runner as not deployable (runner_upgrading) and never preselect it', async () => {
    const { deps, runner } = setup({ capabilities: ['upgrade:1', 'deploy:1'], pipelinePrefixes: ['*'], regions: ['us-east-1'] });
    const before = await deployTargets(deps, FACTS, 'user-1', VIEWER);
    expect(before.runners[0]).toMatchObject({ id: runner.id, deployable: true, reason: null });
    await started(deps, runner);
    const during = await deployTargets(deps, FACTS, 'user-1', VIEWER);
    expect(during.runners[0]).toMatchObject({ id: runner.id, deployable: false, reason: 'runner_upgrading' });
    expect(during.preferred).toBeNull();
  });

  it('a runner\'s permanent blocker outranks its upgrade (upgrading does not hide a prefix mismatch)', async () => {
    const { deps, runner } = setup({ capabilities: ['upgrade:1', 'deploy:1'], pipelinePrefixes: ['other-'], regions: ['us-east-1'] });
    await started(deps, runner);
    expect((await deployTargets(deps, FACTS, 'user-1', VIEWER)).runners[0]).toMatchObject({ reason: 'prefix_mismatch' });
  });

  it('an automatic pick passes over the upgrading runner for another deployable one; with none left it is refused RUNNER_UPGRADING', async () => {
    const { deps, runner } = setup({ capabilities: ['upgrade:1', 'deploy:1'], pipelinePrefixes: ['*'], regions: ['us-east-1'] });
    await started(deps, runner);
    const err = await refusal(startDeploy(deps, FACTS, { region: 'us-east-1' }, 'user-1'));
    expect([err.code, err.status]).toEqual(['RUNNER_UPGRADING', 409]);
    const other = runnerRow({ label: 'staging', capabilities: ['deploy:1'], pipelinePrefixes: ['*'], regions: ['us-east-1'] });
    deps.store.runners.set(other.id, other);
    expect((await deployTargets(deps, FACTS, 'user-1', VIEWER)).preferred).toMatchObject({ runnerId: other.id });
  });

  it('a purge while the linked runner upgrades keeps the stack (runner_upgrading) instead of queueing an undeploy', async () => {
    const { deps, runner } = setup({ capabilities: ['upgrade:1', 'deploy:1'], pipelinePrefixes: ['*'], regions: ['us-east-1'] });
    const deployment = { registryId: 'reg', stackName: 'shop-acme', region: 'us-east-1', pipelineName: 'acme-shop-pipeline', runnerId: runner.id };
    const toolchain = async () => FACTS.toolchain;
    expect(await planUndeploy(deps, ORG, PIPE, undefined, deployment, toolchain)).toMatchObject({ kind: 'undeploy', runnerId: runner.id });
    await started(deps, runner);
    expect(await planUndeploy(deps, ORG, PIPE, undefined, deployment, toolchain)).toEqual({ kind: 'retained', reason: 'runner_upgrading' });
  });
});

describe('listRunnerFleet (operators)', () => {
  /** Three orgs: ORG on target 1.1.0, PARENT on 2.0.0, a third with no known target. */
  function fleet() {
    const deps = testDeps();
    const OTHER = 'c'.repeat(24);
    deps.targets.set(ORG, { version: '1.1.0', releasedAt: null });
    deps.targets.set(PARENT, { version: '2.0.0', releasedAt: null });
    const behind = runnerRow({ label: 'b-behind', version: '1.0.0', capabilities: ['upgrade:1'], awsHomeRegion: 'us-east-1', awsAccountId: '1'.repeat(12) });
    const current = runnerRow({ label: 'a-current', version: '1.1.0' });
    const parent = runnerRow({ orgId: PARENT, label: 'p', version: '1.1.0', health: 'unreachable' });
    const unknown = runnerRow({ orgId: OTHER, label: 'o', version: '0.1.0' });
    const revoked = runnerRow({ label: 'gone', version: '0.0.1', status: 'revoked' });
    for (const r of [behind, current, parent, unknown, revoked]) deps.store.runners.set(r.id, r);
    return { deps, behind, current, parent, unknown, OTHER };
  }

  it('each runner against its OWNING org\'s target (unknown → not outdated), names, latest upgrade, never a URL or account id; summary over the whole fleet', async () => {
    const { deps, behind, current, parent, unknown, OTHER } = fleet();
    const { upgrade } = await deps.store.insertUpgrade({
      runnerId: behind.id,
      orgId: ORG,
      status: 'failed',
      targetVersion: '1.1.0',
      errorCode: 'UPGRADE_TIMED_OUT',
      requestedBy: 'u',
      deadlineAt: new Date(),
      finishedAt: new Date('2026-11-20T00:00:00Z'),
    });
    const loadTarget = jest.spyOn(deps, 'runnerTargetVersion');
    const out = await listRunnerFleet(deps, { limit: 50, offset: 0 });
    // One target lookup per owning org.
    expect(loadTarget.mock.calls.map((c) => c[0]).sort()).toEqual([ORG, PARENT, OTHER].sort());
    expect(out).toMatchObject({ total: 4, limit: 50, offset: 0, summary: { total: 4, outdated: 2, upgrading: 0, failedUpgrades: 1, unreachable: 1 } });
    // Ordered by org, then name.
    const key = (id: string) => { const r = deps.store.runners.get(id)!; return `${r.orgId}/${r.label}`; };
    expect(out.runners.map((r) => r.id)).toEqual([current.id, behind.id, parent.id, unknown.id].sort((a, b) => key(a).localeCompare(key(b))));
    const row = out.runners.find((r) => r.id === behind.id)!;
    expect(row).toEqual({
      id: behind.id,
      orgId: ORG,
      orgName: `Org ${ORG.slice(-2)}`,
      label: 'b-behind',
      version: '1.0.0',
      latestVersion: '1.1.0',
      outdated: true,
      capabilities: ['upgrade:1'],
      health: 'healthy',
      status: 'active',
      lastDeliveryAt: behind.lastDeliveryAt?.toISOString() ?? null,
      awsHomeRegion: 'us-east-1',
      upgrade: { status: 'failed', targetVersion: '1.1.0', errorCode: 'UPGRADE_TIMED_OUT', finishedAt: '2026-11-20T00:00:00.000Z' },
    });
    expect(upgrade.id).toBeDefined();
    expect(out.runners.find((r) => r.id === parent.id)).toMatchObject({ latestVersion: '2.0.0', outdated: true, upgrade: null });
    expect(out.runners.find((r) => r.id === unknown.id)).toMatchObject({ latestVersion: null, outdated: false });
    const text = JSON.stringify(out);
    expect(text).not.toContain('1'.repeat(12));
    expect(text).not.toMatch(/functionUrl|lambda-url|awsAccountId/);
  });

  it('filters AND together and page; the summary ignores the filter', async () => {
    const { deps, behind, parent } = fleet();
    expect((await listRunnerFleet(deps, { outdated: true, limit: 50, offset: 0 })).runners.map((r) => r.id).sort()).toEqual([behind.id, parent.id].sort());
    const one = await listRunnerFleet(deps, { outdated: true, health: 'unreachable', limit: 50, offset: 0 });
    expect(one.runners.map((r) => r.id)).toEqual([parent.id]);
    expect(one.total).toBe(1);
    expect(one.summary.total).toBe(4);
    const page = await listRunnerFleet(deps, { limit: 1, offset: 1 });
    expect(page).toMatchObject({ total: 4, limit: 1, offset: 1 });
    expect(page.runners).toHaveLength(1);
    expect((await listRunnerFleet(deps, { upgrade: 'running', limit: 50, offset: 0 })).runners).toEqual([]);
  });

  it('a target lookup that fails counts as unknown for that org only; an unreadable org name is null', async () => {
    const { deps, behind, parent } = fleet();
    deps.runnerTargetVersion = async (orgId) => { if (orgId === PARENT) throw new Error('down'); return deps.targets.get(orgId) ?? null; };
    deps.hierarchy.names = async () => ({});
    const out = await listRunnerFleet(deps, { limit: 50, offset: 0 });
    expect(out.runners.find((r) => r.id === parent.id)).toMatchObject({ latestVersion: null, outdated: false, orgName: null });
    expect(out.runners.find((r) => r.id === behind.id)).toMatchObject({ latestVersion: '1.1.0', outdated: true });
  });
});
