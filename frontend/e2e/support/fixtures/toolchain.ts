// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Settings → Organization → Pipelines → "Pipeline toolchain" with a list worth
 * tidying: the platform default (1.4.2), a canary (1.5.0, a better scan), a
 * pinned release with more findings than the default (1.4.1), and two older
 * releases (1.4.0, 1.3.0) behind "Show 2 older releases".
 */

import { ok, type Backend } from '../backend';

export const TOOLCHAIN_SETTINGS_HREF = '/dashboard/settings?tab=organization&section=pipelines';

const TOOLCHAIN = { pipelineManager: '3.4.1', awsCdk: '2.200.0', cdkAssets: '3.1.0', node: '22.12.0' };
const scanOf = (highFixable: number, criticalFixable = 0) => ({ scannedAt: '2026-11-01T00:00:00Z', criticalFixable, highFixable, kev: 0 });
const release = (releaseVersion: string, over: Record<string, unknown> = {}) => ({
  releaseVersion, status: 'available', relation: 'older', toolchain: TOOLCHAIN, releaseNotes: null, scan: scanOf(54), ...over,
});

/** Answer the card's three reads. */
export function stubPipelineToolchain(api: Backend): void {
  api.on('GET /api/plugins/toolchain/org-default', ok({
    effective: { releaseVersion: '1.4.2', resolvedVia: 'default' }, orgDefault: null, inheritedFrom: null,
    canary: { member: true, releaseVersion: '1.5.0', effective: true }, platformDefault: '1.4.2',
    counts: { pipelines: 3, pinned: 1, behind: 1 }, pinnedReleases: [{ releaseVersion: '1.4.1', pipelines: 1 }],
  }));
  api.on('GET /api/plugins/toolchain/eligible', ok({
    platformDefault: '1.4.2',
    releases: [
      release('1.5.0', { status: 'canary', relation: 'newer', scan: scanOf(12) }),
      release('1.4.2', { status: 'default', relation: 'current' }),
      release('1.4.1', { scan: scanOf(54, 2) }),
      release('1.4.0'),
      release('1.3.0'),
    ],
    retiredInUse: [],
  }));
  api.on('GET /api/plugins/toolchain/org-default/history', ok({ history: [] }));
}
