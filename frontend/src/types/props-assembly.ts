// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Assembles mutable FormBuilderState (UI) into readonly BuilderProps (API)
 * for pipeline create/update requests. Each helper converts one section of
 * the form state, filtering out empty/default values so the API payload
 * contains only explicitly configured fields.
 */

import type { BuilderProps } from '@/types';
import {
  CommandGroup,
  FormBuilderState,
  FormNetworkConfig,
  FormNetworkType,
  FormSecurityGroupConfig,
  FormSecurityGroupType,
  FormPluginOptions,
  MetadataEntry,
  EnvEntry,
  TagEntry,
} from './form-types';
import { validateFormState } from './props-validation';
import { parseArtifactKeyString } from './props-parsing';

/**
 * Converts MetadataEntry[] into a typed record, coercing values based on each entry's type.
 * Entries with blank keys are filtered out. Returns undefined if no entries remain.
 */
function assembleMetadata(entries: MetadataEntry[]): Record<string, string | boolean | number> | undefined {
  const filtered = entries.filter((e) => e.key.trim());
  if (filtered.length === 0) return undefined;
  const result: Record<string, string | boolean | number> = {};
  for (const entry of filtered) {
    switch (entry.type) {
      case 'number': result[entry.key] = Number(entry.value) || 0; break;
      case 'boolean': result[entry.key] = entry.value === 'true'; break;
      default: result[entry.key] = entry.value;
    }
  }
  return result;
}

/** `{ [key]: the non-blank values }`, or nothing when every value is blank (spread into an options object). */
function nonBlank<K extends string>(key: K, values: string[]): Partial<Record<K, string[]>> {
  const kept = values.filter(Boolean);
  return kept.length > 0 ? { [key]: kept } as Record<K, string[]> : {};
}

/** The API's `options` for each network variant, from the form's superset fields. */
const NETWORK_OPTIONS = {
  subnetIds: (network) => ({
    vpcId: network.vpcId,
    subnetIds: network.subnetIds.filter(Boolean),
    ...nonBlank('securityGroupIds', network.securityGroupIds),
  }),
  vpcId: (network) => ({
    vpcId: network.vpcId,
    ...(network.subnetType && { subnetType: network.subnetType }),
    ...nonBlank('availabilityZones', network.availabilityZones),
    ...(network.subnetGroupName && { subnetGroupName: network.subnetGroupName }),
    ...nonBlank('securityGroupIds', network.securityGroupIds),
  }),
  vpcLookup: (network) => ({
    tags: Object.fromEntries(network.tags.filter((tag: TagEntry) => tag.key.trim()).map((tag) => [tag.key, tag.value])),
    ...(network.vpcName && { vpcName: network.vpcName }),
    ...(network.region && { region: network.region }),
    ...(network.subnetType && { subnetType: network.subnetType }),
    ...nonBlank('availabilityZones', network.availabilityZones),
    ...(network.subnetGroupName && { subnetGroupName: network.subnetGroupName }),
    ...nonBlank('securityGroupIds', network.securityGroupIds),
  }),
} satisfies Record<Exclude<FormNetworkType, 'none'>, (network: FormNetworkConfig) => Record<string, unknown>>;

/**
 * Converts the form's network fields into the API's typed network config object.
 * Only includes fields relevant to the selected networkType variant; undefined for `none`.
 */
function assembleNetworkConfig(networkType: FormNetworkType, network: FormNetworkConfig): Record<string, unknown> | undefined {
  if (networkType === 'none') return undefined;
  return { type: networkType, options: NETWORK_OPTIONS[networkType](network) };
}

/** The API's `options` for each security group variant, from the form's superset fields. */
const SECURITY_GROUP_OPTIONS = {
  securityGroupIds: (sg) => ({ securityGroupIds: sg.securityGroupIds.filter(Boolean), mutable: sg.mutable }),
  securityGroupLookup: (sg) => ({ securityGroupName: sg.securityGroupName, vpcId: sg.vpcId }),
} satisfies Record<Exclude<FormSecurityGroupType, 'none'>, (sg: FormSecurityGroupConfig) => Record<string, unknown>>;

