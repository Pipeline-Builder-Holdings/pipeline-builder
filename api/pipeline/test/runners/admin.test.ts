// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/** Register (URL check + signed ping), update, test, revoke and list. */

import { describe, expect, it, jest } from '@jest/globals';
import { listRunners, registerRunner, revokeRunner, runnerDto, runnerDtoFor, runnerEnableDeploy, testRunner, updateRunner } from '../../src/runners/admin.js';
import { claimsOf, FAKE_RUNNER_ACCOUNT, ORG, PARENT, PIPE, reply, runnerRow, testDeps, URL_A } from '../helpers/runner-fakes.js';

async function refusal(p: Promise<unknown>) {
  try { await p; } catch (err) { return err as { status: number; code: string; message: string }; }
  throw new Error('expected a refusal');
}

describe('registerRunner', () => {
  it('pings the URL (aud = the NEW runner id) and stores the runner only after a pong', async () => {
    const deps = testDeps();
    const runner = await registerRunner(deps, ORG, 'user-1', { label: 'prod', functionUrl: URL_A });
    const ping = claimsOf(String(deps.fetchMock.mock.calls[0]![1].body));
    expect(ping).toMatchObject({ action: 'ping', aud: runner.id, requestedBy: 'user-1' });
    expect(ping).not.toHaveProperty('pipelineId');
    expect(deps.fetchMock.mock.calls).toHaveLength(1); // a ping, nothing else
    expect(runner).toMatchObject({ orgId: ORG, label: 'prod', functionUrl: URL_A, version: '1.2.3', regions: ['us-east-1'], health: 'healthy', status: 'active', createdBy: 'user-1' });
    expect(deps.store.runners.get(runner.id)).toBeDefined();
  });

  it('stores the AWS account and home region the verifying pong came from', async () => {
    const deps = testDeps();
    const runner = await registerRunner(deps, ORG, 'u', { label: 'prod', functionUrl: URL_A });
    expect(deps.store.runners.get(runner.id)).toMatchObject({ awsAccountId: FAKE_RUNNER_ACCOUNT, awsHomeRegion: 'us-east-1' });
  });

  it('prefers the regions the admin named', async () => {
    const deps = testDeps();
    expect((await registerRunner(deps, ORG, 'u', { label: 'x', functionUrl: URL_A, regions: ['eu-west-1'] })).regions).toEqual(['eu-west-1']);
  });

  it('refuses a URL outside the allowlist without sending anything (SSRF)', async () => {
    const deps = testDeps();
    for (const url of ['https://169.254.169.254/', 'http://abc.lambda-url.us-east-1.on.aws/', 'https://internal.svc.cluster.local/']) {
      expect(await refusal(registerRunner(deps, ORG, 'u', { label: 'x', functionUrl: url }))).toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
    }
    expect(deps.fetchMock).not.toHaveBeenCalled();
    expect(deps.store.runners.size).toBe(0);
  });

  it('refuses when the ping fails (no answer, an SSRF-refused resolution, a non-pong) and stores nothing', async () => {
    const deps = testDeps();
    deps.fetchMock.mockRejectedValueOnce(new Error('URL resolves to a private address'));
    const e1 = await refusal(registerRunner(deps, ORG, 'u', { label: 'x', functionUrl: URL_A }));
    expect(e1).toMatchObject({ status: 422, code: 'RUNNER_PING_FAILED' });
    expect(e1.message).not.toContain(URL_A);
    deps.fetchMock.mockResolvedValueOnce(reply(401, { errorCode: 'SIGNATURE_INVALID' }));
    expect(await refusal(registerRunner(deps, ORG, 'u', { label: 'x', functionUrl: URL_A }))).toMatchObject({ code: 'RUNNER_PING_FAILED', message: expect.stringContaining('SIGNATURE_INVALID') });
    deps.fetchMock.mockResolvedValueOnce(reply(409, { errorCode: 'NOT_YET_VISIBLE' }));
    expect(await refusal(registerRunner(deps, ORG, 'u', { label: 'x', functionUrl: URL_A }))).toMatchObject({ code: 'RUNNER_PING_FAILED' });
    expect(deps.store.runners.size).toBe(0);
  });

  it('caps runners per org', async () => {
    const deps = testDeps();
    for (let i = 0; i < 20; i++) { const r = runnerRow(); deps.store.runners.set(r.id, r); }
    expect(await refusal(registerRunner(deps, ORG, 'u', { label: 'x', functionUrl: URL_A }))).toMatchObject({ status: 409, code: 'RUNNER_LIMIT' });
  });
});

