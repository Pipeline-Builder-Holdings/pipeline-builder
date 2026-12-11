// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Which toolchain releases a picker shows, shared by the org "Pipeline
 * toolchain" card and the pipeline editor's release selector. Releases are
 * platform-wide and the list only grows, so a picker shows the ones that
 * matter to THIS org up front and keeps the rest behind "Show N older
 * releases". No React: each rule is testable on its own.
 */
import { compareReleaseVersions, isReleaseSelectable } from '@/lib/toolchain';
import type { ToolchainRelease } from '@/types/toolchain';

type Scan = ToolchainRelease['scan'];

export interface ToolchainReleaseListInput {
  /** `GET /plugins/toolchain/eligible` `releases`. */
  releases: readonly ToolchainRelease[];
  /** `GET /plugins/toolchain/eligible` `retiredInUse`: deprecated or yanked releases the org still runs. */
  retiredInUse: readonly ToolchainRelease[];
  platformDefault: string | null;
  /** The org's OWN default (null = follows the platform default, or inherits). */
  orgDefault: string | null;
  /** The root org's default a team without its own inherits (null = none applies). */
  inheritedDefault: string | null;
  /** The release the org's unpinned pipelines run now (its canary, an inherited default, …). */
  effective: string | null;
  /** Every release a pipeline of the org pins. */
  pinned: readonly string[];
  /** The release chosen in the form right now ('' / null = follow the default). */
  selected: string | null;
}

export interface ToolchainReleaseRow {
  release: ToolchainRelease;
  isPlatformDefault: boolean;
  isOrgDefault: boolean;
  isInheritedDefault: boolean;
  isPinned: boolean;
  /** The scan line is worth showing: this is the platform default, or its scan differs from the default's. */
  showScan: boolean;
  /** More fixable critical, fixable high or known-exploited findings than the platform default. */
  worseScanThanDefault: boolean;
}

export interface ToolchainReleaseList {
  /** The releases that matter to this org, newest first. */
  shown: ToolchainReleaseRow[];
  /** The rest, all older than the platform default, newest first, behind "Show N older releases". */
  older: ToolchainReleaseRow[];
}

const isScanned = (s: Scan): s is NonNullable<Scan> => !!s && !!s.scannedAt;

/** Whether two scans say different things: scanned or not, and the counts. When they ran does not matter. */
export function scanDiffers(a: Scan, b: Scan): boolean {
  if (!isScanned(a) || !isScanned(b)) return isScanned(a) !== isScanned(b);
  return a.criticalFixable !== b.criticalFixable || a.highFixable !== b.highFixable || a.kev !== b.kev;
}

/**
 * Whether `scan` has more of ANY of fixable critical, fixable high or
 * known-exploited findings than `baseline`. A mixed result (fewer critical,
 * more high) counts as worse: the mark is a prompt to look, not a verdict.
 * Nothing unscanned on either side is ever called worse.
 */
export function scanWorseThan(scan: Scan, baseline: Scan): boolean {
  if (!isScanned(scan) || !isScanned(baseline)) return false;
  return scan.criticalFixable > baseline.criticalFixable || scan.highFixable > baseline.highFixable || scan.kev > baseline.kev;
}

/**
 * Split the releases a picker may show into the relevant ones and the older rest.
 *
 * Shown up front: what the org uses — the platform default, its own or
 * inherited default, the release its unpinned pipelines run now, every
 * release one of its pipelines pins, the one selected in the form — and what
 * it may want next: its canary and anything newer than the platform default.
 * So "older" holds only releases older than the platform default. Deprecated
 * and yanked releases appear ONLY while the org uses them (never in the older
 * list): they can't be newly chosen, and a picker that still offered them
 * would just be longer.
 */
export function toolchainReleaseList(input: ToolchainReleaseListInput): ToolchainReleaseList {
  const pinned = new Set(input.pinned);
  const inUse = (v: string) => v === input.platformDefault || v === input.orgDefault || v === input.inheritedDefault
    || v === input.effective || pinned.has(v) || v === input.selected;
  const ahead = (r: ToolchainRelease) => r.status === 'canary'
    || (input.platformDefault !== null && compareReleaseVersions(r.releaseVersion, input.platformDefault) > 0);

  const byVersion = new Map<string, ToolchainRelease>();
  for (const r of [...input.releases, ...input.retiredInUse]) {
    if (!byVersion.has(r.releaseVersion)) byVersion.set(r.releaseVersion, r);
  }
  const all = [...byVersion.values()].sort((a, b) => compareReleaseVersions(b.releaseVersion, a.releaseVersion));
  const defaultScan = input.platformDefault ? byVersion.get(input.platformDefault)?.scan : undefined;
  const hasDefault = defaultScan !== undefined;

  const row = (r: ToolchainRelease): ToolchainReleaseRow => {
    const isPlatformDefault = r.releaseVersion === input.platformDefault;
    return {
      release: r,
      isPlatformDefault,
      isOrgDefault: r.releaseVersion === input.orgDefault,
      isInheritedDefault: r.releaseVersion === input.inheritedDefault,
      isPinned: pinned.has(r.releaseVersion),
      showScan: isPlatformDefault || !hasDefault || scanDiffers(r.scan, defaultScan),
      worseScanThanDefault: !isPlatformDefault && hasDefault && scanWorseThan(r.scan, defaultScan),
    };
  };

  const shown: ToolchainReleaseRow[] = [];
  const older: ToolchainReleaseRow[] = [];
  for (const r of all) {
    if (!isReleaseSelectable(r) && !inUse(r.releaseVersion)) continue;
    (inUse(r.releaseVersion) || ahead(r) ? shown : older).push(row(r));
  }
  return { shown, older };
}
