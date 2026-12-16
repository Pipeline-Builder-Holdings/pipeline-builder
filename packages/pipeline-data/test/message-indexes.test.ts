// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `messages` carries no index the inbox queries cannot use.
 *
 * Every read-state / hidden-state predicate is a NEGATED key test
 * (`NOT (read_by ? $org)`: "unread", "not hidden"), which no index serves, and
 * a GIN `jsonb_ops` index serves `?` only as a positive predicate on the bare
 * column. A GIN index on `read_by` / `hidden_by` is therefore pure write cost:
 * every mark-read, mark-all-read, hide and unhide rewrites its posting lists.
 * A boolean `is_active` index is superseded by the composites that lead with
 * the org / recipient.
 */

import type { PGlite } from '@electric-sql/pglite';
import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { bootInitDb } from '../src/testing/pglite-init.js';

let db: PGlite;
beforeAll(async () => { db = await bootInitDb(); }, 120_000);
afterAll(async () => { await db?.close(); });

describe('messages indexes', () => {
  it('has no index on read_by or hidden_by, and no lone is_active index', async () => {
    const r = await db.query<{ indexname: string; indexdef: string }>(
      "SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'messages'");
    const wasted = r.rows.filter((x) =>
      /\b(read_by|hidden_by)\b/.test(x.indexdef) || /\(is_active\)$/.test(x.indexdef.trim()));
    expect(wasted.map((x) => x.indexname)).toEqual([]);
  });
});
