// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * How a pipeline came to exist, against a REAL Postgres (PGlite + the shipped
 * init script, as the app role under RLS):
 *
 * - `creation_source` is stamped on every create (`manual` by default, the
 *   client's `ai` / `cdk`, `template` when made from a template, `bulk` from
 *   the bulk route) — it was a column the adoption report read and nothing set;
 * - a `templateId` is looked up as the caller may read it, and the pipeline
 *   keeps that template's id, name, version and `{ props, inputs }`; one the
 *   caller can't read resolves to nothing (the route answers 404);
 * - an upsert overwrite keeps the stored creation source (provenance), and
 *   keeps the template link unless it carries a new one;
 * - `countByTemplate` counts the caller's org's live pipelines per template;
 * - the template list's `plugin` filter matches a stage step's or synth's plugin.
 *
 * Compliance and the plugin-resolution record are stubbed (their own suites).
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

const { createOnePipeline, preparePipelineCreate, resolveCreationProvenance } = await import('../src/helpers/pipeline-write.js');
const { pipelineService } = await import('../src/services/pipeline-service.js');
const { pipelineTemplateService } = await import('../src/services/pipeline-template-service.js');
const { runWithTenantContext } = await import('@pipeline-builder/pipeline-data');
const { setPipelineOrganizationFetch } = await import('../src/helpers/pipeline-organization.js');
setPipelineOrganizationFetch(async () => ({ organization: 'acme' }));

process.env.JWT_SECRET ||= 'create-provenance-test-secret';

let tdb: TenantTestDb;
type PGlite = TenantTestDb['pglite'];
const owner = <T>(fn: (q: PGlite) => Promise<T>) => tdb.asOwner(fn);

const ROOT = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const OTHER = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const SYSTEM = '000000000000000000000001';
const USER = 'user-1';
const props = { project: 'shop', organization: 'acme', synth: { plugin: { name: 'cdk-synth' } } };
const TPL_OWN = '11111111-1111-4111-8111-111111111111';
const TPL_SYSTEM = '22222222-2222-4222-8222-222222222222';
const TPL_OTHER = '33333333-3333-4333-8333-333333333333';

const req = () => ({
  headers: {},
  query: {},
  user: { sub: USER, organizationId: ROOT, permissions: ['pipelines:write'], role: 'admin' },
  context: { identity: { orgId: ROOT, userId: USER } },
}) as never;

const asCaller = <T>(fn: () => Promise<T>) => runWithTenantContext({ orgId: ROOT, isSuperAdmin: false }, fn);

/** POST /pipelines' provenance step then the write, as the route runs them. */
async function create(body: Record<string, unknown>, opts: { upsert?: boolean; bulk?: boolean } = {}) {
  const full = { project: 'shop', organization: 'acme', props, ...body } as never;
  return asCaller(async () => {
    const prepared = await preparePipelineCreate(req(), full, ROOT, { upsert: opts.upsert });
    if ('rejection' in prepared) throw new Error(prepared.rejection.message);
    const provenance = await resolveCreationProvenance(full, ROOT, undefined, { bulk: opts.bulk });
    if (!provenance) return { notFound: true as const };
    return { outcome: await createOnePipeline(req(), full, prepared, { orgId: ROOT, userId: USER, serviceAuth: 'Bearer s', upsert: opts.upsert, provenance }) };
  });
}

const row = async () => (await owner((q) => q.query<{
  creation_source: string | null; template_id: string | null; template_name: string | null; template_version: number | null; template_snapshot: { props: unknown; inputs: unknown } | null;
}>('SELECT creation_source, template_id, template_name, template_version, template_snapshot FROM pipelines WHERE project = \'shop\''))).rows[0];

beforeAll(async () => {
  tdb = await bootTenantDb();
}, 120_000);

afterAll(async () => {
  await tdb?.close();
});

