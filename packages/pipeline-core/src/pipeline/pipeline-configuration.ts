// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { defaultPipelineName, pipelineIdentityHash, stageNameError } from '@pipeline-builder/api-core';
import type { BuilderProps } from './pipeline-builder.js';
import type { CodeCommitOptions, CodeStarOptions, GitHubOptions, S3Options, SourceType } from './source-types.js';
import type { PluginOptions } from './step-types.js';
import { CoreConstants } from '../config/app-config.js';
import { replaceNonAlphanumeric } from '../core/metadata-helpers.js';
import type { CodeBuildDefaults, NetworkConfig } from '../core/network-types.js';
import type { MetaDataType } from '../core/pipeline-types.js';
import { MetadataKeys, TriggerType } from '../core/pipeline-types.js';
import { pipelineScopeMetadata } from '../core/plugin-contract.js';
import type { StepCustomization } from '../core/step-plan.js';

const nonBlank = (v: string | undefined): string | undefined => (v && v.trim() ? v : undefined);

/**
 * Validated and processed pipeline configuration (business logic layer).
 * This class handles all non-CDK logic: validation, sanitization, and metadata merging.
 * It can be tested independently without CDK dependencies.
 *
 * ## Metadata merge chain (last wins)
 *
 * 1. `BuilderProps.global` — base metadata inherited by all steps
 * 2. `BuilderProps.defaults.metadata` — pipeline-level CodeBuild defaults metadata
 * 3. `BuilderProps.synth.metadata` — synth-step metadata
 *
 * Steps 1–3 are merged here into `this.metadata.merged` (the `pipeline.metadata`
 * template scope). `createCodeBuildStep` then layers each step's metadata OVER
 * the plugin's catalog defaults (`merge(plugin.metadata, metadata)` — the step
 * wins), and the extracted `metadataForXxx()` CDK props are spread last into the
 * construct calls, giving metadata full override authority.
 */
export class PipelineConfiguration {
  public readonly project: string;
  public readonly organization: string;
  /** The org's id (UUID) — `{{ pipeline.orgId }}`; null on a synth without one. */
  public readonly orgId: string | null;
  public readonly pipelineName: string;
  /**
   * Short stable hash of the RAW (project, organization) when either holds a
   * character outside the clean set (letters, digits, `-`) — e.g. `my.app` vs
   * `my-app`, `my_app` vs `my-app` — else null. See `pipelineIdentityHash`.
   * Folded into every name derived from the pair.
   */
  public readonly identityHash: string | null;
  public readonly metadata: {
    /** `global` ← `defaults.metadata` ← `synth.metadata`: the synth step's metadata and the `pipeline.metadata` scope. */
    readonly merged: MetaDataType;
    /**
     * `global` ← `defaults.metadata` only: what every OTHER CodeBuild action
     * inherits (stage steps, the pipeline-wide CodeBuild defaults). The synth
     * step's own metadata must not reach them — a synth `codebuildstep:commands`
     * replaced every stage step's commands, a synth `privileged` made every
     * plugin step privileged, a synth `ec2:network` moved the whole pipeline.
     */
    readonly inherited: MetaDataType;
  };
  public readonly source: SourceType;
  public readonly plugin: PluginOptions;
  public readonly network: NetworkConfig | undefined;
  public readonly defaults: CodeBuildDefaults | undefined;
  public readonly synthCustomization: StepCustomization;
  /** Pipeline-level template variables, exposed to `{{ pipeline.vars.* }}`. */
  public readonly vars: Record<string, unknown>;

