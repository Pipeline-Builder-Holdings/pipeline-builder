// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Which model serves an AI request, on whose credential.
 *
 *  - The PLATFORM MODEL is the deployment's one model, of the backend the operator
 *    chose (`PLATFORM_MODEL_BACKEND`): `platform-bedrock` (the deployment's IAM role,
 *    models exactly `AI_BEDROCK_PROFILES`) or `openai-compatible` (the self-hosted
 *    endpoint). It is metered as `keySource: 'platform'` and kept to its schedule
 *    window. Only it is registered in a service.
 *  - BYOK providers (the catalog: Anthropic, OpenAI, Google, xAI, Amazon Bedrock)
 *    serve only on a customer's key — the request's, or the org's saved one.
 *    BYOK Amazon Bedrock (`amazon-bedrock`) is a different provider id from the
 *    Platform model on Bedrock, and its factory can never fall back to AWS credentials.
 *  - The CLI (no service start-up) also registers env-key providers, as before.
 */

import { createAmazonBedrock } from '@ai-sdk/amazon-bedrock';
import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { createXai } from '@ai-sdk/xai';
import { fromNodeProviderChain } from '@aws-sdk/credential-providers';
import {
  AI_PROVIDER_CATALOG,
  AI_PROVIDER_ENV_VARS,
  AIConfigurationError,
  AIProviderRequiredError,
  AMAZON_BEDROCK_PROVIDER_ID,
  ErrorCode,
  OPENAI_COMPATIBLE_PROVIDER_ID,
  PLATFORM_BEDROCK_PROVIDER_ID,
  PlatformModelScheduledOffError,
  bedrockKeyProblem,
  bedrockModelRegions,
  bedrockProfileFor,
  envStr,
  getAIProviderModels,
  getServiceAuthHeader,
  serviceIdentity,
  getOpenAICompatibleProvider,
  isPlatformProviderId,
  type AIModelInfo,
  type AIProviderInfo,
  type AiKeySource,
  type PlatformProviderId,
} from '@pipeline-builder/api-core';
import type { LanguageModel } from 'ai';
import { aiCoreConfig, aiCoreServiceMode, platformBedrockProfiles, type PlatformModelBackend } from './config.js';
import {
  PLATFORM_MODEL_DISABLED_MESSAGE, platformModelScheduledOff, platformModelWindow, type PlatformModelWindow,
} from './platform-model-window.js';

/** Registered provider with model factory function. */
export interface ProviderEntry {
  info: AIProviderInfo;
  createModel: (modelId: string) => LanguageModel;
}

const registry = new Map<string, ProviderEntry>();
/** The mode the registry was built in (null = not built): rebuilt if a service's start-up switched it on afterwards. */
let builtForServiceMode: boolean | null = null;

/** Key-based BYOK factories (the CLI's env keys share them). */
const KEY_FACTORIES: Record<string, (key: string) => (modelId: string) => LanguageModel> = {
  anthropic: (key) => createAnthropic({ apiKey: key }),
  openai: (key) => createOpenAI({ apiKey: key }),
  google: (key) => createGoogleGenerativeAI({ apiKey: key }),
  xai: (key) => createXai({ apiKey: key }),
};

/** A Bedrock profile id's display name: the catalog's name of its base model, else the id. */
function profileName(profile: string): string {
  const base = profile.replace(/^(?:us|eu|apac)\./, '');
  return AI_PROVIDER_CATALOG[AMAZON_BEDROCK_PROVIDER_ID]!.models.find((m) => m.id === base)?.name ?? profile;
}

/** The Platform model's models on Bedrock: exactly its profiles, in order. */
function platformBedrockModels(): AIModelInfo[] {
  return platformBedrockProfiles().map((id) => ({ id, name: profileName(id) }));
}

/** What the SDK's bearer path sends before {@link proxiedBedrock}'s fetch replaces it. Never a credential. */
const PROXY_PLACEHOLDER_KEY = 'platform-model-proxy';

