// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * @module lib/ai-constants
 * @description Shared AI provider constants for frontend components.
 *
 * The AI pickers' wire types and labels. The provider and model catalog itself
 * is api-core's `AI_PROVIDER_CATALOG` (the browser-safe `ai-catalog` subpath),
 * read directly — never restated here.
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

// The model shape is api-core's, so the server and the client cannot drift.
import {
  AI_PROVIDER_NAMES, AMAZON_BEDROCK_PROVIDER_ID, isPlatformProviderId,
  type AIModelInfo, type PlatformProviderId,
} from '@pipeline-builder/api-core/ai-catalog';

/** A schedule's state (ai-core `schedule-window.ts`; kept identical by wire-type-drift). */
type ScheduleWindowState =
  /** No schedule: available at all times. */
  | 'always-on'
  /** Inside the window: available until `closesAt`. */
  | 'open'
  /** Outside the window: back at `resumesAt`. */
  | 'closed';

/** A schedule's window as clients see it. */
interface ScheduleWindow {
  state: ScheduleWindowState;
  /** `closed`: the sentence for the user; null otherwise. */
  message: string | null;
  /** `closed`: the instant it opens again (ISO 8601, UTC). Null otherwise. */
  resumesAt: string | null;
  /** `open`: the instant it closes (ISO 8601, UTC). Null otherwise. */
  closesAt: string | null;
}

/** Where the Platform model stands: `disabled` (the platform has no model of its own), else its schedule's state. */
type PlatformModelWindowState = 'disabled' | ScheduleWindow['state'];

/**
 * The Platform model's schedule window, as every service's `GET …/providers`
 * reports it (ai-core `platformModelWindow()`). `message` is also set for
 * `disabled`.
 */
export interface PlatformModelWindow extends Omit<ScheduleWindow, 'state'> {
  state: PlatformModelWindowState;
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

/** Display names by BYOK provider id (the catalog's), for surfaces that name a provider. */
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
