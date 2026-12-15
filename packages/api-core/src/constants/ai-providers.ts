// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { AI_PROVIDER_CATALOG, type AIModelInfo } from '../types/ai-catalog.js';

// The catalog itself is data-only and lives in `types/ai-catalog.ts` (the
// browser-safe `./ai-catalog` subpath); re-exported here so server code keeps one
// import site for everything AI-provider (and the AI draft / usage-report catalogs).
export * from '../types/ai-catalog.js';

/**
 * Environment variable names for each key-based provider's API key — read by the
 * CLI (pipeline-manager) only: a SERVICE never registers a provider from an env
 * key (only the Platform model), and refuses to start with one set, whether or
 * not the Platform model is enabled ({@link PLATFORM_ENV_KEY_VARS}). Amazon Bedrock has no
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
 * Every platform-level cloud key a service refuses to start with (whether or not
 * the Platform model is enabled): each would be a second, unmetered, unchosen way to
 * serve tenants' data. `AWS_BEARER_TOKEN_BEDROCK` is read by the Bedrock SDK on
 * its own and would replace the deployment's IAM role.
 */
export const PLATFORM_ENV_KEY_VARS: readonly string[] = [...Object.values(AI_PROVIDER_ENV_VARS), 'AWS_BEARER_TOKEN_BEDROCK'];

// Helpers

/**
 * Get the model list for a given provider ID.
 *
 * @param providerId - Provider identifier (e.g. "anthropic")
 * @returns Array of models, or empty array if the provider is unknown
 */
export function getAIProviderModels(providerId: string): AIModelInfo[] {
  return AI_PROVIDER_CATALOG[providerId]?.models ?? [];
}
