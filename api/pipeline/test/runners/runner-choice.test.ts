// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The ONE order a connector is chosen in when the caller names none: the
 * pipeline's last deploy runner, the org default (explicit, or the only
 * eligible connector), the only usable one, the caller's last-used one — each
 * only when it can do the job — and why a default was passed over.
 */

import { describe, expect, it } from '@jest/globals';
import type { DeployTargetReason } from '@pipeline-builder/api-core/pipeline-runners';
import type { EligibleRunner } from '../../src/runners/routing.js';
import { chooseByPrecedence, loadChoiceContext, preferredRegion, type RunnerChoiceContext } from '../../src/runners/runner-choice.js';
import { ORG, PARENT, PIPE, runnerRow, testDeps } from '../helpers/runner-fakes.js';

const entry = (over: Parameters<typeof runnerRow>[0] = {}, depth = 0): EligibleRunner => ({ runner: runnerRow(over), depth });
const judged = (e: EligibleRunner, reason: DeployTargetReason | null = null) => ({ entry: e, reason });
const ctx = (over: Partial<RunnerChoiceContext> = {}): RunnerChoiceContext => ({
  pipelineLast: null, defaultId: null, defaultOutside: null, lastUsedId: null, sourceConnection: null, ...over,
});

describe('chooseByPrecedence', () => {
  const a = entry({ label: 'a', regions: ['us-east-1', 'eu-west-1'], awsHomeRegion: 'eu-west-1' });
  const b = entry({ label: 'b', regions: ['us-west-2'] });
  const c = entry({ label: 'c', regions: ['us-east-1'] });

  it('1 · the pipeline\'s last deploy runner and region come first', () => {
    const r = chooseByPrecedence([judged(a), judged(b)], ctx({ pipelineLast: { runnerId: b.runner.id, region: 'us-west-2' }, defaultId: a.runner.id }));
    expect(r.pick).toMatchObject({ entry: b, via: 'pipeline_last_deploy', region: 'us-west-2' });
    expect(r.defaultSkipped).toBeNull();
  });

  it('2 · then the org default, in its home region when allowed', () => {
    const r = chooseByPrecedence([judged(a), judged(b), judged(c)], ctx({ defaultId: a.runner.id, lastUsedId: b.runner.id }));
    expect(r.pick).toMatchObject({ entry: a, via: 'org_default', region: 'eu-west-1' });
  });

  it('a default that can\'t do the job is passed over, with its reason', () => {
    const r = chooseByPrecedence([judged(a, 'prefix_mismatch'), judged(b), judged(c)], ctx({ defaultId: a.runner.id, lastUsedId: c.runner.id }));
    expect(r.pick).toMatchObject({ entry: c, via: 'last_used' });
    expect(r.defaultSkipped).toEqual({ runnerId: a.runner.id, label: 'a', reason: 'prefix_mismatch' });
  });

  it('a default outside the eligible set (a parent stopped sharing it) is passed over as team_deploys_not_shared', () => {
    const r = chooseByPrecedence([judged(b)], ctx({ defaultId: 'gone', defaultOutside: { runnerId: 'gone', label: 'parent-prod' } }));
    expect(r.pick).toMatchObject({ entry: b, via: 'only_usable' });
    expect(r.defaultSkipped).toEqual({ runnerId: 'gone', label: 'parent-prod', reason: 'team_deploys_not_shared' });
  });

  it('a pipeline last-deploy runner that can\'t deploy any more falls through', () => {
    const r = chooseByPrecedence([judged(a, 'unhealthy'), judged(b)], ctx({ pipelineLast: { runnerId: a.runner.id, region: 'us-east-1' } }));
    expect(r.pick).toMatchObject({ entry: b, via: 'only_usable', region: 'us-west-2' });
  });

  it('3 · the only usable runner; 4 · the caller\'s last-used; 5 · otherwise none', () => {
    expect(chooseByPrecedence([judged(a, 'unhealthy'), judged(b)], ctx()).pick).toMatchObject({ entry: b, via: 'only_usable' });
    expect(chooseByPrecedence([judged(b), judged(c)], ctx({ lastUsedId: c.runner.id })).pick).toMatchObject({ entry: c, via: 'last_used', region: 'us-east-1' });
    expect(chooseByPrecedence([judged(b), judged(c)], ctx()).pick).toBeNull();
    expect(chooseByPrecedence([judged(b), judged(c, 'region')], ctx({ lastUsedId: c.runner.id })).pick).toMatchObject({ entry: b, via: 'only_usable' });
  });

  it('a runner with several regions and no preference leaves the region to choose', () => {
    expect(chooseByPrecedence([judged(a)], ctx()).pick).toMatchObject({ entry: a, region: null, via: 'only_usable' });
  });
});

