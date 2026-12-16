// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Parses readonly BuilderProps (API response) into mutable FormBuilderState (UI)
 * for populating the Pipeline Form Builder in edit mode. Each helper reverses
 * the corresponding assembly function from props-assembly, converting typed API
 * structures back into flat form-friendly shapes.
 */

import {
  CommandGroup,
  FormBuilderState,
  FORM_NETWORK_TYPES,
  FORM_SECURITY_GROUP_TYPES,
  FormNetworkConfig,
  FormNetworkType,
  FormSecurityGroupConfig,
  FormSecurityGroupType,
  FormPluginOptions,
  FormStep,
  MetadataEntry,
  EnvEntry,
  AdditionalInputArtifact,
  createInitialFormState,
  createEmptyNetworkConfig,
  createEmptyPlugin,
  createEmptyStep,
  nextFormId,
} from './form-types';
import { toolchainReleasePin } from '@pipeline-builder/api-core/plugin-catalog';

type AnyRecord = Record<string, unknown>;

/**
 * Converts a metadata record from the API into MetadataEntry[], inferring each value's type.
 * Returns an empty array if the input is nullish or not an object.
 */
function parseMetadataEntries(obj: unknown): MetadataEntry[] {
  if (!obj || typeof obj !== 'object') return [];
  const entries: MetadataEntry[] = [];
  for (const [key, value] of Object.entries(obj as AnyRecord)) {
    const type = typeof value === 'boolean' ? 'boolean' : typeof value === 'number' ? 'number' : 'string';
    entries.push({ key, value: String(value), type });
  }
  return entries;
}

/** Converts an environment variable record from the API into EnvEntry[]. */
function parseEnvEntries(obj: unknown): EnvEntry[] {
  if (!obj || typeof obj !== 'object') return [];
  return Object.entries(obj as AnyRecord).map(([key, value]) => ({ key, value: String(value) }));
}

/** A step's `pre…` / `post…` command arrays as a {@link CommandGroup} (a missing or malformed side is empty). */
function parseCommandGroup(pre: unknown, post: unknown): CommandGroup {
  return {
    pre: Array.isArray(pre) ? pre.map(String) : [],
    post: Array.isArray(post) ? post.map(String) : [],
  };
}

/** Converts an API plugin object into FormPluginOptions, falling back to an empty plugin. */
function parsePluginOptions(obj: unknown): FormPluginOptions {
  if (!obj || typeof obj !== 'object') return createEmptyPlugin();
  const p = obj as AnyRecord;
  const filter = (p.filter as AnyRecord) || {};
  return {
    publisher: String(p.publisher || ''),
    name: String(p.name || ''),
    alias: String(p.alias || ''),
    filter: {
      id: String(filter.id || ''),
      orgId: String(filter.orgId || ''),
      visibility: String(filter.visibility || ''),
      isDefault: filter.isDefault !== undefined ? String(filter.isDefault) : '',
      isActive: filter.isActive !== undefined ? String(filter.isActive) : '',
      name: String(filter.name || ''),
      version: String(filter.version || ''),
    },
    metadata: parseMetadataEntries(p.metadata),
  };
}

/** `value` when it is one of `options`, else undefined. */
function oneOf<T extends string>(options: readonly T[], value: unknown): T | undefined {
  return (options as readonly unknown[]).includes(value) ? value as T : undefined;
}

/**
 * Converts an API network config (with `type` and `options`) into the flat
 * FormNetworkConfig superset plus the detected networkType discriminator.
 */
function parseNetworkConfig(obj: unknown): { networkType: FormNetworkType; network: FormNetworkConfig } {
  if (!obj || typeof obj !== 'object') return { networkType: 'none', network: createEmptyNetworkConfig() };
  const n = obj as AnyRecord;
  // A type this form does not know is treated as no network config.
  const networkType = oneOf(FORM_NETWORK_TYPES, n.type) ?? 'none';
  const opts = (n.options as AnyRecord) || {};
  const tags = opts.tags as AnyRecord | undefined;
  return {
    networkType,
    network: {
      vpcId: String(opts.vpcId || ''),
      subnetIds: Array.isArray(opts.subnetIds) ? opts.subnetIds.map(String) : [],
      securityGroupIds: Array.isArray(opts.securityGroupIds) ? opts.securityGroupIds.map(String) : [],
      subnetType: String(opts.subnetType || 'PRIVATE_WITH_EGRESS'),
      availabilityZones: Array.isArray(opts.availabilityZones) ? opts.availabilityZones.map(String) : [],
      subnetGroupName: String(opts.subnetGroupName || ''),
      tags: tags ? Object.entries(tags).map(([key, value]) => ({ key, value: String(value) })) : [],
      vpcName: String(opts.vpcName || ''),
      region: String(opts.region || ''),
    },
  };
}

/**
 * Converts an API security group config into the flat FormSecurityGroupConfig
 * superset plus the detected sgType discriminator.
 */
