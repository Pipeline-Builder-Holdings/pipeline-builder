// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { z } from 'zod';
import {
  BaseFilterSchema, BooleanQuerySchema, VisibilitySchema, CatalogMetadataShape, PipelineDescriptionSchema, PipelineKeywordsSchema,
} from './common-schemas.js';
import { PUBLISHER_HANDLE_MAX, PUBLISHER_HANDLE_MIN, PUBLISHER_HANDLE_PATTERN } from '../types/ecosystem.js';
import { isUnscopedOidcSubjectCondition, UNSCOPED_OIDC_SUBJECT_REASON } from '../types/oidc-subject.js';
import {
  CODEPIPELINE_MAX_ACTIONS_PER_STAGE, CODEPIPELINE_MAX_STAGES,
  PIPELINE_MAX_STAGES, PIPELINE_MAX_STEPS_PER_STAGE, stageNameError,
} from '../types/pipeline-naming.js';
import { PLUGIN_FAILURE_BEHAVIORS } from '../types/plugin-catalog.js';
import { PIPELINE_REMEDIATION_ELECTIONS } from '../types/plugin-remediation.js';
import { isReservedTagKey, RESERVED_TAG_KEYS, RESERVED_TAG_PREFIXES } from '../types/reserved-tags.js';

/**
 * Pipeline filter schema for query parameters
 */
export const PipelineFilterSchema = BaseFilterSchema.extend({
  project: z.string().min(1).optional(),
  organization: z.string().min(1).optional(),
  pipelineName: z.string().min(1).optional(),
  orgId: z.string().min(1).optional(),
  keyword: z.string().min(1).optional(),
});

/**
 * Keys that look like plugin-reference fields but aren't: synth never reads
 * them, so without a loud refusal the reference silently resolves to something
 * other than what its author meant.
 */
const PLUGIN_REF_NON_FIELDS: Record<string, string> = {
  version:
    '`version` is not a plugin-reference field — it is ignored and the default version is used. '
    + 'Pin or range the version with `filter: { version: "1.2.3" }` (also ^, ~, 1.x, 1.2, latest).',
};

/**
 * A managed toolchain RELEASE version: plain `MAJOR.MINOR.PATCH` — a managed name refuses prerelease uploads,
 * so a release is never a range or a prerelease.
 */
export const TOOLCHAIN_RELEASE_VERSION_PATTERN = /^\d+\.\d+\.\d+$/;

/**
 * A pipeline's toolchain release pin: `{ release: "1.4.2" }` pins BOTH
 * halves of one release (`pipeline-bootstrap` + `cdk-synth`). Omitted = the
 * org default, canary or platform default. Eligibility is checked by the
 * pipeline service when the pin changes, not here. Never carried by a pipeline
 * TEMPLATE.
 */
const PipelineToolchainPinSchema = z.object({
  release: z.string().regex(TOOLCHAIN_RELEASE_VERSION_PATTERN, 'toolchain.release must be a release version (MAJOR.MINOR.PATCH, e.g. 1.4.2)'),
}).strict();

/**
 * Plugin options schema (name-based selection)
 */
const PluginOptionsSchema = z.object({
  name: z.string().min(1),
  /**
   * The publisher whose installed listing the reference resolves to
   * (docs/plugin-publishing.md). Absent: the org's own plugin, then
   * its parent's, then the Official listing.
   */
  publisher: z.string().min(PUBLISHER_HANDLE_MIN).max(PUBLISHER_HANDLE_MAX).regex(PUBLISHER_HANDLE_PATTERN, 'publisher must be a publisher handle (lowercase letters, digits and single hyphens)').optional(),
  alias: z.string().optional(),
  filter: z.record(z.string(), z.unknown()).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
}).passthrough().superRefine((ref, ctx) => {
  for (const [key, message] of Object.entries(PLUGIN_REF_NON_FIELDS)) {
    if (key in (ref as Record<string, unknown>)) {
      ctx.addIssue({ code: 'custom', path: [key], message });
    }
  }
});

