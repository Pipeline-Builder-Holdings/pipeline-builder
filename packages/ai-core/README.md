# @pipeline-builder/ai-core

📖 **[View documentation](https://docs.pipeline-builder.io/)**

Shared AI provider registry for [Pipeline Builder](https://docs.pipeline-builder.io/): the Platform model (Amazon Bedrock on the deployment's IAM role, or a self-hosted OpenAI-compatible server) and the bring-your-own-key providers (Anthropic, OpenAI, Google, xAI, Amazon Bedrock) used by AI-assisted pipeline and plugin generation and Ask.

> Internal workspace package — consumed by other packages via `workspace:*`. **ESM only** (the `ai` SDK v6 is ESM-only).

## Responsibilities

- In a service, registers exactly one platform provider: the Platform model's chosen backend (`PLATFORM_MODEL_ENABLED`, `PLATFORM_MODEL_BACKEND`): `platform-bedrock` (models = `AI_BEDROCK_PROFILES`, or derived from `AWS_REGION`; `global.` refused) or `openai-compatible`. `readEveryAiCoreSetting()` refuses env cloud keys (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`, `XAI_API_KEY`, `AWS_BEARER_TOKEN_BEDROCK`), the removed settings and any inconsistent schedule. The CLI (pipeline-manager) never calls it and keeps reading its env keys.
- Applies the default rule: a selection naming no provider resolves to the Platform model while it is available, and otherwise throws `AIProviderRequiredError` (409); naming the Platform model outside its schedule window throws `PlatformModelScheduledOffError` (503). An organization's saved key is used only for the provider the request names. There is no failover.
- Resolves a request against a caller-supplied (BYO) or org-owned key without caching it in the registry. An Amazon Bedrock key must be a long-term `ABSK…` key and comes with a region; it is sent as a bearer token and can never fall back to SigV4 or the environment's credentials.
- Holds the per-call policy (timeouts, caps, retries, prompt caching), the Platform model's schedule window, and the "Ask" how-to agent.
- Re-exports the `ai` SDK helpers consumers need so they don't add a separate dependency.

The CLI alone reads provider keys from its environment: Anthropic (`ANTHROPIC_API_KEY`), OpenAI (`OPENAI_API_KEY`), Google (`GOOGLE_GENERATIVE_AI_API_KEY`), xAI (`XAI_API_KEY`); its `bedrock` provider is `platform-bedrock` on the caller's AWS credentials.

## Key exports

Everything below is exported from the package root (`src/index.ts`); nothing else is public.

| Export | Purpose |
|---|---|
| `readEveryAiCoreSetting()`, `aiCoreServiceMode()`, `platformBedrockProfiles()`, `PLATFORM_MODEL_BACKENDS` | A service's start-up read of every ai-core setting (switches the Platform model gating on); the Bedrock profiles in effect |
| `getAvailableProviders()` | Provider info for the registered providers |
| `getProviderModels(providerId)` | The model list for a provider, from the static catalog (no env var needed) |
| `resolveModel(providerId, modelId)` | A `LanguageModel` from the registry; throws if the provider is unconfigured or the model is unknown |
| `resolveModelSelection(selection, now?)` | Resolve a request's `{ provider?, model?, apiKey?, region? }` to a `ResolvedModelSelection` (`model`, `provider`, `modelId`, `keySource`), applying the default rule and the window before any quota reservation |
| `resolveOrgModelSelection(selection, deps?, now?)` | The org-aware resolver: no provider → the Platform model (or 409); a named provider → the request's key, else the org's saved key for it (with its region) — honouring the org's AI switch (`AIDisabledError`) |
| `createModelWithKey(provider, modelId, apiKey, region?)` | A `LanguageModel` on a BYO key (refuses a key for a Platform model id) |
| `platformDefault(now?)` | The Platform model (`{ provider, model, backend, window }`) while it can serve, else `null`: the `default` of every `GET …/providers` |
| `platformModelWindow(now?)`, `platformModelScheduledOff(now?)`, `platformModelScheduleNotice(...)`, `parsePlatformModelSchedule(up, down)` | The schedule window (`PLATFORM_MODEL_SCHEDULE_*`): `{ state, message, resumesAt, closesAt }` |
| `platformBedrockSignedFetch(opts)` | A SigV4-signed fetch with the deployment's own AWS identity (ask-agent's Bedrock proxy for plugin on aws/ec2) |
| `aiCallSettings(opts)` | The per-call policy every AI entry point shares: abort signal / timeout, output-token cap, retries and temperature (`AI_REQUEST_TIMEOUT_MS`, `AI_MAX_OUTPUT_TOKENS`, `AI_MAX_RETRIES`, `aiCallSignal`, `capOutputTokens`, `samplingTemperature` are its parts) |
| `cachedSystemPrompt`, `asPromptData`, `asPromptDataBlock` | Prompt caching for the system prompt, and fencing untrusted data into a prompt |
| `tokenUsage`, `aiUsageAuditDetails` | Normalized token usage and the audit-row details for an AI call |
| `buildDocsIndexFromFiles(files)` | Build the "Ask" agent's grounding index from doc files |
| `answerHowTo(opts)` / `streamHowTo(opts)` | The read-only how-to (RAG) agent, whole-answer or streamed, with its sources; `buildGroundingContext`, `ASK_HOWTO_PROMPT_VERSION` |
| Types | `ModelSelection`, `ResolvedModelSelection`, `OrgModelSelection`, `OrgSelectionDeps`, `PlatformDefault`, `PlatformModelWindow`, `PlatformModelBackend`, `AICallOptions`, `AICallSettings`, `AITokenUsage`, `AIUsageAuditDetails`, `GroundingIndex`, `DocFile`, `AskSource`, `AskStreamEvent` |
| Re-exported from the [`ai`](https://www.npmjs.com/package/ai) SDK | `generateText`, `streamText`, `Output`, `tool`, `generateObject`, `stepCountIs`; types `LanguageModel`, `LanguageModelUsage`, `SystemModelMessage`, `ToolSet` |

## Usage

```typescript
import { resolveModel, generateText } from '@pipeline-builder/ai-core';

const model = resolveModel('anthropic', 'claude-sonnet-5');
const { text } = await generateText({ model, prompt: 'Generate a pipeline spec…' });
```

## Development

```bash
pnpm build   # projen build (compile + lint + test + package)
pnpm test    # run the Jest test suite
```

## License

Apache-2.0. See [LICENSE](./LICENSE).
