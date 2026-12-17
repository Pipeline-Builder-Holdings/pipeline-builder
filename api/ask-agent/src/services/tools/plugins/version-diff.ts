// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `compare_plugin_versions`' internals: which two versions, and what changed
 * between them, field by field.
 */

import { isSecretName, lifecycleOf, MAX, shortText, stringList } from './shape.js';
import { asArray, asRecord, asUntrusted } from '../../tool-helpers.js';
import type { Unavailable } from '../../tool-helpers.js';
import { CAP } from '../shapes.js';

/** How one plugin column is compared. */
type DiffKind = 'value' | 'set' | 'lines';

/** The plugin columns a version diff compares, and how. */
const VERSION_DIFF = {
  pluginType: 'value',
  computeType: 'value',
  buildType: 'value',
  timeout: 'value',
  failureBehavior: 'value',
  primaryOutputDirectory: 'value',
  license: 'value',
  requiredMetadata: 'set',
  requiredVars: 'set',
  networkEgress: 'set',
  installCommands: 'lines',
  commands: 'lines',
  dockerfile: 'lines',
} as const satisfies Record<string, DiffKind>;

/**
 * The changed lines between two texts (LCS), as `- old` / `+ new`, each masked
 * and capped; context lines are dropped. Long inputs are compared up to
 * `MAX.diffInputLines` lines a side, and the output is cut at `MAX.diffLines`
 * with a marker.
 */
export function lineDiff(before: readonly string[], after: readonly string[]): string[] {
  const a = before.slice(0, MAX.diffInputLines);
  const b = after.slice(0, MAX.diffInputLines);
  const n = a.length;
  const m = b.length;
  const lcs: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const out: string[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) { i++; j++; continue; }
    // A removal before the addition that replaces it (`- old` then `+ new`).
    if (i < n && (j >= m || lcs[i + 1][j] >= lcs[i][j + 1])) out.push(`- ${a[i++]}`);
    else out.push(`+ ${b[j++]}`);
  }
  const lines = out.slice(0, MAX.diffLines).map((l) => asUntrusted(l, CAP.diffLine) ?? '');
  if (out.length > MAX.diffLines) lines.push(`[CUT: ${out.length - MAX.diffLines} more changed lines — read one version whole with inspect_plugin]`);
  if (before.length > MAX.diffInputLines || after.length > MAX.diffInputLines) {
    lines.push(`[CUT: only the first ${MAX.diffInputLines} lines of each version were compared]`);
  }
  return lines;
}

const toLines = (v: unknown): string[] => (typeof v === 'string' ? v.split('\n') : stringList(v));

/** Added/removed members of two whole name lists, each side's report at most `MAX.entries` names. */
function setDiff(a: unknown, b: unknown): { added: string[]; removed: string[] } | undefined {
  const before = new Set(stringList(a));
  const after = new Set(stringList(b));
  const added = [...after].filter((x) => !before.has(x));
  const removed = [...before].filter((x) => !after.has(x));
  const shown = (xs: string[]) => xs.slice(0, MAX.entries).map((x) => shortText(x) ?? '');
  return added.length || removed.length ? { added: shown(added), removed: shown(removed) } : undefined;
}

/** Env default changes (own keys only); a secret-named value is withheld on both sides. */
function envDiff(from: unknown, to: unknown): Array<Record<string, unknown>> {
  const envFrom = asRecord(from);
  const envTo = asRecord(to);
  const at = (env: Record<string, unknown>, k: string): unknown => (Object.hasOwn(env, k) ? env[k] : undefined);
  return [...new Set([...Object.keys(envFrom), ...Object.keys(envTo)])]
    .filter((k) => at(envFrom, k) !== at(envTo, k))
    .slice(0, MAX.entries)
    .map((name) => {
      const secret = isSecretName(name);
      const before = at(envFrom, name);
      const after = at(envTo, name);
      const shown = (v: unknown) => (v === undefined || secret ? null : asUntrusted(v, CAP.envValue));
      const change = before === undefined ? 'added' : after === undefined ? 'removed' : 'changed';
      return { name: shortText(name), change, from: shown(before), to: shown(after), ...(secret ? { withheld: 'secret-named' } : {}) };
    });
}

