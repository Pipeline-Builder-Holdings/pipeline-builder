// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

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
  isKeylessProviderId,
  OPENAI_COMPATIBLE_PROVIDER_ID,
  getAIProviderModels,
  getOpenAICompatibleProvider,
  AIConfigurationError,
  ErrorCode,
  type AIProviderInfo,
  type AIModelInfo,
  envStr,
  createLogger,
  type AiKeySource,
} from '@pipeline-builder/api-core';
import type { LanguageModel } from 'ai';
import { aiCoreConfig, withinFailoverPin } from './config.js';

const logger = createLogger('ai-core');

// Provider Registry

/** Registered provider with model factory function. */
export interface ProviderEntry {
  info: AIProviderInfo;
  createModel: (modelId: string) => LanguageModel;
}

const registry = new Map<string, ProviderEntry>();
let initialized = false;

// Provider → model-factory map. `key` is optional so keyless providers (Bedrock,
// via the runtime IAM role) and key-based providers share one signature. Declared
// once and consumed by BOTH initRegistry and createModelWithKey.
const PROVIDER_FACTORIES: Record<string, (key?: string) => (modelId: string) => LanguageModel> = {
  'anthropic': (key) => createAnthropic({ apiKey: key }),
  'openai': (key) => createOpenAI({ apiKey: key }),
  'google': (key) => createGoogleGenerativeAI({ apiKey: key }),
  'xai': (key) => createXai({ apiKey: key }),
  // Bedrock authenticates with the RUNTIME's IAM role, and the ai-sdk provider
  // does NOT walk the AWS credential chain on its own — bare `createAmazonBedrock()`
  // reads only `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY` and otherwise throws
  // "AWS SigV4 authentication requires AWS credentials" at call time. Handing it
  // the standard chain resolves EKS Pod Identity, IRSA, ECS task roles, the EC2
  // instance profile, SSO and static env keys — i.e. every way this platform is
  // actually deployed. Built once per factory call; the chain caches internally
  // and refreshes expiring role credentials on its own.
  'amazon-bedrock': () => createAmazonBedrock({ credentialProvider: fromNodeProviderChain() }),
  // Self-hosted OpenAI-compatible endpoint (Docker model image / Ollama / vLLM).
  // The endpoint is deployment-defined via OPENAI_COMPATIBLE_BASE_URL; local servers
  // usually ignore the key, so a placeholder is sent when none is configured.
  [OPENAI_COMPATIBLE_PROVIDER_ID]: (key) => {
    const baseURL = aiCoreConfig.openAiCompatibleBaseUrl;
    if (!baseURL) {
      throw new AIConfigurationError('OPENAI_COMPATIBLE_BASE_URL is not set; cannot build the local (OpenAI-compatible) provider.', 500, ErrorCode.INTERNAL_ERROR);
    }
    const provider = createOpenAICompatible({
      name: OPENAI_COMPATIBLE_PROVIDER_ID,
      baseURL,
      apiKey: key || aiCoreConfig.openAiCompatibleApiKey || 'not-needed',
      // Send the JSON Schema (`response_format: json_schema`) for Output.object /
      // generateObject, so the server constrains decoding to it. Without this the
      // SDK sends bare `json_object` and a small self-hosted model must follow a
      // large schema unaided: every AI draft (pipeline/plugin generation behind
      // Ask's propose_* tools) failed "response did not match schema" on
      // qwen2.5 7B, and passed with it. Ollama, vLLM and llama.cpp all honour it.
      supportsStructuredOutputs: true,
    });
    return (modelId: string) => provider(modelId);
  },
};

/**
 * Whether the runtime has an AWS credential SOURCE the provider chain can
 * actually resolve.
 *
 * A configured region is NOT such a signal: every deploy target sets
 * `AWS_REGION` (it is needed for pipeline synthesis), including minikube and
 * docker-compose, where nothing grants the pod AWS credentials. Gating Bedrock
 * on the region alone would advertise it on local installs as the ONLY
 * provider, `resolveModelSelection` would pick it as the default, and every Ask
 * turn would die with "Could not load credentials from any providers" — an
 * error about AWS that has nothing to do with what the user asked.
 *
 * Each check below corresponds to a way `fromNodeProviderChain()` can succeed:
 *   - static keys in the environment;
 *   - EKS Pod Identity / ECS task role (the agent injects a credentials URI);
 *   - IRSA (a projected web-identity token file);
 *   - a shared-config profile, for a developer running against real AWS.
 *
 * The EC2 instance profile is the one case with NO environment marker — its
 * credentials come from IMDS at call time — so it takes the explicit
 * `BEDROCK_ENABLED=true` opt-in rather than being guessed at.
 */