function parseSecurityGroupConfig(obj: unknown): { sgType: FormSecurityGroupType; sg: FormSecurityGroupConfig } {
  if (!obj || typeof obj !== 'object') return { sgType: 'none', sg: { securityGroupIds: [], mutable: true, securityGroupName: '', vpcId: '' } };
  const s = obj as AnyRecord;
  const sgType = oneOf(FORM_SECURITY_GROUP_TYPES, s.type) ?? 'none';
  const opts = (s.options as AnyRecord) || {};
  return {
    sgType,
    sg: {
      securityGroupIds: Array.isArray(opts.securityGroupIds) ? opts.securityGroupIds.map(String) : [],
      mutable: opts.mutable !== false,
      securityGroupName: String(opts.securityGroupName || ''),
      vpcId: String(opts.vpcId || ''),
    },
  };
}

/**
 * Serializes an API artifact key object into the colon-delimited string format
 * used by the form: `stageName:stageAlias:pluginName:pluginAlias:outputDirectory`.
 */
function artifactKeyToString(key: unknown): string {
  if (!key || typeof key !== 'object') return '';
  const k = key as AnyRecord;
  return [k.stageName, k.stageAlias, k.pluginName, k.pluginAlias, k.outputDirectory]
    .map((v) => String(v || ''))
    .join(':');
}

/**
 * Parses a colon-delimited artifact key string back into a structured record
 * with named fields (stageName, stageAlias, pluginName, pluginAlias, outputDirectory).
 * @param key - Colon-delimited string, e.g. "Build::MyPlugin::dist".
 * @returns A record with the five artifact key fields.
 */
export function parseArtifactKeyString(key: string): Record<string, string> {
  const [stageName = '', stageAlias = '', pluginName = '', pluginAlias = '', outputDirectory = ''] = key.split(':');
  return { stageName, stageAlias, pluginName, pluginAlias, outputDirectory };
}

/** Converts an array of API additional input artifact objects into AdditionalInputArtifact[]. */
function parseAdditionalInputArtifacts(obj: unknown): AdditionalInputArtifact[] {
  if (!Array.isArray(obj)) return [];
  return obj.map((entry) => ({
    path: String((entry as AnyRecord).directory || ''),
    key: artifactKeyToString((entry as AnyRecord).artifact),
  }));
}

/**
 * Parses an array of API step objects into FormStep[], assigning unique IDs and
 * detecting whether install/build commands are pre or post positioned.
 */
function parseSteps(steps: unknown[]): FormStep[] {
  return steps.map((s) => {
    const step = s as AnyRecord;
    const { networkType, network } = parseNetworkConfig(step.network);
    return {
      id: nextFormId(),
      plugin: parsePluginOptions(step.plugin),
      metadata: parseMetadataEntries(step.metadata),
      networkType,
      network,
      installCommands: parseCommandGroup(step.preInstallCommands, step.postInstallCommands),
      buildCommands: parseCommandGroup(step.preCommands, step.postCommands),
      env: parseEnvEntries(step.env),
      position: step.position === 'post' ? 'post' : 'pre',
      inputArtifact: step.inputArtifact ? artifactKeyToString(step.inputArtifact) : '',
      additionalInputArtifacts: parseAdditionalInputArtifacts(step.additionalInputArtifacts),
      timeout: step.timeout != null ? String(step.timeout) : '',
      // Absent stays absent ('' = the plugin's default): an explicit 'fail'
      // overrides a plugin whose default is warn, so the two must not merge.
      failureBehavior: step.failureBehavior === 'fail' || step.failureBehavior === 'warn' || step.failureBehavior === 'ignore'
        ? step.failureBehavior : '',
    };
  });
}

/** The top-level props keys the form state models; anything else goes to `passthrough`. */
const MODELED_TOP_LEVEL_KEYS: ReadonlySet<string> = new Set([
  'project', 'organization', 'pipelineName', 'global', 'vars', 'toolchain', 'defaults', 'role', 'synth', 'stages',
]);

/**
 * Converts a raw BuilderProps object from the API into a fully populated FormBuilderState
 * for the Pipeline Form Builder's edit mode. Starts from a blank initial state and
 * overlays each section (core fields, defaults, role, synth, stages) from the API data.
 *
 * @param input - The BuilderProps object returned by the pipeline API (accepted
 *   as `object` so a typed `BuilderProps` passes without an `as unknown as` cast;
 *   read internally as an index map).
 * @returns A complete {@link FormBuilderState} ready for form binding.
 */
