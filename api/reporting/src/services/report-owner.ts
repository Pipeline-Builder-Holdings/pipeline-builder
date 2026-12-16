// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { Permission } from '@pipeline-builder/api-core';
import type { ReportDefinition } from '@pipeline-builder/pipeline-data';

/**
 * The permissions a definition's OWNER must still hold for a scheduled run, in the
 * order they are checked:
 *  - `reports:write` — always;
 *  - `reports:rollup` — a ROLLUP definition: reading descendant teams' data is a
 *    separate grant from reading your own org's, so a lead whose rollup grant was
 *    withdrawn must not keep receiving (and auto-sending) the teams' numbers;
 *  - `reports:publish` — an AUTO-SEND definition publishes as its owner, so losing
 *    it pauses the definition rather than mailing on `reports:write` alone.
 * The scheduler pauses a definition whose owner lacks one; the ownership-transfer
 * route checks a new owner against the same list.
 */
const OWNER_PERMISSIONS = {
  'reports:write': () => true,
  'reports:rollup': (d) => d.scope.kind === 'rollup',
  'reports:publish': (d) => d.autoSend,
} as const satisfies Partial<Record<Permission, (definition: Pick<ReportDefinition, 'scope' | 'autoSend'>) => boolean>>;
export type OwnerPermission = keyof typeof OWNER_PERMISSIONS;

/** The first permission `definition` needs of its owner that `held` lacks, or null. */
export function missingOwnerPermission(
  definition: Pick<ReportDefinition, 'scope' | 'autoSend'>,
  held: readonly string[],
): OwnerPermission | null {
  for (const [permission, needed] of Object.entries(OWNER_PERMISSIONS) as Array<[OwnerPermission, (d: typeof definition) => boolean]>) {
    if (needed(definition) && !held.includes(permission)) return permission;
  }
  return null;
}
