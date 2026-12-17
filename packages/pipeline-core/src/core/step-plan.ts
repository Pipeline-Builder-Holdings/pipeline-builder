// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * A plugin step's plan — its inputs from the pipeline, the env it runs with and
 * the commands it runs, in order — as the CodeBuild step builder
 * (pipeline-helpers.ts) and the pipeline's own env (pipeline-builder.ts) render
 * it. CDK-free and exported from the package root so anything that EXPLAINS a
 * step (Ask's step inspector) reads the same inputs, merge and order as the build.
 */

import { PLUGIN_FAILURE_BEHAVIORS, type PluginFailureBehavior as FailureBehavior } from '@pipeline-builder/api-core';
import { asInt, buildConfigFromMetadata, metadataObject, networkConfigFromMetadata, STEP_METADATA_NAMESPACE, stepMetadataKey } from './metadata-config.js';
import { STEP_BOOTSTRAP_CMD, extractMetadataEnv, merge, resolveFailureBehavior, wrapCommandsForExemption, wrapCommandsForFailureBehavior, type StepExemptionGate } from './metadata-helpers.js';
import type { NetworkConfig } from './network-types.js';
import { PIPELINE_REGISTRATION_SECRET_ENV } from './pipeline-registration.js';
import { CDK_METADATA_PREFIX, PluginType, type MetaDataType } from './pipeline-types.js';
import { PLATFORM_CA_BUNDLE_ENV, PLATFORM_TLS_VERIFY_ENV } from './platform-tls.js';
import { SECURITY_REPORT_KEY_ENV, SECURITY_REPORT_UPLOAD_ENV } from './security-reports.js';

/** Custom commands and env a pipeline injects around a plugin's own. */
export interface StepCustomization {
  /** Commands to run before the plugin's install commands */
  readonly preInstallCommands?: string[];

  /** Commands to run after the plugin's install commands */
  readonly postInstallCommands?: string[];

  /** Commands to run before the plugin's build commands */
  readonly preCommands?: string[];

  /** Commands to run after the plugin's build commands */
  readonly postCommands?: string[];

  /** Custom environment variables merged on top of the plugin's env */
  readonly env?: Record<string, string>;
}

// -----------------------------------------------------------------------------
// The step's inputs from the pipeline
// -----------------------------------------------------------------------------

/** The step-level fields of a pipeline's synth (`props.synth`) or stage step (`props.stages[i].steps[j]`) the build reads. */
interface StepConfigLike {
  readonly metadata?: unknown;
  readonly env?: unknown;
  readonly preInstallCommands?: unknown;
  readonly postInstallCommands?: unknown;
  readonly preCommands?: unknown;
  readonly postCommands?: unknown;
  readonly network?: unknown;
}

/** A stage step's config: the synth's fields plus its plugin reference's metadata, failureBehavior and timeout. */
interface StageStepConfigLike extends StepConfigLike {
  readonly plugin?: { readonly metadata?: unknown } | null;
  readonly failureBehavior?: unknown;
  readonly timeout?: unknown;
}

/** What one step's build takes from the pipeline (createCodeBuildStep's options), see {@link stepPlanInputs}. */
export interface StepPlanInputs {
  /** The pipeline's metadata for the step (the plugin's own metadata goes under it, in the builder). */
  readonly metadata: MetaDataType;
  readonly customization: StepCustomization;
  /** The step's network config, as the pipeline wrote it. */
  readonly network?: NetworkConfig;
  /** failureBehavior as authored (step, else plugin); none on the synth step. */
  readonly authoredFailureBehavior?: FailureBehavior;
  /** The failureBehavior the step runs with (a fail-only category always fails); none on the synth step. */
  readonly failureBehavior?: FailureBehavior;
  /** The programmatic timeout in minutes (step, else plugin); the synth step has none. */
  readonly timeout?: number;
}

const isFailureBehavior = (v: unknown): v is FailureBehavior => (PLUGIN_FAILURE_BEHAVIORS as readonly unknown[]).includes(v);
const asObject = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const absent = (v: unknown): v is undefined | null => v === undefined || v === null;
const isScalar = (v: unknown): v is string | number | boolean => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean';

/**
 * Reads a step's own fields from pipeline JSON, which the API stores untyped
 * (the step schema passes them through). A scalar is the string CodeBuild runs
 * with (`PORT: 8080` → `"8080"`); anything the build cannot run with stops the
 * synth naming the step and field, never silently dropped.
 */
function stepFieldReader(label: string) {
  const refuse = (field: string, what: string, got: unknown): never => {
    throw new Error(`Step "${label}": ${field} must be ${what}, got ${JSON.stringify(got)}`);
  };
  return {
    commands(field: string, v: unknown): string[] | undefined {
      if (absent(v)) return undefined;
      if (!Array.isArray(v)) return refuse(field, 'a list of commands', v);
      return v.map((c, i) => (isScalar(c) ? String(c) : refuse(`${field}[${i}]`, 'a command (a string)', c)));
    },
    env(v: unknown): Record<string, string> | undefined {
      if (absent(v)) return undefined;
      if (typeof v !== 'object' || Array.isArray(v)) return refuse('env', 'an object of variables', v);
      return Object.fromEntries(Object.entries(v as Record<string, unknown>)
        .filter(([, value]) => !absent(value))
        .map(([name, value]) => [name, isScalar(value) ? String(value) : refuse(`env.${name}`, 'a string', value)]));
    },
    timeout(v: unknown): number | undefined {
      if (absent(v) || (typeof v === 'string' && v.trim() === '')) return undefined;
      const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.trim()) : NaN;
      return Number.isFinite(n) && n >= 0 ? n : refuse('timeout', 'a number of minutes, 0 or more', v);
    },
    failureBehavior(v: unknown): FailureBehavior | undefined {
      if (absent(v)) return undefined;
      return isFailureBehavior(v) ? v : refuse('failureBehavior', `one of ${PLUGIN_FAILURE_BEHAVIORS.join(', ')}`, v);
    },
  };
}

