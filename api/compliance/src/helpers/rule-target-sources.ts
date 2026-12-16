// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { RuleTarget } from '@pipeline-builder/api-core';
import { schema } from '@pipeline-builder/pipeline-data';

/** Per rule target: the table its entities live in and the column holding their display name. */
export const RULE_TARGET_SOURCES = {
  plugin: { table: schema.plugin, nameColumn: 'name' },
  pipeline: { table: schema.pipeline, nameColumn: 'pipelineName' },
} as const satisfies Record<RuleTarget, { table: unknown; nameColumn: string }>;