  constructor(props: BuilderProps) {
    this.validateProps(props);

    // Sanitize project and organization names
    this.project = replaceNonAlphanumeric(props.project, '_').toLowerCase();
    this.organization = replaceNonAlphanumeric(props.organization, '_').toLowerCase();
    this.orgId = props.orgId ?? null;

    // A pair with characters outside the clean set carries a hash of the raw pair.
    this.identityHash = pipelineIdentityHash(props.project, props.organization);

    // Calculate pipeline name (the one rule the CLI shares: `defaultPipelineName`)
    // A blank name is no name (as `deployedPipelineNames` reads it): `??` let
    // `""` through and CodePipeline refused it at synth.
    this.pipelineName = nonBlank(props.pipelineName) ?? defaultPipelineName(props.organization, props.project);

    // Metadata merging: global → defaults → synth-specific. The one definition
    // of `pipeline.metadata` — the API's plugin-contract check reads it too.
    this.metadata = {
      merged: pipelineScopeMetadata(props),
      inherited: pipelineScopeMetadata({ global: props.global, defaults: props.defaults }),
    };

    // Expose synth/builder properties directly
    this.source = props.synth.source;
    this.plugin = props.synth.plugin;
    this.network = props.synth.network;
    this.defaults = props.defaults;
    this.synthCustomization = {
      preInstallCommands: props.synth.preInstallCommands,
      postInstallCommands: props.synth.postInstallCommands,
      preCommands: props.synth.preCommands,
      postCommands: props.synth.postCommands,
      env: props.synth.env,
    };
    this.vars = props.vars ?? {};
  }

  /**
   * Template scope exposed as `pipeline.*` to pipeline configs, plugin specs, and
   * the source builder. Built once here so every consumer — the synth step, each
   * stage step, and the source token — resolves `{{ pipeline.* }}` against the
   * identical snapshot (no drift between call sites).
   */
  getPipelineScope(): Record<string, unknown> {
    return {
      pipeline: {
        projectName: this.project,
        project: this.project,
        // The id, not the name: `organization` carries the name. (Was an alias
        // of the name, so `pipeline-builder/{{ pipeline.orgId }}/…` named a
        // secret no store command writes.)
        orgId: this.orgId,
        organization: this.organization,
        pipelineName: this.pipelineName,
        metadata: this.metadata.merged,
        vars: this.vars,
      },
    };
  }

  /**
   * Validates BuilderProps to ensure all required fields are present.
   * Throws an error with detailed messages if validation fails.
   */
  private validateProps(props: BuilderProps): void {
    const errors: string[] = [];

    if (!props.project) {
      errors.push('BuilderProps.project is required');
    }

    if (!props.organization) {
      errors.push('BuilderProps.organization is required');
    }

    if (!props.synth?.source) {
      errors.push('BuilderProps.synth.source is required');
    }

    if (!props.synth?.plugin) {
      errors.push('BuilderProps.synth.plugin is required');
    } else if (!props.synth.plugin.name?.trim()) {
      errors.push('BuilderProps.synth.plugin.name must be a non-empty string');
    }

    // Validate repo format for GitHub and CodeStar sources (both use "owner/repo")
    const sourceType = props.synth?.source?.type;
    if (sourceType === 'github' || sourceType === 'codestar') {
      const repo = props.synth?.source?.options?.repo;
      if (repo && !repo.includes('/')) {
        errors.push(`Invalid ${sourceType} repository format: "${repo}". Expected format: "owner/repo"`);
      }
    }

    // Validate pipeline name length (AWS max 100 characters)
    const MAX_PIPELINE_NAME_LENGTH = CoreConstants.PIPELINE_NAME_MAX_LENGTH;
    const pipelineName = nonBlank(props.pipelineName)
      ?? defaultPipelineName(props.organization ?? '', props.project ?? '');
    if (pipelineName.length > MAX_PIPELINE_NAME_LENGTH) {
      errors.push(`Pipeline name "${pipelineName}" exceeds AWS maximum of ${MAX_PIPELINE_NAME_LENGTH} characters (${pipelineName.length})`);
    }

    // The name is the pipeline's identity everywhere else (the failure alarm, the
    // artifact bucket tag, `{{ pipeline.pipelineName }}`, event correlation), so a
    // `codepipeline:pipelinename` metadata value that renamed only the CodePipeline
    // left all of those on the other name. It may only restate the name.
    const metadataName = pipelineScopeMetadata(props)[MetadataKeys.PIPELINE_NAME];
    if (metadataName !== undefined && String(metadataName).trim() !== pipelineName) {
      errors.push(`Metadata ${MetadataKeys.PIPELINE_NAME}="${String(metadataName)}" disagrees with the pipeline name "${pipelineName}": set the pipeline's name instead`);
    }

    // Validate stages
    if (props.stages) {
      const stageNames = new Set<string>();
      for (const stage of props.stages) {
        if (!stage.stageName?.trim()) {
          errors.push('Each stage must have a non-empty stageName');
        } else if (stageNames.has(stage.stageName)) {
          errors.push(`Duplicate stage name: "${stage.stageName}"`);
        } else {
          stageNames.add(stage.stageName);
          const nameProblem = stageNameError(stage);
          if (nameProblem) errors.push(nameProblem);
        }
        if (!stage.steps?.length) {
          errors.push(`Stage "${stage.stageName ?? '(unnamed)'}" must have at least one step`);
        }
      }
    }

    if (errors.length > 0) {
      throw new Error(
        'Pipeline configuration validation failed:\n' +
        errors.map(e => `  - ${e}`).join('\n'),
      );
    }
  }

