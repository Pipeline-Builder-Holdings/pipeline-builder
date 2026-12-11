// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import {
  PIPELINE_DESCRIPTION_MAX, PIPELINE_KEYWORD_MAX_LENGTH, PIPELINE_KEYWORDS_MAX, PIPELINE_SOURCE_TRIGGERS, PLUGIN_FAILURE_BEHAVIORS, VisibilitySchema,
} from '@pipeline-builder/api-core';
import { z } from 'zod';

/** Structured-output schema for AI pipeline generation — the BuilderProps shape the model must produce. */

const PluginFilterSchema = z.object({
  version: z.string().optional().describe('Semantic version of the plugin'),
  visibility: VisibilitySchema.optional().describe('Plugin visibility'),
  isActive: z.boolean().optional().describe('Whether the plugin is active'),
  isDefault: z.boolean().optional().describe('Whether to use the default version of this plugin'),
}).optional().describe('Optional filter criteria for plugin resolution');

const PluginOptionsSchema = z.object({
  name: z.string().describe('Plugin name (must match an available plugin)'),
  publisher: z.string().optional().describe('The plugin\'s publisher, exactly as listed — ONLY for a plugin listed with a publisher'),
  alias: z.string().optional().describe('Optional alias for the plugin instance'),
  filter: PluginFilterSchema.describe('Plugin filter — set isDefault: true to use the default version'),
});

const StepCustomizationSchema = z.object({
  preInstallCommands: z.array(z.string()).optional().describe('Commands to run before the plugin install commands'),
  postInstallCommands: z.array(z.string()).optional().describe('Commands to run after the plugin install commands'),
  preCommands: z.array(z.string()).optional().describe('Commands to run before the plugin build commands'),
  postCommands: z.array(z.string()).optional().describe('Commands to run after the plugin build commands'),
  env: z.record(z.string(), z.string()).optional().describe('Environment variables for this step'),
});

const SourceSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('github'),
    options: z.object({
      repo: z.string().describe('GitHub repository in format "owner/repo"'),
      branch: z.string().optional().describe('Branch name, defaults to "main"'),
      trigger: z.enum(PIPELINE_SOURCE_TRIGGERS).optional().describe('Trigger behavior'),
    }),
  }),
  z.object({
    type: z.literal('s3'),
    options: z.object({
      bucketName: z.string().describe('S3 bucket name'),
      objectKey: z.string().optional().describe('Object key, defaults to "source.zip"'),
      trigger: z.enum(PIPELINE_SOURCE_TRIGGERS).optional(),
    }),
  }),
  z.object({
    type: z.literal('codestar'),
    options: z.object({
      repo: z.string().describe('Repository in format "owner/repo"'),
      branch: z.string().optional().describe('Branch name, defaults to "main"'),
      connectionArn: z.string().describe('CodeStar connection ARN'),
      trigger: z.enum(PIPELINE_SOURCE_TRIGGERS).optional(),
      codeBuildCloneOutput: z.boolean().optional(),
    }),
  }),
  z.object({
    type: z.literal('codecommit'),
    options: z.object({
      repositoryName: z.string().describe('CodeCommit repository name'),
      branch: z.string().optional().describe('Branch name, defaults to "main"'),
      trigger: z.enum(PIPELINE_SOURCE_TRIGGERS).optional(),
    }),
  }),
]);

const StageStepSchema = StepCustomizationSchema.extend({
  plugin: PluginOptionsSchema,
  metadata: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
  position: z.enum(['pre', 'post']).optional().describe('Step position: "pre" (before deploy) or "post" (after deploy)'),
  timeout: z.number().optional().describe('CodeBuild timeout in minutes'),
  failureBehavior: z.enum(PLUGIN_FAILURE_BEHAVIORS).optional().describe('What happens when this step fails: fail (stop), warn (log and continue), ignore (silent continue). Never set on a security-category plugin: it always stops the pipeline'),
  // No `inputArtifact`: the pipeline reads it as an artifact KEY (stage, stage
  // alias, plugin, plugin alias and the plugin's output directory), which the
  // model cannot know — a step name there failed the synth.
});

const StageSchema = z.object({
  stageName: z.string().describe('Name of this stage: letters, digits and - _ . only, no spaces (e.g. "Type-Check")'),
  alias: z.string().optional().describe('Optional alias for construct ID generation'),
  steps: z.array(StageStepSchema).describe('Build steps within this stage'),
});

/**
 * The pipeline's network config (pipeline-core `NetworkConfig`): `type` names
 * the variant and `options` carries its fields. A flat `{ vpcId, subnetIds }`
 * reached the synth as a network with no type, which it refuses, and the
 * console's form read it as no network at all. Only the variants a person
 * states in words — VPC and subnet IDs; a tag lookup is not one.
 */
const NetworkSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('subnetIds'),
    options: z.object({
      vpcId: z.string().describe('ID of the VPC the subnets are in, exactly as the user gave it'),
      subnetIds: z.array(z.string()).describe('Subnet IDs for CodeBuild, exactly as the user gave them'),
    }),
  }),
  z.object({
    type: z.literal('vpcId'),
    options: z.object({
      vpcId: z.string().describe('VPC ID for CodeBuild (its private subnets are used), exactly as the user gave it'),
    }),
  }),
]).describe('CodeBuild network — ONLY when the user gives a VPC ID; never invent one');

const SynthSchema = StepCustomizationSchema.extend({
  source: SourceSchema,
  plugin: PluginOptionsSchema,
  metadata: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
});

export const PipelineGenerationSchema = z.object({
  project: z.string().describe('Project identifier (lowercase, alphanumeric with hyphens)'),
  organization: z.string().describe('Organization identifier (lowercase, alphanumeric with hyphens)'),
  pipelineName: z.string().optional().describe('Optional custom pipeline name'),
  // The create's bounds (POST /pipelines): in the JSON schema the model answers
  // in, so a draft is never one the create refuses — an answer past them is an
  // AIOutputInvalidError (`schema-mismatch`), as any other shape error.
  description: z.string().max(PIPELINE_DESCRIPTION_MAX).optional()
    .describe(`Human-readable description of the pipeline (at most ${PIPELINE_DESCRIPTION_MAX} characters)`),
  keywords: z.array(z.string().max(PIPELINE_KEYWORD_MAX_LENGTH)).max(PIPELINE_KEYWORDS_MAX).optional()
    .describe(`Keywords for categorizing this pipeline (at most ${PIPELINE_KEYWORDS_MAX}, each at most ${PIPELINE_KEYWORD_MAX_LENGTH} characters)`),
  synth: SynthSchema.describe('Synthesis step configuration'),
  stages: z.array(StageSchema).optional().describe('Pipeline stages after synth'),
  global: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional().describe('Global metadata inherited by all steps'),
  vars: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional().describe('Pipeline-level variables referenced as {{ pipeline.vars.NAME }} in step commands/env — populate ONLY when the user asks for a parameterized pipeline, declaring each variable here with a sensible default'),
  schedule: z.string().optional().describe('Cron or rate expression for scheduled pipeline execution (e.g., "rate(1 day)" or "cron(0 0 * * ? *)")'),
  defaults: z.object({
    network: NetworkSchema.optional(),
  }).optional().describe('Pipeline-level CodeBuild defaults'),
});
