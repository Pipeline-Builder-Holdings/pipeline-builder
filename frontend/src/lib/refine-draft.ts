// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import api from '@/lib/api';
import type { StreamEvent } from '@/lib/api/client/stream';
import type { AIRequestCredentials } from '@/hooks/useAIProviders';
import type { BuilderProps } from '@/types';

/** The AI selection a refinement runs on (the create tabs' `useAIProviders` state). */
interface RefineSelection {
  selectedProvider: string;
  selectedModel: string;
  /** The user's own key (and Bedrock region) to forward, if any. */
  credentials: AIRequestCredentials;
}

/**
 * The stream that refines `current` by `instruction` — the review's "Refine":
 * `POST /pipelines/generate/stream` with `previousConfig`, so the model edits
 * the draft rather than starting over.
 */
export function refineStream(ai: RefineSelection, instruction: string, current: BuilderProps, signal?: AbortSignal): AsyncGenerator<StreamEvent> {
  return api.streamPipelineFromPrompt(instruction, ai.selectedProvider, ai.selectedModel, { ...ai.credentials, previousConfig: current, signal });
}
