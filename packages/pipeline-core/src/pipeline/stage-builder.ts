// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import {
  CODEPIPELINE_MAX_ACTIONS_PER_STAGE, CODEPIPELINE_MAX_STAGES, isFailOnlyCategory, PIPELINE_MAX_STAGES, PIPELINE_MAX_STEPS_PER_STAGE,
  stepExemptionPluginMismatch, type ActiveStepExemption,
} from '@pipeline-builder/api-core';
import { Annotations } from 'aws-cdk-lib';
import type { ComputeType as CdkComputeType, IBuildImage } from 'aws-cdk-lib/aws-codebuild';
import { CodePipeline, type FileSet } from 'aws-cdk-lib/pipelines';
import { Construct } from 'constructs';
import { codePipelineStageName } from './deploy-attribution.js';
import { PluginLookup } from './plugin-lookup.js';
import { createRuntimeVulnCheckStep } from './runtime-vuln-check-step.js';
import type { StepManifestRecorder } from './step-manifest-recorder.js';
import type { StageOptions } from './step-types.js';
import { type ArtifactManager } from '../core/artifact-manager.js';
import { UniqueId } from '../core/id-generator.js';
import { failureBehaviorPinned, merge, resolveFailureBehavior } from '../core/metadata-helpers.js';
import { createCodeBuildStep } from '../core/pipeline-helpers.js';
import type { MetaDataType } from '../core/pipeline-types.js';
import { assertPluginContract, contractScopeFromTemplateScope, pluginArtifactAlias, pluginStepIdAlias, pluginStepLabel } from '../core/plugin-contract.js';
import type { RuntimeCheckStep } from '../core/runtime-check.js';

/**
 * Configuration properties for the StageBuilder
 */
export interface StageBuilderProps {
  /** CDK construct scope for creating child constructs */
  readonly scope: Construct;

  /** Hands each step its pre-resolved plugin record (fails the synth for one that was not resolved) */
  readonly pluginLookup: PluginLookup;

  /** Unique ID generator for creating deterministic construct IDs */
  readonly uniqueId: UniqueId;

  /** Global metadata inherited by all stage steps */
  readonly globalMetadata: MetaDataType;

  /** Default CodeBuild compute type for steps that don't specify one */
  readonly defaultComputeType?: CdkComputeType;

  /** Artifact manager for resolving input artifact keys to FileSets */
  readonly artifactManager?: ArtifactManager;

  /** Tenant identifier for resolving per-org secrets from AWS Secrets Manager */
  readonly orgId?: string;

  /** The image plugin-less steps run on (the resolved `pipeline-bootstrap`; see `resolveDefaultBuildImage`). */
  readonly defaultBuildImage?: IBuildImage;

  /**
   * Pipeline-level scope used to resolve `{{ pipeline.* }}` template tokens
   * inside plugin specs. Required — passed through to `createCodeBuildStep`
   * on every step.
   */
  readonly pipelineScope: Record<string, unknown>;

  /** Records each step's resolved plugin for the step manifest. */
  readonly stepManifest?: StepManifestRecorder;

  /**
   * Set when the pipeline opted in to the run-time vulnerability check
   * (`RUNTIME_VULN_CHECK_KEY`): each stage then gets a report-only verify step.
   * Carries the org platform secret the verify step authenticates with.
   */
  readonly runtimeVulnCheck?: { readonly platformSecretName: string };

  /**
   * Approved, unexpired scan-step exemptions (PipelineBuilderProps.stepExemptions):
   * each named security step still running the plugin, version and image the
   * exemption was granted for runs as non-blocking until the expiry (enforced
   * by the build itself), and the synth says so.
   */
  readonly stepExemptions?: readonly ActiveStepExemption[];
}

/**
 * Builds and adds pipeline stages (waves) to a CodePipeline.
 *
 * Each stage is resolved from high-level configuration (plugin names)
 * into CDK CodeBuild steps via PluginLookup, then added as a wave.
 *
 * @example
 * ```typescript
 * const stageBuilder = new StageBuilder({
 *   scope: this,
 *   pluginLookup,
 *   uniqueId,
 *   globalMetadata: mergedMetadata,
 * });
 * stageBuilder.addStage(pipeline, {
 *   stageName: 'Integration Tests',
 *   alias: 'integration',
 *   steps: [
 *     { plugin: { name: 'jest-integration' } },
 *     { plugin: { name: 'e2e-tests', alias: 'cypress' } },
 *   ],
 * });
 * ```
 */
