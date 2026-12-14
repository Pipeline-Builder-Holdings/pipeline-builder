// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * ai-core's configuration, in one typed object.
 *
 * The limits are read ONCE when this module is first evaluated (the same timing
 * as the module-level constants they replace; `AI_REQUEST_TIMEOUT_MS`,
 * `AI_MAX_OUTPUT_TOKENS` and `AI_MAX_RETRIES` remain exported as aliases).
 * The getters are read on every access: the failover chain and the provider
 * settings are consulted per call / per registry build, and tests change them
 * between cases.
 */

import { AI_PROVIDER_CATALOG, envBool, envInt, envOneOf, MAX_TIMER_MS, envList, envStr, OPENAI_COMPATIBLE_PROVIDER_ID, readConfigTree } from '@pipeline-builder/api-core';

/** Every provider id `AI_DEFAULT_PROVIDER` may name: the catalog plus the self-hosted OpenAI-compatible one. */
const DEFAULT_PROVIDER_CHOICES: readonly string[] = [...Object.keys(AI_PROVIDER_CATALOG), OPENAI_COMPATIBLE_PROVIDER_ID];

export interface AiCoreConfig {
  /** Wall-clock bound on one AI call, retries included, ms (`AI_REQUEST_TIMEOUT_MS`). */
  readonly requestTimeoutMs: number;
  /** Platform-wide output-token ceiling per model call (`AI_MAX_OUTPUT_TOKENS`). */
  readonly maxOutputTokens: number;
  /** SDK-level retries on the same provider (`AI_MAX_RETRIES`). */
  readonly maxRetries: number;
  /**
   * Provider failover chain, in order (`AI_FAILOVER_PROVIDERS`, comma-separated). Empty =
   * an IMPLICIT chain: no failover at all when {@link defaultProvider} is set, else every
   * configured key-based / self-hosted provider — never a keyless one (Bedrock), which
   * fails over only when listed here. When set, it also bounds a request's own
   * `fallbackProviders` ({@link withinFailoverPin}).
   */
  readonly failoverProviders: readonly string[];
  /** Base URL of the self-hosted OpenAI-compatible endpoint; `''` = not configured (`OPENAI_COMPATIBLE_BASE_URL`). */
  readonly openAiCompatibleBaseUrl: string;
  /** Key sent to that endpoint; `''` sends a placeholder (`OPENAI_COMPATIBLE_API_KEY`). Secret. */
  readonly openAiCompatibleApiKey: string;
  /** The self-hosted model's context window in tokens; 0 = not declared (`OPENAI_COMPATIBLE_CONTEXT_TOKENS`).
   *  Must match the server's own window (Ollama `num_ctx`). With it, generation
   *  fits its prompt to the window and names an overflow for what it is. */
  readonly openAiCompatibleContextTokens: number;
  /**
   * Opt Bedrock in with its full catalog (`BEDROCK_ENABLED`). Bedrock is offered only
   * on an explicit opt-in — this or {@link bedrockProfiles} — never merely because
   * the runtime holds AWS credentials (it does on EKS for unrelated grants). Also the
   * credential marker for an EC2 instance profile, which has no env marker of its own.
   */
  readonly bedrockEnabled: boolean;
  /**
   * The Bedrock inference profiles this deployment granted (`AI_BEDROCK_PROFILES`,
   * comma-separated, e.g. `us.anthropic.claude-haiku-5-5`). Opts Bedrock in AND limits
   * its models to exactly these, in this order: the IAM grant (eks setup.sh) covers
   * only these profiles, so offering any other model would fail with AccessDenied.
   */
  readonly bedrockProfiles: readonly string[];
  /**
   * The provider that serves a request naming none (`AI_DEFAULT_PROVIDER`); `''` =
   * the first configured provider in registry order (the self-hosted model first).
   * Also what the dashboard's AI pickers select (reported on `GET …/providers`).
   * A typo refuses the boot.
   */
  readonly defaultProvider: string;
  /** The model of {@link defaultProvider} to use; `''` = that provider's first model. Ignored without it (`AI_DEFAULT_MODEL`). */
  readonly defaultModel: string;
}

export const aiCoreConfig: AiCoreConfig = {
  requestTimeoutMs: envInt('AI_REQUEST_TIMEOUT_MS', 120_000, { min: 1_000, max: MAX_TIMER_MS }),
  maxOutputTokens: envInt('AI_MAX_OUTPUT_TOKENS', 8192, { min: 64 }),
  maxRetries: envInt('AI_MAX_RETRIES', 2, { min: 0, max: 5 }),
  get failoverProviders() { return envList('AI_FAILOVER_PROVIDERS'); },
  get openAiCompatibleBaseUrl() { return envStr('OPENAI_COMPATIBLE_BASE_URL', '').trim(); },
  get openAiCompatibleApiKey() { return envStr('OPENAI_COMPATIBLE_API_KEY', ''); },
  get openAiCompatibleContextTokens() { return envInt('OPENAI_COMPATIBLE_CONTEXT_TOKENS', 0, { min: 0 }); },
  get bedrockEnabled() { return envBool('BEDROCK_ENABLED', false); },
  get bedrockProfiles() { return envList('AI_BEDROCK_PROFILES'); },
  get defaultProvider() { return envOneOf<string>('AI_DEFAULT_PROVIDER', DEFAULT_PROVIDER_CHOICES, ''); },
  // Only meaningful with AI_DEFAULT_PROVIDER, and IGNORED without it — not a boot
  // refusal: .env reaches every pod through app-env, while the provider pin sits on
  // three manifests only, so refusing would crash-loop every other AI service.
  get defaultModel() { return envStr('AI_DEFAULT_MODEL', '').trim(); },
};

/**
 * A request's own failover list (`fallbackProviders`) bounded by the operator's
 * `AI_FAILOVER_PROVIDERS` pin: when the pin is set, only the providers it lists, in the
 * request's order; unpinned, the request's list as given. A request may narrow where
 * its data goes, never widen it past what the operator allowed.
 */
export function withinFailoverPin(requested: readonly string[]): string[] {
  const pinned = aiCoreConfig.failoverProviders;
  return pinned.length === 0 ? [...requested] : requested.filter((id) => pinned.includes(id));
}

/**
 * Read every {@link aiCoreConfig} value once, so a bad value of a getter read
 * per call (`OPENAI_COMPATIBLE_CONTEXT_TOKENS`, `BEDROCK_ENABLED`) is recorded
 * before the service's start-up `assertEnvValid` and refuses the boot. Each
 * service that uses ai-core calls this from its own read-all.
 */
export function readEveryAiCoreSetting(): void {
  readConfigTree(aiCoreConfig);
}
