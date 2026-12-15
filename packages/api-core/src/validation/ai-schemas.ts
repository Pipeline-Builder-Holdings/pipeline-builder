// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { z } from 'zod';
import { VisibilitySchema } from './common-schemas.js';
import { MAX_DOCKERFILE_CHARS } from './dockerfile-static.js';
import { PLUGIN_NAME_PATTERN, PLUGIN_VERSION_PATTERN } from './plugin-spec-schema.js';
import { apiCoreConfig } from '../config.js';
import { AMAZON_BEDROCK_PROVIDER_ID, bedrockKeyProblem, bedrockProfileFor } from '../types/ai-catalog.js';
import { BUILD_CLASSES, BUILD_SIZES } from '../types/build-catalog.js';
import { AWS_REGION_PATTERN } from '../types/pipeline-runners.js';
import { CONNECTION_ARN_MESSAGE, GIT_URL_CREDENTIALS_MESSAGE, gitBranchProblem, gitUrlCredentialProblem, isConnectionArn, subdirectoryProblem } from '../types/pipeline-source.js';
import {
  PLUGIN_COMPUTE_TYPES, PLUGIN_DESCRIPTION_MAX, PLUGIN_KEYWORD_MAX_LENGTH, PLUGIN_KEYWORDS_MAX, STEP_PLUGIN_TYPES,
} from '../types/plugin-catalog.js';

const MAX_PROMPT_LENGTH = apiCoreConfig.limits.maxPromptLength;

/**
 * Largest `previousConfig` (serialized JSON, chars) an iterative refinement may
 * send back. It rides in the model's prompt on every refinement, so an
 * unbounded one turned a single `aiCalls` unit into an arbitrarily large input
 * bill; a real generated pipeline config is a few KB.
 */
const MAX_PREVIOUS_CONFIG_CHARS = 64_000;

/** Longest plugin name (the CLI's `new-plugin` bound; api/plugin's `pluginIdentityProblem`). */
const PLUGIN_NAME_MAX = 64;
/** Longest plugin version string (api/plugin's `pluginIdentityProblem`). */
const PLUGIN_VERSION_MAX = 50;

/**
 * Bounds on the model-selection fields. Each reaches provider resolution (and
 * `apiKey` an outbound request header), so an oversized one is refused here —
 * the same bounds as the Ask agent's body (api/ask-agent `AskBodySchema`).
 */
const AI_PROVIDER_MAX = 64;
const AI_MODEL_MAX = 256;
const AI_API_KEY_MAX = 1000;

/**
 * The model-selection region of a BYOK Amazon Bedrock key (`providerRegion`):
 * where the call is made, which picks the model's inference profile. Named
 * `providerRegion`, not `region`: the from-URL body's `region` is the RUNNER's
 * region for a repository read. Spread into every body that takes a model
 * selection (here, and api/ask-agent's `AskBodySchema`), with
 * {@link refineAIProviderRegion}.
 */
export const AIProviderRegionShape = {
  providerRegion: z.string().regex(AWS_REGION_PATTERN, 'providerRegion must be an AWS region').optional(),
};

/**
 * The cross-field rules of a model selection's key and region:
 *  - `providerRegion` is required exactly when `provider === 'amazon-bedrock'`
 *    carries an `apiKey`, and refused without one (an org's saved Bedrock key
 *    is always called in its saved region);
 *  - it is refused for any other provider, and must be a region the catalog
 *    offers the model in;
 *  - a Bedrock `apiKey` must be a long-term `ABSK` key (`bedrockKeyProblem`);
 *  - `model` and `apiKey` are refused without `provider` (ai-core's resolver
 *    keeps the same check as defense in depth).
 */
export function refineAIProviderRegion(
  body: { provider?: string; model?: string; apiKey?: string; providerRegion?: string },
  ctx: z.RefinementCtx,
): void {
  // `model` and `apiKey` only with `provider` — the same rule (and messages)
  // ai-core's resolver enforces, surfaced here so the 400 names the field.
  if (body.provider === undefined) {
    if (body.model !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['model'], message: 'A `model` was supplied without a `provider` — specify both, or neither.' });
    }
    if (body.apiKey !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['apiKey'], message: 'An `apiKey` was supplied without a `provider` — name the provider the key belongs to.' });
    }
  }
  const bedrock = body.provider === AMAZON_BEDROCK_PROVIDER_ID;
  if (!bedrock) {
    if (body.providerRegion !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['providerRegion'], message: 'providerRegion applies to an Amazon Bedrock key only.' });
    }
    return;
  }
  if (body.apiKey === undefined && body.providerRegion !== undefined) {
    // The org's saved Bedrock key is called in its saved region (a data-residency
    // choice of its admins); a request may not move it.
    ctx.addIssue({ code: 'custom', path: ['providerRegion'], message: 'providerRegion applies to your own key; the organization\'s saved key uses its saved region.' });
  }
  if (body.apiKey !== undefined) {
    const problem = bedrockKeyProblem(body.apiKey);
    if (problem) ctx.addIssue({ code: 'custom', path: ['apiKey'], message: problem });
    if (body.providerRegion === undefined) {
      ctx.addIssue({ code: 'custom', path: ['providerRegion'], message: 'An Amazon Bedrock API key needs providerRegion, the AWS region to call it in.' });
    }
  }
  if (body.providerRegion !== undefined && body.model !== undefined && !bedrockProfileFor(body.model, body.providerRegion)) {
    ctx.addIssue({ code: 'custom', path: ['providerRegion'], message: `Amazon Bedrock does not offer ${body.model} in ${body.providerRegion} here; choose another region.` });
  }
}

