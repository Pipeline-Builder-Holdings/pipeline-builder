// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The connector-upgrade copy and state (src/lib/pipeline-runners.ts):
 *  - the self-upgrade catalog codes carry real copy on the runner banner
 *    (RUNNER_UPGRADING reads as "deploy again once it finishes");
 *  - every upgrade failure code reads a title, a body that says what to do,
 *    and whether clicking again can work or someone must act in AWS;
 *  - the stage steps mark done / current / pending / failed;
 *  - which upgrade control a connector gets: progress, failure, the button,
 *    "available from", the manual command, or nothing.
 */

import { describe, it, expect } from '@jest/globals';
import {
  RUNNER_UPGRADE_ERROR_CODES, RUNNER_UPGRADE_STAGES, UPGRADE_CAPABILITY,
  type PipelineRunnerDto, type RunnerUpgradeDto,
} from '@pipeline-builder/api-core/pipeline-runners';
import {
  RUNNER_ERROR_COPY, runnerErrorCopy, runnerUpgradeControl, runnerUpgradeErrorCopy, runnerUpgradeSteps, runnerVersionSummary,
} from '../src/lib/pipeline-runners';

const UPGRADE_CATALOG_CODES = [
  'RUNNER_UPGRADE_UNSUPPORTED', 'RUNNER_UP_TO_DATE', 'RUNNER_UPGRADE_TARGET_UNKNOWN', 'RUNNER_UPGRADE_RATE_LIMITED', 'RUNNER_BUSY',
  'RUNNER_UPGRADING', 'RUNNER_UPGRADE_TOO_NEW', 'UPGRADE_NOT_ENABLED', 'UPGRADE_IN_PROGRESS', 'UPGRADE_VERSION_REFUSED',
  'UPGRADE_BUILD_NOT_FOUND', 'UPGRADE_TIMED_OUT', 'UPGRADE_VERSION_NOT_REPORTED', 'UPGRADE_JOB_ERROR',
] as const;

const upgrade = (over: Partial<RunnerUpgradeDto> = {}): RunnerUpgradeDto => ({
  requestId: 'up-1', status: 'running', fromVersion: '6.5.24', targetVersion: '6.5.25', stage: 'verifying',
  errorCode: null, requestedAt: '2026-12-01T10:00:00Z', finishedAt: null, ...over,
});

const runner = (over: Partial<PipelineRunnerDto> = {}): PipelineRunnerDto => ({
  id: 'r1', orgId: 'org-1', label: 'prod', functionUrl: null, shareWithTeams: false, version: '6.5.24', regions: ['us-east-1'],
  health: 'healthy', status: 'active', lastDeliveryAt: null, createdAt: '2026-11-01T00:00:00Z', jwksUrl: 'https://pb.test/jwks.json',
  pipelineCount: 0, capabilities: [UPGRADE_CAPABILITY], shareDeploysWithTeams: false, pipelinePrefixes: [], enableDeploy: null,
  awsAccountId: null, awsHomeRegion: 'us-east-1', accountMismatchId: null, homeRegionMismatch: null, reporting: null, isDefault: false,
  latestVersion: '6.5.25', updateAvailable: true, upgradeAvailableAt: '2026-12-01T00:00:00Z', upgrade: null,
  upgradeInstructions: { command: 'npx @pipeline-builder/pipeline-manager@6.5.25 infra setup-account --region us-east-1 --self-upgrade', selfUpgradeAvailable: true },
  ...over,
});

const NOW = Date.parse('2026-12-08T12:00:00Z');

describe('self-upgrade codes on the runner banner', () => {
  it.each(UPGRADE_CATALOG_CODES)('%s has its own copy', (code) => {
    const c = RUNNER_ERROR_COPY[code];
    expect({ code, ok: !!c && c.title.length > 10 && c.body.length > 20 }).toEqual({ code, ok: true });
    expect(runnerErrorCopy(code).title).not.toBe('The pipeline runner could not complete the request.');
  });

  it('a deploy refused while the connector upgrades says to deploy again once it finishes', () => {
    const c = runnerErrorCopy('RUNNER_UPGRADING');
    expect(c.title).toMatch(/upgrading/i);
    expect(c.body).toMatch(/deploy again once/i);
    expect(c.body).toMatch(/start(ing)? and stop(ping)?/i);
  });

  it('the rate limit and the release-age wait say their numbers', () => {
    expect(runnerErrorCopy('RUNNER_UPGRADE_RATE_LIMITED').body).toContain('3');
    expect(runnerErrorCopy('RUNNER_UPGRADE_TOO_NEW').body).toContain('24 hours');
  });
});

