// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `GET /plugins/plugin-usage?name=`'s pipeline list (services/plugin-usage.ts)
 * against a REAL Postgres (PGlite, the shipped postgres-init.sql, as the
 * RLS-enforced app role): the org scope, the resolved-identity match, live
 * pipelines only, one entry per pipeline and version with its step keys, and the cap.
 * Plus its `templateCounts` (templateCountsByPlugin): the templates the caller
 * can see, own org and catalog, that reference each plugin.
 */

import { randomUUID } from 'node:crypto';
import { describe, it, expect, afterAll, beforeEach } from '@jest/globals';

const realPipelineData = await import('@pipeline-builder/pipeline-data');
const { bootTestDb } = await import('./helpers/pglite-db.js');
const { pipelinesUsing, templateCountsByPlugin, PLUGIN_USAGE_PIPELINES_CAP } = await import('../src/services/plugin-usage.js');

const testDb = await bootTestDb(() => realPipelineData.getTenantContext());
const raw = testDb.raw;

const TENANT = 'aaaaaaaaaaaaaaaaaaaaaaa1';
const OTHER = 'bbbbbbbbbbbbbbbbbbbbbbb2';
const VIEWER = { userId: 'user-1', isSuperAdmin: false };
/** The read as `viewer` makes it: the request's tenant context carries who is asking. */
const usage = (name: string, publisher: string | null = null, viewer: { userId: string; isSuperAdmin: boolean } = VIEWER) =>
  realPipelineData.runWithTenantContext({ orgId: TENANT, ...viewer }, () => testDb.withTenantTx((tx) => pipelinesUsing(tx, TENANT, { name, publisher })));

afterAll(async () => { await raw.close(); });

beforeEach(async () => {
  await raw.exec('DELETE FROM pipeline_plugin_resolution; DELETE FROM pipelines; DELETE FROM pipeline_templates;');
});

async function pipeline(name: string, over: {
  org?: string; deleted?: boolean; inactive?: boolean; visibility?: 'private' | 'org' | 'public'; createdBy?: string;
} = {}): Promise<string> {
  const r = await raw.query<{ id: string }>(
    `INSERT INTO pipelines (org_id, project, organization, pipeline_name, props, deleted_at, is_active, visibility, created_by)
     VALUES ($1, $2, 'o', $3, '{}'::jsonb, $4, $5, $6, $7) RETURNING id`,
    [over.org ?? TENANT, randomUUID(), name, over.deleted ? new Date() : null, !over.inactive, over.visibility ?? 'org', over.createdBy ?? 'other-user']);
  return r.rows[0]!.id;
}

