// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Whether a plugin reference's `filter` pins the row the reference is named
 * after — what picking one of the org's own plugins writes. The pin belongs to
 * that name: typing another one must drop it. A filter that names a different
 * plugin, or only narrows the lookup (a version, a visibility), was set by hand
 * and stays.
 */
export function pinsPluginRow(name: string, filter: { id?: unknown; name?: unknown } | undefined): boolean {
  if (!filter || (!filter.id && !filter.name)) return false;
  return !filter.name || filter.name === name;
}
