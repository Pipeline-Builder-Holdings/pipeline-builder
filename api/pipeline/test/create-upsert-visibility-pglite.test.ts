// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * VISIBILITY on the create path — `pipeline create` / `create --upsert` — against
 * a REAL Postgres (PGlite + the shipped init script, as the app role under RLS).
 *
 * Regression: an `?upsert=true` without a visibility resolved it to the create
 * default (`org`) and wrote that over the stored rung, so re-running a
 * definition silently turned a private pipeline into a team-visible one. An
 * upsert now keeps the stored visibility unless the body names one, as it
 * already did for `isActive` and `remediationUpgrades`; a CREATE without one
 * still defaults to `org`.
 *
 * (Header of the sibling suite this harness comes from:)
 * The plugin security fixes election (`remediationUpgrades`) on the CREATE path
 * — `pipeline create` / `create --upsert` from a definition — against a REAL
 * Postgres (PGlite + the shipped init script, as the app role under RLS):
 *
 * - a create that carries it stores it; one that omits it gets `inherit`;
 * - an upsert that carries it updates the stored value;
 * - an upsert that OMITS it keeps the stored value (e.g. set in the dashboard),
 *   never resetting it to inherit;
 * - `apply` is refused when the root org forbids pipelines choosing it, unless
 *   the stored value already is `apply` (not a change);
 * - pipeline.remediation-upgrades.update is audited with before / after only
 *   when the value actually changed.
 *
 * Compliance and the plugin-resolution record are stubbed (their own suites);
 * the slot read, the settings read and the upsert are real SQL.
 */

import { jest, describe, it, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { bootTenantDb, type TenantTestDb } from '@pipeline-builder/pipeline-data/testing';
import { apiCoreMock } from './helpers/mock-api-core.js';

const mockAudit = jest.fn<AnyFn>();
jest.unstable_mockModule('@pipeline-builder/api-core', () => apiCoreMock({ recordAudit: (...a: unknown[]) => mockAudit(...a) }));
jest.unstable_mockModule('../src/helpers/plugin-contract-check.js', () => ({
  recordPipelineResolution: jest.fn(), resolveContractPlugin: jest.fn(), checkPluginContracts: jest.fn(), formatContractViolations: jest.fn(),
}));

const { createOnePipeline, createElectionRefusal, preparePipelineCreate } = await import('../src/helpers/pipeline-write.js');
const { runWithTenantContext } = await import('@pipeline-builder/pipeline-data');
const { setPipelineOrganizationFetch } = await import('../src/helpers/pipeline-organization.js');
// The caller's org identity, as platform would answer it.
setPipelineOrganizationFetch(async () => ({ organization: 'acme' }));

process.env.JWT_SECRET ||= 'create-upsert-visibility-test-secret';

let tdb: TenantTestDb;
type PGlite = TenantTestDb['pglite'];
const owner = <T>(fn: (q: PGlite) => Promise<T>) => tdb.asOwner(fn);

const ROOT = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const USER = 'user-1';
const props = { project: 'shop', organization: 'acme', synth: { plugin: { name: 'cdk-synth' } } };

/** A request as the create route sees it: an org member with pipelines:write. */
const req = () => ({
  headers: {},
  query: {},
  user: { sub: USER, organizationId: ROOT, permissions: ['pipelines:write'], role: 'admin' },
  context: { identity: { orgId: ROOT, userId: USER } },
}) as never;

/** The create path's election check then the write, as POST /pipelines runs them (under the caller's tenant). */
async function create(body: Record<string, unknown>, upsert = false) {
  const full = { project: 'shop', organization: 'acme', props, ...body } as never;
  return runWithTenantContext({ orgId: ROOT, isSuperAdmin: false }, async () => {
    const prepared = await preparePipelineCreate(req(), full, ROOT, { upsert });
    if ('rejection' in prepared) throw new Error(prepared.rejection.message);
    const refusal = await createElectionRefusal(full, prepared, ROOT, null);
    if (refusal) return { refusal };
    return { outcome: await createOnePipeline(req(), full, prepared, { orgId: ROOT, userId: USER, serviceAuth: 'Bearer s', upsert }) };
  });
}

const stored = async () => (await owner((q) => q.query<{ visibility: string }>(
  'SELECT visibility FROM pipelines WHERE project = \'shop\' AND organization = \'acme\'',
))).rows[0]?.visibility;

beforeAll(async () => {
  tdb = await bootTenantDb();
}, 120_000);

afterAll(async () => {
  await tdb?.close();
});

beforeEach(async () => {
  await owner((q) => q.exec('DELETE FROM pipelines;'));
  jest.clearAllMocks();
});

describe('create', () => {
  it('a create without a visibility defaults to org', async () => {
    const { outcome } = await create({});
    expect(outcome).toMatchObject({ status: 'saved', inserted: true, pipeline: { visibility: 'org' } });
    expect(await stored()).toBe('org');
  });

  it('a create with one stores it', async () => {
    await create({ visibility: 'private' });
    expect(await stored()).toBe('private');
  });
});

describe('create --upsert', () => {
  it('keeps the stored visibility when the body names none — never resets it to org', async () => {
    await create({ visibility: 'private' });
    const { outcome } = await create({ description: 'redeploy' }, true);
    expect(outcome).toMatchObject({ status: 'saved', inserted: false, pipeline: { visibility: 'private' } });
    expect(await stored()).toBe('private');
  });

  it('keeps a visibility changed after the create (e.g. in the dashboard)', async () => {
    await create({});
    await owner((q) => q.query('UPDATE pipelines SET visibility = \'private\''));
    await create({}, true);
    expect(await stored()).toBe('private');
  });

  it('changes it when the body names one', async () => {
    await create({ visibility: 'private' });
    const { outcome } = await create({ visibility: 'org' }, true);
    expect(outcome).toMatchObject({ status: 'saved', inserted: false, pipeline: { visibility: 'org' } });
    expect(await stored()).toBe('org');
  });

  it('an upsert into an EMPTY slot without a visibility creates it as org', async () => {
    const { outcome } = await create({}, true);
    expect(outcome).toMatchObject({ status: 'saved', inserted: true });
    expect(await stored()).toBe('org');
  });

  it('keeps a paused pipeline paused when the body names no isActive — never reactivates it', async () => {
    await create({ isActive: false });
    const { outcome } = await create({ description: 'redeploy' }, true);
    expect(outcome).toMatchObject({ status: 'saved', inserted: false, pipeline: { isActive: false } });
    const active = (await owner((q) => q.query<{ is_active: boolean }>(
      'SELECT is_active FROM pipelines WHERE project = \'shop\' AND organization = \'acme\'',
    ))).rows[0]?.is_active;
    expect(active).toBe(false);
  });

  it('changes isActive when the body names it', async () => {
    await create({ isActive: false });
    const { outcome } = await create({ isActive: true }, true);
    expect(outcome).toMatchObject({ status: 'saved', inserted: false, pipeline: { isActive: true } });
  });

  it('reports the kept visibility to the dry run (preparePipelineCreate) too', async () => {
    await create({ visibility: 'private' });
    const prepared = await runWithTenantContext({ orgId: ROOT, isSuperAdmin: false }, () => preparePipelineCreate(
      req(), { project: 'shop', organization: 'acme', props } as never, ROOT, { upsert: true },
    ));
    expect(prepared).toMatchObject({ visibility: 'private' });
  });
});
