// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Account connectors' one ranked status (src/lib/pipeline-runners.ts), worst
 * first: Account changed, Unreachable, Reporting failing · N, Deploys off,
 * Setup not finished, Healthy — a revoked connector reads Revoked. Also the
 * page's filters, the Upgrade all candidates and the connector deep link.
 */

import { describe, it, expect } from '@jest/globals';
import { UPGRADE_CAPABILITY, type EnableDeployLinkDto, type PipelineRunnerDto } from '@pipeline-builder/api-core/pipeline-runners';
import {
  ACCOUNT_CONNECTORS_HREF, connectorHref, connectorMatchesFilter, connectorStatus, upgradeAllCandidates,
} from '../src/lib/pipeline-runners';

const ENABLE = { consoleUrl: 'https://console.aws.amazon.com/', stackName: 's', region: 'us-east-1', parameters: {}, registrySecretName: 'x', bootstrapRegions: [] } as unknown as EnableDeployLinkDto;

const runner = (over: Partial<PipelineRunnerDto> = {}): PipelineRunnerDto => ({
  id: 'r1', orgId: 'org-1', label: 'prod', functionUrl: null, shareWithTeams: false, version: '6.5.24', regions: ['us-east-1'],
  health: 'healthy', status: 'active', lastDeliveryAt: null, createdAt: '2026-11-01T00:00:00Z', jwksUrl: 'https://pb.test/jwks.json',
  pipelineCount: 0, capabilities: [UPGRADE_CAPABILITY], shareDeploysWithTeams: false, pipelinePrefixes: [], enableDeploy: null,
  awsAccountId: '111111111111', awsHomeRegion: 'us-east-1', accountMismatchId: null, homeRegionMismatch: null, reporting: null, isDefault: false,
  latestVersion: '6.5.25', updateAvailable: true, upgradeAvailableAt: '2026-12-01T00:00:00Z', upgrade: null, upgradeInstructions: null,
  ...over,
});

const NOW = Date.parse('2026-12-08T12:00:00Z');

describe('connectorStatus — one ranked status, worst first', () => {
  it.each([
    ['an account change', runner({ accountMismatchId: '222222222222', health: 'unreachable', reporting: { failedEvents: 3, lastEventAt: null }, enableDeploy: ENABLE }), 'Account changed', 'red'],
    ['a home-region change', runner({ accountMismatchId: '111111111111', homeRegionMismatch: 'us-west-2' }), 'Account changed', 'red'],
    ['a home-region change alone', runner({ homeRegionMismatch: 'us-west-2' }), 'Account changed', 'red'],
    ['unreachable', runner({ health: 'unreachable', reporting: { failedEvents: 3, lastEventAt: null }, enableDeploy: ENABLE }), 'Unreachable', 'red'],
    ['healthy with failed events', runner({ reporting: { failedEvents: 24, lastEventAt: null }, enableDeploy: ENABLE }), 'Reporting failing · 24', 'yellow'],
    ['deploys off', runner({ enableDeploy: ENABLE }), 'Deploys off', 'yellow'],
    ['setup not finished', runner({ status: 'pending', health: 'unreachable' }), 'Setup not finished', 'yellow'],
    ['healthy, reporting with nothing failed', runner({ reporting: { failedEvents: 0, lastEventAt: null } }), 'Healthy', 'green'],
    ['healthy', runner(), 'Healthy', 'green'],
    ['revoked, whatever else holds', runner({ status: 'revoked', health: 'unreachable', accountMismatchId: '2'.repeat(12) }), 'Revoked', 'gray'],
  ])('%s reads %s', (_name, r, label, color) => {
    const s = connectorStatus(r);
    expect([s.label, s.color]).toEqual([label, color]);
  });

  it('ranks worst first, and only problems need attention', () => {
    const order = [
      runner({ accountMismatchId: '2'.repeat(12) }),
      runner({ health: 'unreachable' }),
      runner({ reporting: { failedEvents: 1, lastEventAt: null } }),
      runner({ enableDeploy: ENABLE }),
      runner({ status: 'pending' }),
      runner(),
      runner({ status: 'revoked' }),
    ].map(connectorStatus);
    expect(order.map((s) => s.rank)).toEqual([...order.map((s) => s.rank)].sort((a, b) => a - b));
    expect(new Set(order.map((s) => s.rank)).size).toBe(order.length);
    expect(order.map((s) => s.needsAttention)).toEqual([true, true, true, true, true, false, false]);
  });
});

describe('connectorMatchesFilter', () => {
  const healthy = runner({ id: 'a', updateAvailable: false });
  const failing = runner({ id: 'b', health: 'unreachable', updateAvailable: false });
  const outdated = runner({ id: 'c' });
  const shared = { ...runner({ id: 'd', updateAvailable: false }), fromOrgId: 'org-p', fromOrgName: 'Parent' };
  const revoked = runner({ id: 'e', status: 'revoked', health: 'unreachable' });
  const all = [healthy, failing, outdated, shared, revoked];
  const ids = (filter: Parameters<typeof connectorMatchesFilter>[1], showRevoked = false) =>
    all.filter((r) => connectorMatchesFilter(r, filter, showRevoked)).map((r) => r.id);

  it('All lists every live connector, and the revoked ones only when asked', () => {
    expect(ids('all')).toEqual(['a', 'b', 'c', 'd']);
    expect(ids('all', true)).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('Needs attention, Update available and Shared with this team', () => {
    expect(ids('attention', true)).toEqual(['b']);
    expect(ids('update', true)).toEqual(['c']);
    expect(ids('shared', true)).toEqual(['d']);
  });
});

describe('upgradeAllCandidates', () => {
  it('the own connectors one click can upgrade (not too new, not blocked, not manual, not in flight)', () => {
    const own = [
      runner({ id: 'a' }),
      runner({ id: 'b', upgrade: { requestId: 'u', status: 'failed', fromVersion: '6.5.24', targetVersion: '6.5.25', stage: 'resolving', errorCode: 'UPGRADE_REGISTRY_UNREACHABLE', requestedAt: '2026-12-08T10:00:00Z', finishedAt: '2026-12-08T10:01:00Z' } }),
      runner({ id: 'c', upgradeAvailableAt: '2099-01-01T00:00:00Z' }),
      runner({ id: 'd', health: 'unreachable' }),
      runner({ id: 'e', capabilities: [] }),
      runner({ id: 'f', updateAvailable: false }),
      runner({ id: 'g', upgrade: { requestId: 'u', status: 'running', fromVersion: '6.5.24', targetVersion: '6.5.25', stage: 'verifying', errorCode: null, requestedAt: '2026-12-08T10:00:00Z', finishedAt: null } }),
      runner({ id: 'h', status: 'revoked' }),
    ];
    expect(upgradeAllCandidates(own, NOW).map((r) => r.id)).toEqual(['a', 'b']);
  });
});

describe('connector deep links', () => {
  it('names one connector on Account connectors', () => {
    expect(ACCOUNT_CONNECTORS_HREF).toBe('/dashboard/runners');
    expect(connectorHref('3f2b8c1e-9d4a-4e6f-8a7b-1c2d3e4f5a6b')).toBe('/dashboard/runners?connector=3f2b8c1e-9d4a-4e6f-8a7b-1c2d3e4f5a6b');
    expect(connectorHref(null)).toBe('/dashboard/runners');
  });
});