describe('chooseByPrecedence: a pipeline whose source is a connection', () => {
  const CONN = { accountId: '111111111111', region: 'eu-west-1' };
  const inConn = entry({ label: 'in-conn', awsAccountId: '111111111111', regions: ['us-east-1', 'eu-west-1'], awsHomeRegion: 'us-east-1' });
  const otherAccount = entry({ label: 'other-account', awsAccountId: '222222222222', regions: ['eu-west-1'] });
  const wrongRegion = entry({ label: 'wrong-region', awsAccountId: '111111111111', regions: ['us-east-1'] });

  it('0 · a runner in the connection\'s account serving its region beats the last deploy and the default, in the connection\'s region', () => {
    const r = chooseByPrecedence([judged(otherAccount), judged(inConn), judged(wrongRegion)], ctx({
      sourceConnection: CONN, pipelineLast: { runnerId: otherAccount.runner.id, region: 'eu-west-1' }, defaultId: wrongRegion.runner.id,
    }));
    expect(r.pick).toMatchObject({ entry: inConn, via: 'source_connection', region: 'eu-west-1' });
    expect(r.defaultSkipped).toBeNull();
  });

  it('the pipeline\'s last deploy still wins when it already matches the connection (in the connection\'s region)', () => {
    const twin = entry({ label: 'twin', awsAccountId: '111111111111', regions: ['eu-west-1'] });
    const r = chooseByPrecedence([judged(inConn), judged(twin)], ctx({
      sourceConnection: CONN, pipelineLast: { runnerId: inConn.runner.id, region: 'us-east-1' }, defaultId: twin.runner.id,
    }));
    expect(r.pick).toMatchObject({ entry: inConn, via: 'pipeline_last_deploy', region: 'eu-west-1' });
  });

  it('several match: the org default among them, then the caller\'s last-used, then the first', () => {
    const twin = entry({ label: 'twin', awsAccountId: '111111111111', regions: ['eu-west-1'] });
    expect(chooseByPrecedence([judged(inConn), judged(twin)], ctx({ sourceConnection: CONN, defaultId: twin.runner.id })).pick)
      .toMatchObject({ entry: twin, via: 'source_connection', region: 'eu-west-1' });
    expect(chooseByPrecedence([judged(inConn), judged(twin)], ctx({ sourceConnection: CONN, lastUsedId: twin.runner.id })).pick)
      .toMatchObject({ entry: twin, via: 'source_connection' });
    expect(chooseByPrecedence([judged(inConn), judged(twin)], ctx({ sourceConnection: CONN })).pick)
      .toMatchObject({ entry: inConn, via: 'source_connection' });
  });

  it('a matching runner that can\'t do the job, or none matching: the usual order', () => {
    expect(chooseByPrecedence([judged(inConn, 'unhealthy'), judged(otherAccount), judged(wrongRegion)], ctx({ sourceConnection: CONN, defaultId: otherAccount.runner.id })).pick)
      .toMatchObject({ entry: otherAccount, via: 'org_default' });
    expect(chooseByPrecedence([judged(otherAccount), judged(wrongRegion)], ctx({ sourceConnection: CONN, pipelineLast: { runnerId: wrongRegion.runner.id, region: 'us-east-1' } })).pick)
      .toMatchObject({ entry: wrongRegion, via: 'pipeline_last_deploy', region: 'us-east-1' });
  });
});