/**
 * The Platform model on Bedrock through the authenticated proxy
 * (`PLATFORM_MODEL_BEDROCK_PROXY_URL`), for a pod with no AWS credentials.
 *
 * The key is given in FUNCTION form, so the SDK always takes its bearer path and
 * never SigV4; the credential provider throws as a second guard. The fetch then
 * replaces the SDK's placeholder `Authorization` with this service's own
 * short-lived service token (a fresh one per call), which the proxy verifies
 * and strips before signing the call with its own IAM role. The SDK sends
 * `POST {proxy}/model/{encodeURIComponent(profileId)}/converse` (JSON) and
 * `POST {proxy}/model/{…}/converse-stream` (AWS event-stream response).
 */
function proxiedBedrock(region: string, proxyUrl: string): (modelId: string) => LanguageModel {
  return createAmazonBedrock({
    region,
    baseURL: proxyUrl,
    apiKey: async () => PROXY_PLACEHOLDER_KEY,
    credentialProvider: () => { throw new Error('The platform model behind the Bedrock proxy never signs a request itself.'); },
    fetch: async (input, init) => {
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries((init?.headers ?? {}) as Record<string, string>)) {
        if (k.toLowerCase() !== 'authorization') headers[k] = v;
      }
      headers.Authorization = getServiceAuthHeader({ serviceName: serviceIdentity(), role: 'member' });
      return globalThis.fetch(input, { ...init, headers });
    },
  });
}

/**
 * The Platform model's entry for the chosen backend, or null when it is disabled
 * or not configured (a service refuses to start in that case).
 */
function platformEntry(): ProviderEntry | null {
  const pm = aiCoreConfig.platformModel;
  if (!pm.enabled) return null;
  if (pm.backend === 'bedrock') {
    const region = pm.awsRegion;
    const models = platformBedrockModels();
    if (!region || models.length === 0) return null;
    const info = { id: PLATFORM_BEDROCK_PROVIDER_ID, name: 'Platform model (Amazon Bedrock)', models };
    if (pm.bedrockProxyUrl) {
      const proxied = proxiedBedrock(region, pm.bedrockProxyUrl);
      return { info, createModel: (modelId) => proxied(modelId) };
    }
    // The deployment's role through the standard chain (Pod Identity, IRSA, the EC2
    // instance profile, SSO, static env keys). `apiKey: ''` keeps the SDK from
    // reading AWS_BEARER_TOKEN_BEDROCK on its own, which would replace the role.
    const provider = createAmazonBedrock({ apiKey: '', region, credentialProvider: fromNodeProviderChain() });
    return { info, createModel: (modelId) => provider(modelId) };
  }
  if (pm.backend === 'self-hosted') {
    const compat = getOpenAICompatibleProvider();
    if (!compat) return null;
    const provider = createOpenAICompatible({
      name: OPENAI_COMPATIBLE_PROVIDER_ID,
      baseURL: aiCoreConfig.openAiCompatibleBaseUrl,
      // Local servers usually ignore the key; a placeholder when none is configured.
      apiKey: aiCoreConfig.openAiCompatibleApiKey || 'not-needed',
      // Send the JSON Schema (`response_format: json_schema`) so the server
      // constrains decoding to it: a small model fails a large schema unaided.
      supportsStructuredOutputs: true,
    });
    return { info: compat, createModel: (modelId) => provider(modelId) };
  }
  return null;
}

/**
 * Build the registry: the Platform model first; then, in the CLI only, each
 * key-based provider whose env key is set. A service never registers an env key.
 */