// AI Generation Request

/** The prompt and model fields every AI generation body carries. */
const AIGenerateShape = {
  /** Natural language description of what to generate. */
  prompt: z
    .string()
    .min(1, 'A prompt with a natural language description is required')
    .max(MAX_PROMPT_LENGTH, `Prompt must be ${MAX_PROMPT_LENGTH} characters or fewer`),

  /**
   * AI provider identifier (e.g. "platform-bedrock", "anthropic"). Absent → the
   * default rule: the Platform model while it is available, else 409
   * `AI_PROVIDER_REQUIRED`.
   */
  provider: z.string().min(1, 'provider must not be empty').max(AI_PROVIDER_MAX).optional(),

  /** AI model identifier (e.g. "claude-sonnet-5-5"); absent → the provider's default. Only with `provider`. */
  model: z.string().min(1, 'model must not be empty').max(AI_MODEL_MAX).optional(),

  /** Optional custom API key to override the server/org key for this request. */
  apiKey: z.string().trim().min(1, 'apiKey must not be blank (omit it to use the organization\'s key)').max(AI_API_KEY_MAX).optional(),

  /** The AWS region of a BYOK Amazon Bedrock key (see {@link AIProviderRegionShape}). */
  ...AIProviderRegionShape,
};

/**
 * Schema for a pipeline AI generation request body (POST /pipelines/generate
 * and its stream).
 */
export const AIGenerateBodySchema = z.object({
  ...AIGenerateShape,

  /** Previous pipeline config for iterative refinement. */
  previousConfig: z.record(z.string(), z.unknown())
    .refine((v) => JSON.stringify(v).length <= MAX_PREVIOUS_CONFIG_CHARS, `previousConfig must serialize to ${MAX_PREVIOUS_CONFIG_CHARS} characters or fewer`)
    .optional(),
}).superRefine(refineAIProviderRegion);

/**
 * Schema for a plugin AI generation request body (POST /plugins/generate and
 * its stream). Strict: plugin generation has no refinement, so a body carrying
 * `previousConfig` (or any other field) is a 400 — never a charged fresh draft
 * that silently ignored it.
 */
export const AIGeneratePluginBodySchema = z.strictObject(AIGenerateShape).superRefine(refineAIProviderRegion);

// Plugin Deploy-Generated Request

/** At most this many commands (and install commands) on a generated plugin. */
const GENERATED_COMMANDS_MAX = 50;
/** At most this many environment variables on a generated plugin. */
const GENERATED_ENV_MAX = 50;
/** Characters in one command or environment variable value. */
const GENERATED_FIELD_CHARS_MAX = 4096;
/** Characters in one environment variable name. */
const GENERATED_ENV_KEY_MAX = 128;
/** An environment variable name: NAME_IN_CAPS. */
const GENERATED_ENV_KEY_PATTERN = /^[A-Z_][A-Z0-9_]*$/;
/** One command of a generated plugin. */
const GeneratedCommandSchema = z.string().max(GENERATED_FIELD_CHARS_MAX, `A command must be ${GENERATED_FIELD_CHARS_MAX} characters or fewer`);

/**
 * Schema for POST /plugins/deploy-generated request body.
 * Validates the AI-generated plugin configuration before Docker build.
 */