/**
 * Stage step schema
 *
 * `passthrough()` keeps forward-compatible fields, but a few common mistakes are
 * rejected loudly rather than silently ignored at synth — most notably a
 * top-level `commands`, which is NOT a step field (the plugin's own commands run)
 * and would otherwise do nothing.
 */
const STEP_NON_FIELDS: Record<string, string> = {
  commands:
    '`commands` is not a step field — it is ignored at synth (the plugin\'s own commands run). '
    + 'To change what a step runs, use a plugin env knob (e.g. `metadata.GRADLE_TASK`), '
    + '`preCommands`/`postCommands` to add commands around the plugin\'s, or the '
    + '`aws:cdk:pipelines:codebuildstep:commands` metadata key for a full override.',
};

/**
 * The step fields the synth reads (pipeline-core `stepPlanInputs`), held to
 * EXACTLY what it accepts, so a value it would refuse at synth is refused at
 * create/update instead. A scalar is accepted (CodeBuild runs it as a string:
 * `PORT: 8080` → `"8080"`); null means absent (a null env value is dropped).
 * Shared by the synth step and every stage step.
 */
const StepScalarSchema = z.union([z.string(), z.number(), z.boolean()]);
const StepCommandsSchema = z.array(StepScalarSchema).nullish();
const StepCustomizationShape = {
  preInstallCommands: StepCommandsSchema,
  postInstallCommands: StepCommandsSchema,
  preCommands: StepCommandsSchema,
  postCommands: StepCommandsSchema,
  env: z.record(z.string(), z.union([StepScalarSchema, z.null()])).nullish(),
};

const StageStepSchema = z.object({
  plugin: PluginOptionsSchema,
  metadata: z.record(z.string(), z.unknown()).optional(),
  network: z.record(z.string(), z.unknown()).optional(),
  position: z.enum(['pre', 'post']).optional(),
  ...StepCustomizationShape,
  /** Minutes: a number, or a string that reads as one (`stepPlanInputs` trims and converts it; `''` is absent). */
  timeout: z.union([
    z.number().nonnegative('timeout must be a number of minutes, 0 or more').finite(),
    // Blank is no timeout; otherwise minutes, 0 or more, as the synth reads it (CodeBuild's 5..2160 range is checked at synth).
    z.string().refine((v) => v.trim() === '' || (Number.isFinite(Number(v.trim())) && Number(v.trim()) >= 0), 'timeout must be a number of minutes, 0 or more'),
  ]).nullish(),
  failureBehavior: z.enum(PLUGIN_FAILURE_BEHAVIORS).nullish(),
}).passthrough().superRefine((step, ctx) => {
  for (const [key, message] of Object.entries(STEP_NON_FIELDS)) {
    if (key in (step as Record<string, unknown>)) {
      ctx.addIssue({ code: 'custom', path: [key], message });
    }
  }
});

/**
 * Stage schema. `passthrough()` like its siblings: a strict-by-default object
 * here stripped every undeclared stage field before storage — including
 * `environment`, which marks a stage as a DORA deploy.
 *
 * Each step's label (`<stageName>/<alias ?? [publisher/]name>`, pipeline-core
 * `pluginStepLabel`) must be unique within its stage: it is the key a step's
 * scan-step exemption, security reports, runtime checks and step manifest
 * name it by, so two steps sharing one would let an exemption granted for one
 * apply to the other. Give the second an `alias`.
 *
 * Its CodePipeline name (`alias ?? <stageName>-alias`, `stageNameError`) must
 * be one CodePipeline accepts, or the create passed and every deploy failed at synth.
 */