describe('runnerUpgradeErrorCopy', () => {
  it('is null without a code', () => {
    expect(runnerUpgradeErrorCopy(null)).toBeNull();
    expect(runnerUpgradeErrorCopy(undefined)).toBeNull();
  });

  it.each(RUNNER_UPGRADE_ERROR_CODES)('job code %s has a title and a body', (code) => {
    const c = runnerUpgradeErrorCopy(code)!;
    expect({ code, ok: c.title.length > 10 && c.body.length > 20 }).toEqual({ code, ok: true });
  });

  it('carries api-core\'s retryable / needsOperator verdicts', () => {
    expect(runnerUpgradeErrorCopy('UPGRADE_REGISTRY_UNREACHABLE')).toMatchObject({ retryable: true, needsOperator: false });
    expect(runnerUpgradeErrorCopy('UPGRADE_TEMPLATE_REFUSED')).toMatchObject({ retryable: false, needsOperator: true });
    expect(runnerUpgradeErrorCopy('UPGRADE_VERSION_NOT_REPORTED')).toMatchObject({ retryable: true, needsOperator: true });
  });

  it('a code that needs the operator says to re-run setup-account', () => {
    expect(runnerUpgradeErrorCopy('UPGRADE_NEEDS_OPERATOR')!.body).toMatch(/setup-account/);
    expect(runnerUpgradeErrorCopy('UPGRADE_STACK_FAILED')!.body).toMatch(/setup-account/);
  });

  it('a runner catalog code reads that code\'s banner body', () => {
    const c = runnerUpgradeErrorCopy('UPGRADE_TIMED_OUT')!;
    expect(c.title).toBe('The upgrade did not finish in time.');
    expect(c.body).toBe(RUNNER_ERROR_COPY.UPGRADE_TIMED_OUT!.body);
  });

  it('a build that failed before reporting a result is retryable and points at the build in the account', () => {
    const c = runnerUpgradeErrorCopy('UPGRADE_JOB_ERROR')!;
    expect(c).toMatchObject({ title: 'The upgrade build failed before it reported a result.', retryable: true, needsOperator: false });
    expect(c.body).toBe(RUNNER_ERROR_COPY.UPGRADE_JOB_ERROR!.body);
    expect(c.body).toMatch(/CodeBuild/);
  });

  it('a delivery failure and an unknown code still read something to do', () => {
    expect(runnerUpgradeErrorCopy('RUNNER_UNREACHABLE')).toMatchObject({ retryable: true, needsOperator: false });
    expect(runnerUpgradeErrorCopy('RUNNER_UNREACHABLE')!.body.length).toBeGreaterThan(20);
    expect(runnerUpgradeErrorCopy('SOMETHING_NEW')).toMatchObject({ title: 'The upgrade failed.', retryable: true });
  });
});

describe('runnerUpgradeSteps', () => {
  it('lists every stage but the final one', () => {
    const steps = runnerUpgradeSteps(upgrade());
    expect(steps.map((s) => s.stage)).toEqual(RUNNER_UPGRADE_STAGES.filter((s) => s !== 'done'));
    expect(steps.every((s) => s.label.length > 3)).toBe(true);
  });

  it('marks the stages before the current one done and the rest pending', () => {
    const steps = runnerUpgradeSteps(upgrade({ stage: 'verifying' }));
    expect(steps.map((s) => s.state)).toEqual(['done', 'done', 'current', 'pending', 'pending', 'pending', 'pending']);
  });

  it('a requested upgrade without a stage is starting', () => {
    expect(runnerUpgradeSteps(upgrade({ status: 'requested', stage: null }))[0]!.state).toBe('current');
  });

  it('a failed upgrade marks the stage it stopped at', () => {
    const steps = runnerUpgradeSteps(upgrade({ status: 'failed', stage: 'validating', errorCode: 'UPGRADE_TEMPLATE_REFUSED' }));
    expect(steps.find((s) => s.stage === 'validating')!.state).toBe('failed');
    expect(steps.find((s) => s.stage === 'rendering')!.state).toBe('done');
  });

  it('a succeeded upgrade is all done', () => {
    expect(runnerUpgradeSteps(upgrade({ status: 'succeeded', stage: 'done' })).every((s) => s.state === 'done')).toBe(true);
  });
});

