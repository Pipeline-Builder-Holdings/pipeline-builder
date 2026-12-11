// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { Plugin } from '@/types';
import type { CatalogEntry } from '@/types/plugin-installs';
import { usePluginCatalog, usePlugins } from '@/hooks/usePlugins';

/**
 * The category of the plugin a step reference resolves to, or null when it
 * isn't known yet. An unqualified name resolves to an own-org plugin first
 * (as the server does), else a catalog listing; a qualified one only to that
 * publisher's listing. Every version of a plugin shares its fail-only status
 * (PLUGIN_CATEGORY_LOCKED), so any matching row answers for the step.
 */
export function stepPluginCategory(
  plugins: readonly Pick<Plugin, 'name' | 'category'>[],
  entries: readonly Pick<CatalogEntry, 'listing'>[],
  ref: { name: string; publisher?: string | null },
): string | null {
  const name = ref.name.trim();
  if (!name) return null;
  const publisher = ref.publisher?.trim() || null;
  if (!publisher) {
    const own = plugins.find((p) => p.name === name);
    if (own) return own.category ?? null;
  }
  const listing = entries.find((e) => e.listing.name === name && (!publisher || e.listing.publisherHandle === publisher));
  return listing?.listing.category ?? null;
}

/** {@link stepPluginCategory} over the cached plugin lists the step's picker reads. */
export function useStepPluginCategory(ref: { name: string; publisher?: string | null }): string | null {
  const enabled = ref.name.trim() !== '';
  const { plugins } = usePlugins(enabled);
  const { entries } = usePluginCatalog(enabled);
  return stepPluginCategory(plugins, entries, ref);
}