const StageSchema = z.object({
  stageName: z.string().min(1),
  alias: z.string().optional(),
  /** Deploy environment this stage targets (DORA deploy attribution, `pb.deploys`). */
  environment: z.string().min(1).max(64).optional(),
  steps: z.array(StageStepSchema).min(1).max(PIPELINE_MAX_STEPS_PER_STAGE, {
    message: `A stage may have at most ${PIPELINE_MAX_STEPS_PER_STAGE} steps: CodePipeline allows ${CODEPIPELINE_MAX_ACTIONS_PER_STAGE} actions per stage, and the builder may add one. Split it into two stages`,
  }),
}).passthrough().superRefine((stage, ctx) => {
  // The stage deploys as `alias ?? <stageName>-alias`: a name CodePipeline refuses must stop here, not at synth.
  const nameProblem = stageNameError(stage);
  if (nameProblem) ctx.addIssue({ code: 'custom', path: [stage.alias !== undefined ? 'alias' : 'stageName'], message: nameProblem });
  const seen = new Map<string, number>();
  stage.steps.forEach((step, j) => {
    const ref = step.plugin;
    const label = ref.alias ?? (ref.publisher ? `${ref.publisher}/${ref.name}` : ref.name);
    const first = seen.get(label);
    if (first === undefined) {
      seen.set(label, j);
      return;
    }
    ctx.addIssue({
      code: 'custom',
      path: ['steps', j, 'plugin', 'alias'],
      message: `Step "${stage.stageName}/${label}" appears twice in stage "${stage.stageName}" (steps ${first + 1} and ${j + 1}): give one of them a distinct \`alias\`.`,
    });
  });
});

// ---------------------------------------------------------------------------
// IAM role configuration (pipeline-core `RoleConfig`, core/role-types.ts)
// ---------------------------------------------------------------------------

/**
 * AWS-managed policies that grant administrator-equivalent reach. Attaching one
 * to a tenant-defined role turns "a pipeline that deploys my app" into "a
 * principal that can do anything in the account" — including minting more of
 * itself (IAMFullAccess is admin by one CreatePolicy away).
 */
const BROAD_AWS_MANAGED_POLICY_NAMES = ['AdministratorAccess', 'PowerUserAccess', 'IAMFullAccess'] as const;

const BROAD_MANAGED_POLICY_ARN = new RegExp(
  `^arn:[^:]+:iam::aws:policy/(?:[^/]+/)*(?:${BROAD_AWS_MANAGED_POLICY_NAMES.join('|')})$`,
);

/** One reason a role's permissions are too broad, with the path to the offending value. */
export interface BroadPermissionIssue {
  path: (string | number)[];
  message: string;
}

/** The permission-bearing part of a role's options (pipeline-core `OidcRoleOptions`). */
export interface RolePermissionOptions {
  readonly policyStatements?: ReadonlyArray<{ readonly effect?: string; readonly actions: readonly string[]; readonly resources: readonly string[] }>;
  readonly managedPolicyArns?: readonly string[];
}

/**
 * Find admin-equivalent grants in a role's permissions. Pure, so the API schema
 * and pipeline-core's synth-time check (core/role.ts) apply the SAME rule:
 *
 *  - an Allow statement whose action is `*` or `*:*` (any resource);
 *  - an Allow statement with a service-wide action (`<svc>:*`) on resource `*`;
 *  - a managed policy ARN naming {@link BROAD_AWS_MANAGED_POLICY_NAMES}.
 *
 * Deny statements are never broad — a wide Deny narrows. Callers skip this when
 * the role sets `allowBroadPermissions: true` explicitly.
 */
export function findBroadRolePermissions(options: RolePermissionOptions): BroadPermissionIssue[] {
  const issues: BroadPermissionIssue[] = [];
  (options.policyStatements ?? []).forEach((stmt, i) => {
    if (stmt.effect === 'Deny') return;
    const anyResource = stmt.resources.some((r) => r.trim() === '*');
    stmt.actions.forEach((raw, j) => {
      const action = raw.trim();
      if (action === '*' || action === '*:*') {
        issues.push({ path: ['policyStatements', i, 'actions', j], message: `Action '${action}' grants every AWS action` });
      } else if (anyResource && /^[A-Za-z0-9-]+:\*$/.test(action)) {
        issues.push({ path: ['policyStatements', i, 'actions', j], message: `Action '${action}' on Resource '*' grants the whole service account-wide` });
      }
    });
  });
  (options.managedPolicyArns ?? []).forEach((arn, i) => {
    if (BROAD_MANAGED_POLICY_ARN.test(arn.trim())) {
      issues.push({ path: ['managedPolicyArns', i], message: `Managed policy ${arn} grants administrator-equivalent access` });
    }
  });
  return issues;
}