/**
 * One step's build inputs from the pipeline — the one derivation the synth
 * (pipeline-configuration for the synth step, stage-builder for a stage step)
 * and anything explaining a step share. `label` names the step in a refusal
 * (`synth`, or the stage step's `<stage>/<plugin>` key).
 *
 * Metadata, last wins: `inherited` (global ← defaults.metadata) ← the synth's
 * `metadata`; for a stage step, `inherited` ← the plugin reference's metadata ←
 * the step's metadata. failureBehavior and timeout are the step's, else the
 * plugin's, and only a stage step has them.
 */
export function stepPlanInputs(
  inherited: MetaDataType,
  step: { synth: StepConfigLike } | { stage: StageStepConfigLike },
  plugin: { category?: string | null; failureBehavior?: string | null; timeout?: number | null } = {},
  label: string = 'synth' in step ? 'synth' : 'step',
): StepPlanInputs {
  const read = stepFieldReader(label);
  const cfg: StepConfigLike = 'synth' in step ? step.synth : step.stage;
  const customization: StepCustomization = {
    preInstallCommands: read.commands('preInstallCommands', cfg.preInstallCommands),
    postInstallCommands: read.commands('postInstallCommands', cfg.postInstallCommands),
    preCommands: read.commands('preCommands', cfg.preCommands),
    postCommands: read.commands('postCommands', cfg.postCommands),
    env: read.env(cfg.env),
  };
  const network = (cfg.network ?? undefined) as NetworkConfig | undefined;
  if ('synth' in step) {
    return { metadata: merge(inherited, asObject(cfg.metadata) as MetaDataType), customization, ...(network !== undefined && { network }) };
  }
  const stage = step.stage;
  // The plugin's own failureBehavior and timeout are validated when it is published.
  const authoredFailureBehavior = read.failureBehavior(stage.failureBehavior)
    ?? (isFailureBehavior(plugin.failureBehavior) ? plugin.failureBehavior : undefined);
  const timeout = read.timeout(stage.timeout) ?? (typeof plugin.timeout === 'number' ? plugin.timeout : undefined);
  return {
    metadata: merge(inherited, asObject(asObject(stage.plugin).metadata) as MetaDataType, asObject(stage.metadata) as MetaDataType),
    customization,
    ...(network !== undefined && { network }),
    ...(authoredFailureBehavior && { authoredFailureBehavior }),
    failureBehavior: resolveFailureBehavior(plugin.category ?? undefined, authoredFailureBehavior),
    ...(timeout !== undefined && { timeout }),
  };
}

