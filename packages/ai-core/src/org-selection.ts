// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Org-aware model selection: which provider, model and KEY serve an AI request made
 * on behalf of an organization.
 *
 *  - NO provider named → the Platform model, even when the org has saved keys; when
 *    it is unavailable (disabled, or outside its window) a 409 `AI_PROVIDER_REQUIRED`.
 *    An org's saved keys are NEVER picked implicitly.
 *  - A provider named → the request's own key (`apiKey`, plus `region` for Amazon
 *    Bedrock), else the org's saved key for it (with its saved Bedrock region), else
 *    the registry (the Platform model for its own id; otherwise a 400 asking for a key).
 *
 * Never a silent downgrade: an org key that cannot be loaded FAILS the request
 * (`AIConfigurationError`), and an org whose administrators switched AI off is
 * refused outright (`AIDisabledError`).
 */

import {
  AI_PROVIDER_CATALOG,
  AIConfigurationError,
  ErrorCode,
  assertOrgAIEnabled,
  fetchOrgAIKey,
  isPlatformProviderId,
  type OrgAIAccess,
  type OrgAIKey,
} from '@pipeline-builder/api-core';

import { createModelWithKey, resolveModelSelection, type ModelSelection, type ResolvedModelSelection } from './provider-registry.js';

/** What a caller asked for, on behalf of an org. */
export interface OrgModelSelection extends ModelSelection {
  /** The AUTHENTICATED org the call is made for (never a model- or body-supplied id). */
  orgId: string;
}

/** Injected for tests; default to the platform-backed client in api-core. */
export interface OrgSelectionDeps {
  assertEnabled?: (orgId: string) => Promise<OrgAIAccess>;
  /** The org's saved key for a provider, with its saved Amazon Bedrock region. */
  fetchKey?: (orgId: string, provider: string) => Promise<OrgAIKey>;
}

/**
 * Resolve the model for an org's AI request (see the module comment). Call BEFORE
 * any quota reservation: a refusal here spends nothing.
 *
 * @param now - Injectable clock for the Platform model's window.
 * @throws AIDisabledError (403) when the org switched AI off
 * @throws AIProviderRequiredError (409) for no provider while the Platform model is unavailable
 * @throws PlatformModelScheduledOffError (503) for the Platform model, named, outside its window
 * @throws AIConfigurationError when a key cannot be loaded or the selection is invalid
 */
export async function resolveOrgModelSelection(
  selection: OrgModelSelection,
  deps: OrgSelectionDeps = {},
  now?: Date,
): Promise<ResolvedModelSelection> {
  const { orgId, provider, model, apiKey, region } = selection;
  const access = await (deps.assertEnabled ?? assertOrgAIEnabled)(orgId);

  if (apiKey) {
    if (!provider) {
      throw new AIConfigurationError('An `apiKey` was supplied without a `provider` — name the provider the key belongs to.', 400, ErrorCode.VALIDATION_ERROR);
    }
    return resolveModelSelection({ provider, model, apiKey, region }, now);
  }
  if (model && !provider) {
    throw new AIConfigurationError('A `model` was supplied without a `provider` — specify both, or neither.', 400, ErrorCode.VALIDATION_ERROR);
  }
  // No provider: the Platform model or its 409 — never an org key picked for the caller.
  if (!provider) return resolveModelSelection({}, now);

  if (!isPlatformProviderId(provider) && Object.hasOwn(AI_PROVIDER_CATALOG, provider) && access.providers.includes(provider)) {
    // A catalog provider always has a default model.
    const modelId = model ?? AI_PROVIDER_CATALOG[provider]!.models[0]!.id;
    // Throws (no platform fallback) when the key cannot be loaded.
    const key = await (deps.fetchKey ?? fetchOrgAIKey)(orgId, provider);
    // An org key is called in the region its admins saved with it (data
    // residency): a request's region never moves it.
    return { model: createModelWithKey(provider, modelId, key.apiKey, key.region), provider, modelId, keySource: 'org' };
  }
  return resolveModelSelection({ provider, model, region }, now);
}