/** The message every broad-permission refusal carries, so callers learn the escape hatch. */
export const BROAD_PERMISSIONS_HINT =
  'Scope the actions and resources to what the pipeline needs, or set `allowBroadPermissions: true` '
  + 'on the role options to accept the risk explicitly.';

const RoleMutableSchema = z.boolean().optional();

const RoleArnConfigSchema = z.object({
  type: z.literal('roleArn'),
  options: z.object({
    roleArn: z.string().min(1).max(2048),
    mutable: RoleMutableSchema,
  }).strict(),
}).strict();

const RoleNameConfigSchema = z.object({
  type: z.literal('roleName'),
  options: z.object({
    roleName: z.string().min(1).max(64),
    mutable: RoleMutableSchema,
  }).strict(),
}).strict();

const ConditionMapSchema = z.record(z.string().min(1), z.union([z.string(), z.array(z.string())]));

/**
 * An inline policy statement (pipeline-core `OidcPolicyStatement`). Strict:
 * `NotAction`, `NotResource` and `Condition` are not supported by the role
 * builder, and silently dropping a `NotAction` would turn an allow-list into
 * something else entirely.
 */
const OidcPolicyStatementSchema = z.object({
  effect: z.enum(['Allow', 'Deny']).optional(),
  actions: z.array(z.string().min(1)).min(1),
  resources: z.array(z.string().min(1)).min(1),
}).strict();

const OidcRoleConfigSchema = z.object({
  type: z.literal('oidc'),
  options: z.object({
    providerArn: z.string().min(1).optional(),
    issuer: z.string().url().optional(),
    clientIds: z.array(z.string().min(1)).optional(),
    thumbprints: z.array(z.string().min(1)).optional(),
    conditions: ConditionMapSchema.optional(),
    conditionsLike: ConditionMapSchema.optional(),
    roleName: z.string().min(1).max(64).optional(),
    description: z.string().max(1000).optional(),
    maxSessionDuration: z.number().int().min(3600).max(43200).optional(),
    permissionsBoundaryArn: z.string().min(1).optional(),
    managedPolicyArns: z.array(z.string().min(1)).optional(),
    policyStatements: z.array(OidcPolicyStatementSchema).optional(),
    /** Accept admin-equivalent grants (see {@link findBroadRolePermissions}). Must be `true` literally. */
    allowBroadPermissions: z.boolean().optional(),
  }).strict().superRefine((opts, ctx) => {
    if (opts.providerArn && opts.issuer) {
      ctx.addIssue({ code: 'custom', path: ['issuer'], message: 'Specify either providerArn or issuer, not both' });
    } else if (!opts.providerArn && !opts.issuer) {
      ctx.addIssue({ code: 'custom', path: ['providerArn'], message: 'OIDC role requires either providerArn or issuer' });
    }
    // Same fail-closed rule as pipeline-core's trust builder: an OIDC trust with
    // no scoped subject lets ANY identity the issuer serves assume the role.
    const subs = [...Object.entries(opts.conditions ?? {}), ...Object.entries(opts.conditionsLike ?? {})]
      .filter(([key]) => key.endsWith(':sub'));
    if (subs.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['conditions'],
        message: "OIDC role must restrict the token subject with a '<issuer-host>:sub' condition "
          + "(e.g. 'token.actions.githubusercontent.com:sub': 'repo:acme/app:ref:refs/heads/main')",
      });
    } else if (subs.every(([, v]) => isUnscopedOidcSubjectCondition(v))) {
      ctx.addIssue({
        code: 'custom',
        path: ['conditions'],
        message: `OIDC ':sub' condition matches every subject: ${UNSCOPED_OIDC_SUBJECT_REASON}`,
      });
    }
    if (opts.allowBroadPermissions !== true) {
      for (const issue of findBroadRolePermissions(opts)) {
        ctx.addIssue({ code: 'custom', path: issue.path, message: `${issue.message}. ${BROAD_PERMISSIONS_HINT}` });
      }
    }
  }),
}).strict();