function initRegistry(): void {
  const mode = aiCoreServiceMode();
  if (builtForServiceMode === mode) return;
  builtForServiceMode = mode;
  registry.clear();
  const platform = platformEntry();
  if (platform) registry.set(platform.info.id, platform);
  if (mode) return;
  for (const [id, info] of Object.entries(AI_PROVIDER_CATALOG)) {
    const envVar = AI_PROVIDER_ENV_VARS[id];
    const key = envVar ? envStr(envVar, '') : '';
    if (key && KEY_FACTORIES[id]) registry.set(id, { info, createModel: KEY_FACTORIES[id](key) });
  }
}

/** The providers registered here: the Platform model (and, in the CLI, env-key providers). */
export function getAvailableProviders(): AIProviderInfo[] {
  initRegistry();
  return Array.from(registry.values()).map((e) => e.info);
}

/** The self-hosted model's declared context window in tokens; undefined for every other provider. */
export function modelContextWindow(providerId: string): number | undefined {
  if (providerId !== OPENAI_COMPATIBLE_PROVIDER_ID) return undefined;
  return aiCoreConfig.openAiCompatibleContextTokens || undefined;
}

/**
 * A provider's models, whether or not it is registered: the catalog's for a BYOK
 * provider (base ids for Amazon Bedrock), the profiles for `platform-bedrock`, the
 * configured list for `openai-compatible`; empty for an unknown id. Never builds
 * the registry.
 */
export function getProviderModels(providerId: string): AIModelInfo[] {
  if (providerId === PLATFORM_BEDROCK_PROVIDER_ID) return platformBedrockModels();
  return getAIProviderModels(providerId);
}

/**
 * A model of a REGISTERED provider.
 *
 * @throws AIConfigurationError — 500 when the provider is not configured here, 400 for a model it does not offer
 */
export function resolveModel(providerId: string, modelId: string): LanguageModel {
  initRegistry();
  const entry = registry.get(providerId);
  if (!entry) {
    throw new AIConfigurationError(`AI provider "${providerId}" is not configured here.`, 500, ErrorCode.INTERNAL_ERROR);
  }
  if (!entry.info.models.some((m) => m.id === modelId)) {
    const available = entry.info.models.map((m) => m.id).join(', ');
    throw new AIConfigurationError(`Model "${modelId}" is not available for provider "${providerId}". Available models: ${available}`, 400, ErrorCode.VALIDATION_ERROR);
  }
  return entry.createModel(modelId);
}

const invalid = (message: string): AIConfigurationError => new AIConfigurationError(message, 400, ErrorCode.VALIDATION_ERROR);

/**
 * BYOK Amazon Bedrock on a customer's long-term key, in `region`. The key is handed
 * over in FUNCTION form, so the SDK always signs with it (bearer) and never with
 * SigV4; the function and the credential provider both throw, so nothing can fall
 * back to the deployment's AWS credentials. The model id stays the base id; the
 * region's inference profile is what is called.
 */
function byokBedrockModel(modelId: string, apiKey: string, region: string | undefined): LanguageModel {
  const problem = bedrockKeyProblem(apiKey);
  if (problem) throw invalid(problem);
  if (!region) throw invalid('An Amazon Bedrock API key needs a region to call it in.');
  const profile = bedrockProfileFor(modelId, region);
  if (!profile) {
    throw invalid(`Amazon Bedrock does not offer "${modelId}" in ${region} here. Regions for it: ${bedrockModelRegions(modelId).join(', ') || 'none'}.`);
  }
  const provider = createAmazonBedrock({
    apiKey: async () => {
      if (!apiKey.trim()) throw new Error('An Amazon Bedrock API key is required.');
      return apiKey;
    },
    region,
    baseURL: `https://bedrock-runtime.${region}.amazonaws.com`,
    credentialProvider: () => { throw new Error('BYOK Amazon Bedrock never uses AWS credentials; it signs with the customer\'s API key only.'); },
  });
  return provider(profile);
}

/**
 * A model on a CUSTOMER's key (a request's own, or an org's saved one), never cached.
 *
 * @param region - The AWS region; required for Amazon Bedrock, ignored by every other provider
 * @throws AIConfigurationError (400) — unknown provider/model, a Platform model id (no key accepted),
 *   a Bedrock key that is blank, short-term or malformed, or a Bedrock region the catalog does not offer
 */