export function propsToFormState(input: object): FormBuilderState {
  const rawProps = input as AnyRecord;
  const base = createInitialFormState();

  // Core
  base.project = String(rawProps.project || '');
  base.organization = String(rawProps.organization || '');
  base.pipelineName = String(rawProps.pipelineName || '');

  // Global metadata
  if (rawProps.global) {
    base.global = parseMetadataEntries(rawProps.global);
  }

  // Pipeline variables
  if (rawProps.vars) {
    base.vars = parseMetadataEntries(rawProps.vars);
  }

  // Toolchain release pin
  base.toolchainRelease = toolchainReleasePin(rawProps) ?? '';

  // Every other top-level key, kept as it is (assembly writes it back).
  base.passthrough = Object.fromEntries(Object.entries(rawProps).filter(([key]) => !MODELED_TOP_LEVEL_KEYS.has(key)));

  // Defaults
  if (rawProps.defaults) {
    const d = rawProps.defaults as AnyRecord;
    base.defaults.enabled = true;
    if (d.network) {
      const { networkType, network } = parseNetworkConfig(d.network);
      base.defaults.networkType = networkType;
      base.defaults.network = network;
    }
    if (d.securityGroups) {
      const { sgType, sg } = parseSecurityGroupConfig(d.securityGroups);
      base.defaults.securityGroupType = sgType;
      base.defaults.securityGroup = sg;
    }
    if (d.metadata) {
      base.defaults.metadata = parseMetadataEntries(d.metadata);
    }
  }

  // Role
  if (rawProps.role) {
    const r = rawProps.role as AnyRecord;
    const roleType = String(r.type || 'none') as FormBuilderState['role']['type'];
    const opts = (r.options as AnyRecord) || {};
    const conditions = opts.conditions as Record<string, string> | undefined;
    const conditionsStr = conditions
      ? Object.entries(conditions).map(([k, v]) => `${k}=${v}`).join('\n')
      : '';
    const clientIds = Array.isArray(opts.clientIds) ? (opts.clientIds as string[]).join(', ') : '';

    base.role = {
      type: roleType,
      roleArn: String(opts.roleArn || ''),
      roleName: String(opts.roleName || ''),
      mutable: opts.mutable !== false,
      oidcProviderArn: String(opts.providerArn || ''),
      oidcIssuer: String(opts.issuer || ''),
      oidcClientIds: clientIds,
      oidcConditions: conditionsStr,
      oidcDescription: String(opts.description || ''),
    };
  }

  // Synth
  if (rawProps.synth) {
    const synth = rawProps.synth as AnyRecord;

    if (synth.source) {
      const src = synth.source as AnyRecord;
      const srcType = String(src.type || 'github') as FormBuilderState['synth']['sourceType'];
      const opts = (src.options as AnyRecord) || {};
      base.synth.sourceType = srcType;
      switch (srcType) {
        case 's3':
          base.synth.s3 = {
            bucketName: String(opts.bucketName || ''),
            objectKey: String(opts.objectKey || ''),
            trigger: String(opts.trigger || 'NONE'),
            schedule: String(opts.schedule || ''),
          };
          break;
        case 'github':
          base.synth.github = {
            repo: String(opts.repo || ''),
            branch: String(opts.branch || ''),
            token: String(opts.token || ''),
            trigger: String(opts.trigger || 'NONE'),
            schedule: String(opts.schedule || ''),
          };
          break;
        case 'codestar':
          base.synth.codestar = {
            repo: String(opts.repo || ''),
            branch: String(opts.branch || ''),
            connectionArn: String(opts.connectionArn || ''),
            trigger: String(opts.trigger || 'NONE'),
            codeBuildCloneOutput: Boolean(opts.codeBuildCloneOutput),
            schedule: String(opts.schedule || ''),
          };
          break;
        case 'codecommit':
          base.synth.codecommit = {
            repositoryName: String(opts.repositoryName || ''),
            branch: String(opts.branch || ''),
            trigger: String(opts.trigger || 'NONE'),
            schedule: String(opts.schedule || ''),
          };
          break;
      }
    }

    if (synth.plugin) {
      base.synth.plugin = parsePluginOptions(synth.plugin);
    }
    if (synth.metadata) {
      base.synth.metadata = parseMetadataEntries(synth.metadata);
    }
    if (synth.network) {
      const { networkType, network } = parseNetworkConfig(synth.network);
      base.synth.networkType = networkType;
      base.synth.network = network;
    }
    // The synth step's own commands and env: the wizard has no field for them,
    // but they are re-assembled on save — unparsed, every edit erased them.
    base.synth.installCommands = parseCommandGroup(synth.preInstallCommands, synth.postInstallCommands);
    base.synth.buildCommands = parseCommandGroup(synth.preCommands, synth.postCommands);
    base.synth.env = parseEnvEntries(synth.env);
  }

  // Stages
  if (Array.isArray(rawProps.stages)) {
    base.stages = rawProps.stages.map((s: unknown) => {
      const stage = s as AnyRecord;
      return {
        id: nextFormId(),
        stageName: String(stage.stageName || ''),
        alias: String(stage.alias || ''),
        environment: String(stage.environment || ''),
        steps: Array.isArray(stage.steps) ? parseSteps(stage.steps) : [createEmptyStep()],
      };
    });
  }

  return base;
}
