// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * @module lib/ai-constants
 * @description Shared AI provider constants for frontend components.
 *
 * AIPluginBuilderTab and other AI surfaces use these for provider display
 * names and org-level model catalogs.
 * This is the frontend counterpart to the backend's `AI_PROVIDER_CATALOG`
 * in api-core.
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

// Re-exported from api-core so the server and the client cannot drift: this
// was a second, identical declaration of a shape that crosses the wire.
import {
  AI_PROVIDER_MODELS, AI_PROVIDER_NAMES, AMAZON_BEDROCK_PROVIDER_ID, isPlatformProviderId,
  type AIModelInfo, type PlatformProviderId,
} from '@pipeline-builder/api-core/ai-catalog';
export type { AIModelInfo };

/**
 * The Platform model's schedule window, as every service's `GET …/providers`
 * reports it (ai-core `platformModelWindow()`):
 *  - `disabled`  — the platform has no model of its own (`PLATFORM_MODEL_ENABLED=false`);
 *  - `always-on` — enabled with no schedule;
 *  - `open`      — inside the window, until `closesAt`;
 *  - `closed`    — outside it, back at `resumesAt`; `message` says so.
 */
type PlatformModelWindowState = 'disabled' | 'always-on' | 'open' | 'closed';

/** See {@link PlatformModelWindowState}. Kept identical to ai-core's (wire-type-drift). */
export interface PlatformModelWindow {
  state: PlatformModelWindowState;
  /** A sentence for the user when the model cannot serve (`disabled`, `closed`); null otherwise. */
  message: string | null;
  /** ISO time the window opens again (closed only). */
  resumesAt: string | null;
  /** ISO time the window closes (open only). */
  closesAt: string | null;
}

/**
 * The Platform model as the default a request naming no provider is served by
 * (ai-core `platformDefault()`). Null on `GET …/providers` whenever the
 * Platform model cannot serve — disabled, outside its window, or not configured —
 * and then there is NO default: the user must choose a provider and key.
 */
export interface PlatformDefault {
  provider: PlatformProviderId;
  model: string;
  window: PlatformModelWindow;
}

/** `GET /pipelines/providers`, `/plugins/providers` and `/ask-agent/providers`. */
export interface AIProvidersResponseData {
  providers: Array<{ id: string; name: string; models: Array<{ id: string; name: string }> }>;
  default: PlatformDefault | null;
  window: PlatformModelWindow;
}

/**
 * Provider info as seen by frontend components. `source` says what serves it:
 *  - `platform` — the single "Platform model" entry (see {@link PLATFORM_MODEL_NAME}),
 *    the deployment's own model; no key;
 *  - `org`      — a BYOK provider the organization saved a key for;
 *  - `none`     — a BYOK provider that needs the user's own key.
 */
export interface AIProviderInfo {
  id: string;
  name: string;
  source: 'platform' | 'org' | 'none';
  models: AIModelInfo[];
  /**
   * Listed but unable to serve, and why: the Platform model outside its window
   * (the window's message). Never selected by default; the picker shows it disabled.
   */
  unavailable?: string;
  /** The region saved with the organization's Amazon Bedrock key (`org` Bedrock only). */
  orgRegion?: string;
}

/**
 * Display name of the single "Platform model" entry every picker leads with: the
 * deployment's own model (Amazon Bedrock on the deployment's role), id
 * `platform-bedrock`, drafted on by the service the surface calls.
 */
export const PLATFORM_MODEL_NAME = 'Platform model';

/** True for the Amazon Bedrock BYOK provider, whose own key also needs a region. */
export function isBedrockByok(providerId: string): boolean {
  return providerId === AMAZON_BEDROCK_PROVIDER_ID;
}

/**
 * Whether a per-request API key ("use your own key") means anything for this
 * provider — the one test every key field and every request that forwards a
 * key reads. True for every BYOK catalog provider, Amazon Bedrock included.
 *
 * False for:
 *  - the Platform model id (`platform-bedrock`): the deployment's own model,
 *    which never accepts a key — a key the user typed for some vendor must
 *    never be forwarded to it;
 *  - no provider at all.
 */
export function acceptsApiKey(providerId: string): boolean {
  return !!providerId && !isPlatformProviderId(providerId);
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/**
 * Standard model lists for all known providers.
 *
 * When a provider is configured via organization settings (not server env vars),
 * the backend doesn't return a model list. This catalog provides the models
 * so the frontend can still offer model selection. Also used as the fallback
 * catalog when providers aren't configured (source: 'none').
 *
 * DERIVED from api-core's catalog (the browser-safe `ai-catalog` subpath), never
 * restated here: a second copy is how the picker came to offer model ids the
 * backend's registry no longer accepted.
 */
export const ORG_PROVIDER_MODELS: Record<string, AIModelInfo[]> = AI_PROVIDER_MODELS;

/**
 * Display names for AI provider IDs.
 * Used when constructing org-level or unconfigured provider entries.
 */
export { AI_PROVIDER_NAMES };

/**
 * Returns a display label for a provider's source/configuration status: the
 * Platform model is "default" (or "unavailable" outside its window), a BYOK
 * provider "org key saved" or "key required".
 */
export function getProviderSourceLabel(provider: AIProviderInfo): string {
  if (provider.unavailable) return 'unavailable';
  if (provider.source === 'platform') return 'default';
  return provider.source === 'org' ? orgKeyLabel(provider.orgRegion) : 'key required';
}

/** "Org key", or "Org key · us-east-1" for a saved Amazon Bedrock key (its region). */
export function orgKeyLabel(region?: string): string {
  return region ? `Org key · ${region}` : 'Org key';
}
