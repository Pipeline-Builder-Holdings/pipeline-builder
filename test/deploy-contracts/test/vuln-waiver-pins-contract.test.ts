// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A version-pinned PLUGIN_VULN_WAIVERS entry must name a version the catalogue
 * actually ships, and only a PACKAGE waiver is pinned.
 *
 * Waivers match the plugin version EXACTLY (applyVulnWaivers), and every pin
 * refresh patch-bumps the catalogue. A pin left behind matches nothing: the
 * shipped `playwright@1.0.0:…:firefox` sat in every .env.example while the
 * catalogue moved to 1.0.2 and 1.0.3, so a fresh install's gate counted all of
 * playwright's bundled-Firefox Criticals and refused the build. Whoever bumps a
 * waived plugin must move its waiver in the same change; this fails until they do.
 *
 * An entry that waives only ADVISORY IDS (veracode's GO-…, cypress's GHSA-…) is
 * name-only instead: the ids already scope it to those findings, so a pin adds
 * nothing but a waiver that silently stops matching at the next patch bump.
 * A package waiver (`playwright…:firefox`) stays pinned: unpinned, it would
 * cover every future finding in that package.
 */

import { readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from '@jest/globals';
import { ALL_TARGETS, REPO_ROOT, read } from '../src/index.js';

/** name → version of every catalogue plugin, from its plugin-spec.yaml. */
function catalogueVersions(): Map<string, string> {
  const versions = new Map<string, string>();
  const root = join(REPO_ROOT, 'deploy/plugins');
  for (const category of readdirSync(root)) {
    if (category.startsWith('_') || !existsSync(join(root, category)) || category.includes('.')) continue;
    for (const plugin of readdirSync(join(root, category))) {
      const rel = `deploy/plugins/${category}/${plugin}/plugin-spec.yaml`;
      if (!existsSync(join(REPO_ROOT, rel))) continue;
      const spec = read(rel);
      const name = /^name:\s*"?([^"\s]+)"?\s*$/m.exec(spec)?.[1];
      const version = /^version:\s*"?([^"\s]+)"?\s*$/m.exec(spec)?.[1];
      if (name && version) versions.set(name, version);
    }
  }
  return versions;
}

/** Same grammar as api-core's waiver parser (plugin-scan.ts ADVISORY_ID). */
const ADVISORY_ID = /^(CVE-\d{4}-\d{4,}|GHSA(-[0-9a-z]{4}){3}|GO-\d{4}-\d{4,}|PYSEC-\d{4}-\d+|RUSTSEC-\d{4}-\d{4,})$/i;

/** Every per-plugin (not `*`) entry in one target's PLUGIN_VULN_WAIVERS. */
function pluginEntries(target: string): Array<{ plugin: string; version: string | null; targets: string[]; entry: string }> {
  const raw = /^PLUGIN_VULN_WAIVERS='([^']*)'$/m.exec(read(`${target}/.env.example`))?.[1] ?? '';
  return raw.split(';').map((e) => e.trim()).filter(Boolean).flatMap((entry) => {
    const m = /^([^@:]+)(?:@([^:]+))?:[^:]+:(.*)$/.exec(entry);
    if (!m || m[1] === '*') return [];
    return [{ plugin: m[1]!, version: m[2] ?? null, targets: m[3]!.split(',').map((t) => t.trim()).filter(Boolean), entry }];
  });
}

/** The `<plugin>@<version>` pins in one target's PLUGIN_VULN_WAIVERS. */
function pinnedEntries(target: string): Array<{ plugin: string; version: string; entry: string }> {
  return pluginEntries(target).flatMap((e) => (e.version ? [{ plugin: e.plugin, version: e.version, entry: e.entry }] : []));
}

const versions = catalogueVersions();

describe.each(ALL_TARGETS.map((t) => [t]))('%s PLUGIN_VULN_WAIVERS', (target) => {
  it('pins every per-plugin waiver to the version the catalogue ships', () => {
    const stale = pinnedEntries(target)
      .filter(({ plugin, version }) => versions.get(plugin) !== version)
      .map(({ plugin, version, entry }) => `${entry} (catalogue ships ${plugin}@${versions.get(plugin) ?? 'no such plugin'}, not ${version})`);
    expect(stale).toEqual([]);
  });

  it('pins a package waiver, and leaves an advisory-id-only waiver name-only', () => {
    const wrong = pluginEntries(target).flatMap(({ version, targets, entry }) => {
      const advisoriesOnly = targets.every((t) => ADVISORY_ID.test(t));
      if (advisoriesOnly && version) return [`${entry}: waives advisory ids only, so it must not pin a version (it breaks at the next patch bump)`];
      if (!advisoriesOnly && !version) return [`${entry}: waives a package, so it must pin the version that was reviewed`];
      return [];
    });
    expect(wrong).toEqual([]);
  });

  it('names a plugin the catalogue ships in every per-plugin waiver', () => {
    const unknown = pluginEntries(target).filter(({ plugin }) => !versions.has(plugin)).map(({ entry }) => entry);
    expect(unknown).toEqual([]);
  });
});

it('reads the catalogue (guards against a parser that silently finds nothing)', () => {
  expect(versions.get('playwright')).toMatch(/^\d+\.\d+\.\d+$/);
  expect(pinnedEntries('deploy/local/docker').length).toBeGreaterThan(0);
});