export function createModelWithKey(providerId: string, modelId: string, apiKey: string, region?: string): LanguageModel {
  if (isPlatformProviderId(providerId)) {
    throw invalid(`AI provider "${providerId}" is the platform's own model and does not accept an API key. Choose a provider for your own key, or omit the key to use the platform model.`);
  }
  const models = getAIProviderModels(providerId);
  if (models.length === 0) {
    throw invalid(`Unknown AI provider "${providerId}". Supported: ${Object.keys(AI_PROVIDER_CATALOG).join(', ')}`);
  }
  if (!models.some((m) => m.id === modelId)) {
    throw invalid(`Model "${modelId}" is not available for provider "${providerId}". Available: ${models.map((m) => m.id).join(', ')}`);
  }
  if (providerId === AMAZON_BEDROCK_PROVIDER_ID) return byokBedrockModel(modelId, apiKey, region);
  const factory = KEY_FACTORIES[providerId];
  if (!factory) throw invalid(`Unsupported AI provider "${providerId}"`);
  return factory(apiKey)(modelId);
}

/** What a caller asked for; every field optional (see {@link resolveModelSelection}). */
export interface ModelSelection {
  provider?: string;
  model?: string;
  /** A request's own key — billed to it, never to the platform. */
  apiKey?: string;
  /** The AWS region of an Amazon Bedrock key (request body `providerRegion`, or the org's saved region). */
  region?: string;
}

/** A resolved model plus who serves it. */
export interface ResolvedModelSelection {
  model: LanguageModel;
  provider: string;
  /** The model id as selected (for BYOK Bedrock the BASE id; the profile is internal to the model). */
  modelId: string;
  /** Whose key pays (api-core `AI_KEY_SOURCES`): `platform` exactly when the Platform model serves (in a service). */
  keySource: AiKeySource;
}

/** The Platform model as clients see it when it can serve (`GET …/providers` → `default`). */
export interface PlatformDefault {
  provider: PlatformProviderId;
  /** Its default model: the first profile / OPENAI_COMPATIBLE_MODELS entry. */
  model: string;
  backend: PlatformModelBackend;
  /** `always-on`, or `open` with `closesAt`. */
  window: PlatformModelWindow;
}

/** The registered Platform model entry, or undefined. */
function registeredPlatform(): ProviderEntry | undefined {
  initRegistry();
  for (const entry of registry.values()) if (isPlatformProviderId(entry.info.id)) return entry;
  return undefined;
}

/**
 * The Platform model as the default a picker selects, or null when there is none
 * right now — disabled, outside its window, or not configured (then a
 * picker starts empty and a request must name a provider). Read
 * {@link platformModelWindow} for the reason and the instants.
 */
export function platformDefault(now: Date = new Date()): PlatformDefault | null {
  const entry = registeredPlatform();
  const backend = aiCoreConfig.platformModel.backend;
  const model = entry?.info.models[0]?.id;
  if (!entry || !backend || !model) return null;
  const window = platformModelWindow(now);
  if (window.state !== 'always-on' && window.state !== 'open') return null;
  return { provider: entry.info.id as PlatformProviderId, model, backend, window };
}

export { platformModelWindow };

/**
 * The Platform model for a request, enforcing its window. A named model must be
 * one it offers.
 *
 * @throws AIProviderRequiredError (409) when it is disabled (service), or — for an
 *   UNNAMED request — outside its window
 * @throws PlatformModelScheduledOffError (503) when NAMED outside its window
 */