  /**
   * Extracts S3 source options with defaults applied.
   *
   * @returns S3 options with `objectKey` defaulting to `'source.zip'` and `trigger` defaulting to `NONE`
   * @throws {Error} If the configured source type is not `s3`
   */
  getS3Options(): Required<Pick<S3Options, 'bucketName' | 'objectKey' | 'trigger'>> & Omit<S3Options, 'bucketName' | 'objectKey' | 'trigger'> {
    const source = this.source;
    if (source.type !== 's3') {
      throw new Error('Source type is not S3');
    }

    return {
      ...source.options,
      objectKey: source.options.objectKey ?? 'source.zip',
      trigger: source.options.trigger ?? TriggerType.NONE,
    };
  }

  /**
   * Extracts GitHub source options with defaults applied.
   *
   * @returns GitHub options with `branch` defaulting to `'main'` and `trigger` defaulting to `NONE`
   * @throws {Error} If the configured source type is not `github`
   */
  getGitHubOptions(): Required<Pick<GitHubOptions, 'repo' | 'branch' | 'trigger'>> & Omit<GitHubOptions, 'repo' | 'branch' | 'trigger'> {
    const source = this.source;
    if (source.type !== 'github') {
      throw new Error('Source type is not GitHub');
    }

    return {
      ...source.options,
      branch: source.options.branch ?? 'main',
      trigger: source.options.trigger ?? TriggerType.NONE,
    };
  }

  /**
   * Extracts CodeStar source options with defaults applied.
   *
   * @returns CodeStar options with `branch` defaulting to `'main'`, `trigger` defaulting to `NONE`, and `codeBuildCloneOutput` defaulting to `false`
   * @throws {Error} If the configured source type is not `codestar`
   */
  getCodeStarOptions(): Required<Pick<CodeStarOptions, 'repo' | 'branch' | 'trigger' | 'codeBuildCloneOutput' | 'connectionArn'>> {
    const source = this.source;
    if (source.type !== 'codestar') {
      throw new Error('Source type is not CodeStar');
    }

    return {
      ...source.options,
      branch: source.options.branch ?? 'main',
      trigger: source.options.trigger ?? TriggerType.NONE,
      codeBuildCloneOutput: source.options.codeBuildCloneOutput ?? false,
    };
  }

  /**
   * Extracts CodeCommit source options with defaults applied.
   *
   * @returns CodeCommit options with `branch` defaulting to `'main'` and `trigger` defaulting to `NONE`
   * @throws {Error} If the configured source type is not `codecommit`
   */
  getCodeCommitOptions(): Required<Pick<CodeCommitOptions, 'repositoryName' | 'branch' | 'trigger'>> {
    const source = this.source;
    if (source.type !== 'codecommit') {
      throw new Error('Source type is not CodeCommit');
    }

    return {
      ...source.options,
      branch: source.options.branch ?? 'main',
      trigger: source.options.trigger ?? TriggerType.NONE,
    };
  }
}