/**
 * The pipeline-level IAM role (pipeline-core `RoleConfig`): an existing role by
 * ARN or name, or an OIDC-federated role. Validated
 * here rather than passed through, because a tenant-supplied role is IAM the
 * platform deploys into the tenant's account.
 */
export const RoleConfigSchema = z.discriminatedUnion('type', [
  RoleArnConfigSchema,
  RoleNameConfigSchema,
  OidcRoleConfigSchema,
]);

/**
 * BuilderProps schema — structural validation for pipeline configuration.
 * Uses passthrough() to allow additional fields without rejecting them.
 */
const BuilderPropsSchema = z.object({
  project: z.string().min(1),
  /**
   * The pipeline's organization IDENTITY (its org's slug; a team's
   * `<root-slug>-<team-slug>`). Never chosen by the caller: the pipeline
   * service sets it (from the caller's org on create, the stored value on
   * update) and refuses a different one with 400
   * PIPELINE_ORGANIZATION_MISMATCH — so it may be omitted.
   */
  organization: z.string().min(1).optional(),
  pipelineName: z.string().optional(),
  global: z.record(z.string(), z.unknown()).optional(),
  defaults: z.record(z.string(), z.unknown()).optional(),
  role: RoleConfigSchema.optional(),
  /**
   * Cost-allocation tags applied to the pipeline's stack. Reserved keys are
   * refused rather than dropped, so a caller learns which key it may not set;
   * `PipelineBuilder` drops them again at synth for callers that bypass the API.
   */
  tags: z.record(z.string(), z.string()).optional(),
  synth: z.object({
    source: z.record(z.string(), z.unknown()).optional(),
    plugin: PluginOptionsSchema,
    ...StepCustomizationShape,
  }).passthrough(),
  stages: z.array(StageSchema).max(PIPELINE_MAX_STAGES, {
    message: `A pipeline may have at most ${PIPELINE_MAX_STAGES} stages: CodePipeline allows ${CODEPIPELINE_MAX_STAGES}, and the builder adds its own Source, Build, UpdatePipeline and Assets stages`,
  }).optional(),
  /** Toolchain release pin (see {@link PipelineToolchainPinSchema}). */
  toolchain: PipelineToolchainPinSchema.optional(),
}).passthrough().superRefine((props, ctx) => {
  // The plugin security fixes election is a PLATFORM setting (a pipelines
  // column), not a synth prop: inside `props` it would ride into the CDK app and
  // set nothing. The CLI lifts it out of a definition file; a direct caller is
  // told where it goes rather than having it silently ignored.
  if (Object.prototype.hasOwnProperty.call(props, 'remediationUpgrades')) {
    ctx.addIssue({
      code: 'custom',
      path: ['remediationUpgrades'],
      message: '`remediationUpgrades` is a platform setting, not a pipeline prop: send it at the top level of the request, next to `props`.',
    });
  }
  for (const key of Object.keys((props as { tags?: Record<string, string> }).tags ?? {})) {
    if (!isReservedTagKey(key)) continue;
    ctx.addIssue({
      code: 'custom',
      path: ['tags', key],
      message:
        `\`${key}\` is a reserved tag key and cannot be set. Reserved: `
        + `${RESERVED_TAG_KEYS.join(', ')}, and anything starting with `
        + `${RESERVED_TAG_PREFIXES.join(' or ')}. These carry pipeline tenancy and `
        + 'deploy attribution, so the platform owns them.',
    });
  }
});