describe('updateRunner', () => {
  it('renames / re-shares without a ping; a new URL is re-pinged', async () => {
    const deps = testDeps();
    const r = runnerRow(); deps.store.runners.set(r.id, r);
    const out = await updateRunner(deps, ORG, 'u', r.id, { label: 'renamed', shareWithTeams: false });
    expect(out.changed).toEqual(['label', 'shareWithTeams']);
    expect(deps.fetchMock).not.toHaveBeenCalled();
    const next = 'https://zzz999.lambda-url.us-west-2.on.aws/';
    const moved = await updateRunner(deps, ORG, 'u', r.id, { functionUrl: next });
    expect(moved.changed).toEqual(['functionUrl']);
    expect(deps.fetchMock.mock.calls[0]![0]).toBe(next);
    expect(moved.runner.functionUrl).toBe(next);
    expect((await updateRunner(deps, ORG, 'u', r.id, { label: 'renamed' })).changed).toEqual([]);
  });

  it('a new URL that does not pong, or is outside the allowlist, is refused and nothing changes', async () => {
    const deps = testDeps();
    const r = runnerRow(); deps.store.runners.set(r.id, r);
    deps.fetchMock.mockRejectedValue(new Error('timeout'));
    expect(await refusal(updateRunner(deps, ORG, 'u', r.id, { functionUrl: 'https://new111.lambda-url.us-east-1.on.aws/' }))).toMatchObject({ code: 'RUNNER_PING_FAILED' });
    expect(await refusal(updateRunner(deps, ORG, 'u', r.id, { functionUrl: 'https://evil.com/' }))).toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(deps.store.runners.get(r.id)!.functionUrl).toBe(URL_A);
  });

  it('another org\'s (or an inherited) runner is not found; a revoked one is refused', async () => {
    const deps = testDeps();
    const other = runnerRow({ orgId: PARENT }); deps.store.runners.set(other.id, other);
    expect(await refusal(updateRunner(deps, ORG, 'u', other.id, { label: 'x' }))).toMatchObject({ status: 404 });
    expect(await refusal(updateRunner(deps, ORG, 'u', 'not-a-uuid', { label: 'x' }))).toMatchObject({ status: 404 });
    const gone = runnerRow({ status: 'revoked' }); deps.store.runners.set(gone.id, gone);
    expect(await refusal(updateRunner(deps, ORG, 'u', gone.id, { label: 'x' }))).toMatchObject({ status: 409, code: 'RUNNER_REVOKED' });
    expect(await refusal(testRunner(deps, ORG, 'u', gone.id))).toMatchObject({ code: 'RUNNER_REVOKED' });
  });
});

describe('testRunner', () => {
  it('a pong → ok, the runner is healthy again and its paused requests resume', async () => {
    const deps = testDeps();
    const r = runnerRow({ health: 'unreachable', consecutiveFailures: 5 }); deps.store.runners.set(r.id, r);
    const q = await deps.store.insertRequest({ orgId: ORG, pipelineId: PIPE, action: 'start', requestedBy: 'u', expiresAt: new Date(deps.clock.t + 1e5), runnerId: r.id });
    expect(await testRunner(deps, ORG, 'u', r.id)).toEqual({ ok: true, outcome: 'pong' });
    expect(claimsOf(String(deps.fetchMock.mock.calls[0]![1].body))).toMatchObject({ action: 'ping', aud: r.id });
    expect(deps.store.runners.get(r.id)).toMatchObject({ health: 'healthy', consecutiveFailures: 0 });
    expect(deps.enqueued).toEqual([{ requestId: q.id }]);
  });

  it('no answer → ok: false with the code (and a health strike); a refusal → its code', async () => {
    const deps = testDeps();
    const r = runnerRow(); deps.store.runners.set(r.id, r);
    deps.fetchMock.mockRejectedValueOnce(new Error('connect ECONNREFUSED'));
    expect(await testRunner(deps, ORG, 'u', r.id)).toEqual({ ok: false, errorCode: 'conn_refused' });
    expect(deps.store.runners.get(r.id)!.consecutiveFailures).toBe(1);
    deps.fetchMock.mockResolvedValueOnce(reply(401, { errorCode: 'SIGNATURE_INVALID' }));
    expect(await testRunner(deps, ORG, 'u', r.id)).toEqual({ ok: false, errorCode: 'SIGNATURE_INVALID' });
    deps.fetchMock.mockResolvedValueOnce(reply(409, { errorCode: 'NOT_YET_VISIBLE' }));
    expect(await testRunner(deps, ORG, 'u', r.id)).toEqual({ ok: false, errorCode: 'NOT_YET_VISIBLE' });
  });
});