async function resolution(pipelineId: string, stage: string, step: string, name: string, version: string | null, over: { org?: string; publisher?: string | null } = {}): Promise<void> {
  await raw.query(
    `INSERT INTO pipeline_plugin_resolution (org_id, pipeline_id, stage_name, step_name, plugin_publisher, plugin_name, resolved_version)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [over.org ?? TENANT, pipelineId, stage, step, over.publisher ?? null, name, version]);
}

describe('pipelinesUsing', () => {
  it('lists each live pipeline of the org on each version, with its step keys', async () => {
    const api = await pipeline('api');
    const web = await pipeline('web');
    await resolution(api, 'Build', 'scan', 'trivy', '1.2.0');
    await resolution(api, 'synth', 'synth', 'trivy', '1.2.0');
    await resolution(api, 'Deploy', 'scan', 'trivy', '1.1.0');
    await resolution(web, 'Test', 'scan', 'trivy', null);
    expect(await usage('trivy')).toEqual({
      pipelines: [
        { id: api, name: 'api', version: '1.1.0', stepKeys: ['Deploy/scan'] },
        { id: api, name: 'api', version: '1.2.0', stepKeys: ['Build/scan', 'synth'] },
        { id: web, name: 'web', version: null, stepKeys: ['Test/scan'] },
      ],
      truncated: false,
    });
  });

  it('matches the resolved identity: no publisher is the org\'s own row, a publisher its listing', async () => {
    const own = await pipeline('own');
    const listed = await pipeline('listed');
    await resolution(own, 'Build', 'lint', 'lint', '1.0.0');
    await resolution(listed, 'Build', 'lint', 'lint', '2.0.0', { publisher: 'acme' });
    expect((await usage('lint')).pipelines.map((p) => p.name)).toEqual(['own']);
    expect((await usage('lint', 'acme')).pipelines.map((p) => p.name)).toEqual(['listed']);
    expect((await usage('lint', 'other')).pipelines).toEqual([]);
  });

  it('leaves out deleted and inactive pipelines and other orgs\' pipelines', async () => {
    await resolution(await pipeline('gone', { deleted: true }), 'Build', 'x', 'lint', '1.0.0');
    await resolution(await pipeline('off', { inactive: true }), 'Build', 'x', 'lint', '1.0.0');
    await resolution(await pipeline('theirs', { org: OTHER }), 'Build', 'x', 'lint', '1.0.0', { org: OTHER });
    expect(await usage('lint')).toEqual({ pipelines: [], truncated: false });
  });

  it('leaves out another author\'s private pipeline, keeps the viewer\'s own, and a superadmin sees both', async () => {
    await resolution(await pipeline('theirs-draft', { visibility: 'private', createdBy: 'other-user' }), 'Build', 'x', 'lint', '1.0.0');
    await resolution(await pipeline('my-draft', { visibility: 'private', createdBy: 'user-1' }), 'Build', 'x', 'lint', '1.0.0');
    await resolution(await pipeline('shared', { visibility: 'public', createdBy: 'other-user' }), 'Build', 'x', 'lint', '1.0.0');
    expect((await usage('lint')).pipelines.map((p) => p.name)).toEqual(['my-draft', 'shared']);
    expect((await usage('lint', null, { userId: 'admin', isSuperAdmin: true })).pipelines.map((p) => p.name)).toEqual(['my-draft', 'shared', 'theirs-draft']);
  });

  it(`caps the list at ${PLUGIN_USAGE_PIPELINES_CAP} and says it was cut`, async () => {
    for (let i = 0; i <= PLUGIN_USAGE_PIPELINES_CAP; i++) {
      await resolution(await pipeline(`p${String(i).padStart(3, '0')}`), 'Build', 'x', 'lint', '1.0.0');
    }
    const out = await usage('lint');
    expect(out.pipelines).toHaveLength(PLUGIN_USAGE_PIPELINES_CAP);
    expect(out.pipelines[0]!.name).toBe('p000');
    expect(out.truncated).toBe(true);
  });
});

const SYSTEM = '000000000000000000000001';
const PARENT = 'ccccccccccccccccccccccc3';

/** A template whose body uses `plugins` as step plugins, `synth` as the synth plugin. */
async function template(name: string, plugins: Array<{ name: string; publisher?: string }>, over: {
  org?: string;
  deleted?: boolean;
  inactive?: boolean;
  visibility?: 'private' | 'org' | 'public';
  createdBy?: string;
  synth?: { name: string; publisher?: string };
} = {}): Promise<void> {
  const props = {
    ...(over.synth ? { synth: { plugin: over.synth } } : {}),
    stages: [{ stageName: 'Build', steps: plugins.map((plugin, i) => ({ name: `s${i}`, plugin })) }],
  };
  await raw.query(
    `INSERT INTO pipeline_templates (org_id, name, props, deleted_at, is_active, visibility, created_by)
     VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7)`,
    [over.org ?? TENANT, name, JSON.stringify(props), over.deleted ? new Date() : null, !over.inactive, over.visibility ?? 'org', over.createdBy ?? 'other-user']);
}

const templateCounts = (parentOrgId?: string, viewer: { userId: string; isSuperAdmin: boolean } = VIEWER) =>
  realPipelineData.runWithTenantContext({ orgId: TENANT, ...viewer },
    () => templateCountsByPlugin(testDb.withTenantTx, TENANT, parentOrgId));

describe('templateCountsByPlugin', () => {
  it('counts each template once per plugin, keyed by name or publisher/name, synth included', async () => {
    await template('a', [{ name: 'lint' }, { name: 'lint' }, { name: 'trivy', publisher: 'acme' }], { synth: { name: 'cdk-synth' } });
    await template('b', [{ name: 'lint' }]);
    expect(await templateCounts()).toEqual({ 'lint': 2, 'acme/trivy': 1, 'cdk-synth': 1 });
  });

  it('leaves out deleted and inactive templates, and other orgs\' private or org ones', async () => {
    await template('gone', [{ name: 'lint' }], { deleted: true });
    await template('off', [{ name: 'lint' }], { inactive: true });
    await template('theirs', [{ name: 'lint' }], { org: OTHER, visibility: 'public' });
    await template('sys-org', [{ name: 'lint' }], { org: SYSTEM, visibility: 'org' });
    expect(await templateCounts()).toEqual({});
  });

  it('leaves out another author\'s private draft, keeps the caller\'s own; a super-admin sees both', async () => {
    await template('mine', [{ name: 'lint' }], { visibility: 'private', createdBy: VIEWER.userId });
    await template('draft', [{ name: 'lint' }], { visibility: 'private', createdBy: 'someone-else' });
    expect(await templateCounts()).toEqual({ lint: 1 });
    expect(await templateCounts(undefined, { userId: 'admin', isSuperAdmin: true })).toEqual({ lint: 2 });
  });

  it('counts the catalog: the system org\'s public templates, and the parent org\'s public ones only with that parent', async () => {
    await template('golden', [{ name: 'lint' }], { org: SYSTEM, visibility: 'public' });
    await template('parent-public', [{ name: 'lint' }], { org: PARENT, visibility: 'public' });
    await template('parent-org', [{ name: 'lint' }], { org: PARENT, visibility: 'org' });
    expect(await templateCounts()).toEqual({ lint: 1 });
    expect(await templateCounts(PARENT)).toEqual({ lint: 2 });
  });
});
