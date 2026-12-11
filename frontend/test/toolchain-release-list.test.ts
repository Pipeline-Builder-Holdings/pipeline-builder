// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Which toolchain releases a picker shows up front, which wait behind "Show N
 * older releases", which retired ones appear at all, and where a scan line
 * (and the "more vulnerabilities than the default" mark) earns its place.
 */

import { describe, it, expect } from '@jest/globals';
import { scanDiffers, scanWorseThan, toolchainReleaseList, type ToolchainReleaseListInput } from '../src/lib/toolchain-release-list';
import type { ToolchainRelease } from '../src/types/toolchain';

type Scan = NonNullable<ToolchainRelease['scan']>;
const scan = (over: Partial<Scan> = {}): Scan => ({ scannedAt: '2026-11-01T00:00:00Z', criticalFixable: 0, highFixable: 0, kev: 0, ...over });
const release = (releaseVersion: string, over: Partial<ToolchainRelease> = {}): ToolchainRelease => ({
  releaseVersion,
  status: 'available',
  relation: 'older',
  toolchain: { pipelineManager: '3.4.1', awsCdk: '2.200.0', cdkAssets: '3.1.0', node: '22.12.0' },
  releaseNotes: null,
  scan: scan(),
  ...over,
});

const RELEASES = [
  release('1.5.0', { status: 'default', relation: 'current' }),
  release('1.4.0'),
  release('1.3.0'),
  release('1.2.0'),
  release('1.1.0'),
];

const input = (over: Partial<ToolchainReleaseListInput> = {}): ToolchainReleaseListInput => ({
  releases: RELEASES,
  retiredInUse: [],
  platformDefault: '1.5.0',
  orgDefault: null,
  inheritedDefault: null,
  effective: '1.5.0',
  pinned: [],
  selected: null,
  ...over,
});

const versions = (rows: { release: ToolchainRelease }[]) => rows.map((r) => r.release.releaseVersion);

describe('toolchainReleaseList: what shows up front', () => {
  it('with nothing else in play, only the platform default; everything else is older', () => {
    const list = toolchainReleaseList(input());
    expect(versions(list.shown)).toEqual(['1.5.0']);
    expect(versions(list.older)).toEqual(['1.4.0', '1.3.0', '1.2.0', '1.1.0']);
  });

  it('includes the org\'s explicit default', () => {
    expect(versions(toolchainReleaseList(input({ orgDefault: '1.3.0', effective: '1.3.0' })).shown)).toEqual(['1.5.0', '1.3.0']);
  });

  it('includes every release a pipeline of the org pins', () => {
    expect(versions(toolchainReleaseList(input({ pinned: ['1.2.0', '1.4.0'] })).shown)).toEqual(['1.5.0', '1.4.0', '1.2.0']);
  });

  it('includes the release selected in the form', () => {
    expect(versions(toolchainReleaseList(input({ selected: '1.1.0' })).shown)).toEqual(['1.5.0', '1.1.0']);
  });

  it('includes the release the org runs now', () => {
    const list = toolchainReleaseList(input({ effective: '1.2.0' }));
    expect(versions(list.shown)).toEqual(['1.5.0', '1.2.0']);
    expect(versions(list.older)).toEqual(['1.4.0', '1.3.0', '1.1.0']);
  });

  it('includes the default a team inherits, marked as inherited', () => {
    const list = toolchainReleaseList(input({ inheritedDefault: '1.3.0', effective: '1.3.0' }));
    expect(versions(list.shown)).toEqual(['1.5.0', '1.3.0']);
    expect(list.shown[1]).toMatchObject({ isInheritedDefault: true, isOrgDefault: false });
  });

  it('a canary and any release newer than the platform default are never tucked under "older"', () => {
    const list = toolchainReleaseList(input({
      releases: [release('1.7.0', { relation: 'newer' }), release('1.6.0', { status: 'canary', relation: 'newer' }), ...RELEASES],
    }));
    expect(versions(list.shown)).toEqual(['1.7.0', '1.6.0', '1.5.0']);
    expect(versions(list.older)).toEqual(['1.4.0', '1.3.0', '1.2.0', '1.1.0']);
  });

  it('a canary member with its own default still sees its canary up front, and its default', () => {
    const list = toolchainReleaseList(input({
      releases: [release('1.6.0', { status: 'canary', relation: 'newer' }), ...RELEASES], orgDefault: '1.2.0', effective: '1.2.0',
    }));
    expect(versions(list.shown)).toEqual(['1.6.0', '1.5.0', '1.2.0']);
  });

  it('says why each shown release is there', () => {
    const list = toolchainReleaseList(input({ orgDefault: '1.3.0', effective: '1.3.0', pinned: ['1.3.0'] }));
    const row = list.shown.find((r) => r.release.releaseVersion === '1.3.0')!;
    expect(row).toMatchObject({ isOrgDefault: true, isPinned: true, isPlatformDefault: false });
    expect(list.shown.find((r) => r.release.releaseVersion === '1.5.0')).toMatchObject({ isPlatformDefault: true, isOrgDefault: false, isPinned: false });
  });

  it('keeps newest-first order across both lists', () => {
    const list = toolchainReleaseList(input({ pinned: ['1.1.0'], selected: '1.4.0' }));
    expect(versions(list.shown)).toEqual(['1.5.0', '1.4.0', '1.1.0']);
  });
});

