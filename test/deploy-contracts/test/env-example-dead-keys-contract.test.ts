// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `.env.example` documents only knobs something reads, in the form it reads them.
 *
 * Two kinds of dead entry this guards, both of which an operator follows in
 * good faith and gets nothing for:
 *
 *  - A key no service reads. `CACHE_CLEANUP_INTERVAL_MS` was documented on
 *    every target and passed through docker-compose's shared env, and nothing
 *    has read it since the in-memory cache it tuned was removed.
 *  - A key in a shape the reader no longer parses. Billing reads per-bundle
 *    grant overrides ONLY as `BILLING_BUNDLE_<ID>_GRANT_<DIMENSION>`
 *    (api/billing/src/config/billing-config.ts `applyGrantOverride`); the
 *    single `BILLING_BUNDLE_<ID>_GRANT=` form it replaced is ignored, so an
 *    operator uncommenting the old examples changed nothing. Every example
 *    must name a real bundle and a dimension that bundle actually grants —
 *    an override for a dimension the bundle does not grant is ignored too.
 */

import { describe, expect, it } from '@jest/globals';
import { ALL_TARGETS, read } from '../src/index.js';

const BILLING_CONFIG = 'api/billing/src/config/billing-config.ts';

/** `cpuCredits` -> `CPU_CREDITS`, exactly as billing's `envDimension` does it. */
const envDimension = (key: string) => key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase();

/**
 * Bundle id -> the env dimensions its grant map names, from the catalog calls
 * `b('<id>', name, description, { … }, …)` and the feature add-on's `sold(…)`,
 * which takes the same leading arguments.
 */
function bundleGrants(): Map<string, Set<string>> {
  const src = read(BILLING_CONFIG);
  const out = new Map<string, Set<string>>();
  for (const m of src.matchAll(/\b(?:b|sold)\('([a-z_]+)',\s*'[^']*',\s*(?:'[^']*'|`[^`]*`),\s*\{([^}]*)\}/g)) {
    const dims = [...m[2]!.matchAll(/(\w+):/g)].map((d) => envDimension(d[1]!));
    out.set(m[1]!.toUpperCase(), new Set(dims));
  }
  return out;
}

describe('.env.example carries no dead knobs', () => {
  it('CACHE_CLEANUP_INTERVAL_MS is read by nothing, so no target documents or passes it', () => {
    const files = [...ALL_TARGETS.map((t) => `${t}/.env.example`), 'deploy/local/docker/docker-compose.yml'];
    expect(files.filter((f) => read(f).includes('CACHE_CLEANUP_INTERVAL_MS'))).toEqual([]);
  });

  it('parses the bundle catalog (guards a vacuous pass)', () => {
    const grants = bundleGrants();
    expect(grants.size).toBeGreaterThanOrEqual(15);
    expect([...grants.get('PLUGIN_PACK')!].sort()).toEqual(['CPU_CREDITS', 'PLUGINS']);
    // And the reader still parses the per-dimension form this suite asserts.
    expect(read(BILLING_CONFIG)).toContain('const prefix = `BILLING_BUNDLE_${id.toUpperCase()}_GRANT_`;');
  });

  it('docker-compose hands billing every per-dimension grant override, and no dead single-key one', () => {
    // Compose gives billing an explicit environment list, so a key missing
    // from it is ignored whatever .env says. It used to pass only the dead
    // `BILLING_BUNDLE_<ID>_GRANT`, which made every grant override a no-op on
    // this target.
    const compose = read('deploy/local/docker/docker-compose.yml');
    const passed = new Set([...compose.matchAll(/^\s+(BILLING_BUNDLE_\w+): \$\{\1:-\}$/gm)].map((m) => m[1]!));
    const missing: string[] = [];
    for (const [id, dims] of bundleGrants()) {
      for (const d of dims) if (!passed.has(`BILLING_BUNDLE_${id}_GRANT_${d}`)) missing.push(`BILLING_BUNDLE_${id}_GRANT_${d}`);
      for (const k of ['MONTHLY', 'ANNUAL', 'TIERS']) if (!passed.has(`BILLING_BUNDLE_${id}_${k}`)) missing.push(`BILLING_BUNDLE_${id}_${k}`);
    }
    expect(missing).toEqual([]);
    expect([...passed].filter((k) => /_GRANT$/.test(k))).toEqual([]);
  });

  it.each(ALL_TARGETS)('%s: every bundle grant example is a per-dimension override billing reads', (target) => {
    const grants = bundleGrants();
    const lines = read(`${target}/.env.example`).split('\n')
      .filter((l) => /^#?\s*BILLING_BUNDLE_\w+_GRANT\w*=/.test(l));
    expect(lines.length).toBeGreaterThanOrEqual(10);
    const dead: string[] = [];
    for (const line of lines) {
      const key = /BILLING_BUNDLE_(\w+?)=/.exec(line)![1]!;
      const m = /^(\w+?)_GRANT_(\w+)$/.exec(key);
      const dims = m ? grants.get(m[1]!) : undefined;
      if (!m || !dims || !dims.has(m[2]!)) dead.push(line.trim());
    }
    expect(dead).toEqual([]);
  });
});
