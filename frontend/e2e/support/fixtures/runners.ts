// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Account connectors and the runner fleet against the stubbed backend: the
 * org's connector list (`GET /api/pipelines/runners`), an upgrade's start
 * (step-up gated) and its polled state, and the operator fleet list.
 */

import type { Backend, StubReply } from '../backend';

export const RUNNER_PROD = '9a9a9a9a-0000-4000-8000-000000000001';
const RUNNER_LEGACY = '9a9a9a9a-0000-4000-8000-000000000002';
const RUNNER_FRESH = '9a9a9a9a-0000-4000-8000-000000000003';
const RUNNER_FAILED = '9a9a9a9a-0000-4000-8000-000000000004';
const RUNNER_SHARED = '9a9a9a9a-0000-4000-8000-000000000005';

const ok = (data: unknown): StubReply => ({ json: { success: true, data } });

export type UpgradeState = Record<string, unknown> & { requestId: string; status: string; targetVersion: string };

/** An upgrade as the API reports it. */
export function upgrade(over: Partial<UpgradeState> = {}): UpgradeState {
  return {
    requestId: 'up-1', status: 'requested', fromVersion: '6.5.24', targetVersion: '6.5.25', stage: null,
    errorCode: null, requestedAt: '2026-12-08T10:00:00Z', finishedAt: null, ...over,
  };
}

const command = (id: string, selfUpgrade: boolean) =>
  `npx @pipeline-builder/pipeline-manager@6.5.25 infra setup-account --region us-east-1 --account ${id}${selfUpgrade ? ' --self-upgrade' : ''}`;

/** One connector of `GET /pipelines/runners` (an own one, with an update available, unless overridden). */
export function connector(over: Record<string, unknown> & { id: string; label: string }) {
  const selfUpgrade = !Array.isArray(over.capabilities) || (over.capabilities as string[]).includes('upgrade:1');
  return {
    orgId: 'org-1', functionUrl: null, shareWithTeams: false, version: '6.5.24', regions: ['us-east-1'],
    health: 'healthy', status: 'active', lastDeliveryAt: '2026-12-08T09:00:00Z', createdAt: '2026-11-01T00:00:00Z',
    jwksUrl: `https://pb.test/api/pipelines/runner/runners/${over.id}/jwks.json`, pipelineCount: 2,
    capabilities: ['events:1', 'upgrade:1'], shareDeploysWithTeams: false, pipelinePrefixes: ['*'], enableDeploy: null,
    awsAccountId: '111111111111', awsHomeRegion: 'us-east-1', accountMismatchId: null, homeRegionMismatch: null,
    reporting: null, isDefault: false,
    latestVersion: '6.5.25', updateAvailable: true, upgradeAvailableAt: '2026-12-01T00:00:00Z', upgrade: null,
    upgradeInstructions: { command: command(over.id, selfUpgrade), selfUpgradeAvailable: selfUpgrade },
    ...over,
  };
}

/** The four kinds of own connector the upgrade control distinguishes, and a parent's shared one. */
export const CONNECTORS = {
  prod: connector({ id: RUNNER_PROD, label: 'prod' }),
  legacy: connector({ id: RUNNER_LEGACY, label: 'legacy', capabilities: ['events:1'] }),
  fresh: connector({ id: RUNNER_FRESH, label: 'fresh', upgradeAvailableAt: '2099-01-01T00:00:00Z' }),
  failed: connector({
    id: RUNNER_FAILED, label: 'stuck',
    upgrade: upgrade({ requestId: 'up-0', status: 'failed', stage: 'validating', errorCode: 'UPGRADE_TEMPLATE_REFUSED', finishedAt: '2026-12-07T10:00:00Z' }),
  }),
  shared: { ...connector({ id: RUNNER_SHARED, label: 'shared', upgradeInstructions: null }), fromOrgId: 'org-p', fromOrgName: 'Parent' },
};

/**
 * Account connectors' endpoints. `own` is the server's view (a spec replaces
 * an entry to move a connector along); `upgrades` answers the polls.
 */
export function stubConnectors(api: Backend, opts: { own?: Array<Record<string, unknown> & { id: string }>; inherited?: unknown[] } = {}) {
  const own = opts.own ?? [CONNECTORS.prod];
  const upgrades = new Map<string, UpgradeState>();
  api.on('GET /api/pipelines/runners', () => ok({
    available: true, unavailableReason: null, platformEgressIps: null, own, inherited: opts.inherited ?? [], signingKey: null,
    defaultRunnerId: null, defaultExplicit: false, latestRunnerVersion: '6.5.25',
  }));
  api.on('POST /api/auth/step-up', ok({ ok: true, stepUpToken: 'su-upgrade', expiresAt: Date.now() + 300_000, method: 'password' }));
  for (const r of own) api.on(`GET /api/pipelines/runners/${r.id}/upgrade`, () => ok(upgrades.get(r.id) ?? r.upgrade ?? null));
  return { own, upgrades };
}

export type FleetRow = Record<string, unknown> & { id: string; label: string };

/** One row of `GET /pipelines/admin/runners` (never a function URL or account id). */
export function fleetRow(over: FleetRow): FleetRow {
  return {
    orgId: 'org-a', orgName: 'Acme', version: '6.5.24', latestVersion: '6.5.25', outdated: true, capabilities: ['upgrade:1'],
    health: 'healthy', status: 'active', lastDeliveryAt: '2026-12-08T09:00:00Z', awsHomeRegion: 'us-east-1', upgrade: null,
    ...over,
  };
}

export const FLEET: FleetRow[] = [
  fleetRow({ id: 'f1', label: 'acme-prod' }),
  fleetRow({ id: 'f2', label: 'globex-edge', orgId: 'org-g', orgName: 'Globex', version: '6.5.20', health: 'unreachable',
    upgrade: { status: 'failed', targetVersion: '6.5.25', errorCode: 'UPGRADE_STACK_FAILED', finishedAt: '2026-12-08T08:00:00Z' } }),
  fleetRow({ id: 'f3', label: 'initech-ci', orgId: 'org-i', orgName: 'Initech', version: '6.5.25', outdated: false,
    upgrade: { status: 'running', targetVersion: '6.5.25', errorCode: null, finishedAt: null } }),
];

/** The operator fleet list: filters by its query (outdated / upgrade / health), pages by limit/offset. */
export function stubFleet(api: Backend, rows: FleetRow[] = FLEET, total?: number) {
  api.on('GET /api/pipelines/admin/runners', (call) => {
    const q = call.query;
    let match = rows;
    if (q.get('outdated') === 'true') match = match.filter((r) => r.outdated);
    if (q.get('health')) match = match.filter((r) => r.health === q.get('health'));
    const up = q.get('upgrade');
    if (up === 'running') match = match.filter((r) => ['requested', 'running'].includes((r.upgrade as { status?: string } | null)?.status ?? ''));
    if (up === 'failed') match = match.filter((r) => (r.upgrade as { status?: string } | null)?.status === 'failed');
    const limit = Number(q.get('limit') ?? 50);
    const offset = Number(q.get('offset') ?? 0);
    return ok({
      runners: match.slice(offset, offset + limit), total: total ?? match.length, limit, offset,
      summary: { total: rows.length, outdated: rows.filter((r) => r.outdated).length, upgrading: 1, failedUpgrades: 1, unreachable: 1 },
    });
  });
}
