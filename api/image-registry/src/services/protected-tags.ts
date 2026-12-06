// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { tunables } from '../config/tunables.js';

/**
 * The protected tag names in force (lowercased): mutable "floating" pointers a
 * digest carrying one of is never deleted by the registry's own sweeps, nor by a
 * `system/<name>` collection the plugin service hands over. The set is
 * `tunables.gc.protectedTags` (`REGISTRY_GC_PROTECTED_TAGS`).
 */
export function protectedTagNames(): Set<string> {
  return new Set(tunables.gc.protectedTags.map((n) => n.toLowerCase()));
}