function platformSelection(named: { provider: string; model?: string } | undefined, now: Date): ResolvedModelSelection {
  const pm = aiCoreConfig.platformModel;
  if (!pm.enabled) throw new AIProviderRequiredError(PLATFORM_MODEL_DISABLED_MESSAGE);
  const entry = registeredPlatform();
  if (!entry) {
    throw new AIConfigurationError('The platform model is enabled but not configured (PLATFORM_MODEL_BACKEND and its settings). An operator must fix it.', 500, ErrorCode.INTERNAL_ERROR);
  }
  if (named && named.provider !== entry.info.id) {
    throw new AIConfigurationError(`AI provider "${named.provider}" is not this deployment's platform model ("${entry.info.id}").`, 400, ErrorCode.VALIDATION_ERROR);
  }
  const off = platformModelScheduledOff(now);
  if (off) {
    if (named) throw new PlatformModelScheduledOffError(off.sentence, off.resumesAt);
    throw new AIProviderRequiredError(off.providerRequired, { resumesAt: off.resumesAt });
  }
  const modelId = named?.model ?? entry.info.models[0]?.id;
  if (!modelId) throw new AIConfigurationError('The platform model has no models configured.', 500, ErrorCode.INTERNAL_ERROR);
  return { model: resolveModel(entry.info.id, modelId), provider: entry.info.id, modelId, keySource: 'platform' };
}

/**
 * Resolve the model for a request. Runs BEFORE any quota reservation, so
 * a refusal here never spends a unit.
 *  - no provider → the Platform model; when it is unavailable a 409
 *    `AI_PROVIDER_REQUIRED` (in the CLI: the first registered provider);
 *  - `model` or `apiKey` without a provider → 400;
 *  - a provider with `apiKey` → that key (`request`), never affected by the window;
 *  - a Platform model id → the Platform model, 503 `PLATFORM_MODEL_SCHEDULED_OFF`
 *    outside its window;
 *  - a BYOK provider without a key → 400 asking for one (the CLI: its env key).
 *
 * @param now - Injectable clock for the window.
 */
export function resolveModelSelection(selection: ModelSelection, now: Date = new Date()): ResolvedModelSelection {
  const { provider, model, apiKey, region } = selection;
  if (!provider) {
    if (model) throw invalid('A `model` was supplied without a `provider` — specify both, or neither.');
    if (apiKey) throw invalid('An `apiKey` was supplied without a `provider` — name the provider the key belongs to.');
    if (aiCoreServiceMode() || aiCoreConfig.platformModel.enabled) return platformSelection(undefined, now);
    const first = getAvailableProviders()[0];
    const firstModel = first?.models[0]?.id;
    if (!first || !firstModel) {
      throw new AIConfigurationError('AI is not configured: no provider API key is set and the platform model is not enabled.', 500, ErrorCode.INTERNAL_ERROR);
    }
    return { model: resolveModel(first.id, firstModel), provider: first.id, modelId: firstModel, keySource: 'platform' };
  }

  if (apiKey) {
    const modelId = model ?? getAIProviderModels(provider)[0]?.id ?? '';
    return { model: createModelWithKey(provider, modelId, apiKey, region), provider, modelId, keySource: 'request' };
  }

  if (isPlatformProviderId(provider)) {
    if (aiCoreServiceMode() || aiCoreConfig.platformModel.enabled) return platformSelection({ provider, model }, now);
  }

  if (aiCoreServiceMode() && Object.hasOwn(AI_PROVIDER_CATALOG, provider)) {
    throw invalid(`AI provider "${provider}" needs an API key: save one in Settings > AI Providers, or send your own with the request.`);
  }
  if (provider === AMAZON_BEDROCK_PROVIDER_ID) {
    throw invalid('Amazon Bedrock needs an API key and a region: save them in Settings > AI Providers, or send your own with the request.');
  }
  const modelId = model ?? getProviderModels(provider)[0]?.id;
  if (!modelId) throw new AIConfigurationError(`AI provider "${provider}" has no configured models.`, 500, ErrorCode.INTERNAL_ERROR);
  return { model: resolveModel(provider, modelId), provider, modelId, keySource: 'platform' };
}
