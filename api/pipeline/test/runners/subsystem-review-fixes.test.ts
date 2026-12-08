// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Regression tests for defects found in a review of the runner subsystem
 * (routing, deploy routing, health, delivery, admin, JWS) — each one failed
 * before its fix.
 */

import { describe, expect, it } from '@jest/globals';
import type { KeyProvider } from '@pipeline-builder/api-core';
import { DEPLOY_JOB_PROTOCOL_VERSION } from '@pipeline-builder/api-core/pipeline-runners';
import { updateRunner } from '../../src/runners/admin.js';
import { deliverPush } from '../../src/runners/delivery.js';
import { startDeploy, type DeployPipelineFacts } from '../../src/runners/deploy-routing.js';
import { JwsVerifyError, verifyEdDsaJws } from '../../src/runners/jws.js';
import { reencryptRunnerKeys } from '../../src/runners/key-reencrypt.js';
import { recordRunnerSuccess } from '../../src/runners/lifecycle.js';
import { discoverRunner, eligibleRunners, probeRunnerLink, RunnerRouteError } from '../../src/runners/routing.js';
import type { RegistryLink } from '../../src/runners/store.js';
import { keyedDeps } from '../helpers/key-fakes.js';
import { claimsOf, FAKE_RUNNER_ACCOUNT, ORG, PIPE, reply, runnerRow, testDeps, type TestDeps } from '../helpers/runner-fakes.js';

function add(deps: TestDeps, over: Parameters<typeof runnerRow>[0] = {}) {
  const r = runnerRow(over); deps.store.runners.set(r.id, r); return r;
}

async function refusal(p: Promise<unknown>): Promise<RunnerRouteError> {
  const err = await p.then(() => null, (e: unknown) => e);
  if (!(err instanceof RunnerRouteError)) throw new Error(`expected a RunnerRouteError, got ${String(err)}`);
  return err;
}

describe('probeRunnerLink: a platform refusal puts back the status the row had before the probe', () => {
  it('a not_found row with a stale runner_id stays not_found (not "linked") when deliveries are paused mid-probe', async () => {
    const deps = testDeps();
    const r = add(deps);
    const detail = { runnersChecked: ['prod-account'], matched: [], errorCode: 'PIPELINE_NOT_FOUND_IN_RUNNERS' as const };
    const before: RegistryLink = { pipelineName: 'shop', region: 'us-east-1', runnerId: r.id, linkStatus: 'not_found', linkDetail: detail };
    // Find runner again marked the row `checking` before the probe ran.
    deps.store.registry.set(PIPE, { ...before, linkStatus: 'checking', orgId: ORG });
    deps.availability.available = false;
    deps.availability.reason = 'paused';

    await probeRunnerLink(deps, { pipelineId: PIPE, orgId: ORG, requestedBy: 'u' }, before);

    expect(deps.store.registry.get(PIPE)).toMatchObject({ linkStatus: 'not_found', runnerId: r.id, linkDetail: detail });
  });
});

describe('startDeploy: a concurrent deploy that won the one-active-deploy race', () => {
  it('is reused when the caller named no runner (as the pre-check does), even through another runner', async () => {
    const deps = testDeps();
    const a = add(deps, { capabilities: ['deploy:1'], pipelinePrefixes: ['*'], regions: ['us-east-1'] });
    const b = add(deps, { label: 'other', health: 'unreachable', capabilities: ['deploy:1'], pipelinePrefixes: ['*'], regions: ['us-east-1'] });
    const { request: winner } = await deps.store.insertDeploy({
      orgId: ORG, pipelineId: PIPE, action: 'deploy', requestedBy: 'u2', requestedAt: new Date(deps.clock.t), expiresAt: new Date(deps.clock.t + 600_000), status: 'queued', runnerId: b.id,
    }, {
      orgId: ORG, pipelineId: PIPE, region: 'us-east-1', pipelineName: 'shop', stackName: 'shop', imageDigest: 'sha256:x', toolchainRelease: '1.2.0', grantExpiresAt: new Date(deps.clock.t + 600_000),
    });
    // The pre-check read ran before the winner's insert committed.
    const find = deps.store.findActiveDeploy.bind(deps.store);
    let first = true;
    deps.store.findActiveDeploy = async (o, p) => { if (first) { first = false; return null; } return find(o, p); };
    const facts: DeployPipelineFacts = {
      pipelineId: PIPE,
      orgId: ORG,
      pipelineName: 'shop',
      stackName: 'shop',
      registered: false,
      toolchain: { releaseVersion: '1.2.0', imageDigest: `sha256:${'a'.repeat(64)}`, deployJobProtocol: DEPLOY_JOB_PROTOCOL_VERSION },
    };

    const out = await startDeploy(deps, facts, {}, 'user-1');

    expect(out).toMatchObject({ requestId: winner.id, reused: true, runnerId: b.id });
    expect(a.id).not.toBe(b.id);
  });
});

