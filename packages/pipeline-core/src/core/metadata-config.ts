// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Reading pipeline METADATA (tenant JSON) into config: the namespaced
 * `aws:cdk:*` construct props, the typed `ec2:network` / `iam:role` /
 * `ec2:securitygroup` configs, and `operations.variables`. CDK-free, so the
 * step plan (core/step-plan.ts, exported from the package root) reads metadata
 * exactly as the builder does; the CDK-typed views are core/metadata-builder.ts.
 */

import { isTrue } from './metadata-helpers.js';
import type { NetworkConfig, SubnetTypeName } from './network-types.js';
import { CDK_METADATA_PREFIX, MetadataKeys } from './pipeline-types.js';
import type { MetaDataType } from './pipeline-types.js';
import type { RoleConfig } from './role-types.js';
import type { SecurityGroupConfig } from './security-group-types.js';

/**
 * The `aws:cdk:<namespace>:<prop>` metadata namespaces, one per CDK construct
 * the builder passes metadata to.
 */
export const STEP_METADATA_NAMESPACE = {
  SHELL_STEP: 'pipelines:shellstep',
  CODE_BUILD_STEP: 'pipelines:codebuildstep',
  BUILD_ENVIRONMENT: 'codebuild:buildenvironment',
  CODE_PIPELINE: 'pipelines:codepipeline',
} as const;
export type MetadataNamespace = (typeof STEP_METADATA_NAMESPACE)[keyof typeof STEP_METADATA_NAMESPACE];
const NAMESPACE = STEP_METADATA_NAMESPACE;

interface NamespaceKeyConfig {
  booleanKeys: readonly string[];
  passthroughKeys: readonly string[];
  /**
   * Passthrough keys whose CDK prop is a CONSTRUCT (an IRole, an IBucket, a
   * FileSet, …) or a default the platform resolves itself. Metadata is tenant
   * JSON, which can never be such a value: passed through, `role: "arn:…"`
   * crashed the synth with a TypeError, and a JSON `codeBuildDefaults` silently
   * replaced the platform's own (the bootstrap image, PLATFORM_BASE_URL,
   * PIPELINE_ID). Only a real object from a programmatic caller is admitted.
   */
  constructKeys?: readonly string[];
}

const NAMESPACE_KEY_MAP: Record<MetadataNamespace, NamespaceKeyConfig> = {
  [NAMESPACE.SHELL_STEP]: {
    booleanKeys: [],
    passthroughKeys: ['additionalInputs', 'commands', 'env', 'envFromCfnOutputs', 'input', 'installCommands', 'primaryOutputDirectory'],
  },
  [NAMESPACE.CODE_BUILD_STEP]: {
    booleanKeys: [],
    passthroughKeys: ['actionRole', 'additionalInputs', 'buildEnvironment', 'cache', 'commands', 'env', 'envFromCfnOutputs', 'fileSystemLocations', 'input', 'installCommands', 'logging', 'partialBuildSpec', 'primaryOutputDirectory', 'projectName', 'role', 'rolePolicyStatements', 'timeout'],
    constructKeys: ['actionRole', 'fileSystemLocations', 'role'],
  },
  [NAMESPACE.BUILD_ENVIRONMENT]: {
    booleanKeys: ['privileged'],
    passthroughKeys: ['buildImage', 'certificate', 'computeType', 'dockerServer', 'environmentVariables', 'fleet'],
  },
  [NAMESPACE.CODE_PIPELINE]: {
    booleanKeys: ['crossAccountKeys', 'dockerEnabledForSelfMutation', 'dockerEnabledForSynth', 'enableKeyRotation', 'publishAssetsInParallel', 'reuseCrossRegionSupportStacks', 'selfMutation', 'useChangeSets', 'usePipelineRoleForActions'],
    passthroughKeys: ['artifactBucket', 'assetPublishingCodeBuildDefaults', 'cdkAssetsCliVersion', 'cliVersion', 'codeBuildDefaults', 'codePipeline', 'crossRegionReplicationBuckets', 'dockerCredentials', 'pipelineName', 'pipelineType', 'role', 'selfMutationCodeBuildDefaults', 'synth', 'synthCodeBuildDefaults'],
    constructKeys: ['artifactBucket', 'codeBuildDefaults', 'codePipeline', 'crossRegionReplicationBuckets', 'dockerCredentials', 'role', 'synth', 'synthCodeBuildDefaults'],
  },
};