function awsCredentialSourceConfigured(): boolean {
  return !!(
    process.env.AWS_ACCESS_KEY_ID
    || process.env.AWS_CONTAINER_CREDENTIALS_FULL_URI
    || process.env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI
    || process.env.AWS_WEB_IDENTITY_TOKEN_FILE
    || process.env.AWS_PROFILE
    || aiCoreConfig.bedrockEnabled
  );
}

/**
 * Whether a keyless provider (Bedrock) should be advertised. It authenticates
 * with the runtime's IAM role rather than an API key, so it needs BOTH a region
 * to call and a resolvable credential source — see
 * {@link awsCredentialSourceConfigured} for why the region alone is not enough.
 */
function keylessProviderAvailable(): boolean {
  return envStr('AWS_REGION', envStr('AWS_DEFAULT_REGION', '')) !== ''
    && bedrockOptedIn()
    && awsCredentialSourceConfigured();
}

/**
 * Whether the operator chose Bedrock: `AI_BEDROCK_PROFILES` (the granted profiles) or
 * `BEDROCK_ENABLED`. Required on top of a credential source, because holding AWS
 * credentials is NOT a choice of AI provider: on EKS a service gets a Pod Identity
 * role for unrelated grants (KMS secret encryption, SES), and Bedrock — then
 * registered ahead of the self-hosted model — became every picker's choice and every
 * default request's provider, and its calls failed with AccessDenied on a role that
 * was never granted Bedrock.
 */
function bedrockOptedIn(): boolean {
  return aiCoreConfig.bedrockEnabled || aiCoreConfig.bedrockProfiles.length > 0;
}

/**
 * The provider info a keyless/key provider registers with. For Bedrock with
 * `AI_BEDROCK_PROFILES` set, exactly those profiles (in that order, catalog names
 * where known): the IAM grant covers nothing else.
 */
function registeredInfo(id: string, info: AIProviderInfo): AIProviderInfo {
  return { ...info, models: offeredModels(id, info.models) };
}

/**
 * The models a provider offers here: the catalog's, except Bedrock with
 * `AI_BEDROCK_PROFILES`, which offers exactly those profiles. Pure — it never
 * initializes the registry, so reading a model list cannot freeze the registry
 * before the environment is complete.
 */
function offeredModels(id: string, catalog: AIModelInfo[]): AIModelInfo[] {
  const profiles = id === 'amazon-bedrock' ? aiCoreConfig.bedrockProfiles : [];
  if (profiles.length === 0) return catalog;
  const byId = new Map(catalog.map((m) => [m.id, m] as const));
  return [...new Set(profiles)].map((p) => byId.get(p) ?? { id: p, name: p });
}

/**
 * Lazily initialize the provider registry from environment variables. Key-based
 * providers register only when their key is set; keyless providers (Bedrock)
 * register when an AWS region AND a resolvable credential source are configured
 * (see {@link keylessProviderAvailable}).
 */
