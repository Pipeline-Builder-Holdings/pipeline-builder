// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { AI_PROVIDER_CATALOG, OPENAI_COMPATIBLE_PROVIDER_ID, type AIModelInfo, type AIProviderInfo } from '../types/ai-catalog.js';
import { envStr } from '../utils/env.js';

// The catalog itself is data-only and lives in `types/ai-catalog.ts` (the
// browser-safe `./ai-catalog` subpath); re-exported here so server code keeps one
// import site for everything AI-provider (and the AI draft / usage-report catalogs).
export * from '../types/ai-catalog.js';

/**
 * Environment variable names for each key-based provider's API key — read by the
 * CLI (pipeline-manager) only: a SERVICE never registers a provider from an env
 * key (only the Platform model), and refuses to start with one set beside an
 * enabled Platform model ({@link PLATFORM_ENV_KEY_VARS}). Amazon Bedrock has no
 * entry: BYOK Bedrock takes a customer's key per request, and the Platform model
 * on Bedrock uses the deployment's IAM role.
 */
export const AI_PROVIDER_ENV_VARS: Record<string, string> = {
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  google: 'GOOGLE_GENERATIVE_AI_API_KEY',
  xai: 'XAI_API_KEY',
};

/**
 * Every platform-level cloud key a service refuses to start with while the
 * Platform model is enabled: each would be a second, unmetered, unchosen way to
 * serve tenants' data. `AWS_BEARER_TOKEN_BEDROCK` is read by the Bedrock SDK on
 * its own and would replace the deployment's IAM role.
 */
export const PLATFORM_ENV_KEY_VARS: readonly string[] = [...Object.values(AI_PROVIDER_ENV_VARS), 'AWS_BEARER_TOKEN_BEDROCK'];

/**
 * Parse a `id[|Display Name][,id2[|Name2]]` env string into model metadata. The
 * id/name separator is `|` (NOT `:`) because model ids commonly contain colons —
 * e.g. Ollama tags (`qwen2.5-coder:7b`) and Bedrock inference profiles.
 */
function parseModelList(raw: string): AIModelInfo[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry) => {
      const idx = entry.indexOf('|');
      const id = (idx === -1 ? entry : entry.slice(0, idx)).trim();
      const name = (idx === -1 ? '' : entry.slice(idx + 1)).trim() || id;
      return { id, name };
    })
    .filter((m) => m.id.length > 0);
}

/**
 * Resolve the OpenAI-compatible (self-hosted Platform model) provider from env, or `null`
 * when no endpoint is configured. Enabled by `OPENAI_COMPATIBLE_BASE_URL`; the model
 * list comes from `OPENAI_COMPATIBLE_MODELS` (comma list of `id[|Display Name]`),
 * defaulting to a generic `local` id. The display
 * name is overridable via `OPENAI_COMPATIBLE_NAME`.
 *
 * @returns Provider info for the configured local endpoint, or null if unset
 */
export function getOpenAICompatibleProvider(): AIProviderInfo | null {
  const baseURL = envStr('OPENAI_COMPATIBLE_BASE_URL', '').trim();
  if (!baseURL) return null;
  const raw = envStr('OPENAI_COMPATIBLE_MODELS', 'local|Platform model');
  const models = parseModelList(raw);
  return {
    id: OPENAI_COMPATIBLE_PROVIDER_ID,
    name: envStr('OPENAI_COMPATIBLE_NAME', 'Platform model (self-hosted)'),
    models: models.length > 0 ? models : [{ id: 'local', name: 'Platform model' }],
  };
}

// Helpers

/**
 * Get the model list for a given provider ID.
 *
 * @param providerId - Provider identifier (e.g. "anthropic")
 * @returns Array of models, or empty array if the provider is unknown
 */
export function getAIProviderModels(providerId: string): AIModelInfo[] {
  if (providerId === OPENAI_COMPATIBLE_PROVIDER_ID) {
    return getOpenAICompatibleProvider()?.models ?? [];
  }
  return AI_PROVIDER_CATALOG[providerId]?.models ?? [];
}
