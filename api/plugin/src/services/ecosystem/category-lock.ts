// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The per-plugin category lock (api-core `categoryLockProblem`) for a LISTING:
 * every version of a listing is a security plugin, or none is. A new version
 * that flipped it would silently change how every step that follows the
 * listing's latest version fails. Applied where a version joins a listing — a
 * community submission (at submit and again at approval) and a publisher's
 * new_version (at request and again at execution).
 */

import { categoryLockProblem, ErrorCode } from '@pipeline-builder/api-core';

import { EcosystemError } from './context.js';
import { versions } from './store.js';

/** Throws 409 PLUGIN_CATEGORY_LOCKED when `category` would flip the listing's fail-only status. */
export async function assertListingCategoryLock(listingId: string, name: string, category: unknown): Promise<void> {
  const next = typeof category === 'string' ? category : null;
  for (const v of await versions.forListings([listingId])) {
    const stored = (v.specSnapshot as Record<string, unknown> | null | undefined)?.category;
    const problem = categoryLockProblem(name, typeof stored === 'string' ? stored : null, next);
    if (problem) throw new EcosystemError(ErrorCode.PLUGIN_CATEGORY_LOCKED, problem);
  }
}