// -----------------------------------------------------------------------------
// The pipeline-wide env every CodeBuild project gets
// -----------------------------------------------------------------------------

/** Build-env names for the platform image registry an app image is pushed to (docker-build `REGISTRY_TYPE=platform`). */
export const PLATFORM_IMAGE_REGISTRY_ENV = 'PB_IMAGE_REGISTRY';
export const PLATFORM_IMAGE_NAMESPACE_ENV = 'PB_IMAGE_NAMESPACE';
export const PLATFORM_REGISTRY_SECRET_ENV = 'PB_REGISTRY_SECRET_NAME';

const REGISTRY_CONFIGURED = 'the platform runs an image registry';
const TLS_UNVERIFIED = 'the platform\'s certificate is not verified (PLATFORM_TLS_VERIFY=false)';

/**
 * The env the pipeline's `codeBuildDefaults` give EVERY CodeBuild project
 * (pipeline-builder `resolveDefaults` builds it with {@link pipelineDefaultEnv},
 * so it can set no other name): what sets each, and when a name is set only on
 * some platforms. A step's own env wins over it.
 */
export const PIPELINE_DEFAULT_ENV = {
  PLATFORM_BASE_URL: { setBy: 'the platform URL a step calls back to' },
  PIPELINE_ID: { setBy: 'the pipeline\'s id' },
  PLATFORM_SECRET_NAME: { setBy: 'the name of the organization\'s platform-credential secret' },
  [PLATFORM_IMAGE_REGISTRY_ENV]: { setBy: 'the platform image registry an app image is pushed to', when: REGISTRY_CONFIGURED },
  [PLATFORM_IMAGE_NAMESPACE_ENV]: { setBy: 'the organization\'s namespace in that registry', when: REGISTRY_CONFIGURED },
  [PLATFORM_REGISTRY_SECRET_ENV]: { setBy: 'the name of the organization\'s registry-push secret', when: REGISTRY_CONFIGURED },
  [PIPELINE_REGISTRATION_SECRET_ENV]: { setBy: 'the name of the secret the synth registers the pipeline with' },
  NODE_TLS_REJECT_UNAUTHORIZED: { setBy: 'the platform\'s TLS setting', when: TLS_UNVERIFIED },
  [PLATFORM_TLS_VERIFY_ENV]: { setBy: 'the platform\'s TLS setting', when: TLS_UNVERIFIED },
  [PLATFORM_CA_BUNDLE_ENV]: { setBy: 'the platform\'s private certificate authority', when: 'the platform uses a private certificate authority' },
} as const satisfies Record<string, { setBy: string; when?: string }>;

export type PipelineDefaultEnvName = keyof typeof PIPELINE_DEFAULT_ENV;

/** The pipeline-wide CodeBuild env from its values: a name with no value is not set. */
export function pipelineDefaultEnv(values: Partial<Record<PipelineDefaultEnvName, string | undefined>>): Record<string, { value: string }> {
  return Object.fromEntries(
    (Object.keys(PIPELINE_DEFAULT_ENV) as PipelineDefaultEnvName[])
      .filter((name) => typeof values[name] === 'string' && values[name] !== '')
      .map((name) => [name, { value: values[name]! }]),
  );
}

// -----------------------------------------------------------------------------
// The step's env
// -----------------------------------------------------------------------------

/**
 * Where a step env variable came from, in build order (the last one wins): the
 * pipeline-wide `platform` env, the plan's layers (`plugin`, `metadata`,
 * `step`), a metadata env door (`metadata-env`, {@link metadataEnvDoors}), a
 * Secrets Manager variable (`secret`), then the action env (`build`).
 */