function initRegistry(): void {
  if (initialized) return;
  initialized = true;

  // The self-hosted provider registers FIRST. Registry order decides the implicit
  // default (a request naming no provider, with no AI_DEFAULT_PROVIDER) and the
  // implicit failover chain: listed last, a deployment that had the self-hosted
  // model AND a cloud provider (an API key, or Bedrock on an AWS role) sent every
  // default request off-cluster — on every service that did not pin
  // AI_DEFAULT_PROVIDER (reporting, message, compose, minikube). In-cluster first
  // is the private choice when nobody chose.
  //
  // The OpenAI-compatible (local / self-hosted) provider is not in the static
  // catalog — its endpoint and models are deployment-defined. Register it when a
  // base URL is configured; its "is configured" signal is the base URL, not a key.
  const compat = getOpenAICompatibleProvider();
  if (compat) {
    registry.set(compat.id, {
      info: compat,
      createModel: PROVIDER_FACTORIES[OPENAI_COMPATIBLE_PROVIDER_ID](aiCoreConfig.openAiCompatibleApiKey || undefined),
    });
  }

  for (const [id, info] of Object.entries(AI_PROVIDER_CATALOG)) {
    const factory = PROVIDER_FACTORIES[id];
    if (!factory) continue;
    const envVar = AI_PROVIDER_ENV_VARS[id];
    const apiKey = envVar ? envStr(envVar, '') || undefined : undefined;
    // A keyless provider is gated SOLELY by its own availability check — never
    // by the presence of `envVar`. Bedrock's mapped env var is
    // `AWS_ACCESS_KEY_ID`, so the key path would otherwise register it whenever
    // static keys exist, skipping the region requirement and producing a
    // provider that fails at call time for want of a region.
    const usable = isKeylessProviderId(id) ? keylessProviderAvailable() : !!apiKey;
    if (usable) {
      registry.set(id, { info: registeredInfo(id, info), createModel: factory(apiKey) });
    }
  }
}

/**
 * Returns the list of providers that have API keys configured via env vars.
 *
 * @returns Array of configured provider info with model lists
 */
export function getAvailableProviders(): AIProviderInfo[] {
  initRegistry();
  return Array.from(registry.values()).map((e) => e.info);
}

/**
 * The context window, in tokens, of a provider's models — when the deployment
 * declares it. Only the self-hosted provider has one worth knowing: a local
 * server runs whatever window it was started with (Ollama's default is 2048, the
 * shipped model 8192), small enough for a generation prompt to overflow, and
 * Ollama then silently drops the prompt's HEAD — the instructions. Hosted
 * providers' windows dwarf every prompt this platform builds.
 */
export function modelContextWindow(providerId: string): number | undefined {
  if (providerId !== OPENAI_COMPATIBLE_PROVIDER_ID) return undefined;
  return aiCoreConfig.openAiCompatibleContextTokens || undefined;
}

/**
 * Returns the model list for a given provider ID (regardless of env var config).
 *
 * @param providerId - Provider identifier
 * @returns Array of models, or empty array if provider is unknown
 */
export function getProviderModels(providerId: string): AIModelInfo[] {
  // For Bedrock with AI_BEDROCK_PROFILES, the granted profiles rather than the whole
  // catalog — so "provider only" resolves to a model this deployment can call.
  return offeredModels(providerId, getAIProviderModels(providerId));
}

/**
 * Resolve a LanguageModel from the registry for a configured provider.
 *
 * @param providerId - Provider identifier
 * @param modelId - Model identifier
 * @returns LanguageModel instance
 * @throws AIConfigurationError if provider is not configured (500) or model is invalid (400)
 */
export function resolveModel(providerId: string, modelId: string): LanguageModel {
  initRegistry();
  const entry = registry.get(providerId);
  if (!entry) {
    throw new AIConfigurationError(`AI provider "${providerId}" is not configured. Set the corresponding API key environment variable.`, 500, ErrorCode.INTERNAL_ERROR);
  }
  if (!entry.info.models.some((m) => m.id === modelId)) {
    const available = entry.info.models.map((m) => m.id).join(', ');
    throw new AIConfigurationError(`Model "${modelId}" is not available for provider "${providerId}". Available models: ${available}`, 400, ErrorCode.VALIDATION_ERROR);
  }
  return entry.createModel(modelId);
}

/**
 * Create a temporary LanguageModel using a custom API key (not cached in registry).
 *
 * @param providerId - Provider identifier
 * @param modelId - Model identifier
 * @param apiKey - Custom API key
 * @returns LanguageModel instance
 * @throws AIConfigurationError (400) if provider or model is unknown
 */