/** One side of a `value` change: a number or flag as is; author-written text (license, output directory) masked and capped. */
const diffValue = (v: unknown): unknown => (typeof v === 'string' ? asUntrusted(v, CAP.name) : v ?? null);

/** The per-field difference between two stored versions of one plugin. */
export function diffVersions(from: Record<string, unknown>, to: Record<string, unknown>): Record<string, unknown> {
  const changes: Record<string, unknown> = {};
  for (const [field, kind] of Object.entries(VERSION_DIFF)) {
    if (kind === 'value') {
      if ((from[field] ?? null) !== (to[field] ?? null)) changes[field] = { from: diffValue(from[field]), to: diffValue(to[field]) };
    } else if (kind === 'set') {
      const d = setDiff(from[field], to[field]);
      if (d) changes[field] = d;
    } else {
      const a = toLines(from[field]);
      const b = toLines(to[field]);
      if (a.join('\n') !== b.join('\n')) changes[field] = lineDiff(a, b);
    }
  }
  const lifeFrom = lifecycleOf(from).label;
  const lifeTo = lifecycleOf(to).label;
  if (lifeFrom !== lifeTo) changes.lifecycle = { from: lifeFrom, to: lifeTo };
  if (from.breaking !== to.breaking && to.breaking === true) changes.breaking = true;
  const secretNames = (r: Record<string, unknown>) => asArray(r.secrets).map((s) => asRecord(s).name);
  const secrets = setDiff(secretNames(from), secretNames(to));
  if (secrets) changes.secretNames = secrets;
  const env = envDiff(from.env, to.env);
  if (env.length) changes.envDefaults = env;
  if ((from.description ?? null) !== (to.description ?? null)) changes.descriptionChanged = true;
  return changes;
}

/**
 * Resolve `from`/`to` against the versions (newest first). Both given: older →
 * newer, whichever order they came in; the same version twice is declined.
 * Defaults: the resolved version and the newest after it; when the resolved one
 * IS the newest, the one before it and it.
 */
export function pickPair(
  versions: readonly string[], from: string | undefined, to: string | undefined, resolved: string | null,
): { from: string; to: string } | { unavailable: Unavailable } | { error: string } {
  const missing = [from, to].filter((v): v is string => v !== undefined && !versions.includes(v));
  if (missing.length) return { unavailable: { kind: 'not_found', message: `No version ${missing.join(' or ')} of this plugin.` } };
  if (from && to) {
    if (from === to) return { error: `from and to are both ${from}: give two different versions.` };
    // Newest first, so the older one sits at the higher index.
    return versions.indexOf(from) > versions.indexOf(to) ? { from, to } : { from: to, to: from };
  }
  const anchor = from ?? to ?? resolved ?? versions[0];
  const idx = versions.indexOf(anchor ?? '');
  if (idx < 0) return { unavailable: { kind: 'not_found', message: 'This plugin has no versions to compare.' } };
  if (to) return idx + 1 < versions.length ? { from: versions[idx + 1], to } : { unavailable: { kind: 'not_found', message: `${to} is the oldest version: nothing to compare it with.` } };
  // `from` given or defaulted: compare it with the newest; the newest itself with the one before.
  if (idx > 0) return { from: anchor as string, to: versions[0] };
  return idx + 1 < versions.length
    ? { from: versions[idx + 1], to: anchor as string }
    : { unavailable: { kind: 'not_found', message: 'This plugin has only one version: nothing to compare.' } };
}

/** The org's pipelines on each of the two versions (declared = their config resolves to it; deployed = their last deploy ran it). */
export function usedByPair(counts: Array<Record<string, unknown>>, from: string, to: string): Record<string, unknown> {
  const of = (v: string) => {
    const rows = counts.filter((c) => c.version === v);
    return rows.length ? rows : [{ version: v, declaredPipelines: 0, deployedPipelines: 0 }];
  };
  return { from: of(from), to: of(to), note: 'The "from" pipelines are the ones an upgrade affects.' };
}