export type EnvSource = 'platform' | 'plugin' | 'metadata' | 'step' | 'metadata-env' | 'secret' | 'build';

/**
 * The action env every built step gets (createCodeBuildStep: CodeBuildStep /
 * ShellStep `env`, after the plan's env).
 */
export const STEP_ACTION_ENV = { PIPELINE_EXECUTION_ID: '#{codepipeline.PipelineExecutionId}' } as const satisfies Record<string, string>;

/**
 * The plugin secrets the builder injects as Secrets Manager variables: only the
 * REQUIRED ones (CodeBuild fails a build whose Secrets Manager variable is
 * missing, so an optional secret is never force-injected).
 */
export function requiredStepSecrets<S extends { name: string; required?: boolean }>(plugin: { secrets?: readonly S[] | null }): S[] {
  return (plugin.secrets ?? []).filter((s) => s.required === true);
}

/** Whether a step's env opts in to security-report upload (core/security-reports.ts), so the builder injects the upload key. */
export function stepUploadsReports(env: Record<string, string>): boolean {
  return env[SECURITY_REPORT_UPLOAD_ENV] === 'true';
}

/** The env sources of a step, in merge order (lowest priority first). */
function envLayers(
  plugin: { env?: Record<string, string> }, metadata: MetaDataType, customEnv?: Record<string, string>,
): Array<[EnvSource, Record<string, string>]> {
  return [
    ['plugin', plugin.env ?? {}],
    ['metadata', extractMetadataEnv(metadata)],
    ['step', customEnv ?? {}],
  ];
}

/**
 * A step's environment variables.
 *
 * Merge order (last wins):
 *   1. plugin.env — plugin default env vars (lowest priority)
 *   2. non-namespaced metadata keys — e.g. PYTHON_VERSION, WORKDIR
 *   3. customEnv — per-step custom env vars (highest priority)
 */
export function buildStepEnv(plugin: { env?: Record<string, string> }, metadata: MetaDataType, customEnv?: Record<string, string>): Record<string, string> {
  return Object.assign({}, ...envLayers(plugin, metadata, customEnv).map(([, layer]) => layer)) as Record<string, string>;
}

/** A CodeBuild environment variable as metadata writes it (`{ value, type? }`). */
export interface MetadataEnvVar { value: string; type?: string }

/** One metadata door that sets env: its key, the level it applies at, and its variables. */
export interface MetadataEnvDoor {
  readonly key: string;
  /** `project`: the CodeBuild project's env (under Secrets Manager variables); `action`: the action env (over everything but {@link STEP_ACTION_ENV}). */
  readonly level: 'project' | 'action';
  readonly vars: Record<string, MetadataEnvVar>;
}

/** A metadata env map: a plain value becomes `{ value }`, an object keeps its `type`. */
function envVarMap(raw: Record<string, unknown> | undefined): Record<string, MetadataEnvVar> {
  return Object.fromEntries(Object.entries(raw ?? {}).filter(([, v]) => v !== undefined && v !== null).map(([name, v]) => {
    if (typeof v === 'object' && !Array.isArray(v)) {
      const o = v as Record<string, unknown>;
      return [name, { ...o, value: String(o.value ?? '') } as MetadataEnvVar];
    }
    return [name, { value: String(v) }];
  }));
}

/** The variables a step's doors at one level set, merged in build order (last wins). */
export function metadataDoorEnv(doors: readonly MetadataEnvDoor[], level: MetadataEnvDoor['level']): Record<string, MetadataEnvVar> {
  return Object.assign({}, ...doors.filter((d) => d.level === level).map((d) => d.vars)) as Record<string, MetadataEnvVar>;
}

/**
 * The metadata doors that set a built step's env, in the order the builder
 * applies them. A CodeBuildStep: `codebuildstep:buildenvironment`'s
 * `environmentVariables`, then `codebuild:buildenvironment:environmentvariables`
 * (both project env, under the Secrets Manager variables), then
 * `codebuildstep:env` (action env). A ShellStep: `shellstep:env` (its env is
 * action env). Each MERGES into the step's env; a JSON string is read as its
 * object (the metadata picker types these as strings).
 */