/**
 * Refuse a BUILT pipeline that breaks CodePipeline's structural limits, naming
 * the stage. Run after `buildPipeline()`: it judges what CDK Pipelines really
 * produced, asset-publishing stages included, which the API's props caps
 * (PIPELINE_MAX_STAGES, PIPELINE_MAX_STEPS_PER_STAGE) cannot see.
 *
 *  - More than 50 stages: CloudFormation refuses the pipeline after the stack
 *    update has started.
 *  - A declared stage with more than 50 actions: CDK Pipelines splits it into
 *    `<name>.1`, `<name>.2`, … — renaming the stage that the deploy attribution
 *    (`pb.deploys`), step keys and exemptions name, and spending extra stages.
 *  - Any stage still over 50 actions (defensive; CodePipeline refuses it).
 *
 * `declared` is the CodePipeline name of each of the props' stages.
 */
export function assertPipelineLimits(
  pipeline: { readonly stages: ReadonlyArray<{ readonly stageName: string; readonly actions: ReadonlyArray<unknown> }> },
  declared: readonly string[],
): void {
  const names = pipeline.stages.map((s) => s.stageName);
  for (const name of declared) {
    if (names.includes(name)) continue;
    const parts = names.filter((n) => n.startsWith(`${name}.`) && /^\d+$/.test(n.slice(name.length + 1)));
    if (parts.length > 1) {
      throw new Error(
        `PIPELINE_LIMIT_EXCEEDED: stage "${name}" has more than ${CODEPIPELINE_MAX_ACTIONS_PER_STAGE} actions, so CDK Pipelines would split it into `
        + `${parts.map((p) => `"${p}"`).join(', ')} (renaming the stage deploys and exemptions are keyed by). `
        + `Give it at most ${PIPELINE_MAX_STEPS_PER_STAGE} steps, or split it into two stages yourself.`,
      );
    }
  }
  for (const stage of pipeline.stages) {
    if (stage.actions.length > CODEPIPELINE_MAX_ACTIONS_PER_STAGE) {
      throw new Error(
        `PIPELINE_LIMIT_EXCEEDED: stage "${stage.stageName}" has ${stage.actions.length} actions (CodePipeline allows ${CODEPIPELINE_MAX_ACTIONS_PER_STAGE}).`,
      );
    }
  }
  if (pipeline.stages.length > CODEPIPELINE_MAX_STAGES) {
    throw new Error(
      `PIPELINE_LIMIT_EXCEEDED: the pipeline has ${pipeline.stages.length} stages (CodePipeline allows ${CODEPIPELINE_MAX_STAGES}, `
      + `including the builder's Source, Build, UpdatePipeline and Assets stages). Declare at most ${PIPELINE_MAX_STAGES} stages.`,
    );
  }
}

export class StageBuilder {
  private readonly scope: Construct;
  private readonly pluginLookup: PluginLookup;
  private readonly uniqueId: UniqueId;
  private readonly globalMetadata: MetaDataType;
  private readonly defaultComputeType?: CdkComputeType;
  private readonly artifactManager?: ArtifactManager;
  private readonly orgId?: string;
  private readonly defaultBuildImage?: IBuildImage;
  private readonly pipelineScope: Record<string, unknown>;
  private readonly stepManifest?: StepManifestRecorder;
  private readonly runtimeVulnCheck?: { readonly platformSecretName: string };
  private readonly stepExemptions: ReadonlyMap<string, ActiveStepExemption>;

  constructor(props: StageBuilderProps) {
    this.scope = props.scope;
    this.stepExemptions = new Map((props.stepExemptions ?? []).map((e) => [e.stepKey, e]));
    this.pluginLookup = props.pluginLookup;
    this.uniqueId = props.uniqueId;
    this.globalMetadata = props.globalMetadata;
    this.defaultComputeType = props.defaultComputeType;
    this.artifactManager = props.artifactManager;
    this.orgId = props.orgId;
    this.defaultBuildImage = props.defaultBuildImage;
    this.pipelineScope = props.pipelineScope;
    this.stepManifest = props.stepManifest;
    this.runtimeVulnCheck = props.runtimeVulnCheck;
  }