/** The metadata key that sets `prop` of a namespace's construct, as the builder reads it (lower-case). */
export function stepMetadataKey(namespace: MetadataNamespace, prop: string): string {
  return `${CDK_METADATA_PREFIX}${namespace}:${prop}`.toLowerCase();
}

/** One metadata key whose object value sets a step's env variables. */
export interface StepEnvDoor {
  /** The construct that reads it: a ShellStep reads only `shell` doors, a CodeBuildStep only `codebuild` ones. */
  readonly kind: 'shell' | 'codebuild';
  readonly key: string;
  /** The member of the value holding the variables; absent: the value is the map itself. */
  readonly member?: 'environmentVariables';
  /** `project`: the CodeBuild project's env (under Secrets Manager variables); `action`: the action env (over everything but the build's own). */
  readonly level: 'project' | 'action';
}

/**
 * Every metadata door that sets a step's env, in the order the builder applies
 * them. THE list: the build (step-plan `metadataEnvDoors`) and the scan
 * threshold floors (plugin-contract `stepEnvAssignments`) both read it, so a
 * door can't set a value the floors never see.
 */
export const STEP_ENV_DOORS: readonly StepEnvDoor[] = [
  { kind: 'codebuild', key: stepMetadataKey(NAMESPACE.CODE_BUILD_STEP, 'buildEnvironment'), member: 'environmentVariables', level: 'project' },
  { kind: 'codebuild', key: stepMetadataKey(NAMESPACE.BUILD_ENVIRONMENT, 'environmentVariables'), level: 'project' },
  { kind: 'codebuild', key: stepMetadataKey(NAMESPACE.CODE_BUILD_STEP, 'env'), level: 'action' },
  { kind: 'shell', key: stepMetadataKey(NAMESPACE.SHELL_STEP, 'env'), level: 'action' },
];