/**
 * Converts the form's security group fields into the API's typed security group
 * config; undefined for `none`.
 */
function assembleSecurityGroupConfig(sgType: FormSecurityGroupType, sg: FormSecurityGroupConfig): Record<string, unknown> | undefined {
  if (sgType === 'none') return undefined;
  return { type: sgType, options: SECURITY_GROUP_OPTIONS[sgType](sg) };
}

/**
 * Converts a FormPluginFilter into an API filter object, coercing boolean string fields.
 * Returns undefined if all filter fields are empty.
 */
function assemblePluginFilter(filter: FormPluginOptions['filter']): Record<string, unknown> | undefined {
  const result: Record<string, unknown> = {};
  if (filter.id) result.id = filter.id;
  if (filter.orgId) result.orgId = filter.orgId;
  if (filter.visibility) result.visibility = filter.visibility;
  if (filter.isDefault) result.isDefault = filter.isDefault === 'true';
  if (filter.isActive) result.isActive = filter.isActive === 'true';
  if (filter.name) result.name = filter.name;
  if (filter.version) result.version = filter.version;
  return Object.keys(result).length > 0 ? result : undefined;
}

/**
 * Assembles a FormPluginOptions into the API plugin object, including filter and metadata
 * only when they contain non-empty values.
 */
function assemblePluginOptions(plugin: FormPluginOptions): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  if (plugin.publisher.trim()) result.publisher = plugin.publisher.trim();
  result.name = plugin.name;
  if (plugin.alias) result.alias = plugin.alias;
  const filter = assemblePluginFilter(plugin.filter);
  if (filter) result.filter = filter;
  const meta = assembleMetadata(plugin.metadata);
  if (meta) result.metadata = meta;
  return result;
}

/** A {@link CommandGroup} as its `pre…` / `post…` props keys, each only when it holds a command. */
function assembleCommands(group: CommandGroup, preKey: string, postKey: string): Record<string, string[]> {
  const pre = group.pre.filter(Boolean);
  const post = group.post.filter(Boolean);
  return { ...(pre.length > 0 && { [preKey]: pre }), ...(post.length > 0 && { [postKey]: post }) };
}

/**
 * Converts EnvEntry[] into a string-to-string record for a step's environment variables.
 * Entries with blank keys are filtered out. Returns undefined if no entries remain.
 */
function assembleEnv(entries: EnvEntry[]): Record<string, string> | undefined {
  const filtered = entries.filter((e) => e.key.trim());
  if (filtered.length === 0) return undefined;
  const result: Record<string, string> = {};
  for (const entry of filtered) result[entry.key] = entry.value;
  return result;
}

/**
 * Assembles a complete FormBuilderState into a BuilderProps payload for the API.
 * Validates the form state first (unless skipped) and returns field-level errors
 * if validation fails.
 *
 * @param state - The current form builder state to assemble.
 * @param options.skipValidation - When true, bypass validation (useful for draft saves).
 * @returns `props` containing the assembled BuilderProps (or null on validation failure)
 *          and `errors` mapping field paths to error messages.
 */