describe('toolchainReleaseList: deprecated and yanked', () => {
  const retired = [release('1.4.5', { status: 'deprecated', relation: 'older' }), release('1.0.0', { status: 'yanked' })];

  it('omits retired releases the org does not use, from both lists', () => {
    const list = toolchainReleaseList(input({
      releases: [...RELEASES, release('0.9.0', { status: 'yanked' }), release('0.8.0', { status: 'deprecated' })],
      retiredInUse: retired,
    }));
    const all = [...versions(list.shown), ...versions(list.older)];
    expect(all).not.toContain('0.9.0');
    expect(all).not.toContain('0.8.0');
    expect(all).not.toContain('1.4.5');
    expect(all).not.toContain('1.0.0');
  });

  it('shows a deprecated release that is the org default, marked as the org default', () => {
    const list = toolchainReleaseList(input({ retiredInUse: retired, orgDefault: '1.4.5', effective: '1.4.5' }));
    expect(versions(list.shown)).toEqual(['1.5.0', '1.4.5']);
    expect(list.shown[1]).toMatchObject({ isOrgDefault: true, release: { status: 'deprecated' } });
  });

  it('shows a yanked release a pipeline pins', () => {
    const list = toolchainReleaseList(input({ retiredInUse: retired, pinned: ['1.0.0'] }));
    expect(versions(list.shown)).toEqual(['1.5.0', '1.0.0']);
    expect(list.shown[1]).toMatchObject({ isPinned: true, release: { status: 'yanked' } });
  });

  it('shows a retired release the org runs without its own default or a pin (an inherited default)', () => {
    const list = toolchainReleaseList(input({ retiredInUse: retired, inheritedDefault: '1.4.5', effective: '1.4.5' }));
    expect(versions(list.shown)).toEqual(['1.5.0', '1.4.5']);
    expect(list.shown[1]).toMatchObject({ isInheritedDefault: true, release: { status: 'deprecated' } });
  });

  it('shows a deprecated platform default, and still compares scans against it', () => {
    const list = toolchainReleaseList(input({
      releases: [release('1.4.0', { scan: scan({ highFixable: 3 }) }), release('1.3.0', { scan: scan({ highFixable: 9 }) })],
      retiredInUse: [release('1.5.0', { status: 'deprecated', relation: 'current', scan: scan({ highFixable: 3 }) })],
      pinned: ['1.4.0', '1.3.0'],
    }));
    expect(list.shown.map((r) => [r.release.releaseVersion, r.isPlatformDefault, r.showScan, r.worseScanThanDefault])).toEqual([
      ['1.5.0', true, true, false], ['1.4.0', false, false, false], ['1.3.0', false, true, true],
    ]);
  });

  it('a retired status in the eligible list follows the same rule', () => {
    const releases = [...RELEASES, release('0.9.0', { status: 'yanked' })];
    expect(versions(toolchainReleaseList(input({ releases })).older)).not.toContain('0.9.0');
    expect(versions(toolchainReleaseList(input({ releases, pinned: ['0.9.0'] })).shown)).toContain('0.9.0');
  });

  it('never lists a release twice', () => {
    const list = toolchainReleaseList(input({ retiredInUse: [release('1.3.0', { status: 'yanked' })], pinned: ['1.3.0'] }));
    expect([...versions(list.shown), ...versions(list.older)].filter((v) => v === '1.3.0')).toHaveLength(1);
  });
});