describe('runner scope changes (a re-run setup-account widened or narrowed the connector)', () => {
  const pong = { outcome: 'pong', runnerVersion: '1.2.3', regions: ['us-east-1', 'eu-west-2'], capabilities: ['deploy:1'], pipelinePrefixes: ['acme-shop', 'acme-'] };

  it('a Test whose pong reports other prefixes / regions / capabilities records pipeline.runner.scope_change by the admin, with before/after, and counts it', async () => {
    const deps = testDeps();
    const r = runnerRow({ lastDeliveryAt: new Date(deps.clock.t - 60_000), regions: ['us-east-1'], capabilities: [], pipelinePrefixes: ['acme-shop'] });
    deps.store.runners.set(r.id, r);
    deps.fetchMock.mockResolvedValueOnce(reply(200, pong));
    expect(await testRunner(deps, ORG, 'admin-1', r.id)).toEqual({ ok: true, outcome: 'pong' });
    expect(deps.store.runners.get(r.id)).toMatchObject({ pipelinePrefixes: ['acme-shop', 'acme-'], capabilities: ['deploy:1'], regions: ['us-east-1', 'eu-west-2'] });
    expect(deps.audits.filter((a) => a.action === 'pipeline.runner.scope_change')).toEqual([expect.objectContaining({
      actorId: 'admin-1',
      orgId: ORG,
      targetType: 'pipeline_runner',
      targetId: r.id,
      details: {
        pipelinePrefixes: { before: ['acme-shop'], after: ['acme-shop', 'acme-'] },
        regions: { before: ['us-east-1'], after: ['us-east-1', 'eu-west-2'] },
        capabilities: { before: [], after: ['deploy:1'] },
      },
    })]);
    expect(deps.counters.filter(([n]) => n === 'pipeline_runner_scope_changes_total').map(([, l]) => l.field).sort())
      .toEqual(['capabilities', 'pipelinePrefixes', 'regions']);
  });

  it('the same scope (in another order) records nothing', async () => {
    const deps = testDeps();
    const r = runnerRow({ lastDeliveryAt: new Date(deps.clock.t - 60_000), regions: ['eu-west-2', 'us-east-1'], capabilities: ['deploy:1'], pipelinePrefixes: ['acme-', 'acme-shop'] });
    deps.store.runners.set(r.id, r);
    deps.fetchMock.mockResolvedValueOnce(reply(200, pong));
    await testRunner(deps, ORG, 'admin-1', r.id);
    expect(deps.audits.filter((a) => a.action === 'pipeline.runner.scope_change')).toEqual([]);
  });

  it('the first pong (nothing reported before) is not a change', async () => {
    const deps = testDeps();
    const r = runnerRow({ lastDeliveryAt: null }); deps.store.runners.set(r.id, r);
    deps.fetchMock.mockResolvedValueOnce(reply(200, pong));
    await testRunner(deps, ORG, 'admin-1', r.id);
    expect(deps.audits.filter((a) => a.action === 'pipeline.runner.scope_change')).toEqual([]);
  });

  it('a scope the store did not take is not recorded (a Test whose write fails)', async () => {
    const deps = testDeps();
    const r = runnerRow({ lastDeliveryAt: new Date(deps.clock.t - 60_000), regions: ['us-east-1'], capabilities: [], pipelinePrefixes: ['acme-shop'] });
    deps.store.runners.set(r.id, r);
    deps.fetchMock.mockResolvedValueOnce(reply(200, pong));
    const write = deps.store.updateRunner.bind(deps.store);
    deps.store.updateRunner = async (id, patch) => (patch.pipelinePrefixes ? Promise.reject(new Error('db down')) : write(id, patch));
    await expect(testRunner(deps, ORG, 'admin-1', r.id)).rejects.toThrow('db down');
    expect(deps.audits.filter((a) => a.action === 'pipeline.runner.scope_change')).toEqual([]);
    expect(deps.counters.filter(([n]) => n === 'pipeline_runner_scope_changes_total')).toEqual([]);
  });

  it('a scope the store did not take is not recorded (a new URL whose write fails)', async () => {
    const deps = testDeps();
    const r = runnerRow({ lastDeliveryAt: new Date(deps.clock.t - 60_000), regions: ['us-east-1', 'eu-west-2'], capabilities: ['deploy:1'], pipelinePrefixes: ['acme-shop'] });
    deps.store.runners.set(r.id, r);
    deps.fetchMock.mockResolvedValueOnce(reply(200, pong));
    const write = deps.store.updateRunner.bind(deps.store);
    deps.store.updateRunner = async (id, patch) => (patch.functionUrl ? Promise.reject(new Error('db down')) : write(id, patch));
    await expect(updateRunner(deps, ORG, 'admin-2', r.id, { functionUrl: 'https://zzz999.lambda-url.us-east-1.on.aws/' })).rejects.toThrow('db down');
    expect(deps.audits.filter((a) => a.action === 'pipeline.runner.scope_change')).toEqual([]);
  });

  it('a new URL whose pong reports another scope is recorded too (by the admin who set it)', async () => {
    const deps = testDeps();
    const r = runnerRow({ lastDeliveryAt: new Date(deps.clock.t - 60_000), regions: ['us-east-1', 'eu-west-2'], capabilities: ['deploy:1'], pipelinePrefixes: ['acme-shop'] });
    deps.store.runners.set(r.id, r);
    deps.fetchMock.mockResolvedValueOnce(reply(200, pong));
    await updateRunner(deps, ORG, 'admin-2', r.id, { functionUrl: 'https://zzz999.lambda-url.us-east-1.on.aws/' });
    expect(deps.audits.filter((a) => a.action === 'pipeline.runner.scope_change')).toEqual([expect.objectContaining({
      actorId: 'admin-2', details: { pipelinePrefixes: { before: ['acme-shop'], after: ['acme-shop', 'acme-'] } },
    })]);
  });
});

