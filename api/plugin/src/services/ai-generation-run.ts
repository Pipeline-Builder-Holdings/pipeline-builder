// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { aiUsageAuditDetails, resolveOrgModelSelection } from '@pipeline-builder/ai-core';
import type { ResolvedModelSelection } from '@pipeline-builder/ai-core';
import { AiGenerationRun, createAiRequestMetrics, incCounter, observe, type AiGenerationModelRequest, type AiGenerationRunInit } from '@pipeline-builder/api-server';

import { PLUGIN_PROMPT_VERSION } from './ai-plugin-generation-service.js';

/** Which generation route a run belongs to — the `route` label on metrics and audit rows. */
export type GenerationRoute = 'generate' | 'generate-stream';

/** What the caller asked for (the validated request body's model fields). */
export type GenerationModelRequest = AiGenerationModelRequest;

/** One AI plugin generation (api-server `AiGenerationRun`), audited as `plugin.ai.generate`. */
export type GenerationRun = AiGenerationRun<GenerationRoute, ResolvedModelSelection>;

/** A run for one plugin generation request. */
export function newGenerationRun(init: AiGenerationRunInit<GenerationRoute>): GenerationRun {
  return new AiGenerationRun(init, {
    action: 'plugin.ai.generate',
    targetType: 'plugin',
    promptVersion: PLUGIN_PROMPT_VERSION,
    resolveSelection: resolveOrgModelSelection,
    auditDetails: aiUsageAuditDetails,
    // Through this service's own api-server metrics (what its tests observe).
    metrics: createAiRequestMetrics({ incCounter, observe }),
  });
}