export function metadataEnvDoors(metadata: MetaDataType, kind: 'shell' | 'codebuild', stepId: string): MetadataEnvDoor[] {
  const read = (key: string): Record<string, unknown> | undefined => metadataObject(metadata[key], key, stepId);
  if (kind === 'shell') {
    const key = stepMetadataKey(STEP_METADATA_NAMESPACE.SHELL_STEP, 'env');
    return [{ key, level: 'action', vars: envVarMap(read(key)) }];
  }
  const buildEnvKey = stepMetadataKey(STEP_METADATA_NAMESPACE.CODE_BUILD_STEP, 'buildEnvironment');
  const varsKey = stepMetadataKey(STEP_METADATA_NAMESPACE.BUILD_ENVIRONMENT, 'environmentVariables');
  const envKey = stepMetadataKey(STEP_METADATA_NAMESPACE.CODE_BUILD_STEP, 'env');
  return [
    { key: buildEnvKey, level: 'project', vars: envVarMap(metadataObject(read(buildEnvKey)?.environmentVariables, `${buildEnvKey}.environmentVariables`, stepId)) },
    { key: varsKey, level: 'project', vars: envVarMap(read(varsKey)) },
    { key: envKey, level: 'action', vars: envVarMap(read(envKey)) },
  ];
}

// -----------------------------------------------------------------------------
// The built step
// -----------------------------------------------------------------------------

/** What the builder reads to build one plugin step (createCodeBuildStep's options). */
export interface BuiltStepInput {
  readonly plugin: {
    readonly name?: string | null;
    readonly version?: string | null;
    readonly pluginType?: string | null;
    readonly buildType?: string | null;
    readonly env?: Record<string, string> | null;
    readonly metadata?: MetaDataType | null;
    readonly secrets?: ReadonlyArray<{ name: string; required?: boolean }> | null;
  };
  /** The pipeline's metadata for the step ({@link StepPlanInputs.metadata}). */
  readonly metadata?: MetaDataType;
  /** The step's custom env. */
  readonly env?: Record<string, string>;
  readonly timeout?: number;
  readonly network?: unknown;
  /** Without one no Secrets Manager variable can be named; every platform pipeline has one, so an explanation assumes it. */
  readonly orgId?: string | null;
  /**
   * Whether the plugin's image resolves (the builder's `resolvePluginImage`, which
   * also needs the registry config and a scope). Unset: whenever the plugin has
   * an image, as on every platform build.
   */
  readonly pluginImage?: boolean;
}

/** The step's metadata as the builder merges it: the plugin's catalog metadata under the pipeline's. */
export function builtStepMetadata(step: BuiltStepInput): MetaDataType {
  return merge(step.plugin.metadata ?? {}, step.metadata ?? {});
}

/** Whether the plugin's own image runs the step (pipeline-helpers `resolvePluginImage`; a metadata-only plugin has none). */
const runsPluginImage = (plugin: BuiltStepInput['plugin']): boolean => plugin.buildType !== 'metadata_only' && !!plugin.name && !!plugin.version;

/**
 * Why a ShellStep plugin is built as a CodeBuildStep: whatever only a
 * CodeBuildStep can carry — the plugin's image, Secrets Manager variables, a
 * timeout, a network, build-environment or `codebuildstep:*` metadata. Empty:
 * it stays a ShellStep.
 */
export function shellStepPromotion(step: BuiltStepInput): string[] {
  const merged = builtStepMetadata(step);
  const orgId = step.orgId === undefined ? 'assumed' : step.orgId;
  const secretEnv = !!orgId && (requiredStepSecrets(step.plugin).length > 0 || stepUploadsReports(buildStepEnv({ env: step.plugin.env ?? {} }, merged, step.env)));
  const codeBuildStepKeys = Object.keys(buildConfigFromMetadata(merged, STEP_METADATA_NAMESPACE.CODE_BUILD_STEP));
  return [
    (step.pluginImage ?? runsPluginImage(step.plugin)) && 'the plugin image is actually used',
    secretEnv && 'its Secrets Manager env vars are injected',
    step.timeout && 'its timeout applies',
    (step.network ?? networkConfigFromMetadata(merged)) && 'it runs in its network',
    Object.keys(buildConfigFromMetadata(merged, STEP_METADATA_NAMESPACE.BUILD_ENVIRONMENT)).length > 0 && 'its build-environment metadata applies',
    codeBuildStepKeys.length > 0 && `its CodeBuildStep metadata (${codeBuildStepKeys.join(', ')}) applies`,
  ].filter((reason): reason is string => typeof reason === 'string');
}