describe('preferredRegion', () => {
  it('the home region when allowed, else the only region, else none', () => {
    expect(preferredRegion(runnerRow({ regions: ['us-east-1', 'eu-west-1'], awsHomeRegion: 'eu-west-1' }))).toBe('eu-west-1');
    expect(preferredRegion(runnerRow({ regions: ['us-east-1'], awsHomeRegion: 'eu-west-1' }))).toBe('us-east-1');
    expect(preferredRegion(runnerRow({ regions: ['us-east-1', 'us-west-2'], awsHomeRegion: null }))).toBeNull();
  });
});

describe('loadChoiceContext', () => {
  it('the explicit default; else the only eligible connector, implicitly', async () => {
    const deps = testDeps();
    const one = await deps.store.insertRunner({ orgId: ORG, label: 'one' });
    const eligible = [{ runner: one, depth: 0 }];
    expect(await loadChoiceContext(deps, { orgId: ORG, userId: 'u1' }, eligible)).toMatchObject({ defaultId: one.id });
    const two = await deps.store.insertRunner({ orgId: ORG, label: 'two' });
    expect(await loadChoiceContext(deps, { orgId: ORG, userId: 'u1' }, [...eligible, { runner: two, depth: 0 }])).toMatchObject({ defaultId: null });
    await deps.store.setRunnerDefault(ORG, two.id, 'admin');
    expect(await loadChoiceContext(deps, { orgId: ORG, userId: 'u1' }, [...eligible, { runner: two, depth: 0 }])).toMatchObject({ defaultId: two.id, defaultOutside: null });
  });

  it('a default naming a runner the org can no longer use is reported outside the eligible set', async () => {
    const deps = testDeps();
    const parentRunner = await deps.store.insertRunner({ orgId: PARENT, label: 'parent-prod', shareWithTeams: false });
    await deps.store.setRunnerDefault(ORG, parentRunner.id, 'admin');
    const c = await loadChoiceContext(deps, { orgId: ORG, userId: 'u1' }, []);
    expect(c.defaultOutside).toEqual({ runnerId: parentRunner.id, label: 'parent-prod' });
  });

  it('the pipeline\'s last deploy runner and region, and the caller\'s last-used runner', async () => {
    const deps = testDeps();
    const r = await deps.store.insertRunner({ orgId: ORG, label: 'r' });
    await deps.store.insertDeploy({
      id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      orgId: ORG,
      pipelineId: PIPE,
      action: 'deploy',
      requestedBy: 'u1',
      requestedAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
      status: 'failed',
      runnerId: r.id,
    }, { orgId: ORG, pipelineId: PIPE, region: 'eu-west-1', pipelineName: 'p', stackName: 's', imageDigest: 'sha256:x', toolchainRelease: '1' } as never);
    const c = await loadChoiceContext(deps, { orgId: ORG, userId: 'u1', pipelineId: PIPE }, [{ runner: r, depth: 0 }]);
    expect(c.pipelineLast).toEqual({ runnerId: r.id, region: 'eu-west-1' });
    expect(c.lastUsedId).toBe(r.id);
  });

  it('the account and region of the pipeline\'s source connection (codeconnections or the older codestar-connections ARN); none for any other source', async () => {
    const deps = testDeps();
    const q = { orgId: ORG, userId: 'u1', pipelineId: PIPE };
    const codestar = (connectionArn: string) => ({ type: 'codestar', options: { repo: 'acme/app', branch: 'main', connectionArn } });
    expect((await loadChoiceContext(deps, { ...q, source: codestar('arn:aws:codeconnections:eu-west-1:111111111111:connection/abc-123') }, [])).sourceConnection)
      .toEqual({ accountId: '111111111111', region: 'eu-west-1' });
    expect((await loadChoiceContext(deps, { ...q, source: codestar('arn:aws:codestar-connections:us-west-2:222222222222:connection/abc-123') }, [])).sourceConnection)
      .toEqual({ accountId: '222222222222', region: 'us-west-2' });
    expect((await loadChoiceContext(deps, { ...q, source: codestar('not-an-arn') }, [])).sourceConnection).toBeNull();
    expect((await loadChoiceContext(deps, { ...q, source: { type: 'github', options: { repo: 'acme/app' } } }, [])).sourceConnection).toBeNull();
    expect((await loadChoiceContext(deps, q, [])).sourceConnection).toBeNull();
  });
});