describe('toolchainReleaseList: the scan line', () => {
  const pd = scan({ highFixable: 54 });

  it('keeps the platform default\'s own scan line', () => {
    const list = toolchainReleaseList(input({ releases: [release('1.5.0', { status: 'default', scan: pd })] }));
    expect(list.shown[0]).toMatchObject({ showScan: true, worseScanThanDefault: false });
  });

  it('hides it on a release whose scan matches the default\'s', () => {
    const list = toolchainReleaseList(input({
      releases: [release('1.5.0', { status: 'default', scan: pd }), release('1.4.0', { scan: scan({ highFixable: 54, scannedAt: '2026-10-01T00:00:00Z' }) })],
      pinned: ['1.4.0'],
    }));
    expect(list.shown[1]).toMatchObject({ showScan: false, worseScanThanDefault: false });
  });

  it('shows it on a release whose scan differs, and marks a worse one', () => {
    const list = toolchainReleaseList(input({
      releases: [
        release('1.5.0', { status: 'default', scan: pd }),
        release('1.4.0', { scan: scan({ highFixable: 12 }) }),
        release('1.3.0', { scan: scan({ highFixable: 54, criticalFixable: 1 }) }),
      ],
      pinned: ['1.4.0', '1.3.0'],
    }));
    expect(list.shown[1]).toMatchObject({ release: { releaseVersion: '1.4.0' }, showScan: true, worseScanThanDefault: false });
    expect(list.shown[2]).toMatchObject({ release: { releaseVersion: '1.3.0' }, showScan: true, worseScanThanDefault: true });
  });

  it('applies to older releases too', () => {
    const list = toolchainReleaseList(input({
      releases: [release('1.5.0', { status: 'default', scan: pd }), release('1.4.0', { scan: pd }), release('1.3.0', { scan: scan({ highFixable: 60 }) })],
    }));
    expect(list.older.map((r) => [r.release.releaseVersion, r.showScan, r.worseScanThanDefault])).toEqual([
      ['1.4.0', false, false], ['1.3.0', true, true],
    ]);
  });

  it('with no platform default listed, every scan line shows and nothing is called worse', () => {
    const list = toolchainReleaseList(input({ platformDefault: null, effective: null, releases: [release('1.4.0', { scan: scan({ criticalFixable: 3 }) })], selected: '1.4.0' }));
    expect(list.shown[0]).toMatchObject({ showScan: true, worseScanThanDefault: false });
  });
});

describe('scanDiffers / scanWorseThan', () => {
  it('compares the counts and whether it was scanned, not when', () => {
    expect(scanDiffers(scan(), scan({ scannedAt: '2020-01-01T00:00:00Z' }))).toBe(false);
    expect(scanDiffers(scan({ highFixable: 1 }), scan())).toBe(true);
    expect(scanDiffers(scan({ kev: 1 }), scan())).toBe(true);
    expect(scanDiffers(null, scan())).toBe(true);
    expect(scanDiffers(scan({ scannedAt: null }), scan())).toBe(true);
    expect(scanDiffers(null, scan({ scannedAt: null }))).toBe(false);
  });

  it('worse = more fixable critical, fixable high or known-exploited than the default; unscanned is never "worse"', () => {
    expect(scanWorseThan(scan({ criticalFixable: 1 }), scan())).toBe(true);
    expect(scanWorseThan(scan({ highFixable: 55 }), scan({ highFixable: 54 }))).toBe(true);
    expect(scanWorseThan(scan({ kev: 1 }), scan())).toBe(true);
    expect(scanWorseThan(scan({ highFixable: 1 }), scan({ highFixable: 54 }))).toBe(false);
    expect(scanWorseThan(null, scan())).toBe(false);
    expect(scanWorseThan(scan({ criticalFixable: 1 }), null)).toBe(false);
    expect(scanWorseThan(scan({ criticalFixable: 1 }), scan({ scannedAt: null }))).toBe(false);
  });
});
