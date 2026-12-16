// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A tenant transaction cannot hold a pooled connection, or its locks, without
 * limit: on a REAL Postgres (the shipped init script, PGlite).
 *
 *  - every `withTenantTx` sets `lock_timeout` and
 *    `idle_in_transaction_session_timeout` next to `statement_timeout`;
 *  - the application role carries a baseline idle-in-transaction timeout of its
 *    own, for sessions that never open a tenant transaction.
 */

import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { sql } from 'drizzle-orm';
import { withTenantTx } from '../src/database/tenancy.js';
import { asTenantContext, bootTenantDb, type TenantTestDb } from '../src/testing/index.js';
import { APP_ROLE } from '../src/testing/pglite-init.js';

let tdb: TenantTestDb;
beforeAll(async () => { tdb = await bootTenantDb(); }, 120_000);
afterAll(async () => { await tdb?.close(); });

describe('tenant transaction session bounds', () => {
  it('sets lock_timeout and idle_in_transaction_session_timeout inside withTenantTx', async () => {
    const row = await asTenantContext({ orgId: 'org-bounds' }, () => withTenantTx(async (tx) => {
      const r = await tx.execute(sql`SELECT current_setting('lock_timeout') AS lock, current_setting('idle_in_transaction_session_timeout') AS idle`);
      return (r as unknown as { rows: Array<{ lock: string; idle: string }> }).rows[0];
    }));
    expect(row).toEqual({ lock: '10s', idle: '1min' });
  });

  it('gives the application role a 120s idle-in-transaction baseline', async () => {
    const settings = await tdb.asOwner(async (q) => (await q.query<{ setconfig: string[] }>(
      'SELECT s.setconfig FROM pg_db_role_setting s JOIN pg_roles r ON r.oid = s.setrole WHERE r.rolname = $1',
      [APP_ROLE],
    )).rows.flatMap((r) => r.setconfig));
    expect(settings).toContain('idle_in_transaction_session_timeout=120s');
  });
});