/** A metadata value that may be a JSON object or a JSON string of one; undefined when absent. */
export function metadataObject(raw: unknown, key: string, stepId: string): Record<string, unknown> | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  let value = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      throw new Error(`Step "${stepId}": metadata ${key} must be a JSON object, got ${JSON.stringify(raw)}`);
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Step "${stepId}": metadata ${key} must be a JSON object`);
  }
  return value as Record<string, unknown>;
}

/** Extract CDK construct config from metadata for a given namespace. */
export function buildConfigFromMetadata(
  metadata: MetaDataType,
  namespace: MetadataNamespace,
): Record<string, unknown> {
  const { booleanKeys, passthroughKeys, constructKeys = [] } = NAMESPACE_KEY_MAP[namespace];

  const result: Record<string, unknown> = {};

  for (const key of booleanKeys) {
    const raw = metadata[stepMetadataKey(namespace, key)];
    if (raw !== undefined) result[key] = isTrue(raw);
  }

  for (const key of passthroughKeys) {
    const metaKey = stepMetadataKey(namespace, key);
    const raw = metadata[metaKey];
    if (raw === undefined) continue;
    if (constructKeys.includes(key) && isJsonValue(raw)) {
      throw new Error(
        `Metadata ${metaKey} cannot be set from pipeline JSON: its CDK prop is a construct or a platform-resolved default, not a value. `
        + 'Use the pipeline\'s own settings (role / network / defaults / artifact retention) instead.',
      );
    }
    result[key] = raw;
  }

  return result;
}

/** A value JSON can carry (a primitive, an array, or a plain object) — i.e. not a CDK construct. */
function isJsonValue(value: unknown): boolean {
  if (value === null || typeof value !== 'object') return true;
  if (Array.isArray(value)) return true;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

// ---------------------------------------------------------------------------
// Typed-config extractors: ec2:network / iam:role / ec2:securitygroup metadata
// -> the discriminated-union config objects the builder already consumes
// (NetworkConfig / RoleConfig / SecurityGroupConfig). Unlike the namespaces
// above (which map 1:1 to CDK construct props), these feed resolveNetwork /
// resolveRole / resolveSecurityGroup. Each returns undefined when its keys are
// absent, so callers fall through with `prop ?? metadata ?? env` precedence.
// ---------------------------------------------------------------------------

function asStr(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() !== '' ? v : undefined;
}

/** Accept a JSON array or a comma-separated string -> string[] (undefined if empty). */
function asList(v: unknown): string[] | undefined {
  const items = Array.isArray(v)
    ? v.map(String).map(s => s.trim()).filter(Boolean)
    : typeof v === 'string' && v.trim() !== ''
      ? v.split(',').map(s => s.trim()).filter(Boolean)
      : [];
  return items.length > 0 ? items : undefined;
}

/** Accept a JSON object or a JSON string -> Record<string,string> (undefined if empty). */
function asTags(v: unknown): Record<string, string> | undefined {
  let obj: unknown = v;
  if (typeof v === 'string' && v.trim() !== '') {
    try { obj = JSON.parse(v); } catch { return undefined; }
  }
  if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
    const entries = Object.entries(obj as Record<string, unknown>).map(([k, val]) => [k, String(val)] as const);
    return entries.length > 0 ? Object.fromEntries(entries) : undefined;
  }
  return undefined;
}

/** undefined when the key is absent; otherwise a coerced boolean. */
function asBool(v: unknown): boolean | undefined {
  return v === undefined ? undefined : isTrue(v);
}

/** Coerce a metadata value to a positive integer; undefined if absent/invalid. */
export function asInt(v: unknown): number | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  const n = typeof v === 'number' ? v : Number(String(v).trim());
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

/**
 * Build a NetworkConfig from `ec2:network` metadata keys. The variant comes
 * from NETWORK_TYPE, or is inferred (subnetIds -> subnetIds, tags -> vpcLookup,
 * vpcId -> vpcId). Returns undefined when no usable network metadata is present.
 */
export function networkConfigFromMetadata(metadata: MetaDataType): NetworkConfig | undefined {
  const type = asStr(metadata[MetadataKeys.NETWORK_TYPE]);
  const vpcId = asStr(metadata[MetadataKeys.NETWORK_VPC_ID]);
  const subnetIds = asList(metadata[MetadataKeys.NETWORK_SUBNET_IDS]);
  const subnetType = asStr(metadata[MetadataKeys.NETWORK_SUBNET_TYPE]) as SubnetTypeName | undefined;
  const availabilityZones = asList(metadata[MetadataKeys.NETWORK_AVAILABILITY_ZONES]);
  const subnetGroupName = asStr(metadata[MetadataKeys.NETWORK_SUBNET_GROUP_NAME]);
  const securityGroupIds = asList(metadata[MetadataKeys.NETWORK_SECURITY_GROUP_IDS]);
  const tags = asTags(metadata[MetadataKeys.NETWORK_TAGS]);
  const vpcName = asStr(metadata[MetadataKeys.NETWORK_VPC_NAME]);
  const region = asStr(metadata[MetadataKeys.NETWORK_REGION]);

  const variant = type ?? (subnetIds ? 'subnetIds' : tags ? 'vpcLookup' : vpcId ? 'vpcId' : undefined);

  switch (variant) {
    case 'subnetIds':
      if (!vpcId || !subnetIds) return undefined;
      return { type: 'subnetIds', options: { vpcId, subnetIds, ...(securityGroupIds && { securityGroupIds }) } };
    case 'vpcId':
      if (!vpcId) return undefined;
      return {
        type: 'vpcId',
        options: {
          vpcId,
          ...(subnetType && { subnetType }),
          ...(availabilityZones && { availabilityZones }),
          ...(subnetGroupName && { subnetGroupName }),
          ...(securityGroupIds && { securityGroupIds }),
        },
      };
    case 'vpcLookup':
      if (!tags) return undefined;
      return {
        type: 'vpcLookup',
        options: {
          tags,
          ...(subnetType && { subnetType }),
          ...(availabilityZones && { availabilityZones }),
          ...(subnetGroupName && { subnetGroupName }),
          ...(securityGroupIds && { securityGroupIds }),
          ...(vpcName && { vpcName }),
          ...(region && { region }),
        },
      };
    default:
      return undefined;
  }
}

/**
 * Build a RoleConfig from `iam:role` metadata keys (roleArn / roleName). The 4 keys can't express the full `oidc` option set, so an
 * `oidc` type from metadata is ignored. Returns undefined when no keys are set.
 */
export function roleConfigFromMetadata(metadata: MetaDataType): RoleConfig | undefined {
  const type = asStr(metadata[MetadataKeys.ROLE_TYPE]);
  const roleArn = asStr(metadata[MetadataKeys.ROLE_ARN]);
  const roleName = asStr(metadata[MetadataKeys.ROLE_NAME]);
  const mutable = asBool(metadata[MetadataKeys.ROLE_MUTABLE]);

  const variant = type ?? (roleArn ? 'roleArn' : roleName ? 'roleName' : undefined);

  switch (variant) {
    case 'roleArn':
      if (!roleArn) return undefined;
      return { type: 'roleArn', options: { roleArn, ...(mutable !== undefined && { mutable }) } };
    case 'roleName':
      if (!roleName) return undefined;
      return { type: 'roleName', options: { roleName, ...(mutable !== undefined && { mutable }) } };
    default:
      return undefined;
  }
}

/**
 * Build a SecurityGroupConfig from `ec2:securitygroup` metadata keys
 * (securityGroupIds / securityGroupLookup). Returns undefined when no keys set.
 */
export function securityGroupConfigFromMetadata(metadata: MetaDataType): SecurityGroupConfig | undefined {
  const type = asStr(metadata[MetadataKeys.SECURITY_GROUP_TYPE]);
  const ids = asList(metadata[MetadataKeys.SECURITY_GROUP_IDS]);
  const mutable = asBool(metadata[MetadataKeys.SECURITY_GROUP_MUTABLE]);
  const name = asStr(metadata[MetadataKeys.SECURITY_GROUP_NAME]);
  const vpcId = asStr(metadata[MetadataKeys.SECURITY_GROUP_VPC_ID]);

  const variant = type ?? (ids ? 'securityGroupIds' : name ? 'securityGroupLookup' : undefined);

  switch (variant) {
    case 'securityGroupIds':
      if (!ids) return undefined;
      return { type: 'securityGroupIds', options: { securityGroupIds: ids, ...(mutable !== undefined && { mutable }) } };
    case 'securityGroupLookup':
      if (!name || !vpcId) return undefined;
      return { type: 'securityGroupLookup', options: { securityGroupName: name, vpcId } };
    default:
      return undefined;
  }
}

/** A CodePipeline V2 pipeline-level variable parsed from `operations.variables`. */
export interface PipelineVariableSpec {
  name: string;
  defaultValue?: string;
  description?: string;
}

/**
 * Parse `operations.variables` metadata into CodePipeline V2 variable specs.
 * Accepts a JSON array (`[{"name":"ENV","default":"prod","description":"..."}]`)
 * or a compact comma-separated `name=default` list (`ENV=prod,REGION=us-east-1`).
 * Entries without a usable name are skipped; returns [] when nothing valid.
 */
export function parsePipelineVariables(value: unknown): PipelineVariableSpec[] {
  if (value === undefined || value === null || value === '') return [];

  // Already an array (JSON-typed metadata) or a JSON-encoded string.
  let parsed: unknown = value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
      try { parsed = JSON.parse(trimmed); } catch { parsed = value; }
    }
  }

  if (Array.isArray(parsed)) {
    const specs: PipelineVariableSpec[] = [];
    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object') continue;
      const e = entry as Record<string, unknown>;
      const name = asStr(e.name);
      if (!name) continue;
      const defaultValue = asStr(e.default) ?? asStr(e.defaultValue);
      const description = asStr(e.description);
      specs.push({ name, ...(defaultValue !== undefined && { defaultValue }), ...(description !== undefined && { description }) });
    }
    return specs;
  }

  // Compact `name=default` comma list.
  if (typeof parsed === 'string') {
    const specs: PipelineVariableSpec[] = [];
    for (const pair of parsed.split(',')) {
      const idx = pair.indexOf('=');
      const name = (idx === -1 ? pair : pair.slice(0, idx)).trim();
      if (!name) continue;
      const defaultValue = idx === -1 ? undefined : pair.slice(idx + 1).trim();
      specs.push({ name, ...(defaultValue ? { defaultValue } : {}) });
    }
    return specs;
  }

  return [];
}
