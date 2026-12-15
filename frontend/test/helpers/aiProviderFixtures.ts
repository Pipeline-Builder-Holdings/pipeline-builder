// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `GET …/providers` responses for the AI pickers' tests : the
 * Platform model available (THE default), outside its window, or disabled.
 */

import type { AIProvidersResponseData, PlatformModelWindow } from '../../src/lib/ai-constants';

type Model = { id: string; name: string };

const ALWAYS_ON: PlatformModelWindow = { state: 'always-on', message: null, resumesAt: null, closesAt: null };
const DISABLED: PlatformModelWindow = {
  state: 'disabled', message: 'This platform has no model of its own — choose an AI provider and key.', resumesAt: null, closesAt: null,
};
export const CLOSED_MESSAGE = 'The platform model runs 07:45-17:00 EST and is off right now; back at 07:45';
const closedWindow = (resumesAt = '2099-01-01T12:45:00.000Z'): PlatformModelWindow => ({ state: 'closed', message: CLOSED_MESSAGE, resumesAt, closesAt: null });

const BEDROCK_MODELS: Model[] = [{ id: 'us.anthropic.claude-haiku-5-5', name: 'Claude Haiku 5.5' }];
const SELF_HOSTED_MODELS: Model[] = [{ id: 'qwen', name: 'Qwen 2.5 7B Instruct' }];

/** The Platform model as a service lists it. */
function platformProvider(backend: 'bedrock' | 'self-hosted' = 'bedrock', models?: Model[]) {
  return backend === 'bedrock'
    ? { id: 'platform-bedrock', name: 'Platform model (Amazon Bedrock)', models: models ?? BEDROCK_MODELS }
    : { id: 'openai-compatible', name: 'Platform model (self-hosted)', models: models ?? SELF_HOSTED_MODELS };
}

/** The Platform model available and THE default. */
export function platformAvailable(backend: 'bedrock' | 'self-hosted' = 'bedrock', models?: Model[]): { success: true; data: AIProvidersResponseData } {
  const provider = platformProvider(backend, models);
  return {
    success: true,
    data: {
      providers: [provider],
      default: { provider: provider.id as 'platform-bedrock' | 'openai-compatible', model: provider.models[0]!.id, backend, window: ALWAYS_ON },
      window: ALWAYS_ON,
    },
  };
}

/** The Platform model outside its window: listed, no default. */
export function platformScheduledOff(backend: 'bedrock' | 'self-hosted' = 'bedrock', resumesAt?: string): { success: true; data: AIProvidersResponseData } {
  return { success: true, data: { providers: [platformProvider(backend)], default: null, window: closedWindow(resumesAt) } };
}

/** No Platform model (`PLATFORM_MODEL_ENABLED=false`): nothing listed, no default. */
export function platformDisabled(): { success: true; data: AIProvidersResponseData } {
  return { success: true, data: { providers: [], default: null, window: DISABLED } };
}