describe('testRunner — a runner that is gone', () => {
  it('an "immediate" transport failure (NXDOMAIN, AWS\'s URL-gone 403) marks it unreachable at once, as delivery does', async () => {
    const deps = testDeps();
    const r = runnerRow(); deps.store.runners.set(r.id, r);
    deps.fetchMock.mockResolvedValueOnce(reply(403, { Message: 'Forbidden' }));
    expect(await testRunner(deps, ORG, 'u', r.id)).toEqual({ ok: false, errorCode: 'aws_403_url_gone' });
    expect(deps.store.runners.get(r.id)).toMatchObject({ health: 'unreachable', consecutiveFailures: 1 });
  });
});

describe('revokeRunner', () => {
  it('revokes, clears every pipeline link and expires pending requests (idempotent)', async () => {
    const deps = testDeps();
    const r = runnerRow(); deps.store.runners.set(r.id, r);
    deps.store.registry.set(PIPE, { orgId: ORG, pipelineName: 'p', region: null, runnerId: r.id });
    const q = await deps.store.insertRequest({ orgId: ORG, pipelineId: PIPE, action: 'start', requestedBy: 'u', expiresAt: new Date(deps.clock.t + 1e5), runnerId: r.id });
    const out = await revokeRunner(deps, ORG, r.id);
    expect(out).toMatchObject({ linksCleared: 1, requestsExpired: 1, runner: { status: 'revoked' } });
    expect(deps.store.registry.get(PIPE)).toMatchObject({ runnerId: null, linkStatus: 'unlinked' });
    expect(deps.store.requests.get(q.id)).toMatchObject({ status: 'expired', errorCode: 'RUNNER_REVOKED' });
    expect(await revokeRunner(deps, ORG, r.id)).toMatchObject({ linksCleared: 0, requestsExpired: 0 });
  });
});

