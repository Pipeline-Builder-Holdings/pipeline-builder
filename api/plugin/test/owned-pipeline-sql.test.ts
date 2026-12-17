// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * helpers/lookup-vuln-policy's pipeline checks against a REAL Postgres
 * (PGlite, the shipped postgres-init.sql, as the RLS-enforced app role):
 * `ownedPipeline` (synth's lookup context: any live pipeline of the org) and
 * `visiblePipeline` (a member reading a pipeline's security: another author's
 * PRIVATE pipeline is not theirs to see, as every pipeline read does).
 */

import { randomUUID } from 'node:crypto';
import { describe, it, expect, afterAll, beforeEach, jest } from '@jest/globals';
import { stubModule } from '@pipeline-builder/api-core/testing';

const realPipelineData = await import('@pipeline-builder/pipeline-data');
const { bootTestDb } = await import('./helpers/pglite-db.js');
const testDb = await bootTestDb(() => realPipelineData.getTenantContext());

jest.unstable_mockModule('@pipeline-builder/pipeline-data', () => stubModule('@pipeline-builder/pipeline-data', {
  ...realPipelineData,
  withTenantTx: testDb.withTenantTx,
}));
jest.unstable_mockModule('../src/services/ecosystem/installs-store.js', () => ({ listingSource: {} }));

const { ownedPipeline, visiblePipeline } = await import('../src/helpers/lookup-vuln-policy.js');

const TENANT = 'aaaaaaaaaaaaaaaaaaaaaaa1';
const OTHER = 'bbbbbbbbbbbbbbbbbbbbbbb2';
const as = <T>(viewer: { userId?: string; isSuperAdmin?: boolean }, fn: () => Promise<T>) =>
  realPipelineData.runWithTenantContext({ orgId: TENANT, isSuperAdmin: false, ...viewer }, fn);

afterAll(async () => { await testDb.raw.close(); });
beforeEach(async () => { await testDb.raw.exec('DELETE FROM pipelines;'); });

async function pipeline(name: string, over: { org?: string; visibility?: 'private' | 'org' | 'public'; createdBy?: string; deleted?: boolean } = {}): Promise<string> {
  const r = await testDb.raw.query<{ id: string }>(
    `INSERT INTO pipelines (org_id, project, organization, pipeline_name, props, deleted_at, visibility, created_by)
     VALUES ($1, $2, 'o', $3, '{}'::jsonb, $4, $5, $6) RETURNING id`,
    [over.org ?? TENANT, randomUUID(), name, over.deleted ? new Date() : null, over.visibility ?? 'org', over.createdBy ?? 'author']);
  return r.rows[0]!.id;
}

describe('visiblePipeline', () => {
  it('hides another author\'s private pipeline, shows the viewer\'s own, and a superadmin sees it', async () => {
    const draft = await pipeline('draft', { visibility: 'private', createdBy: 'author' });
    expect(await as({ userId: 'member' }, () => visiblePipeline(TENANT, draft))).toBeNull();
    expect(await as({ userId: 'author' }, () => visiblePipeline(TENANT, draft))).toEqual({ id: draft, name: 'draft' });
    expect(await as({ userId: 'admin', isSuperAdmin: true }, () => visiblePipeline(TENANT, draft))).toEqual({ id: draft, name: 'draft' });
    expect(await as({}, () => visiblePipeline(TENANT, draft))).toBeNull();
  });

  it('shows an org or public pipeline to every member; never a deleted one or another org\'s', async () => {
    const shared = await pipeline('shared');
    expect(await as({ userId: 'member' }, () => visiblePipeline(TENANT, shared))).toEqual({ id: shared, name: 'shared' });
    const gone = await pipeline('gone', { deleted: true });
    expect(await as({ userId: 'author' }, () => visiblePipeline(TENANT, gone))).toBeNull();
    const theirs = await pipeline('theirs', { org: OTHER });
    expect(await as({ userId: 'author' }, () => visiblePipeline(TENANT, theirs))).toBeNull();
  });
});

describe('ownedPipeline', () => {
  it('is any live pipeline of the org, whoever wrote it (synth\'s lookup context)', async () => {
    const draft = await pipeline('draft', { visibility: 'private', createdBy: 'author' });
    expect(await as({ userId: 'member' }, () => ownedPipeline(TENANT, draft))).toEqual({ id: draft, name: 'draft' });
  });
});