  /**
   * Resolves a stage's plugin-based step configs into CodeBuild steps
   * and adds them as a wave to the pipeline.
   */
  addStage(pipeline: CodePipeline, stage: StageOptions): void {
    const stageAlias = codePipelineStageName(stage);
    const checked: RuntimeCheckStep[] = [];

    const preSteps = stage.steps
      .filter(s => (s.position ?? 'pre') === 'pre')
      .map(s => this.resolveStep(s, stage.stageName, stageAlias, checked));
    const postSteps = stage.steps
      .filter(s => s.position === 'post')
      .map(s => this.resolveStep(s, stage.stageName, stageAlias, checked));

    // Run-time check: one verify step per stage, running BESIDE the stage's
    // steps — it reports the images' current vulnerability state into the build
    // log and never gates them. A stage with no image-backed step has nothing
    // to ask about.
    if (this.runtimeVulnCheck && checked.length > 0) {
      preSteps.unshift(createRuntimeVulnCheckStep({
        id: this.uniqueId.generate(`stage:${stageAlias}:runtime-vuln-check`),
        steps: checked,
        platformSecretName: this.runtimeVulnCheck.platformSecretName,
      }));
    }

    pipeline.addWave(stageAlias, {
      ...(preSteps.length > 0 && { pre: preSteps }),
      ...(postSteps.length > 0 && { post: postSteps }),
    });
  }

  private resolveStep(
    stepConfig: StageOptions['steps'][number],
    stageName: string,
    stageAlias: string,
    checked: RuntimeCheckStep[],
  ) {
    // The step label every per-step record keys on (lookup context, manifest,
    // runtime check) — what the platform's security view joins them by.
    const stepKey = pluginStepLabel(stageName, stepConfig.plugin);
    const plugin = this.pluginLookup.plugin(stepConfig.plugin, stepKey);
    // Contract: the pipeline must supply the plugin's required
    // metadata/vars with the declared types. The API refuses such a pipeline
    // at create/update; this stops one that reached synth another way.
    assertPluginContract(plugin, contractScopeFromTemplateScope(this.pipelineScope),
      `${stageName}/${pluginStepIdAlias(stepConfig.plugin)}`);
    // Per-step plugin config lives on the plugin reference (`plugin.metadata` —
    // e.g. JAVA_VERSION/KOTLIN_VERSION/computetype overrides). pluginLookup.plugin()
    // returns the resolved CATALOG plugin, without the reference's metadata, so
    // merge it here — otherwise per-step overrides are
    // silently ignored and the build falls back to plugin defaults.
    // Order (last wins): global < plugin-ref metadata < step-level metadata.
    const stepMetadata = merge(this.globalMetadata, stepConfig.plugin.metadata ?? {}, stepConfig.metadata ?? {});
    // TWO different identities, deliberately kept apart:
    //  - `stepIdAlias` names the CDK construct. For an unqualified reference
    //    it stays as it always was (`alias ?? name`), because changing it
    //    renames the CodeBuild project's logical id and CloudFormation would
    //    REPLACE every unaliased step's project on the next deploy — for no
    //    benefit. A `publisher` reference adds the publisher.
    //  - `pluginAlias` is the ARTIFACT-KEY segment and must follow the one rule
    //    every key consumer uses (`pluginArtifactAlias`). Reusing the construct
    //    value would register `…:nodejs-build:dist` for an unaliased step while
    //    the UI asks for `…:nodejs-build-alias:dist`, and synth would fail.
    const stepIdAlias = pluginStepIdAlias(stepConfig.plugin);
    const pluginAlias = pluginArtifactAlias(stepConfig.plugin);

    if (stepConfig.inputArtifact && !this.artifactManager) {
      throw new Error(
        `Step "${stepIdAlias}" requires inputArtifact but no artifactManager is configured.`,
      );
    }
    if (stepConfig.additionalInputArtifacts?.length && !this.artifactManager) {
      throw new Error(
        `Step "${stepIdAlias}" requires additionalInputArtifacts but no artifactManager is configured.`,
      );
    }

    const input = stepConfig.inputArtifact && this.artifactManager
      ? this.artifactManager.getOutput(stepConfig.inputArtifact)
      : undefined;

    // Keyed by mount directory: two inputs landing on the same directory (two
    // steps' `dist` outputs with no explicit `directory`) would collapse to the
    // last one and the step would silently run without the first.
    let additionalInputs: Record<string, FileSet> | undefined;
    if (stepConfig.additionalInputArtifacts?.length && this.artifactManager) {
      additionalInputs = {};
      for (const { artifact, directory } of stepConfig.additionalInputArtifacts) {
        const mount = directory || artifact.outputDirectory;
        if (Object.hasOwn(additionalInputs, mount)) {
          throw new Error(
            `Step "${stepIdAlias}" mounts two additional input artifacts at "${mount}". `
            + 'Give each additionalInputArtifacts entry its own `directory`.',
          );
        }
        additionalInputs[mount] = this.artifactManager.getOutput(artifact);
      }
    }

    const authoredFailureBehavior = stepConfig.failureBehavior ?? plugin.failureBehavior;
    const exemption = this.activeExemption(stepKey, plugin);
    if (exemption) {
      // The break-glass: an approved, unexpired exemption of this security step.
      // It runs and reports as usual, but its failure no longer stops the
      // pipeline until the expiry, which the build checks itself.
      Annotations.of(this.scope).addWarningV2(
        'pipeline-builder:step-exempted',
        `Step "${stepKey}" (${plugin.name}@${plugin.version}) is EXEMPT until ${exemption.expiresAt}: its scan runs, but a failure does not stop the pipeline before then `
        + `(exemption ${exemption.id}, requested by ${exemption.requestedBy}, approved by ${exemption.approvedBy}${exemption.approval === 'sole_member' ? ' as the sole member' : ''}).`,
      );
    } else if (failureBehaviorPinned(plugin.category, authoredFailureBehavior)) {
      // The API refuses this (FAILURE_BEHAVIOR_NOT_ALLOWED); it got here from
      // props that never went through the API (a CDK user's own props or a
      // local props file). Run it as 'fail' and say so in the synth output.
      Annotations.of(this.scope).addWarningV2(
        'pipeline-builder:failure-behavior-pinned',
        `Step "${stepKey}" (${plugin.name}) declares failureBehavior "${authoredFailureBehavior}", but ${plugin.category} steps always fail the pipeline: it runs as "fail". Remove failureBehavior from the step.`,
      );
    }

    const step = createCodeBuildStep({
      id: this.uniqueId.generate(`stage:${stageAlias}:${stepIdAlias}`),
      uniqueId: this.uniqueId,
      plugin,
      metadata: stepMetadata,
      network: stepConfig.network,
      scope: this.scope,
      defaultComputeType: this.defaultComputeType,
      input,
      additionalInputs,
      artifactManager: this.artifactManager,
      stageName,
      stageAlias,
      pluginAlias,
      preInstallCommands: stepConfig.preInstallCommands,
      postInstallCommands: stepConfig.postInstallCommands,
      preCommands: stepConfig.preCommands,
      postCommands: stepConfig.postCommands,
      env: stepConfig.env,
      timeout: stepConfig.timeout ?? plugin.timeout ?? undefined,
      // A fail-only-category plugin always runs as 'fail' — see resolveFailureBehavior.
      failureBehavior: resolveFailureBehavior(plugin.category, authoredFailureBehavior),
      ...(exemption ? { exemption: { id: exemption.id, expiresAt: exemption.expiresAt } } : {}),
      orgId: this.orgId,
      defaultBuildImage: this.defaultBuildImage,
      pipelineScope: this.pipelineScope,
    });
    this.stepManifest?.record(step, plugin, stepKey);
    if (plugin.imageDigest && plugin.buildType !== 'metadata_only') {
      checked.push({ stepKey, imageDigest: plugin.imageDigest });
    }
    return step;
  }