export function createModelWithKey(providerId: string, modelId: string, apiKey: string): LanguageModel {
  const models = getAIProviderModels(providerId);
  if (models.length === 0) {
    throw new AIConfigurationError(`Unknown AI provider "${providerId}". Supported: ${Object.keys(AI_PROVIDER_CATALOG).join(', ')}`, 400, ErrorCode.VALIDATION_ERROR);
  }
  if (!models.some((m) => m.id === modelId)) {
    throw new AIConfigurationError(`Model "${modelId}" is not available for provider "${providerId}". Available: ${models.map((m) => m.id).join(', ')}`, 400, ErrorCode.VALIDATION_ERROR);
  }

  const factory = PROVIDER_FACTORIES[providerId];
  if (!factory) throw new AIConfigurationError(`Unsupported AI provider "${providerId}"`, 400, ErrorCode.VALIDATION_ERROR);

  // Keyless providers (Bedrock) authenticate via the RUNTIME's IAM role and have
  // no key to bring: honouring a "bring-your-own key" request there would serve
  // it on the platform's own AWS credentials — the silent BYO → platform fallback
  // `resolveModelSelection` exists to prevent. Refuse it instead.
  if (isKeylessProviderId(providerId)) {
    throw new AIConfigurationError(
      `AI provider "${providerId}" authenticates with the platform's AWS role and does not accept an API key. `
        + 'Choose a key-based provider for a bring-your-own key, or omit the key to use the platform\'s Bedrock access.',
      400,
      ErrorCode.VALIDATION_ERROR,
    );
  }
  // The OpenAI-compatible endpoint is the PLATFORM's own self-hosted server
  // (OPENAI_COMPATIBLE_BASE_URL), not an account the caller holds. Such servers
  // usually ignore the key, so honouring one would serve the request on the
  // platform's model while recording it as keySource 'request' — outside the
  // platform token budget — and would forward the caller's secret to it.
  if (providerId === OPENAI_COMPATIBLE_PROVIDER_ID) {
    throw new AIConfigurationError(
      `AI provider "${providerId}" is the platform's self-hosted model and does not accept an API key. `
        + 'Choose a key-based provider for a bring-your-own key, or omit the key to use the platform\'s local model.',
      400,
      ErrorCode.VALIDATION_ERROR,
    );
  }
  return factory(apiKey)(modelId);
}

/** What a caller asked for; every field optional (see {@link resolveModelSelection}). */
export interface ModelSelection {
  provider?: string;
  model?: string;
  /** Ephemeral bring-your-own key — the request is billed to it, never to a platform key. */
  apiKey?: string;
  /** Platform providers to try, in order, with their first model if the requested one can't be resolved. */
  fallbacks?: string[];
}

/** A resolved model plus who actually serves it. */
export interface ResolvedModelSelection {
  model: LanguageModel;
  provider: string;
  modelId: string;
  /** Whose key pays (api-core `AI_KEY_SOURCES`). Only `platform` may fail over between providers. */
  keySource: AiKeySource;
  /** Set when a fallback provider serves the request: the provider originally asked for. */
  fallbackFrom?: string;
}

/** The platform's effective default as clients see it (`GET …/providers` → `default`). */
export interface PlatformDefault {
  /** `AI_DEFAULT_PROVIDER` when set, else the registry's first provider (the self-hosted one when configured). */
  provider: string;
  /** `AI_DEFAULT_MODEL`, else the provider's first registered model; null when it has none. */
  model: string | null;
  /** Whether it can serve right now (configured here, and the model is one it offers). */
  available: boolean;
  /** True when an operator chose it (`AI_DEFAULT_PROVIDER`); false for the registry's implicit first provider. */
  configured: boolean;
}

/**
 * Why the platform default cannot serve. `message` is what a tenant may read — it names
 * only the setting, because `classifyAIError` hands an AIConfigurationError's text to
 * the caller verbatim and the provider / model / granted-profile values are the
 * deployment's business. `detail` carries those values, for the server log only.
 */
export interface PlatformDefaultProblem {
  setting: 'AI_DEFAULT_PROVIDER' | 'AI_DEFAULT_MODEL';
  message: string;
  detail: string;
}

interface EffectiveDefault {
  provider: string;
  model: string | null;
  configured: boolean;
  problem: PlatformDefaultProblem | null;
}

/**
 * The ONE resolution of the platform default, shared by what the server enforces
 * ({@link platformDefaultSelection}, {@link resolveModelSelection}) and what it reports
 * to clients ({@link platformDefault}) so the two cannot drift: `AI_DEFAULT_PROVIDER` /
 * `AI_DEFAULT_MODEL` when set (with why it cannot serve, if it cannot), else the
 * registry's first provider and its first model. `null` only when no provider is
 * available at all.
 */