describe('listRunners / runnerDto', () => {
  it('own runners carry their URL; inherited ones never do, and name their org', async () => {
    const deps = testDeps();
    deps.ancestors.push(PARENT);
    const own = runnerRow({ label: 'own' }); deps.store.runners.set(own.id, own);
    const inh = runnerRow({ orgId: PARENT, label: 'parent' }); deps.store.runners.set(inh.id, inh);
    const hidden = runnerRow({ orgId: PARENT, shareWithTeams: false }); deps.store.runners.set(hidden.id, hidden);
    const { own: o, inherited } = await listRunners(deps, ORG);
    expect(o).toEqual([expect.objectContaining({ id: own.id, functionUrl: URL_A })]);
    expect(inherited).toEqual([expect.objectContaining({ id: inh.id, functionUrl: null, fromOrgId: PARENT, fromOrgName: expect.any(String) })]);
    expect(Object.keys(runnerDto(own, ORG)).sort()).toEqual(['capabilities', 'createdAt', 'enableDeploy', 'functionUrl', 'health', 'id', 'jwksUrl', 'label', 'lastDeliveryAt', 'orgId', 'pipelineCount', 'pipelinePrefixes', 'regions', 'shareDeploysWithTeams', 'shareWithTeams', 'status', 'version',
      // The account connector: pinned account and home region, a pending change, reporting health.
      'awsAccountId', 'awsHomeRegion', 'accountMismatchId', 'homeRegionMismatch', 'reporting', 'isDefault',
      // Self-upgrade: the owning org's target, whether it is newer, when a one-click upgrade is allowed, the latest upgrade, the manual command.
      'latestVersion', 'updateAvailable', 'upgradeAvailableAt', 'upgrade', 'upgradeInstructions'].sort());
  });

  it('upgrade fields: each runner against its OWNING org\'s target; the latest upgrade and the command for the owner only', async () => {
    const deps = testDeps();
    deps.ancestors.push(PARENT);
    const released = new Date('2026-11-18T00:00:00Z');
    deps.targets.set(ORG, { version: '1.3.0', releasedAt: released });
    deps.targets.set(PARENT, { version: '1.0.0', releasedAt: released });
    const own = runnerRow({ label: 'own', version: '1.2.0', capabilities: ['upgrade:1', 'events:1'], awsHomeRegion: 'us-east-1', regions: ['us-east-1', 'eu-west-1'], pipelinePrefixes: ['acme-'] });
    const plain = runnerRow({ label: 'plain', version: '1.3.0' });
    const inh = runnerRow({ orgId: PARENT, label: 'parent', version: '0.9.0', capabilities: ['upgrade:1'] });
    for (const r of [own, plain, inh]) deps.store.runners.set(r.id, r);
    const { upgrade } = await deps.store.insertUpgrade({
      runnerId: own.id,
      orgId: ORG,
      status: 'failed',
      fromVersion: '1.2.0',
      targetVersion: '1.3.0',
      errorCode: 'UPGRADE_TIMED_OUT',
      requestedBy: 'u',
      requestedAt: new Date('2026-11-19T00:00:00Z'),
      deadlineAt: new Date('2026-11-19T00:45:00Z'),
      finishedAt: new Date('2026-11-19T00:45:00Z'),
    });
    await deps.store.insertUpgrade({ runnerId: inh.id, orgId: PARENT, status: 'succeeded', targetVersion: '0.9.0', requestedBy: 'u', deadlineAt: new Date() });
    const list = await listRunners(deps, ORG);
    expect(list.latestRunnerVersion).toBe('1.3.0');
    expect(list.own.find((r) => r.id === own.id)).toMatchObject({
      latestVersion: '1.3.0',
      updateAvailable: true,
      upgradeAvailableAt: '2026-11-19T00:00:00.000Z',
      upgrade: { requestId: upgrade.id, status: 'failed', fromVersion: '1.2.0', targetVersion: '1.3.0', stage: null, errorCode: 'UPGRADE_TIMED_OUT', requestedAt: '2026-11-19T00:00:00.000Z', finishedAt: '2026-11-19T00:45:00.000Z' },
      upgradeInstructions: {
        command: `npx @pipeline-builder/pipeline-manager@1.3.0 infra setup-account --region us-east-1 --regions us-east-1,eu-west-1 --account ${own.id} --allowed-prefixes acme- --self-upgrade`,
        selfUpgradeAvailable: true,
      },
    });
    expect(list.own.find((r) => r.id === plain.id)).toMatchObject({ latestVersion: '1.3.0', updateAvailable: false, upgradeAvailableAt: null, upgrade: null, upgradeInstructions: null });
    // An inherited runner: its owner's target, never its upgrade history or a command.
    expect(list.inherited[0]).toMatchObject({ id: inh.id, latestVersion: '1.0.0', updateAvailable: true, upgrade: null, upgradeInstructions: null });
  });

  it('upgrade fields per runner: never another org\'s upgrade or command, none for a revoked runner, no update past the target, the command keeps --self-upgrade only with upgrade:1', async () => {
    const released = new Date('2026-11-18T00:00:00Z');
    const target = { version: '1.3.0', releasedAt: released };
    const deps = testDeps();
    const inh = runnerRow({ orgId: PARENT, version: '1.0.0', capabilities: ['upgrade:1'], awsHomeRegion: 'us-east-1' });
    const { upgrade } = await deps.store.insertUpgrade({ runnerId: inh.id, orgId: PARENT, status: 'failed', targetVersion: '1.3.0', requestedBy: 'u', deadlineAt: new Date() });
    // Even handed the owner's latest upgrade, another org sees neither it nor the command.
    expect(runnerDto(inh, ORG, 0, false, { target, latest: upgrade })).toMatchObject({ updateAvailable: true, upgrade: null, upgradeInstructions: null });
    expect(runnerDto(inh, PARENT, 0, false, { target, latest: upgrade })).toMatchObject({ upgrade: { requestId: upgrade.id }, upgradeInstructions: { selfUpgradeAvailable: true } });
    const revoked = runnerRow({ version: '1.0.0', status: 'revoked', awsHomeRegion: 'us-east-1' });
    expect(runnerDto(revoked, ORG, 0, false, { target, latest: null })).toMatchObject({ updateAvailable: true, upgradeInstructions: null });
    for (const version of ['1.10.0', '1.3.0', 'dev-build']) {
      expect([version, runnerDto(runnerRow({ version, awsHomeRegion: 'us-east-1' }), ORG, 0, false, { target, latest: null })])
        .toEqual([version, expect.objectContaining({ updateAvailable: false, upgradeAvailableAt: null, upgradeInstructions: null })]);
    }
    const manual = runnerDto(runnerRow({ version: '1.0.0', capabilities: ['events:1'], awsHomeRegion: 'us-east-1' }), ORG, 0, false, { target, latest: null });
    expect(manual.upgradeInstructions).toMatchObject({ selfUpgradeAvailable: false });
    expect(manual.upgradeInstructions!.command).not.toContain('--self-upgrade');
  });

  it('runnerDtoFor: the OWNING org\'s target; the latest upgrade read for an own runner only', async () => {
    const deps = testDeps();
    deps.targets.set(ORG, { version: '1.3.0', releasedAt: null });
    deps.targets.set(PARENT, { version: '2.0.0', releasedAt: null });
    const own = runnerRow({ version: '1.0.0', awsHomeRegion: 'us-east-1' });
    const inh = runnerRow({ orgId: PARENT, version: '1.0.0', awsHomeRegion: 'us-east-1' });
    for (const r of [own, inh]) deps.store.runners.set(r.id, r);
    const mine = await deps.store.insertUpgrade({ runnerId: own.id, orgId: ORG, status: 'failed', targetVersion: '1.3.0', requestedBy: 'u', deadlineAt: new Date() });
    await deps.store.insertUpgrade({ runnerId: inh.id, orgId: PARENT, status: 'failed', targetVersion: '2.0.0', requestedBy: 'u', deadlineAt: new Date() });
    expect(await runnerDtoFor(deps, own, ORG)).toMatchObject({ latestVersion: '1.3.0', upgrade: { requestId: mine.upgrade.id } });
    const read = jest.spyOn(deps.store, 'latestUpgrades');
    expect(await runnerDtoFor(deps, inh, ORG)).toMatchObject({ latestVersion: '2.0.0', updateAvailable: true, upgrade: null, upgradeInstructions: null });
    expect(read).not.toHaveBeenCalled(); // another org's upgrade history is never even read
  });

  it('no target known: nothing is offered, and latestRunnerVersion is null', async () => {
    const deps = testDeps();
    const own = runnerRow({ version: '1.0.0', capabilities: ['upgrade:1'] });
    deps.store.runners.set(own.id, own);
    const list = await listRunners(deps, ORG);
    expect(list.latestRunnerVersion).toBeNull();
    expect(list.own[0]).toMatchObject({ latestVersion: null, updateAvailable: false, upgradeAvailableAt: null, upgradeInstructions: null });
    expect(runnerDto(own, ORG)).toMatchObject({ latestVersion: null, updateAvailable: false, upgrade: null, upgradeInstructions: null });
  });

  it('enableDeploy: only the owning org, only an active runner without deploy:1, with the stack region read from its endpoint', () => {
    const env = { PLATFORM_BASE_URL: 'https://pb.example.com:8443/' } as NodeJS.ProcessEnv;
    const own = runnerRow({ functionUrl: 'https://abc.execute-api.ap-south-1.amazonaws.com/prod/', regions: ['ap-south-1'] });
    expect(runnerEnableDeploy(own, ORG, env)).toMatchObject({
      region: 'ap-south-1',
      stackName: `pipeline-builder-runner-${own.id}`,
      parameters: { EnableDeploy: 'true', RegistryPullHost: 'pb.example.com:8443', RegistryCredentialSecretName: `pipeline-builder/${ORG}/registry-push` },
    });
    expect(runnerEnableDeploy(own, PARENT, env)).toBeNull();
    expect(runnerEnableDeploy({ ...own, capabilities: ['deploy:1'] }, ORG, env)).toBeNull();
    expect(runnerEnableDeploy({ ...own, status: 'pending' }, ORG, env)).toBeNull();
    expect(runnerEnableDeploy(own, ORG, {} as NodeJS.ProcessEnv)).toBeNull();
    // An endpoint that does not name its region: the runner's only region, else unknown.
    expect(runnerEnableDeploy({ ...own, functionUrl: 'https://runner.example.com/' }, ORG, env)!.region).toBe('ap-south-1');
    expect(runnerEnableDeploy({ ...own, functionUrl: 'https://runner.example.com/', regions: ['ap-south-1', 'eu-west-1'] }, ORG, env)).toBeNull();
  });

  it('each runner carries its pipelineCount (the pipelines linked to it) and its own JWKS URL', async () => {
    const saved = process.env.PLATFORM_BASE_URL;
    process.env.PLATFORM_BASE_URL = 'https://platform.example.com/';
    try {
      const deps = testDeps();
      const own = runnerRow({ label: 'own' }); deps.store.runners.set(own.id, own);
      const idle = runnerRow({ label: 'idle' }); deps.store.runners.set(idle.id, idle);
      deps.store.registry.set(PIPE, { orgId: ORG, pipelineName: 'a', region: null, runnerId: own.id });
      deps.store.registry.set('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', { orgId: ORG, pipelineName: 'b', region: null, runnerId: own.id });
      const { own: list } = await listRunners(deps, ORG);
      expect(list.map((r) => [r.label, r.pipelineCount])).toEqual([['own', 2], ['idle', 0]]);
      expect(list[0]!.jwksUrl).toBe(`https://platform.example.com/api/pipelines/runner/runners/${own.id}/jwks.json`);
    } finally {
      if (saved === undefined) delete process.env.PLATFORM_BASE_URL; else process.env.PLATFORM_BASE_URL = saved;
    }
  });

  it('no ancestors → no names lookup', async () => {
    const deps = testDeps();
    expect(await listRunners(deps, ORG)).toEqual({ own: [], inherited: [], defaultRunnerId: null, defaultExplicit: false, latestRunnerVersion: null });
  });
});
