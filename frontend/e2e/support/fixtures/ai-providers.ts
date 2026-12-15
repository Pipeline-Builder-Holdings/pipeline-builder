// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `GET …/providers` bodies for the AI journeys (plan v4 §4b): the Platform
 * model available (and so THE default — preselected), or scheduled off
 * (listed but disabled, nothing preselected, the window's message shown).
 */

type Model = { id: string; name: string };

const ALWAYS_ON = { state: 'always-on', message: null, resumesAt: null, closesAt: null };

/** The self-hosted Platform model, available — the picker preselects it. */
export function platformModelAvailable(model: Model = { id: 'qwen2.5:7b-instruct', name: 'Qwen 2.5 7B Instruct' }) {
  return {
    providers: [{ id: 'openai-compatible', name: 'Platform model (self-hosted)', models: [model] }],
    default: { provider: 'openai-compatible', model: model.id, backend: 'self-hosted', window: ALWAYS_ON },
    window: ALWAYS_ON,
  };
}

/** The self-hosted Platform model outside its window: no default. */
export function platformModelScheduledOff(message: string, resumesAt: string, model: Model = { id: 'qwen2.5:7b-instruct', name: 'Qwen 2.5 7B Instruct' }) {
  return {
    providers: [{ id: 'openai-compatible', name: 'Platform model (self-hosted)', models: [model] }],
    default: null,
    window: { state: 'closed', message, resumesAt, closesAt: null },
  };
}