export const PluginDeployGeneratedSchema = z.object({
  /** Plugin name (lowercase, alphanumeric with hyphens). It becomes a registry
   *  repository name and a URL segment, so the shape is enforced here — the same
   *  rule api/plugin applies server-side (`pluginIdentityProblem`). */
  name: z.string()
    .min(1, 'Plugin name is required')
    .max(PLUGIN_NAME_MAX, `Plugin name must be ${PLUGIN_NAME_MAX} characters or fewer`)
    .regex(PLUGIN_NAME_PATTERN, 'Plugin name may contain only lowercase letters, digits and hyphens'),

  /** Human-readable description — the catalog's bound (`PLUGIN_DESCRIPTION_MAX`), as an upload's. */
  description: z.string()
    .max(PLUGIN_DESCRIPTION_MAX, `Description must be ${PLUGIN_DESCRIPTION_MAX} characters or fewer`)
    .optional(),

  /** Semantic version (e.g. "1.0.0"); becomes an image tag. */
  version: z.string()
    .min(1, 'Version is required')
    .max(PLUGIN_VERSION_MAX, `Version must be ${PLUGIN_VERSION_MAX} characters or fewer`)
    .regex(PLUGIN_VERSION_PATTERN, 'Version must be semver (e.g. "1.0.0")'),

  /** Plugin execution type. */
  pluginType: z.enum(STEP_PLUGIN_TYPES).default('CodeBuildStep'),

  /** AWS CodeBuild compute size. */
  computeType: z.enum(PLUGIN_COMPUTE_TYPES).default('MEDIUM'),

  /** Keywords for categorization — the catalog's bounds, as an upload's. */
  keywords: z.array(
    z.string().max(PLUGIN_KEYWORD_MAX_LENGTH, `Each keyword must be ${PLUGIN_KEYWORD_MAX_LENGTH} characters or fewer`),
  ).max(PLUGIN_KEYWORDS_MAX, `At most ${PLUGIN_KEYWORDS_MAX} keywords`).optional().default([]),

  /** Primary output directory path. */
  primaryOutputDirectory: z.string().nullable().optional(),

  /** Commands to install dependencies — bounded, since they are persisted on the plugin row and replayed into every synth. */
  installCommands: z.array(GeneratedCommandSchema).max(GENERATED_COMMANDS_MAX, `At most ${GENERATED_COMMANDS_MAX} install commands`).optional().default([]),

  /** Build/execution commands (same bounds). */
  commands: z.array(GeneratedCommandSchema)
    .min(1, 'At least one build command is required')
    .max(GENERATED_COMMANDS_MAX, `At most ${GENERATED_COMMANDS_MAX} commands`),

  /** Environment variables: at most 50, each NAME_IN_CAPS of at most 128 characters, each value at most 4096. */
  env: z.record(
    z.string().max(GENERATED_ENV_KEY_MAX, `An environment variable name must be ${GENERATED_ENV_KEY_MAX} characters or fewer`)
      .regex(GENERATED_ENV_KEY_PATTERN, 'An environment variable name uses only A-Z, 0-9 and _, and does not start with a digit'),
    z.string().max(GENERATED_FIELD_CHARS_MAX, `An environment variable value must be ${GENERATED_FIELD_CHARS_MAX} characters or fewer`),
  ).refine((v) => Object.keys(v).length <= GENERATED_ENV_MAX, `At most ${GENERATED_ENV_MAX} environment variables`).optional(),

  /** Docker build arguments passed via --build-arg at image build time. */
  buildArgs: z.record(z.string(), z.string()).optional(),

  /** Complete Dockerfile content for the build environment — the lint's own size bound. */
  dockerfile: z.string().min(1, 'Dockerfile content is required')
    .max(MAX_DOCKERFILE_CHARS, `Dockerfile must be ${MAX_DOCKERFILE_CHARS} characters or fewer`),

  /** Access visibility. */
  visibility: VisibilitySchema.default('private'),

  /** Scheduling class for the image build; see `PluginUploadBodySchema`. */
  buildClass: z.enum(BUILD_CLASSES).optional(),

  /** Machine size for the image build; refused above the tier's ceiling. */
  buildSize: z.enum(BUILD_SIZES).optional(),
});

// Repository target (branch / subdirectory)

/** The branch a from-URL analysis reads and the generated source tracks (overrides the URL's own ref). */
const GitBranchSchema = z.string().superRefine((v, ctx) => {
  const problem = gitBranchProblem(v);
  if (problem) ctx.addIssue({ code: 'custom', message: problem });
});

/** The repository directory a from-URL analysis reads ('' = the root; overrides the URL's own directory). */
const SubdirectorySchema = z.string().superRefine((v, ctx) => {
  const problem = subdirectoryProblem(v);
  if (problem) ctx.addIssue({ code: 'custom', message: problem });
});

/** Which branch and directory of the repository an analysis reads. */
const RepositoryTargetShape = {
  /** Branch to read; absent → the URL's `/tree/<branch>`, else the default branch. */
  branch: GitBranchSchema.optional(),
  /** Directory to read; absent → the URL's directory, else the root. */
  subdirectory: SubdirectorySchema.optional(),
};

