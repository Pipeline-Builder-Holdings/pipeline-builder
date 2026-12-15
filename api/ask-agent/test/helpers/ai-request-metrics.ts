// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * api-server's REAL AI request emitters, written to a suite's own spies: a suite
 * that stubs `@pipeline-builder/api-server` passes these as overrides, so the
 * label shape it asserts is the one production emits (api-server owns it).
 */
import type { AiRequestMetricSink } from '@pipeline-builder/api-server';

const real = await import('@pipeline-builder/api-server/lib/api/ai-request-metrics.js');

/** `recordAiRequest`, `recordAiRequestTokens` and `aiRequestCode`, over `sink`. */
export function aiRequestMetricsOver(sink: AiRequestMetricSink): Record<string, unknown> {
  const m = real.createAiRequestMetrics(sink);
  return { recordAiRequest: m.recordAiRequest, recordAiRequestTokens: m.recordAiRequestTokens, aiRequestCode: real.aiRequestCode };
}