/** The construct the builder makes for a step. */
export type BuiltStepKind = 'manual-approval' | 'shell' | 'codebuild';

export function builtStepKind(step: BuiltStepInput): BuiltStepKind {
  if (step.plugin.pluginType === PluginType.MANUAL_APPROVAL_STEP) return 'manual-approval';
  if (step.plugin.pluginType === PluginType.SHELL_STEP && shellStepPromotion(step).length === 0) return 'shell';
  return 'codebuild';
}

/** The `aws:cdk:*` metadata keys the built step carries (CodeBuild construct settings, never env). */
export function stepMetadataOverrideKeys(step: BuiltStepInput): string[] {
  return Object.keys(builtStepMetadata(step)).filter((key) => key.startsWith(CDK_METADATA_PREFIX));
}

/** The metadata keys that replace the step's programmatic install/build commands on its path (a ShellStep reads `shellstep:*`, a CodeBuildStep `codebuildstep:*`). */
export function stepCommandOverrideKeys(step: BuiltStepInput): string[] {
  const kind = builtStepKind(step);
  if (kind === 'manual-approval') return [];
  const merged = builtStepMetadata(step);
  const ns = kind === 'shell' ? STEP_METADATA_NAMESPACE.SHELL_STEP : STEP_METADATA_NAMESPACE.CODE_BUILD_STEP;
  return ['installCommands', 'commands'].map((prop) => stepMetadataKey(ns, prop)).filter((key) => merged[key] !== undefined);
}

/** The step's timeout in minutes as built: a `codebuildstep:timeout` metadata value replaces the programmatic one; a ShellStep or approval has none. */
export function builtStepTimeoutMinutes(step: BuiltStepInput): number | undefined {
  if (builtStepKind(step) !== 'codebuild') return undefined;
  const meta = builtStepMetadata(step)[stepMetadataKey(STEP_METADATA_NAMESPACE.CODE_BUILD_STEP, 'timeout')];
  return meta !== undefined ? asInt(meta) : step.timeout;
}

/** One variable of the built step's env, with every source that set it. */
export interface ExplainedEnvVar {
  name: string;
  /** The winning value; '' for a secret reference or a pipeline-wide (`platform`) value, which are never read here. */
  value: string;
  setBy: EnvSource[];
  /** The metadata key that set the winning value (source `metadata` or `metadata-env`). */
  metadataKey?: string;
  /** The winning value is a Secrets Manager / Parameter Store reference: whose. */
  secret?: 'plugin-secret' | 'report-key' | 'metadata-reference';
  /** A pipeline-wide name set only on some platforms: when. */
  when?: string;
}

/**
 * The BUILT step's env, in build order (the last one wins): the pipeline-wide
 * env ({@link PIPELINE_DEFAULT_ENV}), the plan's layers ({@link buildStepEnv}),
 * the metadata env doors ({@link metadataEnvDoors}) and Secrets Manager
 * variables (each required plugin secret, then the report-upload key when the
 * step opts in) at their levels, then {@link STEP_ACTION_ENV}. A manual approval
 * step has none.
 */