/** How the repository is read: anonymously (absent), with `repoToken`, with the stored token, through a connection, or not at all. */
export const REPOSITORY_READ_MODES = ['stored_token', 'connection', 'skip'] as const;
export type RepositoryReadMode = (typeof REPOSITORY_READ_MODES)[number];

/**
 * How a from-URL request reads a repository that can't be read anonymously:
 *  - `stored_token` — the org's stored GitHub token, read inside the target AWS
 *    account by a pipeline runner (`inspect_repository`); `runnerId` / `region`
 *    pick it like the Source connection picker (else the usable runner);
 *  - `connection` — through the CodeConnections connection `connectionArn`, any
 *    provider: the runner clones it in a short CodeBuild job
 *    (`inspect_connection_*`); `runnerId` picks the runner, and the connection's
 *    own region is where it's read. That connection is also the generated
 *    source's;
 *  - `skip` — don't read it: generate from the URL alone.
 * Absent: anonymously, or with `repoToken` when one is sent.
 */
export const RepositoryReadShape = {
  repoRead: z.enum(REPOSITORY_READ_MODES).optional(),
  runnerId: z.string().uuid('runnerId must be a runner id').optional(),
  region: z.string().regex(AWS_REGION_PATTERN, 'region must be an AWS region').optional(),
  /** The AWS CodeConnections connection the generated source uses — and, with `repoRead: 'connection'`, the one the repository is read through. */
  connectionArn: z.string().refine(isConnectionArn, CONNECTION_ARN_MESSAGE).optional(),
};

/**
 * A repository URL: 1–500 characters and no credentials in it
 * (`gitUrlCredentialProblem`) — the URL is logged, prompted and stored.
 */
const GitUrlSchema = z.string()
  .min(1, 'A Git repository URL is required')
  .max(500, 'URL must be 500 characters or fewer')
  .refine((url) => gitUrlCredentialProblem(url) === null, GIT_URL_CREDENTIALS_MESSAGE);

/** A pasted token IS the read mode: it can't ride along with another one. A read through a connection names it. */
export function oneReadMode(body: { repoToken?: string; repoRead?: RepositoryReadMode; connectionArn?: string }, ctx: z.RefinementCtx): void {
  if (body.repoToken && body.repoRead) {
    ctx.addIssue({ code: 'custom', path: ['repoRead'], message: 'Send either repoToken or repoRead, not both.' });
  }
  if (body.repoRead === 'connection' && !body.connectionArn) {
    ctx.addIssue({ code: 'custom', path: ['connectionArn'], message: 'Reading through a connection needs connectionArn, the connection to read through.' });
  }
}

// AI Generate From URL Request

/**
 * Schema for POST /pipelines/generate/from-url/stream request body.
 * Validates Git URL + AI provider configuration for repo-based pipeline generation.
 */
export const AIGenerateFromUrlBodySchema = z.object({
  /** Git repository URL (HTTPS, SSH, or git@ format). */
  gitUrl: GitUrlSchema,

  /** AI provider identifier; absent → the default rule (see {@link AIGenerateBodySchema}). */
  provider: z.string().min(1, 'provider must not be empty').max(AI_PROVIDER_MAX).optional(),

  /** AI model identifier; absent → the provider's default. Only with `provider`. */
  model: z.string().min(1, 'model must not be empty').max(AI_MODEL_MAX).optional(),

  /** Optional custom API key to override the server config. */
  apiKey: z.string().trim().min(1, 'apiKey must not be blank (omit it to use the organization\'s key)').max(AI_API_KEY_MAX).optional(),

  /** The AWS region of a BYOK Amazon Bedrock key — NOT `region`, the runner's (see {@link AIProviderRegionShape}). */
  ...AIProviderRegionShape,

  /** Optional authentication token for accessing private repositories. */
  repoToken: z.string().min(1).optional(),

  ...RepositoryTargetShape,
  ...RepositoryReadShape,

  /** Start a run on every push to the branch (the source's trigger AUTO); default true. */
  runOnPush: z.boolean().optional(),
}).superRefine((body, ctx) => {
  oneReadMode(body, ctx);
  refineAIProviderRegion(body, ctx);
});

// Repository Analysis Request

/**
 * Schema for POST /pipelines/analyze/from-url — repository analysis ONLY (no AI
 * call, no `aiCalls` slot): the Ask agent's `propose_plugin_from_repo` reads the
 * analysis summary from it before drafting through the plugin generator.
 */
export const AnalyzeFromUrlBodySchema = z.object({
  /** Git repository URL (HTTPS, SSH, or git@ format). */
  gitUrl: GitUrlSchema,

  /** Optional authentication token for accessing private repositories. */
  repoToken: z.string().min(1).optional(),

  ...RepositoryTargetShape,
  ...RepositoryReadShape,
}).superRefine(oneReadMode);
