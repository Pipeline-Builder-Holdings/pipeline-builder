// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `pluginService.yankVersion` / `unyankVersion` against a REAL Postgres
 * (PGlite, the shipped postgres-init.sql, as the RLS-enforced app role): two
 * callers holding the SAME pre-read row. The already-(un)yanked check reads
 * that row, so only the UPDATE's own condition can stop the second caller from
 * overwriting the first yank's time and reason (and notifying twice).
 */

import { describe, it, expect, afterAll, beforeEach, jest } from '@jest/globals';
import { stubModule } from '@pipeline-builder/api-core/testing';

const realPipelineData = await import('@pipeline-builder/pipeline-data');
const { bootTestDb } = await import('./helpers/pglite-db.js');
const testDb = await bootTestDb(() => realPipelineData.getTenantContext());
const raw = testDb.raw;

jest.unstable_mockModule('@pipeline-builder/pipeline-data', () => stubModule('@pipeline-builder/pipeline-data', {
  ...realPipelineData,
  withTenantTx: testDb.withTenantTx,
}));

const { pluginService } = await import('../src/services/plugin-service.js');
const { schema } = realPipelineData;
const { eq, sql } = await import('drizzle-orm');

afterAll(async () => { await raw.close(); });

const ORG = 'aaaaaaaaaaaaaaaaaaaaaaa1';
let id = '';

const asOrg = <T>(fn: () => Promise<T>) => realPipelineData.runWithTenantContext({ orgId: ORG, isSuperAdmin: false }, fn);
const rowNow = async () => (await raw.query<any>('SELECT yanked_at, yank_reason, lifecycle, deprecated_at, is_default FROM plugins WHERE id = $1', [id])).rows[0];
const loaded = () => asOrg(() => testDb.withTenantTx(async (tx) => (await tx.select().from(schema.plugin).where(eq(schema.plugin.id, id)))[0]!));

beforeEach(async () => {
  await raw.exec('DELETE FROM plugins');
  const r = await raw.query<{ id: string }>(
    "INSERT INTO plugins (org_id, name, version, created_by, updated_by, visibility) VALUES ($1, 'lint', '1.0.0', 'u-1', 'u-1', 'org') RETURNING id", [ORG]);
  id = r.rows[0]!.id;
  jest.spyOn(pluginService as any, 'afterWrite').mockResolvedValue(undefined as never);
  jest.spyOn(pluginService as any, 'refreshDeclared').mockImplementation(() => undefined);
  jest.spyOn(pluginService as any, 'onAfterUpdate').mockResolvedValue(undefined as never);
});

describe('a stale pre-read row', () => {
  it('REGRESSION: the second yank is a 409 and the first yank\'s reason stands', async () => {
    const stale = await loaded();
    await asOrg(() => pluginService.yankVersion(stale, ORG, 'u-1', 'first'));
    await expect(asOrg(() => pluginService.yankVersion(stale, ORG, 'u-2', 'second'))).rejects.toMatchObject({ statusCode: 409 });
    expect((await rowNow()).yank_reason).toBe('first');
  });

  it('the second unyank is a 409 too', async () => {
    await asOrg(async () => pluginService.yankVersion(await loaded(), ORG, 'u-1', 'r'));
    const stale = await loaded();
    await asOrg(() => pluginService.unyankVersion(stale, ORG, 'u-1'));
    await expect(asOrg(() => pluginService.unyankVersion(stale, ORG, 'u-2'))).rejects.toMatchObject({ statusCode: 409 });
  });
});

describe('lifecycle writes from a stale pre-read row', () => {
  it('REGRESSION: deprecating a version yanked since the read keeps it yanked', async () => {
    const stale = await loaded();
    await asOrg(async () => pluginService.yankVersion(await loaded(), ORG, 'u-1', 'bad build'));
    await asOrg(() => pluginService.setDeprecated(stale, ORG, 'u-2', { deprecated: true, message: 'old' }));
    const row = await rowNow();
    expect(row.lifecycle).toBe('yanked');
    expect(row.deprecated_at).not.toBeNull();
  });

  it('REGRESSION: unyanking a version deprecated since the read returns it to deprecated, not production', async () => {
    await asOrg(async () => pluginService.yankVersion(await loaded(), ORG, 'u-1', 'bad build'));
    const stale = await loaded();
    await asOrg(async () => pluginService.setDeprecated(await loaded(), ORG, 'u-2', { deprecated: true, message: 'old' }));
    await asOrg(() => pluginService.unyankVersion(stale, ORG, 'u-1'));
    expect((await rowNow()).lifecycle).toBe('deprecated');
  });

  it('REGRESSION: undeprecating a version yanked since the read keeps it yanked', async () => {
    await asOrg(async () => pluginService.setDeprecated(await loaded(), ORG, 'u-2', { deprecated: true, message: 'old' }));
    const stale = await loaded();
    await asOrg(async () => pluginService.yankVersion(await loaded(), ORG, 'u-1', 'bad build'));
    await asOrg(() => pluginService.setDeprecated(stale, ORG, 'u-2', { deprecated: false }));
    expect((await rowNow()).lifecycle).toBe('yanked');
  });
});

describe('promoting to the default while a yank lands', () => {
  it('REGRESSION: a yank that commits before the promotion\'s write is a 409, and nothing becomes the default', async () => {
    const original = (pluginService as any).selectLiveDefaults.bind(pluginService);
    // The concurrent yank lands between the promotion's yank check and its write.
    jest.spyOn(pluginService as any, 'selectLiveDefaults').mockImplementationOnce((tx: any, ...rest: unknown[]) => ({
      for: async (mode: string) => {
        await tx.execute(sql`UPDATE plugins SET yanked_at = now(), lifecycle = 'yanked', is_default = false WHERE id = ${id}`);
        return original(tx, ...rest).for(mode);
      },
    }));
    await expect(asOrg(() => pluginService.update(id, { isDefault: true }, ORG, 'u-1', { access: { isSystemAdmin: true, canPublish: true } })))
      .rejects.toMatchObject({ statusCode: 409 });
    expect((await rowNow()).is_default).toBe(false);
  });
});

describe('retiring a version whose image was pruned', () => {
  it('deactivates it, takes the default off it, and promotes the next version', async () => {
    await raw.query('UPDATE plugins SET is_default = true WHERE id = $1', [id]);
    const older = (await raw.query<{ id: string }>(
      "INSERT INTO plugins (org_id, name, version, created_by, updated_by, visibility) VALUES ($1, 'lint', '0.9.0', 'u-1', 'u-1', 'org') RETURNING id", [ORG])).rows[0]!.id;
    const out = await asOrg(() => pluginService.retirePrunedVersion({ id, name: 'lint', version: '1.0.0', isDefault: true }, ORG, 'u-1'));
    expect(out.retired).not.toBeNull();
    const row = (await raw.query<any>('SELECT is_active, is_default, deleted_at FROM plugins WHERE id = $1', [id])).rows[0];
    expect(row).toEqual({ is_active: false, is_default: false, deleted_at: null });
    expect((await raw.query<any>('SELECT is_default FROM plugins WHERE id = $1', [older])).rows[0].is_default).toBe(true);
  });

  it('never throws: the image is already gone, so a failed write is logged, not surfaced', async () => {
    const out = await realPipelineData.runWithTenantContext({ orgId: 'bbbbbbbbbbbbbbbbbbbbbbb2', isSuperAdmin: false },
      () => pluginService.retirePrunedVersion({ id: 'not-a-uuid', name: 'lint', version: '1.0.0', isDefault: false }, ORG, 'u-1'));
    expect(out).toEqual({ retired: null, promoted: null });
  });
});
