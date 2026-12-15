// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `GET …/providers` bodies for the AI journeys (plan v4 §4b): the Platform
 * model available (and so THE default — preselected), or scheduled off
 * (listed but disabled, nothing preselected, the window's message shown).
 */

type Model = { id: string; name: string };

const ALWAYS_ON = { state: 'always-on', message: null, resumesAt: null, closesAt: null };

const CLAUDE_HAIKU: Model = { id: 'us.anthropic.claude-haiku-5-5', name: 'Claude Haiku 5.5' };

/** The Platform model (Amazon Bedrock), available — the picker preselects it. */
export function platformModelAvailable(model: Model = CLAUDE_HAIKU) {
  return {
    providers: [{ id: 'platform-bedrock', name: 'Platform model (Amazon Bedrock)', models: [model] }],
    default: { provider: 'platform-bedrock', model: model.id, window: ALWAYS_ON },
    window: ALWAYS_ON,
  };
}

/** The Platform model outside its window: listed, no default. */
export function platformModelScheduledOff(message: string, resumesAt: string, model: Model = CLAUDE_HAIKU) {
  return {
    providers: [{ id: 'platform-bedrock', name: 'Platform model (Amazon Bedrock)', models: [model] }],
    default: null,
    window: { state: 'closed', message, resumesAt, closesAt: null },
  };
}
