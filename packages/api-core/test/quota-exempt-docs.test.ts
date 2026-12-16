// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * docs/quotas.md's "Exempt routes" table is the operator-facing copy of
 * `QUOTA_EXEMPT_ROUTES`, and the in-app help is generated from it. When a route
 * left the list (`GET /ask-agent/providers`, removed with the route itself) the
 * table kept it, so the docs and the help both promised a free route that no
 * longer exists. This pins the table to the list, row for row, and keeps the
 * removed route out of the current docs (the release notes are history).
 */
import { readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';
import { describe, it, expect } from '@jest/globals';
import { QUOTA_EXEMPT_ROUTES } from '../src/middleware/quota-exempt-routes.js';

const REPO_ROOT = join(import.meta.dirname, '..', '..', '..');
const DOCS = join(REPO_ROOT, 'docs');

/** The `| `METHOD /path` | why |` rows of the table under "### Exempt routes". */
function documentedRows(): { method: string; path: string }[] {
  const md = readFileSync(join(DOCS, 'quotas.md'), 'utf-8');
  const start = md.indexOf('### Exempt routes');
  expect(start).toBeGreaterThan(-1);
  const section = md.slice(start, md.indexOf('\n### ', start + 1));
  return [...section.matchAll(/^\| `(GET|POST) (\/[^`]+)` \|/gm)].map((m) => ({ method: m[1]!, path: m[2]! }));
}

/** A concrete path for a documented pattern: `:id` → a sample segment. */
const sample = (path: string) => path.replace(/:[A-Za-z]+/g, 'sample-id');

describe('docs/quotas.md exempt routes = QUOTA_EXEMPT_ROUTES', () => {
  it('documents exactly the routes in the list, one row each', () => {
    const rows = documentedRows();
    expect(rows.length).toBeGreaterThan(0);
    // Every row names a listed route...
    const unlisted = rows.filter((r) => !QUOTA_EXEMPT_ROUTES.some((e) => e.method === r.method && e.path.test(sample(r.path))));
    expect(unlisted).toEqual([]);
    // ...and every listed route has exactly one row.
    const counts = QUOTA_EXEMPT_ROUTES.map((e) => ({
      route: `${e.method} ${e.path.source}`,
      rows: rows.filter((r) => r.method === e.method && e.path.test(sample(r.path))).length,
    }));
    expect(counts.filter((c) => c.rows !== 1)).toEqual([]);
  });
});

describe('the removed /ask-agent/providers route', () => {
  it('appears nowhere in the current docs (release notes are history)', () => {
    const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
      const p = join(dir, f);
      return statSync(p).isDirectory() ? walk(p) : p.endsWith('.md') ? [p] : [];
    });
    const hits = walk(DOCS)
      .filter((p) => !p.endsWith('release-notes.md'))
      .filter((p) => readFileSync(p, 'utf-8').includes('/ask-agent/providers'))
      .map((p) => p.slice(REPO_ROOT.length + 1));
    expect(hits).toEqual([]);
  });
});