/** The creation sources a client may declare (the service sets `template` and `bulk`). */
export const PIPELINE_CLIENT_CREATION_SOURCES = ['manual', 'ai', 'cdk'] as const;
export type PipelineClientCreationSource = (typeof PIPELINE_CLIENT_CREATION_SOURCES)[number];

/**
 * Pipeline creation schema
 */
export const PipelineCreateSchema = z.object({
  ...CatalogMetadataShape,
  /**
   * Checked against the naming limits (pipeline-naming.ts) by the pipeline
   * service, on its resolved value: 400 PIPELINE_NAME_INVALID.
   */
  project: z.string().min(1, 'Project is required'),
  /**
   * Optional and never a choice: the service sets the caller's org identity
   * (see `pipelineOrganizationIdentity`) here and in `props`. A different
   * value is refused with 400 PIPELINE_ORGANIZATION_MISMATCH.
   */
  organization: z.string().min(1).optional(),
  pipelineName: z.string().min(1).optional(),
  description: PipelineDescriptionSchema.optional(),
  keywords: PipelineKeywordsSchema.optional(),
  visibility: VisibilitySchema.optional(),
  /**
   * Create the pipeline paused. Declared here because it used to be stripped:
   * the schema is strict-by-default, so the CLI's `--no-active` was silently
   * dropped and every pipeline came up active.
   *
   * There is no `isDefault` counterpart. `pipeline_project_org_unique` allows
   * exactly one pipeline per (project, organization, org), so the row created in
   * a slot IS that slot's default — a `false` could not be honoured.
   */
  isActive: BooleanQuerySchema.optional(),
  /**
   * The plugin security fixes election (pipelines.remediation_upgrades), so a
   * definition can carry it. Absent → a new pipeline gets the column default
   * (`inherit`) and an `?upsert=true` overwrite KEEPS the stored value (e.g. one
   * set in the dashboard). Present → applied with the update route's rules:
   * `apply` refused with 403 PIPELINE_REMEDIATION_APPLY_NOT_ALLOWED when the
   * root org disallows it, audited pipeline.remediation-upgrades.update only
   * when the value changes. Never part of `props`: it does not reach synth.
   */
  remediationUpgrades: z.enum(PIPELINE_REMEDIATION_ELECTIONS).optional(),
  /**
   * The template the props were rendered from (`POST /pipeline-templates/:id/instantiate`).
   * The service looks it up as the caller may read it (404 NOT_FOUND
   * otherwise) and records its id, name, version and body on the pipeline;
   * nothing about it is taken from the client but the id. Sets
   * `creation_source` to `template`.
   */
  templateId: z.string().uuid().optional(),
  /**
   * How the client authored the props, for the adoption report:
   * `manual` (the default), `ai` (generated) or `cdk` (a definition file sent
   * by the CLI). `template` and `bulk` are set by the service, never sent.
   */
  creationSource: z.enum(PIPELINE_CLIENT_CREATION_SOURCES).optional(),
  props: BuilderPropsSchema,
});

/**
 * Pipeline update schema
 */
export const PipelineUpdateSchema = z.object({
  ...CatalogMetadataShape,
  pipelineName: z.string().min(1).optional(),
  description: PipelineDescriptionSchema.optional(),
  keywords: PipelineKeywordsSchema.optional(),
  props: BuilderPropsSchema.optional(),
  isActive: BooleanQuerySchema.optional(),
  isDefault: BooleanQuerySchema.optional(),
  visibility: VisibilitySchema.optional(),
  /**
   * The pipeline's plugin security fixes election (pipelines.remediation_upgrades).
   * The route refuses `apply` with 403 PIPELINE_REMEDIATION_APPLY_NOT_ALLOWED
   * when the root org disallows it (pipelineElectionAllowed) and audits
   * pipeline.remediation-upgrades.update with before / after.
   */
  remediationUpgrades: z.enum(PIPELINE_REMEDIATION_ELECTIONS).optional(),
});
