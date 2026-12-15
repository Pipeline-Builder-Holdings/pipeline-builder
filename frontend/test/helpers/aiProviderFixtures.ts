// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `GET …/providers` responses for the AI pickers' tests: the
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

/** The Platform model (Amazon Bedrock) as a service lists it. */
function platformProvider(models: Model[] = BEDROCK_MODELS) {
  return { id: 'platform-bedrock', name: 'Platform model (Amazon Bedrock)', models };
}

/** The Platform model available and THE default. */
export function platformAvailable(models?: Model[]): { success: true; data: AIProvidersResponseData } {
  const provider = platformProvider(models);
  return {
    success: true,
    data: {
      providers: [provider],
      default: { provider: 'platform-bedrock', model: provider.models[0]!.id, window: ALWAYS_ON },
      window: ALWAYS_ON,
    },
  };
}

/** The Platform model outside its window: listed, no default. */
export function platformScheduledOff(resumesAt?: string): { success: true; data: AIProvidersResponseData } {
  return { success: true, data: { providers: [platformProvider()], default: null, window: closedWindow(resumesAt) } };
}

/** No Platform model (`PLATFORM_MODEL_ENABLED=false`): nothing listed, no default. */
export function platformDisabled(): { success: true; data: AIProvidersResponseData } {
  return { success: true, data: { providers: [], default: null, window: DISABLED } };
}
