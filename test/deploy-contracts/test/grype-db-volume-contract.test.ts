// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The plugin pod's grype-db scratch volume: one size everywhere, and the
 * published limit always equal to it.
 *
 *   - THE SAME SIZE ON EVERY TARGET. Every target downloads the same grype
 *     DB, so the refresh peak (~1.9x the installed DB) is the same everywhere.
 *     A target left on an older, smaller limit fires
 *     PluginVulnDbCacheNearLimit from the moment it starts, and then gets
 *     evicted mid-build when the DB grows again.
 *   - THE PUBLISHED LIMIT EQUALS THE VOLUME. PLUGIN_GRYPE_DB_CACHE_LIMIT_BYTES
 *     becomes plugin_vuln_db_cache_limit_bytes, the gauge the alert compares
 *     against. A stale value makes the alert fire too early or too late.
 */

import { describe, it, expect } from '@jest/globals';
import { yamlDocs, K8S_TARGETS } from '../src/index.js';

const UNITS: Record<string, number> = { Ki: 2 ** 10, Mi: 2 ** 20, Gi: 2 ** 30, Ti: 2 ** 40 };

function bytes(quantity: string): number {
  const m = /^(\d+)(Ki|Mi|Gi|Ti)$/.exec(quantity);
  if (!m) throw new Error(`unsupported quantity ${quantity}`);
  return Number(m[1]) * UNITS[m[2]];
}

/** The plugin Deployment's grype-db sizeLimit and published limit for one target. */
function grypeDb(target: string): { sizeLimit: string; published: string | undefined } {
  const deploy = yamlDocs<Record<string, any>>(`${target}/k8s/plugin.yaml`)
    .find((d) => d?.kind === 'Deployment' && d.metadata?.name === 'plugin');
  if (!deploy) throw new Error(`${target}: no plugin Deployment`);
  const spec = deploy.spec.template.spec;
  const volume = (spec.volumes ?? []).find((v: any) => v.name === 'grype-db');
  if (!volume?.emptyDir?.sizeLimit) throw new Error(`${target}: no grype-db emptyDir sizeLimit`);
  const env = spec.containers.flatMap((c: any) => c.env ?? []);
  const published = env.find((e: any) => e.name === 'PLUGIN_GRYPE_DB_CACHE_LIMIT_BYTES')?.value;
  return { sizeLimit: volume.emptyDir.sizeLimit, published };
}

describe('plugin grype-db volume', () => {
  it.each(K8S_TARGETS)('%s publishes the volume\'s own sizeLimit as PLUGIN_GRYPE_DB_CACHE_LIMIT_BYTES', (target) => {
    const { sizeLimit, published } = grypeDb(target);
    expect(published).toBe(String(bytes(sizeLimit)));
  });

  it('every target sizes it the same (they all download the same DB)', () => {
    const sizes = Object.fromEntries(K8S_TARGETS.map((t) => [t, grypeDb(t).sizeLimit]));
    expect(new Set(Object.values(sizes)).size).toBe(1);
  });
});