beforeEach(async () => {
  await owner(async (q) => {
    await q.exec('DELETE FROM pipelines; DELETE FROM pipeline_templates;');
    const tpl = (id: string, org: string, name: string, visibility: string, version: number) => q.query(
      `INSERT INTO pipeline_templates (id, org_id, created_by, name, props, inputs, visibility, version)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [id, org, USER, name, JSON.stringify({ project: '{{ vars.repo }}' }), JSON.stringify([{ name: 'repo', type: 'string' }]), visibility, version],
    );
    await tpl(TPL_OWN, ROOT, 'our-service', 'org', 3);
    await tpl(TPL_SYSTEM, SYSTEM, 'django-python', 'public', 1);
    await tpl(TPL_OTHER, OTHER, 'not-yours', 'public', 1);
  });
  jest.clearAllMocks();
});

describe('creation source', () => {
  it('defaults to manual; a client-declared ai or cdk is kept', async () => {
    await create({});
    expect((await row())?.creation_source).toBe('manual');
    await owner((q) => q.exec('DELETE FROM pipelines;'));
    await create({ creationSource: 'ai' });
    expect((await row())?.creation_source).toBe('ai');
    await owner((q) => q.exec('DELETE FROM pipelines;'));
    await create({ creationSource: 'cdk' });
    expect((await row())?.creation_source).toBe('cdk');
  });

  it('the bulk route stamps bulk whatever the body declares', async () => {
    await create({ creationSource: 'ai' }, { bulk: true });
    expect((await row())?.creation_source).toBe('bulk');
  });

  it('an upsert overwrite keeps the stored source', async () => {
    await create({ creationSource: 'ai' });
    const { outcome } = await create({ description: 'again' }, { upsert: true });
    expect(outcome).toMatchObject({ status: 'saved', inserted: false });
    expect((await row())?.creation_source).toBe('ai');
  });
});

describe('made from a template', () => {
  it('keeps the template\'s id, name, version and body, and the source is template', async () => {
    const { outcome } = await create({ templateId: TPL_OWN, creationSource: 'manual' });
    expect(outcome).toMatchObject({ status: 'saved', inserted: true });
    expect(await row()).toEqual({
      creation_source: 'template',
      template_id: TPL_OWN,
      template_name: 'our-service',
      template_version: 3,
      template_snapshot: { props: { project: '{{ vars.repo }}' }, inputs: [{ name: 'repo', type: 'string' }] },
    });
  });

  it('a system catalog template counts as readable', async () => {
    await create({ templateId: TPL_SYSTEM });
    expect((await row())?.template_name).toBe('django-python');
  });

  it('another org\'s template (not the catalog) resolves to nothing: no pipeline', async () => {
    expect(await create({ templateId: TPL_OTHER })).toEqual({ notFound: true });
    expect(await row()).toBeUndefined();
  });

  it('an upsert without a template keeps the link; one with a template replaces it', async () => {
    await create({ templateId: TPL_OWN });
    await create({ description: 'again' }, { upsert: true });
    expect((await row())?.template_id).toBe(TPL_OWN);
    await create({ templateId: TPL_SYSTEM }, { upsert: true });
    expect(await row()).toMatchObject({ template_id: TPL_SYSTEM, template_name: 'django-python', creation_source: 'template' });
  });
});

describe('countByTemplate', () => {
  it('counts the caller\'s org\'s live pipelines per template; a template none uses is absent', async () => {
    await create({ templateId: TPL_OWN });
    await create({ templateId: TPL_OWN, project: 'shoptwo', props: { ...props, project: 'shoptwo' } });
    await create({ templateId: TPL_SYSTEM, project: 'shopthree', props: { ...props, project: 'shopthree' } });
    await owner((q) => q.query('UPDATE pipelines SET deleted_at = now() WHERE project = \'shopthree\''));
    const counts = await asCaller(() => pipelineService.countByTemplate([TPL_OWN, TPL_SYSTEM, TPL_OTHER], ROOT));
    expect(counts).toEqual({ [TPL_OWN]: 2 });
    expect(await asCaller(() => pipelineService.countByTemplate([], ROOT))).toEqual({});
  });
});

describe('template list: plugin filter', () => {
  it('matches a template whose stage step or synth uses the plugin, only among templates the caller can read', async () => {
    await owner(async (q) => {
      await q.query('UPDATE pipeline_templates SET props = $1 WHERE id = $2',
        [JSON.stringify({ stages: [{ stageName: 'Build', steps: [{ name: 'scan', plugin: { name: 'trivy' } }] }] }), TPL_OWN]);
      await q.query('UPDATE pipeline_templates SET props = $1 WHERE id = $2',
        [JSON.stringify({ synth: { plugin: { name: 'trivy', publisher: 'acme' } } }), TPL_SYSTEM]);
      await q.query('UPDATE pipeline_templates SET props = $1 WHERE id = $2',
        [JSON.stringify({ stages: [{ stageName: 'Build', steps: [{ name: 'scan', plugin: { name: 'trivy' } }] }] }), TPL_OTHER]);
    });
    const names = async (plugin: string) => (await runWithTenantContext({ orgId: ROOT, isSuperAdmin: false, userId: USER },
      () => pipelineTemplateService.find({ plugin }, ROOT))).map((t) => t.name).sort();
    expect(await names('trivy')).toEqual(['django-python', 'our-service']);
    expect(await names('lint')).toEqual([]);
  });
});
