// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `ecosystem_notification_queue` retention, against a REAL Postgres (PGlite +
 * the shipped init script, as the app role under RLS).
 *
 * Delivered rows (and the recipient user/org ids in their payload) are pruned
 * once older than ECOSYSTEM_NOTIFICATION_RETENTION_DAYS; undelivered rows and
 * recent deliveries are kept; the delete is batched and reports its count.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import { bootTenantDb, type TenantTestDb } from '@pipeline-builder/pipeline-data/testing';

const { pruneDeliveredNotifications } = await import('../src/services/ecosystem-notifications.js');

let tdb: TenantTestDb;
const DAY = 86_400_000;
const NOW = new Date('2026-12-15T00:00:00Z');
const daysAgo = (d: number) => new Date(NOW.getTime() - d * DAY).toISOString();

beforeAll(async () => { tdb = await bootTenantDb(); }, 120_000);
afterAll(async () => { await tdb?.close(); });
beforeEach(async () => { await tdb.asOwner((q) => q.exec('DELETE FROM ecosystem_notification_queue')); });

async function seed(rows: Array<{ delivered: string | null; tag: string }>): Promise<void> {
  for (const r of rows) {
    await tdb.asOwner((q) => q.query(
      'INSERT INTO ecosystem_notification_queue (recipient_org_id, event, payload, delivered_at) VALUES (\'org-x\', \'N1\', $1::jsonb, $2)',
      [JSON.stringify({ tag: r.tag }), r.delivered],
    ));
  }
}

const left = async () => (await tdb.asOwner((q) => q.query<{ tag: string }>(
  "SELECT payload->>'tag' AS tag FROM ecosystem_notification_queue ORDER BY 1"))).rows.map((r) => r.tag);

describe('pruneDeliveredNotifications', () => {
  it('deletes delivered rows past the retention window, keeping recent and undelivered ones', async () => {
    await seed([
      { delivered: daysAgo(45), tag: 'old-delivered' },
      { delivered: daysAgo(31), tag: 'just-past' },
      { delivered: daysAgo(5), tag: 'recent-delivered' },
      { delivered: null, tag: 'undelivered' },
    ]);
    expect(await pruneDeliveredNotifications(NOW)).toBe(2);
    expect(await left()).toEqual(['recent-delivered', 'undelivered']);
  });

  it('honours ECOSYSTEM_NOTIFICATION_RETENTION_DAYS', async () => {
    const saved = process.env.ECOSYSTEM_NOTIFICATION_RETENTION_DAYS;
    process.env.ECOSYSTEM_NOTIFICATION_RETENTION_DAYS = '3';
    try {
      await seed([{ delivered: daysAgo(5), tag: 'five-days' }, { delivered: daysAgo(1), tag: 'one-day' }]);
      expect(await pruneDeliveredNotifications(NOW)).toBe(1);
      expect(await left()).toEqual(['one-day']);
    } finally {
      if (saved === undefined) delete process.env.ECOSYSTEM_NOTIFICATION_RETENTION_DAYS;
      else process.env.ECOSYSTEM_NOTIFICATION_RETENTION_DAYS = saved;
    }
  });

  it('deletes in batches until drained', async () => {
    await seed(Array.from({ length: 7 }, (_, i) => ({ delivered: daysAgo(60), tag: `r${i}` })));
    expect(await pruneDeliveredNotifications(NOW, { batchSize: 3 })).toBe(7);
    expect(await left()).toEqual([]);
  });
});