export function assembleBuilderProps(
  state: FormBuilderState,
  { skipValidation = false }: { skipValidation?: boolean } = {},
): { props: BuilderProps | null; errors: Record<string, string> } {
  if (!skipValidation) {
    const errors = validateFormState(state);
    if (Object.keys(errors).length > 0) return { props: null, errors };
  }

  // Build source
  let source: Record<string, unknown> | undefined;
  switch (state.synth.sourceType) {
    case 's3':
      source = {
        type: 's3',
        options: {
          bucketName: state.synth.s3.bucketName,
          ...(state.synth.s3.objectKey && { objectKey: state.synth.s3.objectKey }),
          ...(state.synth.s3.trigger !== 'NONE' && { trigger: state.synth.s3.trigger }),
          ...(state.synth.s3.trigger === 'SCHEDULE' && state.synth.s3.schedule && { schedule: state.synth.s3.schedule }),
        },
      };
      break;
    case 'github':
      source = {
        type: 'github',
        options: {
          repo: state.synth.github.repo,
          ...(state.synth.github.branch && { branch: state.synth.github.branch }),
          ...(state.synth.github.token && { token: state.synth.github.token }),
          ...(state.synth.github.trigger !== 'NONE' && { trigger: state.synth.github.trigger }),
          ...(state.synth.github.trigger === 'SCHEDULE' && state.synth.github.schedule && { schedule: state.synth.github.schedule }),
        },
      };
      break;
    case 'codestar':
      source = {
        type: 'codestar',
        options: {
          repo: state.synth.codestar.repo,
          connectionArn: state.synth.codestar.connectionArn,
          ...(state.synth.codestar.branch && { branch: state.synth.codestar.branch }),
          ...(state.synth.codestar.trigger !== 'NONE' && { trigger: state.synth.codestar.trigger }),
          ...(state.synth.codestar.trigger === 'SCHEDULE' && state.synth.codestar.schedule && { schedule: state.synth.codestar.schedule }),
          ...(state.synth.codestar.codeBuildCloneOutput && { codeBuildCloneOutput: true }),
        },
      };
      break;
    case 'codecommit':
      source = {
        type: 'codecommit',
        options: {
          repositoryName: state.synth.codecommit.repositoryName,
          ...(state.synth.codecommit.branch && { branch: state.synth.codecommit.branch }),
          ...(state.synth.codecommit.trigger !== 'NONE' && { trigger: state.synth.codecommit.trigger }),
          ...(state.synth.codecommit.trigger === 'SCHEDULE' && state.synth.codecommit.schedule && { schedule: state.synth.codecommit.schedule }),
        },
      };
      break;
    // Unreachable once validation above has a rule for every type — but only
    // when validation RAN. `skipValidation` is passed on draft saves, so this
    // is the path a draft of an unknown source type takes, and leaving `source`
    // undefined would assemble a pipeline with NO SOURCE and send it. Refuse
    // through the same channel the caller already handles.
    default: {
      const _exhaustive: never = state.synth.sourceType;
      return { props: null, errors: { 'synth.sourceType': `Unsupported source type: ${String(_exhaustive)}` } };
    }
  }

  // Synth
  const synthNetwork = assembleNetworkConfig(state.synth.networkType, state.synth.network);
  const synthMeta = assembleMetadata(state.synth.metadata);
  const synthEnv = assembleEnv(state.synth.env);
  const synth: Record<string, unknown> = {
    source,
    plugin: assemblePluginOptions(state.synth.plugin),
    ...(synthMeta && { metadata: synthMeta }),
    ...(synthNetwork && { network: synthNetwork }),
    ...assembleCommands(state.synth.installCommands, 'preInstallCommands', 'postInstallCommands'),
    ...assembleCommands(state.synth.buildCommands, 'preCommands', 'postCommands'),
    ...(synthEnv && { env: synthEnv }),
  };

  // Defaults
  let defaults: Record<string, unknown> | undefined;
  if (state.defaults.enabled) {
    const defaultsNetwork = assembleNetworkConfig(state.defaults.networkType, state.defaults.network);
    const defaultsSG = assembleSecurityGroupConfig(state.defaults.securityGroupType, state.defaults.securityGroup);
    const defaultsMeta = assembleMetadata(state.defaults.metadata);
    if (defaultsNetwork || defaultsSG || defaultsMeta) {
      defaults = {
        ...(defaultsNetwork && { network: defaultsNetwork }),
        ...(defaultsSG && { securityGroups: defaultsSG }),
        ...(defaultsMeta && { metadata: defaultsMeta }),
      };
    }
  }

  // Role
  let role: Record<string, unknown> | undefined;
  if (state.role.type !== 'none') {
    switch (state.role.type) {
      case 'roleArn':
        role = { type: 'roleArn', options: { roleArn: state.role.roleArn, mutable: state.role.mutable } };
        break;
      case 'roleName':
        role = { type: 'roleName', options: { roleName: state.role.roleName, mutable: state.role.mutable } };
        break;
      case 'oidc': {
        const oidcOptions: Record<string, unknown> = {};
        if (state.role.oidcProviderArn) {
          oidcOptions.providerArn = state.role.oidcProviderArn;
        } else if (state.role.oidcIssuer) {
          oidcOptions.issuer = state.role.oidcIssuer;
          if (state.role.oidcClientIds) {
            oidcOptions.clientIds = state.role.oidcClientIds.split(',').map(s => s.trim()).filter(Boolean);
          }
        }
        if (state.role.oidcConditions) {
          const conditions: Record<string, string> = {};
          state.role.oidcConditions.split('\n').forEach(line => {
            const [key, ...rest] = line.split('=');
            if (key?.trim() && rest.length) conditions[key.trim()] = rest.join('=').trim();
          });
          if (Object.keys(conditions).length) oidcOptions.conditions = conditions;
        }
        if (state.role.roleName) oidcOptions.roleName = state.role.roleName;
        if (state.role.oidcDescription) oidcOptions.description = state.role.oidcDescription;
        role = { type: 'oidc', options: oidcOptions };
        break;
      }
    }
  }

  // Global metadata
  const globalMeta = assembleMetadata(state.global);

  // Pipeline variables (same key-value-type shape as metadata)
  const varsAssembled = assembleMetadata(state.vars);

  // Stages
  let stages: Record<string, unknown>[] | undefined;
  if (state.stages.length > 0) {
    stages = state.stages.map((stage) => ({
      stageName: stage.stageName,
      ...(stage.alias && { alias: stage.alias }),
      ...(stage.environment.trim() && { environment: stage.environment.trim() }),
      steps: stage.steps.map((step) => {
        const stepNetwork = assembleNetworkConfig(step.networkType, step.network);
        const stepMeta = assembleMetadata(step.metadata);
        const stepEnv = assembleEnv(step.env);
        const additionalInputs = step.additionalInputArtifacts.filter((a) => a.key.trim());
        return {
          plugin: assemblePluginOptions(step.plugin),
          ...(stepMeta && { metadata: stepMeta }),
          ...(stepNetwork && { network: stepNetwork }),
          ...assembleCommands(step.installCommands, 'preInstallCommands', 'postInstallCommands'),
          ...assembleCommands(step.buildCommands, 'preCommands', 'postCommands'),
          ...(stepEnv && { env: stepEnv }),
          ...(step.position === 'post' && { position: 'post' }),
          ...(step.inputArtifact && { inputArtifact: parseArtifactKeyString(step.inputArtifact) }),
          ...(additionalInputs.length > 0 && {
            additionalInputArtifacts: additionalInputs.map((a) => ({
              artifact: parseArtifactKeyString(a.key),
              ...(a.path.trim() && { directory: a.path.trim() }),
            })),
          }),
          ...(step.timeout.trim() && { timeout: parseInt(step.timeout, 10) }),
          // Emitted whenever chosen, `fail` included: it overrides a plugin
          // whose default is warn. '' follows the plugin's default.
          ...(step.failureBehavior && { failureBehavior: step.failureBehavior }),
        };
      }),
    }));
  }

  const props: BuilderProps = {
    // Keys the wizard does not model, as the props it was opened with held them (the modeled ones below win).
    ...state.passthrough,
    project: state.project.trim(),
    // Omitted until known: the server sets the org's pipeline identity anyway.
    ...(state.organization.trim() && { organization: state.organization.trim() }),
    ...(state.pipelineName.trim() && { pipelineName: state.pipelineName.trim() }),
    ...(globalMeta && { global: globalMeta }),
    ...(varsAssembled && { vars: varsAssembled }),
    // Omitted when following the default: an absent key IS "follow".
    ...(state.toolchainRelease.trim() && { toolchain: { release: state.toolchainRelease.trim() } }),
    ...(defaults && { defaults }),
    ...(role && { role }),
    synth,
    ...(stages && stages.length > 0 && { stages }),
  };

  return { props, errors: {} };
}