describe('recordRunnerSuccess: the recovery is taken once, from the stored health', () => {
  it('two concurrent successes on an unreachable runner → one recovery notice, one health audit', async () => {
    const deps = testDeps();
    const r = add(deps, { health: 'unreachable' });
    await Promise.all([recordRunnerSuccess(deps, r, {}), recordRunnerSuccess(deps, r, {})]);
    expect(deps.store.runners.get(r.id)!.health).toBe('healthy');
    expect(deps.notified).toHaveLength(1);
    expect(deps.audits.filter((a) => a.action === 'pipeline.runner.health')).toEqual([expect.objectContaining({ details: { from: 'unreachable', to: 'healthy' } })]);
  });

  it('a success read with a stale healthy row still recovers a runner stored unreachable (its orgs hear it is back)', async () => {
    const deps = testDeps();
    const r = add(deps);
    deps.store.runners.set(r.id, { ...r, health: 'unreachable' }); // marked unreachable after `r` was read
    expect(await recordRunnerSuccess(deps, r, {})).toBe(true);
    expect(deps.notified).toEqual([expect.objectContaining({ subject: expect.stringContaining('reachable again') })]);
  });

  it('never clears a pending account change (the connector stays refused until an admin confirms)', async () => {
    const deps = testDeps();
    const r = add(deps, { health: 'unreachable', awsAccountId: FAKE_RUNNER_ACCOUNT, accountMismatchId: '222222222222' });
    expect(await recordRunnerSuccess(deps, { ...r, accountMismatchId: null }, {})).toBe(false);
    expect(deps.store.runners.get(r.id)!.health).toBe('unreachable');
    expect(deps.notified).toEqual([]);
  });
});

describe('deliverPush: a signer that fails for a reason that is not the key', () => {
  it('answers RUNNERS_UNAVAILABLE with reason key_service, so discovery never says "paused by the operator"', async () => {
    const deps = testDeps({ signerFor: async () => { throw new Error('db down'); } });
    const r = add(deps);
    expect(await deliverPush(deps, r, { runnerId: r.id, requestId: deps.newId(), action: 'ping', requestedBy: 'u' }))
      .toEqual({ kind: 'fail', code: 'RUNNERS_UNAVAILABLE', reason: 'key_service' });
    const err = await refusal(discoverRunner(deps, { pipelineId: PIPE, orgId: ORG, requestedBy: 'u', action: 'start' }, await eligibleRunners(deps, ORG), null));
    expect(err).toMatchObject({ code: 'RUNNERS_UNAVAILABLE', details: { reason: 'key_service' } });
  });
});

describe('updateRunner: a new URL that answers from another AWS account', () => {
  it('is refused without flagging the stored connector (its current URL keeps working)', async () => {
    const deps = testDeps();
    const r = add(deps, { awsAccountId: FAKE_RUNNER_ACCOUNT, awsHomeRegion: 'us-east-1' });
    deps.fetchMock.mockImplementationOnce(async (_url, init) => {
      const c = claimsOf(String(init.body));
      return reply(200, { outcome: 'pong', identity: { runnerId: c.aud, requestId: c.jti, accountId: '222222222222', homeRegion: 'us-east-1' } });
    });
    const err = await refusal(updateRunner(deps, ORG, 'admin', r.id, { functionUrl: 'https://other222.lambda-url.us-east-1.on.aws/' }));
    expect(err.code).toBe('RUNNER_PING_FAILED');
    expect(deps.store.runners.get(r.id)).toMatchObject({ functionUrl: r.functionUrl, health: 'healthy', awsAccountId: FAKE_RUNNER_ACCOUNT, accountMismatchId: null, homeRegionMismatch: null });
  });
});

describe('verifyEdDsaJws: a header or payload that is JSON but not an object', () => {
  it('is malformed (a JwsVerifyError), never a TypeError', () => {
    const enc = (s: string) => Buffer.from(s).toString('base64url');
    expect(() => verifyEdDsaJws(`${enc('null')}.${enc('{}')}.${enc('x')}`, [])).toThrow(JwsVerifyError);
    expect(() => verifyEdDsaJws(`${enc('{"alg":"EdDSA"}')}.${enc('7')}.${enc('x')}`, [])).toThrow('malformed');
  });
});

describe('reencryptRunnerKeys: a stored value that is not JSON', () => {
  it('is reported with a fixed reason, never a snippet of the stored value (JSON.parse quotes its input)', async () => {
    const d = keyedDeps();
    const stored = 'MC4CAQAwBQYDK2VwBCIEIAsecretmaterial';
    await d.keyStore.transaction((tx) => tx.insertKey({
      orgId: ORG, kid: 'kid-1', publicJwk: { kty: 'OKP', crv: 'Ed25519', x: 'x', kid: 'kid-1', use: 'sig', alg: 'EdDSA' }, privateKeyEnc: stored, state: 'active', activatesAt: new Date(d.clock.t),
    }));
    const provider = {} as KeyProvider;
    const result = await reencryptRunnerKeys(d, {}, { read: [provider], write: provider });
    expect(result.failures).toEqual([{ orgId: ORG, kid: 'kid-1', error: 'stored key is not an encrypted blob' }]);
    expect(JSON.stringify(result)).not.toContain(stored.slice(0, 6));
  });
});