export function explainBuiltStepEnv(step: BuiltStepInput, stepId = 'step'): ExplainedEnvVar[] {
  const kind = builtStepKind(step);
  if (kind === 'manual-approval') return [];
  const merged = builtStepMetadata(step);
  const rows = new Map<string, ExplainedEnvVar>();
  const set = (name: string, source: EnvSource, value: string, extra: Pick<ExplainedEnvVar, 'metadataKey' | 'secret' | 'when'> = {}): void => {
    const prev = rows.get(name);
    rows.set(name, { name, value, setBy: [...(prev?.setBy ?? []), source], ...extra });
  };

  for (const [name, d] of Object.entries(PIPELINE_DEFAULT_ENV) as Array<[string, { when?: string }]>) set(name, 'platform', '', d.when ? { when: d.when } : {});
  const planEnv = buildStepEnv({ env: step.plugin.env ?? {} }, merged, step.env);
  for (const [source, layer] of envLayers({ env: step.plugin.env ?? {} }, merged, step.env)) {
    for (const [name, value] of Object.entries(layer)) set(name, source, value, source === 'metadata' ? { metadataKey: name } : {});
  }
  const door = (d: MetadataEnvDoor): void => {
    for (const [name, v] of Object.entries(d.vars)) {
      // Only the project env has variable types; the action env is plaintext.
      const reference = d.level === 'project' && v.type !== undefined && v.type !== 'PLAINTEXT';
      set(name, 'metadata-env', reference ? '' : v.value, { metadataKey: d.key, ...(reference && { secret: 'metadata-reference' as const }) });
    }
  };
  const doors = metadataEnvDoors(merged, kind, stepId);
  doors.filter((d) => d.level === 'project').forEach(door);
  if (kind === 'codebuild') {
    for (const s of requiredStepSecrets(step.plugin)) set(s.name, 'secret', '', { secret: 'plugin-secret' });
    if (stepUploadsReports(planEnv)) set(SECURITY_REPORT_KEY_ENV, 'secret', '', { secret: 'report-key' });
  }
  doors.filter((d) => d.level === 'action').forEach(door);
  for (const [name, value] of Object.entries(STEP_ACTION_ENV)) set(name, 'build', value);
  return [...rows.values()];
}

/**
 * The directory a step uploads as its output artifact. CodeBuild reads it as the
 * artifact `base-directory`, where a glob (`**\/*`, the language plugins' old
 * "everything") must match a SUBDIRECTORY: a project with every file at the repository
 * root has none, so the step failed in UPLOAD_ARTIFACTS after a successful build
 * ("no matching base directory path found"). A glob means "the whole workspace", so it
 * becomes `.`, which always exists. Normalized here, not in the plugin specs: published
 * plugin versions are immutable, and artifact keys carry the declared directory.
 */
export function stepOutputDirectory(dir: string | null | undefined): string | undefined {
  if (!dir) return undefined;
  return /[*?[]/.test(dir) ? '.' : dir;
}

/**
 * A step's install and build commands. Each list starts with the WORKDIR
 * bootstrap (defaults to './'). A plugin with an output directory (not the
 * whole workspace) creates it next, so the artifact upload always finds it;
 * custom commands go before/after the plugin's. Build commands (never install
 * commands) are wrapped by the exemption gate when there is one, else by
 * failureBehavior.
 */
export function buildStepCommands(
  plugin: { installCommands?: string[]; commands?: string[]; primaryOutputDirectory?: string | null },
  custom?: StepCustomization,
  failureBehavior?: FailureBehavior,
  exemption?: StepExemptionGate,
): { installCommands: string[]; commands: string[] } {
  const userCommands = [
    ...(custom?.preCommands ?? []),
    ...(plugin.commands ?? []),
    ...(custom?.postCommands ?? []),
  ];

  const outputDir = stepOutputDirectory(plugin.primaryOutputDirectory);

  return {
    installCommands: [
      STEP_BOOTSTRAP_CMD,
      ...(outputDir && outputDir !== '.' ? [`mkdir -p "${outputDir}" && touch "${outputDir}/.gitkeep"`] : []),
      ...(custom?.preInstallCommands ?? []),
      ...(plugin.installCommands ?? []),
      ...(custom?.postInstallCommands ?? []),
    ],
    commands: [
      STEP_BOOTSTRAP_CMD,
      ...(exemption ? wrapCommandsForExemption(userCommands, exemption) : wrapCommandsForFailureBehavior(userCommands, failureBehavior)),
    ],
  };
}