describe('runnerVersionSummary', () => {
  it('reads "current → latest available" when an update is available', () => {
    expect(runnerVersionSummary({ version: '6.5.24', latestVersion: '6.5.25', updateAvailable: true }))
      .toEqual({ current: '6.5.24', available: '6.5.25', upToDate: false });
  });

  it('is up to date when the latest is known and not newer', () => {
    expect(runnerVersionSummary({ version: '6.5.25', latestVersion: '6.5.25', updateAvailable: false }))
      .toEqual({ current: '6.5.25', available: null, upToDate: true });
  });

  it('says nothing about being current when the latest is unknown, and "Unknown" without a version', () => {
    expect(runnerVersionSummary({ version: null, latestVersion: null, updateAvailable: false }))
      .toEqual({ current: 'Unknown', available: null, upToDate: false });
  });
});

describe('runnerUpgradeControl', () => {
  it('follows an upgrade in flight whatever else holds', () => {
    expect(runnerUpgradeControl(runner({ upgrade: upgrade({ status: 'requested', stage: null }) }), NOW).kind).toBe('progress');
    expect(runnerUpgradeControl(runner({ upgrade: upgrade(), capabilities: [] }), NOW).kind).toBe('progress');
  });

  it('offers the one-click upgrade to an active, answering connector with upgrade:1 once the release is old enough', () => {
    expect(runnerUpgradeControl(runner(), NOW)).toEqual({ kind: 'upgrade', failure: null });
  });

  it('says when one-click becomes available while the release is too new', () => {
    expect(runnerUpgradeControl(runner({ upgradeAvailableAt: '2026-12-09T00:00:00Z' }), NOW))
      .toEqual({ kind: 'available-from', at: '2026-12-09T00:00:00Z', failure: null });
  });

  it('shows the manual command without upgrade:1', () => {
    expect(runnerUpgradeControl(runner({ capabilities: [] }), NOW)).toEqual({ kind: 'instructions', failure: null });
  });

  it('nothing to do when up to date, or when the latest version is unknown', () => {
    expect(runnerUpgradeControl(runner({ version: '6.5.25', updateAvailable: false }), NOW).kind).toBe('up-to-date');
    expect(runnerUpgradeControl(runner({ latestVersion: null, updateAvailable: false }), NOW).kind).toBe('none');
  });

  it('a pending or revoked connector gets no upgrade control', () => {
    expect(runnerUpgradeControl(runner({ status: 'pending' }), NOW).kind).toBe('none');
    expect(runnerUpgradeControl(runner({ status: 'revoked' }), NOW).kind).toBe('none');
  });

  it('a connector that is not answering, or answers from another account, cannot be upgraded yet', () => {
    expect(runnerUpgradeControl(runner({ health: 'unreachable' }), NOW)).toMatchObject({ kind: 'blocked', reason: expect.stringMatching(/not answering/) });
    expect(runnerUpgradeControl(runner({ accountMismatchId: '222222222222' }), NOW)).toMatchObject({ kind: 'blocked', reason: expect.stringMatching(/Confirm the new account/) });
  });

  it('carries the failure of the latest upgrade to the current target', () => {
    const failed = upgrade({ status: 'failed', stage: 'resolving', errorCode: 'UPGRADE_REGISTRY_UNREACHABLE', finishedAt: '2026-12-01T10:05:00Z' });
    expect(runnerUpgradeControl(runner({ upgrade: failed }), NOW)).toEqual({ kind: 'upgrade', failure: failed });
  });

  it('forgets a failure to an older target once a newer one is out', () => {
    const failed = upgrade({ status: 'failed', targetVersion: '6.5.23', errorCode: 'UPGRADE_STACK_FAILED' });
    expect(runnerUpgradeControl(runner({ upgrade: failed }), NOW)).toEqual({ kind: 'upgrade', failure: null });
  });

  it('a failure that cannot be fixed by clicking again offers no button', () => {
    const failed = upgrade({ status: 'failed', errorCode: 'UPGRADE_TEMPLATE_REFUSED' });
    expect(runnerUpgradeControl(runner({ upgrade: failed }), NOW)).toEqual({ kind: 'instructions', failure: failed });
  });
});