  /**
   * The approved exemption for `stepKey`, when it is still unexpired at synth
   * time, the step's plugin is one that always fails (only a security step
   * can be exempted; the API refuses any other), and the step still runs the
   * plugin, version and image it was granted for. An exemption the step no
   * longer matches is NOT applied (the step blocks) and the synth says why.
   */
  private activeExemption(stepKey: string, plugin: { name: string; version: string; imageDigest?: string | null; category?: string | null }): ActiveStepExemption | undefined {
    const e = this.stepExemptions.get(stepKey);
    if (!e || !isFailOnlyCategory(plugin.category ?? undefined)) return undefined;
    if (Date.parse(e.expiresAt) <= Date.now()) return undefined;
    const mismatch = stepExemptionPluginMismatch(e, plugin);
    if (mismatch) {
      Annotations.of(this.scope).addWarningV2(
        'pipeline-builder:step-exemption-mismatch',
        `Step "${stepKey}" has scan-step exemption ${e.id}, but ${mismatch}: the exemption does NOT apply and the step blocks the pipeline as usual. `
        + 'Request a new exemption for the step as it is now.',
      );
      return undefined;
    }
    return e;
  }

  /**
   * Resolves and adds multiple stages as waves to the pipeline, in order.
   */
  addStages(pipeline: CodePipeline, stages: StageOptions[]): void {
    for (const stage of stages) {
      this.addStage(pipeline, stage);
    }
  }
}
