// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Version specs for plugin lookups (docs/plugin-installing.md) — the SQL half.
 *
 * The JS matcher, the parser and semver precedence live in api-core's single
 * semver module (`@pipeline-builder/api-core` `utils/semver.ts`) and are
 * re-exported here unchanged, so this file holds only what needs drizzle: the
 * query builders' predicate over the `version` column ({@link versionSpecCondition})
 * and the semver ORDER BY ({@link semverOrderBy}). The JS and SQL matchers are
 * kept equivalent by the shared tests.
 */

import { parseVersionSpec, type SemverParts } from '@pipeline-builder/api-core';
import { and, asc, desc, eq, or, sql, SQL } from 'drizzle-orm';
import type { AnyColumn } from 'drizzle-orm/column';

export {
  compareSemverLenient,
  compareSemverParts,
  isVersionRange,
  maxSatisfying,
  parseSemver,
  parseVersionSpec,
  satisfiesVersionSpec,
  type SemverParts,
  type VersionSpec,
} from '@pipeline-builder/api-core';

// -- SQL ------------------------------------------------------------------------
//
// The `version` column is CHECK-constrained to `^\d+\.\d+\.\d+(-pre)?(\+build)?$`,
// so the numeric parts are split out reliably: major/minor are the first two
// dot fields, patch is the third with any `-pre` / `+build` suffix removed, and
// the prerelease is whatever sits between the first `-` and any `+`.

const majorOf = (col: AnyColumn): SQL => sql`split_part(${col}, '.', 1)::int`;
const minorOf = (col: AnyColumn): SQL => sql`split_part(${col}, '.', 2)::int`;
const patchOf = (col: AnyColumn): SQL => sql`substring(${col} from '^[0-9]+\\.[0-9]+\\.([0-9]+)')::int`;
/** The prerelease suffix, or NULL for a stable version. */
const prereleaseOf = (col: AnyColumn): SQL => sql`substring(split_part(${col}, '+', 1) from '^[0-9]+\\.[0-9]+\\.[0-9]+-(.+)$')`;

const tupleOf = (col: AnyColumn): SQL => sql`(${majorOf(col)}, ${minorOf(col)}, ${patchOf(col)})`;
const tupleLit = (p: SemverParts): SQL => sql`(${p.major}::int, ${p.minor}::int, ${p.patch}::int)`;

/**
 * Prerelease SORT KEY: a string whose bytewise (`COLLATE "C"`) order is SemVer
 * 2.0 §11 identifier precedence. Each identifier is encoded as
 *   - numeric      → `0` + its digit count (4 digits) + the digits (leading
 *                    zeros dropped), so numbers compare numerically and sort
 *                    below every alphanumeric identifier;
 *   - alphanumeric → `1` + the identifier (ASCII order);
 * joined with U+0001, which sorts below every identifier character, so a
 * shorter identifier set sorts below a longer one it prefixes. The JS
 * {@link prereleaseKey} builds the same key for a bound parameter.
 */
const KEY_SEPARATOR = '\u0001';
const KEY_WIDTH = 4;

/** The JS twin of {@link prereleaseKeyOf}, for a spec's lower bound. */
function prereleaseKey(ids: readonly string[]): string {
  return ids.map((id) => {
    if (!/^\d+$/.test(id)) return `1${id}`;
    const n = id.replace(/^0+(?=\d)/, '');
    return `0${String(n.length).padStart(KEY_WIDTH, '0')}${n}`;
  }).join(KEY_SEPARATOR);
}

/** The prerelease sort key of `col` (see {@link prereleaseKey}), NULL for a stable version. */
const prereleaseKeyOf = (col: AnyColumn): SQL => sql`(SELECT string_agg(
    CASE WHEN t.id ~ '^[0-9]+$'
      THEN '0' || lpad(length(z.n)::text, ${sql.raw(String(KEY_WIDTH))}, '0') || z.n
      ELSE '1' || t.id END,
    chr(1) ORDER BY t.i)
  FROM unnest(string_to_array(${prereleaseOf(col)}, '.')) WITH ORDINALITY AS t(id, i)
  CROSS JOIN LATERAL (SELECT COALESCE(NULLIF(ltrim(t.id, '0'), ''), '0') AS n) z) COLLATE "C"`;

/**
 * SQL predicate for `col` satisfying `spec` — exactly {@link satisfiesVersionSpec}:
 * a prerelease is admitted only on a prerelease lower bound's own tuple, and
 * only at or above that bound (`^2.0.0-rc.5` admits `rc.5`/`rc.10`, not `rc.3`).
 */
export function versionSpecCondition(col: AnyColumn, spec: string): SQL {
  const parsed = parseVersionSpec(spec);
  if (!parsed) return eq(col, spec);
  if (parsed.kind === 'exact') return eq(col, parsed.version);
  const stable = sql`${prereleaseOf(col)} IS NULL`;
  if (parsed.kind === 'latest') return stable;

  const { min, max } = parsed;
  const inRange = and(sql`${tupleOf(col)} >= ${tupleLit(min)}`, sql`${tupleOf(col)} < ${tupleLit(max)}`)!;
  if (min.prerelease.length === 0) return and(inRange, stable)!;
  // A prerelease lower bound: stable versions above it, plus prereleases of its
  // own tuple at or above it.
  return and(inRange, or(
    stable,
    sql`(${tupleOf(col)} = ${tupleLit(min)} AND ${prereleaseKeyOf(col)} >= ${prereleaseKey(min.prerelease)})`,
  ))!;
}

/**
 * ORDER BY terms ranking `col` highest-semver first (SemVer 2.0 precedence):
 * numeric major/minor/patch, a stable version above its prereleases, then the
 * prerelease identifiers ({@link prereleaseKeyOf}), then the text as a total tiebreak.
 */
export function semverOrderBy(col: AnyColumn): SQL[] {
  return [
    desc(majorOf(col)),
    desc(minorOf(col)),
    desc(patchOf(col)),
    sql`${prereleaseOf(col)} IS NULL DESC`,
    desc(prereleaseKeyOf(col)),
    asc(col),
  ];
}
