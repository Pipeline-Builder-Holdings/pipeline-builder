// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

// A SERVICE's start-up read of every ai-core knob (switches the Platform model
// gating on and records every cross-setting problem before its env check).
export { readEveryAiCoreSetting, aiCoreServiceMode, platformBedrockProfiles, PLATFORM_MODEL_BACKENDS } from './config.js';
export type { PlatformModelBackend } from './config.js';

export {
  createModelWithKey,
  getAvailableProviders,
  getProviderModels,
  modelContextWindow,
  platformDefault,
  resolveModel,
  resolveModelSelection,
} from './provider-registry.js';
export type { ModelSelection, PlatformDefault, ResolvedModelSelection } from './provider-registry.js';

// The Platform model's schedule window (moved from ask-agent's model-window).
export {
  PLATFORM_MODEL_DISABLED_MESSAGE,
  parsePlatformModelSchedule,
  platformModelScheduleNotice,
  platformModelScheduledOff,
  platformModelWindow,
} from './platform-model-window.js';
export type {
  PlatformModelSchedule,
  PlatformModelScheduleParse,
  PlatformModelWindow,
  PlatformModelWindowState,
} from './platform-model-window.js';

// SigV4-signed fetch for relaying Bedrock calls with the deployment's own AWS identity.
export { platformBedrockSignedFetch } from './platform-bedrock-signed-fetch.js';
export type {
  PlatformBedrockCredential, PlatformBedrockRequest, PlatformBedrockSignedFetch, PlatformBedrockSignedFetchOptions,
} from './platform-bedrock-signed-fetch.js';

// Org-aware selection: no provider → the Platform model (or 409);
// a named provider → the request's key, else the org's saved key.
export { resolveOrgModelSelection } from './org-selection.js';
export type { OrgModelSelection, OrgSelectionDeps } from './org-selection.js';

// Per-call policy every AI entry point shares (timeout/abort, output cap, retries,
// temperature, prompt caching, untrusted-data fencing, audit).
export {
  AI_REQUEST_TIMEOUT_MS,
  AI_ROUTE_TIMEOUT_MS,
  AI_MAX_OUTPUT_TOKENS,
  AI_MAX_RETRIES,
  aiCallSettings,
  aiCallSignal,
  cachedSystemPrompt,
  asPromptData,
  asPromptDataBlock,
  tokenUsage,
  aiUsageAuditDetails,
} from './ai-call.js';
export type {
  AICallOptions,
  AICallSettings,
  AITokenUsage,
  AIUsageAuditDetails,
} from './ai-call.js';

// Grounding / retrieval for the "Ask" agent. `tokenize`, `chunkMarkdown` and
// `buildGroundingIndex` are the index-building internals `buildDocsIndexFromFiles`
// composes — consumers hand it doc files and get an index back.
export { buildDocsIndexFromFiles } from './grounding.js';
export type { GroundingIndex, GroundingHit, DocFile } from './grounding.js';

// "Ask" agent — read-only how-to (RAG) core
export {
  streamHowTo,
  planHowTo,
  buildGroundingContext,
  askSources,
  normalizeHistory,
  fitAskPrompt,
  promptBudgetChars,
  AskPromptTooLargeError,
  ASK_TOP_K,
  ASK_HOWTO_PROMPT_VERSION,
} from './ask-agent.js';
export type { AskSource, AskStreamEvent, AskTurn, HowToPlan } from './ask-agent.js';

// Re-export AI SDK types consumers commonly need
export type { LanguageModel, LanguageModelUsage, SystemModelMessage, ToolSet } from 'ai';
// generateText/streamText/Output for generation; tool/generateObject/stepCountIs
// for the agent tool-calling loop (write tools).
export { generateText, streamText, Output, tool, generateObject, stepCountIs } from 'ai';

// A model that answered, but not with a usable structured result (cut off, not
// JSON, wrong shape, nothing, or a prompt that overflowed its context window).
export { contextOverflow, outputFailure } from './output-failure.js';
export type { OutputFailureContext } from './output-failure.js';