function effectiveDefault(): EffectiveDefault | null {
  const provider = aiCoreConfig.defaultProvider;
  if (!provider) {
    const first = getAvailableProviders()[0];
    return first ? { provider: first.id, model: first.models[0]?.id ?? null, configured: false, problem: null } : null;
  }
  const info = getAvailableProviders().find((p) => p.id === provider);
  const wanted = aiCoreConfig.defaultModel;
  const model = wanted || info?.models[0]?.id || null;
  let problem: PlatformDefaultProblem | null = null;
  if (!info) {
    problem = {
      setting: 'AI_DEFAULT_PROVIDER',
      message: 'The platform\'s default AI provider (AI_DEFAULT_PROVIDER) is not available in this deployment. An operator must configure it or change AI_DEFAULT_PROVIDER.',
      detail: `AI_DEFAULT_PROVIDER is "${provider}", but that provider is not configured in this deployment `
        + '(no API key, no AWS role and Bedrock opt-in for a keyless provider, or no OPENAI_COMPATIBLE_BASE_URL). '
        + 'Configure it, or change AI_DEFAULT_PROVIDER.',
    };
  } else if (wanted && !info.models.some((m) => m.id === wanted)) {
    problem = {
      setting: 'AI_DEFAULT_MODEL',
      message: 'The platform\'s default AI model (AI_DEFAULT_MODEL) is not offered by its default provider. An operator must correct AI_DEFAULT_MODEL.',
      detail: `AI_DEFAULT_MODEL is "${wanted}", which provider "${provider}" does not offer (${info.models.map((m) => m.id).join(', ') || 'no models'}).`,
    };
  } else if (!model) {
    problem = {
      setting: 'AI_DEFAULT_PROVIDER',
      message: 'The platform\'s default AI provider (AI_DEFAULT_PROVIDER) has no models configured. An operator must fix it.',
      detail: `AI provider "${provider}" (AI_DEFAULT_PROVIDER) has no configured models.`,
    };
  }
  return { provider, model, configured: true, problem };
}

/**
 * The platform's EFFECTIVE default for display, never throwing: the operator's
 * `AI_DEFAULT_PROVIDER` / `AI_DEFAULT_MODEL`, else the registry's first provider
 * (`configured: false`); `null` only when no provider is available at all. A client
 * that picks a provider itself (the dashboard's AI pickers) must follow this rather
 * than its own ordering, or it routes requests to a provider the operator did not
 * choose: the server-side default applies only to requests that name none.
 */
export function platformDefault(): PlatformDefault | null {
  const d = effectiveDefault();
  return d ? { provider: d.provider, model: d.model, available: d.problem === null && d.model !== null, configured: d.configured } : null;
}

/** Why the configured platform default cannot serve, or null when it can (or none is configured). */
export function platformDefaultProblem(): PlatformDefaultProblem | null {
  return effectiveDefault()?.problem ?? null;
}

/** Details already logged, so a misconfigured default logs once per process rather than per request. */
const loggedProblems = new Set<string>();

function logProblemOnce(problem: PlatformDefaultProblem): void {
  if (loggedProblems.has(problem.detail)) return;
  loggedProblems.add(problem.detail);
  logger.warn('The platform AI default is misconfigured: requests that name no provider are refused', { setting: problem.setting, detail: problem.detail });
}

/**
 * Log a WARN at boot when the configured default cannot serve (`AI_DEFAULT_PROVIDER`
 * not available here, or `AI_DEFAULT_MODEL` not offered by it), so a misconfiguration
 * shows when the service starts rather than on the first AI request. Not a boot
 * refusal: the rest of the service works, and an explicit provider still resolves.
 * Every service using ai-core calls it once its environment is read.
 *
 * @returns the logged detail, or null when there is nothing to report
 */
export function warnOnMisconfiguredAiDefault(): string | null {
  const problem = platformDefaultProblem();
  if (!problem) return null;
  logProblemOnce(problem);
  return problem.detail;
}

