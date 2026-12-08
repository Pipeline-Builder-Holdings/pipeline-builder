// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Tests for api/semver-range — the SQL the plugin lookup filters and orders
 * with, and that the JS half is api-core's semver module re-exported unchanged
 * (its behaviour is tested in api-core's semver.test.ts).
 */

import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, it, expect } from '@jest/globals';
import { sql } from 'drizzle-orm';
import { PgDialect, pgTable, varchar } from 'drizzle-orm/pg-core';
import {
  compareSemverLenient, isVersionRange, maxSatisfying, parseSemver, parseVersionSpec,
  satisfiesVersionSpec, semverOrderBy, versionSpecCondition,
} from '../src/api/semver-range.js';

// The JS parser / matcher / precedence moved to api-core's single semver module
// (tested there); this file re-exports it unchanged and owns only the SQL half.
describe('re-exports api-core\'s semver module', () => {
  it('is the same implementation (and exports only the unambiguous LENIENT comparator)', async () => {
    const core = await import('@pipeline-builder/api-core');
    expect(parseSemver).toBe(core.parseSemver);
    expect(parseVersionSpec).toBe(core.parseVersionSpec);
    expect(satisfiesVersionSpec).toBe(core.satisfiesVersionSpec);
    expect(maxSatisfying).toBe(core.maxSatisfying);
    expect(isVersionRange).toBe(core.isVersionRange);
    expect(compareSemverLenient).toBe(core.compareSemverLenient);
    // The ambiguous `compareSemver` alias (lenient here, STRICT in api-core) is gone.
    expect(await import('../src/api/semver-range.js')).not.toHaveProperty('compareSemver');
  });
});

describe('SQL', () => {
  const t = pgTable('plugins', { version: varchar('version') });
  const dialect = new PgDialect();
  const render = (s: Parameters<PgDialect['sqlToQuery']>[0]) => dialect.sqlToQuery(s);

  it('an exact or unparseable spec is a plain equality', () => {
    expect(render(versionSpecCondition(t.version, '1.2.3'))).toMatchObject({ params: ['1.2.3'] });
    expect(render(versionSpecCondition(t.version, 'not a spec')).params).toEqual(['not a spec']);
  });

  it('latest is "stable only"', () => {
    expect(render(versionSpecCondition(t.version, 'latest')).sql).toContain('IS NULL');
  });

  it('a range compares the numeric tuple and bounds are parameters', () => {
    const q = render(versionSpecCondition(t.version, '^1.2.3'));
    expect(q.sql).toContain('split_part');
    expect(q.params).toEqual(expect.arrayContaining([1, 2, 3, 2, 0, 0]));
  });

  it('a prerelease lower bound also admits prereleases of its own tuple', () => {
    const q = render(versionSpecCondition(t.version, '^2.0.0-rc.1'));
    expect(q.sql).toMatch(/ or /i);
  });

  it('orders highest semver first with stable above prerelease', () => {
    const terms = semverOrderBy(t.version).map((s) => render(s).sql);
    expect(terms).toHaveLength(6);
    expect(terms[0]).toMatch(/desc$/i);
    expect(terms[3]).toContain('IS NULL DESC');
  });
});

/**
 * The SQL half against a REAL Postgres, checked against the JS matcher and
 * comparator it mirrors. Before: the prerelease rank was the raw suffix compared
 * as text (`rc.9` above `rc.10`, `1` above `alpha` reversed), and a prerelease
 * lower bound admitted EVERY prerelease of its tuple — so `^2.0.0-rc.5` resolved
 * to `2.0.0-rc.3`, a version the spec excludes.
 */
describe('SQL on Postgres agrees with the JS matcher', () => {
  const t = pgTable('v', { version: varchar('version', { length: 50 }) });
  const dialect = new PgDialect();
  const VERSIONS = [
    '1.0.0', '1.0.0-rc.9', '1.0.0-rc.10', '1.0.0-rc.10.1', '1.0.0-rc', '1.0.0-alpha', '1.0.0-alpha.beta',
    '1.0.0-1', '1.0.0-2', '1.0.0-10', '1.0.0-beta-2', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0+build.5',
    '0.9.0', '1.1.0-rc.1', '2.0.0-rc.1', '2.0.0-rc.3', '2.0.0-rc.5', '2.0.0-rc.10', '2.0.0-rc.5.1',
    '2.0.0', '2.1.0', '3.0.0-rc.1',
  ];
  let db: PGlite;
  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`CREATE TABLE v (version VARCHAR(50)); INSERT INTO v VALUES ${VERSIONS.map((x) => `('${x}')`).join(', ')};`);
  });
  afterAll(async () => { await db?.close(); });

  const run = async (where: Parameters<PgDialect['sqlToQuery']>[0] | null): Promise<string[]> => {
    const q = dialect.sqlToQuery(sql`SELECT version FROM v ${where ? sql`WHERE ${where}` : sql``} ORDER BY ${sql.join(semverOrderBy(t.version), sql`, `)}`);
    return (await db.query<{ version: string }>(q.sql, q.params as unknown[])).rows.map((r) => r.version);
  };

  it('ranks versions in SemVer 2.0 precedence order (prerelease identifiers included)', async () => {
    const expected = [...VERSIONS].sort((a, b) => compareSemverLenient(b, a) || (a < b ? -1 : a > b ? 1 : 0));
    expect(await run(null)).toEqual(expected);
  });

  it.each(['^2.0.0-rc.5', '~2.0.0-rc.4', '^1.0.0-rc.9', '^1.0.0-alpha.beta', '^1.0.0-2', '^1.0.0', '1.x', 'latest', '^0.9.0'])(
    '%s admits exactly what satisfiesVersionSpec admits, best match first',
    async (spec) => {
      const expected = VERSIONS.filter((x) => satisfiesVersionSpec(x, spec))
        .sort((a, b) => compareSemverLenient(b, a) || (a < b ? -1 : a > b ? 1 : 0));
      expect(await run(versionSpecCondition(t.version, spec))).toEqual(expected);
      expect((await run(versionSpecCondition(t.version, spec)))[0] ?? null).toBe(maxSatisfying(VERSIONS, spec));
    },
  );
});
