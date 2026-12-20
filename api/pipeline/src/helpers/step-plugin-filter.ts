// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { PluginFilterSchema } from '@pipeline-builder/api-core';
import type { PluginFilter } from '@pipeline-builder/pipeline-data';

/** A step's lookup filter (pipeline-core `pluginLookupFilter`) as the plugin lookup takes it, or null when it would be refused. */
export function parseStepPluginFilter(lookupFilter: unknown): Partial<PluginFilter> | null {
  const parsed = PluginFilterSchema.safeParse(lookupFilter);
  return parsed.success ? parsed.data as Partial<PluginFilter> : null;
}