/**
 * The operator's configured default (`AI_DEFAULT_PROVIDER` / `AI_DEFAULT_MODEL`) for a
 * request that names no provider, or `null` when none is configured.
 *
 * Deliberately NO fallback to another provider: a configured default that is not
 * available (its key unset, the runtime without an AWS role, the self-hosted URL
 * unset) or a model it does not list is a misconfiguration, and quietly serving the
 * request elsewhere is exactly what the setting exists to prevent — it would send
 * an organization's repository data to a provider the operator did not choose.
 *
 * @throws AIConfigurationError (500) when the configured default cannot serve — its
 *   message names only the setting; the details go to the server log
 */
export function platformDefaultSelection(): ResolvedModelSelection | null {
  const d = effectiveDefault();
  if (!d?.configured) return null;
  if (d.problem !== null || !d.model) {
    const problem = d.problem!;
    logProblemOnce(problem);
    throw new AIConfigurationError(problem.message, 500, ErrorCode.INTERNAL_ERROR);
  }
  return { model: resolveModel(d.provider, d.model), provider: d.provider, modelId: d.model, keySource: 'platform' };
}

/**
 * Resolve a LanguageModel for a request:
 * - `provider` + `model` → use them (with an optional ephemeral BYO key);
 * - `provider` only → the provider's first catalog model;
 * - `model` only → error (ambiguous — the provider is unknown);
 * - neither → the operator's default (`AI_DEFAULT_PROVIDER` / `AI_DEFAULT_MODEL`,
 *   see {@link platformDefaultSelection}) when one is configured; otherwise the
 *   first env-configured provider (a cloud key, Bedrock on an AWS role, or the
 *   local OpenAI-compatible endpoint) so AI features work out of the box.
 *
 * If the requested provider/model can't be resolved, `fallbacks` are tried in
 * order with each provider's first model — bounded by the operator's
 * `AI_FAILOVER_PROVIDERS` pin when one is set (a request can narrow where its data
 * goes, never widen it past the pin) — EXCEPT for a BYO-key request: the
 * fallbacks resolve through the platform's env-configured keys, which would
 * silently spend the platform's AI budget on a request the caller meant to bill
 * to their own key. A BYO failure is terminal.
 *
 * @throws Error when nothing resolves (the original error when fallbacks are exhausted)
 */
export function resolveModelSelection(selection: ModelSelection): ResolvedModelSelection {
  const { provider, model, apiKey, fallbacks } = selection;

  if (!provider) {
    if (model) {
      throw new AIConfigurationError('A `model` was supplied without a `provider` — specify both, or neither.', 400, ErrorCode.VALIDATION_ERROR);
    }
    if (apiKey) {
      // Never resolve a caller's key onto the platform's: it would be dropped
      // and the request served (and billed) as keySource 'platform'.
      throw new AIConfigurationError('An `apiKey` was supplied without a `provider` — name the provider the key belongs to.', 400, ErrorCode.VALIDATION_ERROR);
    }
    const operatorDefault = platformDefaultSelection();
    if (operatorDefault) return operatorDefault;
    const implicit = effectiveDefault();
    if (!implicit?.model) {
      throw new AIConfigurationError('AI is not configured: no provider API key is set and OPENAI_COMPATIBLE_BASE_URL is unset.', 500, ErrorCode.INTERNAL_ERROR);
    }
    return { model: resolveModel(implicit.provider, implicit.model), provider: implicit.provider, modelId: implicit.model, keySource: 'platform' };
  }

  try {
    const modelId = model ?? getProviderModels(provider)[0]?.id;
    if (!modelId) {
      throw new AIConfigurationError(`AI provider "${provider}" has no configured models.`, 500, ErrorCode.INTERNAL_ERROR);
    }
    const resolved = apiKey ? createModelWithKey(provider, modelId, apiKey) : resolveModel(provider, modelId);
    return { model: resolved, provider, modelId, keySource: apiKey ? 'request' : 'platform' };
  } catch (primaryError) {
    if (apiKey || !fallbacks?.length) throw primaryError;

    for (const fallbackProvider of withinFailoverPin(fallbacks)) {
      const fallbackModel = getAvailableProviders().find((p) => p.id === fallbackProvider)?.models[0]?.id;
      if (!fallbackModel) continue;
      try {
        return {
          model: resolveModel(fallbackProvider, fallbackModel),
          provider: fallbackProvider,
          modelId: fallbackModel,
          keySource: 'platform',
          fallbackFrom: provider,
        };
      } catch {
        continue;
      }
    }
    throw primaryError;
  }
}
