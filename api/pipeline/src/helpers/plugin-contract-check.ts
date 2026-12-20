// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Plugin contract enforcement at pipeline create / update. Each plugin step's resolved plugin declares the metadata / vars keys
 * a pipeline must supply and their types (`requiredMetadata`, `requiredVars`,
 * `metadataTypes`, `varsTypes`); a pipeline that doesn't meet them would fail
 * at synth (or worse, run with a blank value), so it is refused up front with
 * a 400 listing every missing or ill-typed key per step.
 *
 * The checks themselves live in pipeline-core (`checkPluginContract`), shared
 * with the synth-time guard. This module only resolves each step's plugin the
 * way synth does (see docs/plugin-installing.md): the same lookup filter
 * (`pluginLookupFilter`, which carries the reference's `publisher`); without a
 * publisher the caller's own rows (own org, then the parent org's shared rows;
 * exact name, live rows, default, highest semver), then the Official listing
 * through the org's install; with a publisher ONLY that publisher's listing,
 * through an install — the shared resolver in pipeline-data, so the contract
 * checked is the contract synth gets.
 *
 * Existence: a QUALIFIED reference that can't resolve (no such listing, not
 * installed, blocked by the org's policy, yanked) is reported as a step
 * problem — synth would refuse it. So is an unqualified one whose Official
 * listing exists but is refused. An unqualified reference that matches
 * nothing at all is NOT reported (auto-created placeholders, deploy-time
 * resolution).
 *
 * Vulnerabilities: every resolved step is also graded by the SAME assessment
 * `/plugins/lookup` and `/plugins/runtime-check` run (api-core
 * `assessVersionVulns`: flag, KEV, fixable Critical/High against the org's
 * threshold, scan freshness, the org's vulnerability compliance rules, the
 * pipeline's risk acceptances). It NEVER refuses a save — vulnerability state
 * only grades — so it comes back as {@link StepVulnWarnings} next to the
 * contract violations ({@link checkPluginContracts}), for the save response.
 */

import {
  assessVersionVulns, createLogger, ErrorCode, errorMessage, failureBehaviorProblem, isManagedToolchainPlugin, MANAGED_TOOLCHAIN, managedRefPinsVersion, managedToolchainRefName,
  pluginRunsOwnImage, policyEnvProblem, toolchainReleasePin,
  type ManagedToolchainPlugin, type PluginPolicyEnv, type PluginType, type VulnConsumptionPolicy, type VulnSeverity,
} from '@pipeline-builder/api-core';
import {
  checkPluginContract,
  collectPluginSteps,
  pipelineContractScope,
  pluginLookupFilter,
  stepEnvAssignments,
  type ContractIssue,
  type ContractScopeProps,
  type PluginStepRef,
} from '@pipeline-builder/pipeline-core';
import {
  acceptanceKey,
  activeAcceptances,
  buildPluginConditions,
  declaredResolution,
  drizzleListingSource,
  effectiveConsumptionPolicy,
  listedPluginRecord,
  pluginResolutionOrderBy,
  reconcilePipelineExposures,
  replacePipelineResolution,
  resolveListingReference,
  resolveManagedToolchainHalf,
  getTenantContext,
  runWithTenantContext,
  schema,
  scopeOrgIds,
  withTenantTx,
  withViewerContext,
  type ListingDataSource,
  type PluginFilter,
  type ResolutionRefusal,
  type ScanState,
} from '@pipeline-builder/pipeline-data';
import { and, isNull } from 'drizzle-orm';
import { contractRefusalCode, isRunPolicyRefusal, type RunPolicyCode } from './contract-refusal.js';
import { parseStepPluginFilter } from './step-plugin-filter.js';

const logger = createLogger('plugin-contract-check');

/** The contract-relevant columns of the plugin a step resolves to. */
export interface ResolvedContractPlugin {
  id: string;
  /** The owning org of an org row; null for a listed version. */
  orgId: string | null;
  /** The listing's publisher; null for an org row. */
  publisher: string | null;
  name: string;
  version: string;
  /** The version's category: a fail-only one refuses a step's `warn` / `ignore`. */
  category?: string | null;
  /** The version's scan threshold floors (spec `policyEnv`): a step env weaker than one is refused. */
  policyEnv?: PluginPolicyEnv | null;
  requiredMetadata: string[];
  requiredVars: string[];
  metadataTypes: Record<string, 'string' | 'number' | 'bool' | 'json'>;
  varsTypes: Record<string, 'string' | 'number' | 'bool' | 'json'>;
  /** The image digest the version is pinned to (null = image-less). */
  imageDigest?: string | null;
  /** The version's stored scan state, for exposure tracking. */
  scan?: ScanState;
  /** What the vulnerability assessment reads besides `scan`. */
  buildType?: string | null;
  pluginType?: string | null;
  scannedAt?: Date | string | null;
  vulnHighFixable?: number | null;
  /** For a flagged listed version: the newest unflagged one the install allows. */
  suggestedVersion?: string | null;
  /**
   * The REQUIRED secrets the version declares — the ones synth wires as
   * SECRETS_MANAGER variables (`pipeline-builder/<orgId>/<name>`), so the deploy
   * stops with ACCOUNT_SECRETS_MISSING when the account lacks one.
   */
  requiredSecrets?: string[];
}

/** The names of the REQUIRED entries of a plugin's `secrets` declaration (optional ones are never wired). */
export function requiredSecretNames(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((s) => {
    const e = s as { name?: unknown; required?: unknown } | null;
    return e && typeof e.name === 'string' && e.name.length > 0 && e.required === true ? [e.name] : [];
  });
}

/** A resolved step whose plugin needs secrets in the account it deploys to. */
export interface StepSecretNeeds {
  step: string;
  plugin: string;
  secrets: string[];
}

/** One step's vulnerability grade at save time — never a refusal. */
export interface StepVulnWarnings {
  /** `synth` or `stages[i].steps[j]`. */
  path: string;
  /** `synth` or `<stageName>/<alias ?? name>`. */
  step: string;
  plugin: string;
  version: string;
  severity: VulnSeverity;
  warnings: Array<{ code: string; severity: VulnSeverity; message: string; suggestedVersion?: string }>;
}

/** One step whose plugin contract the pipeline doesn't meet. */
export interface StepContractViolation {
  /** `synth` or `stages[i].steps[j]`. */
  path: string;
  /** `synth` or `<stageName>/<alias ?? name>`. */
  step: string;
  plugin: string;
  version: string;
  /** Keys the pipeline must supply but doesn't, as `metadata.X` / `vars.X`. */
  missing: string[];
  /** Supplied keys whose value doesn't match the declared type. */
  invalid: Array<{ key: string; expected: string; message: string }>;
  /** Why the step's plugin can't resolve at all (not installed, blocked, yanked …). */
  refusal?: { code: ResolutionRefusal['code'] | 'VALIDATION_ERROR' | 'TOOLCHAIN_PIN_VIA_RELEASE' | RunPolicyCode; reason: string; message: string };
}


/** The step fields a step-level report names. */
type StepIdentity = { path: string; label: string; name: string; publisher?: string | null };

/** `publisher/name`, or the bare name of an unqualified reference. */
const qualifiedName = (p: { name: string; publisher?: string | null }): string => (p.publisher ? `${p.publisher}/${p.name}` : p.name);

/** A step's plugin that cannot be used at all: no contract to check, just why. */
function stepRefusal(step: StepIdentity, version: string, refusal: NonNullable<StepContractViolation['refusal']>): StepContractViolation {
  return { path: step.path, step: step.label, plugin: qualifiedName(step), version, missing: [], invalid: [], refusal };
}

/**
 * A managed `cdk-synth` step carrying its own version (or row id): refused —
 * the toolchain is pinned as a whole release with `toolchain.release`.
 */
function pinViaReleaseViolation(step: StepIdentity, version: string): StepContractViolation {
  return stepRefusal(step, version, {
    code: 'TOOLCHAIN_PIN_VIA_RELEASE',
    reason: 'pin_via_release',
    message: 'cdk-synth is part of the managed toolchain and can\'t be pinned on its own: remove filter.version and pin the whole release with toolchain.release.',
  });
}

/** `PluginType.BUILD_IMAGE`. */
const BUILD_IMAGE: PluginType = 'BuildImage';

/**
 * The managed build image (`pipeline-bootstrap`, pluginType `BuildImage`) is the
 * image the synth and self-mutation RUN ON, never a step of its own. Refused by
 * name before any lookup (a tenant can't resolve the system row, and the name is
 * reserved) and by the resolved plugin's type.
 */
function buildImageStepViolation(step: StepIdentity, version: string): StepContractViolation {
  return stepRefusal(step, version, {
    code: 'VALIDATION_ERROR',
    reason: 'build_image_not_a_step',
    message: `${step.name} is a build image (pluginType BuildImage), not a pipeline step; the toolchain release runs every synth on it.`,
  });
}

/**
 * A step declaring `warn` / `ignore` on a plugin whose category always fails
 * (api-core `failureBehaviorProblem`), or null. Refused rather than pinned at
 * synth, so the saved pipeline says what it will do.
 */
function failureBehaviorViolation(step: PluginStepRef, plugin: ResolvedContractPlugin): StepContractViolation | null {
  const message = failureBehaviorProblem(plugin.category, step.failureBehavior);
  if (!message) return null;
  return {
    ...stepRefusal(step, plugin.version, { code: 'FAILURE_BEHAVIOR_NOT_ALLOWED', reason: 'fail_only_category', message }),
    plugin: qualifiedName(plugin),
  };
}

/**
 * A step setting a scan threshold weaker than its plugin's floor (api-core
 * `policyEnvProblem`) through any env door, or null. `deferTemplates`: a
 * `{{ … }}` value is left to the pipeline it becomes (a template save);
 * otherwise it is refused, as what it resolves to can't be checked.
 */
function policyEnvViolation(step: PluginStepRef, plugin: ResolvedContractPlugin, props: unknown, deferTemplates: boolean): StepContractViolation | null {
  const problems: string[] = [];
  for (const [key, rule] of Object.entries(plugin.policyEnv ?? {})) {
    for (const { where, value } of stepEnvAssignments(props, step.path, key)) {
      if (deferTemplates && typeof value === 'string' && value.includes('{{')) continue;
      const problem = policyEnvProblem(key, rule, value);
      if (problem) problems.push(`${where}: ${problem}`);
    }
  }
  if (problems.length === 0) return null;
  return {
    ...stepRefusal(step, plugin.version, { code: 'SCAN_THRESHOLD_BELOW_FLOOR', reason: 'below_floor', message: problems.join(' ') }),
    plugin: qualifiedName(plugin),
  };
}

/** What a step's reference resolves to: a plugin, a refusal, or nothing at all. */
export type ContractResolution = { plugin: ResolvedContractPlugin } | { refusal: ResolutionRefusal } | null;

/**
 * A managed toolchain half, from the toolchain resolver ONLY (system-org rows,
 * the caller's pin / org default / canary / platform default) — never a row or
 * listing of the same name.
 */
async function resolveManagedContractPlugin(name: ManagedToolchainPlugin, filter: Partial<PluginFilter>, orgId: string, releasePin?: string): Promise<ContractResolution> {
  if (managedRefPinsVersion(filter)) {
    return { refusal: { code: 'PLUGIN_UNAVAILABLE', reason: 'pin_via_release', message: `${name} can't be pinned on its own; pin the release with toolchain.release.` } };
  }
  const res = await resolveManagedToolchainHalf({ orgId }, name, releasePin ? { releasePin } : {});
  if ('refusal' in res) return { refusal: res.refusal };
  const row = res.plugin;
  return {
    plugin: {
      id: row.id,
      orgId: row.orgId,
      publisher: null,
      name: row.name,
      version: row.version,
      category: row.category,
      policyEnv: row.policyEnv,
      requiredMetadata: (row.requiredMetadata ?? []) as string[],
      requiredVars: (row.requiredVars ?? []) as string[],
      metadataTypes: (row.metadataTypes ?? {}) as ResolvedContractPlugin['metadataTypes'],
      varsTypes: (row.varsTypes ?? {}) as ResolvedContractPlugin['varsTypes'],
      imageDigest: row.imageDigest,
      buildType: row.buildType,
      pluginType: row.pluginType,
      scannedAt: row.scannedAt,
      vulnHighFixable: row.vulnHighFixable,
      requiredSecrets: requiredSecretNames(row.secrets),
      scan: { imageDigest: row.imageDigest ?? null, scanSummary: row.scanSummary, scanFlag: row.scanFlag, scanFlaggedAt: row.scanFlaggedAt },
    },
  };
}

let listingSourceFor: (tx: Parameters<typeof drizzleListingSource>[0]) => ListingDataSource = drizzleListingSource;

/** Test hook: replace the listing data source. */
export function setContractListingSourceForTests(fn: typeof listingSourceFor | null): void {
  listingSourceFor = fn ?? drizzleListingSource;
}

/**
 * The viewer a resolution is made for. A SYSTEM job (a super-admin scope with no
 * user — the rollout worker / internal start, a system move) runs sysadmin only
 * so it can reach a private pipeline and cross RLS; it is not a person, so it
 * must not lift the private-draft rung: like synth for a system actor it sees
 * no one's private drafts. A real caller (an operator included) keeps the
 * request's own viewer.
 */
function viewerFilter(filter: Partial<PluginFilter>): Partial<PluginFilter> {
  // Stamped first either way, so a filter that names a viewer is still refused.
  const stamped = withViewerContext<PluginFilter>(filter);
  const ctx = getTenantContext();
  return ctx?.isSuperAdmin && !ctx.userId ? { ...stamped, viewerUserId: undefined, viewerIsSuperAdmin: false } : stamped;
}

/** The caller's own org row a filter selects (own org, then parent), or null. */
async function resolveOwnRow(filter: Partial<PluginFilter>, orgId: string, parentOrgId?: string): Promise<ResolvedContractPlugin | null> {
  const conditions = [
    ...buildPluginConditions(viewerFilter({ ...filter, nameMatch: 'exact' }), orgId, parentOrgId),
    isNull(schema.plugin.deletedAt),
  ];
  const read = () => withTenantTx(async (tx) => tx
    .select({
      id: schema.plugin.id,
      orgId: schema.plugin.orgId,
      name: schema.plugin.name,
      version: schema.plugin.version,
      category: schema.plugin.category,
      policyEnv: schema.plugin.policyEnv,
      requiredMetadata: schema.plugin.requiredMetadata,
      requiredVars: schema.plugin.requiredVars,
      metadataTypes: schema.plugin.metadataTypes,
      varsTypes: schema.plugin.varsTypes,
      imageDigest: schema.plugin.imageDigest,
      buildType: schema.plugin.buildType,
      pluginType: schema.plugin.pluginType,
      scannedAt: schema.plugin.scannedAt,
      vulnHighFixable: schema.plugin.vulnHighFixable,
      scanSummary: schema.plugin.scanSummary,
      scanFlag: schema.plugin.scanFlag,
      scanFlaggedAt: schema.plugin.scanFlaggedAt,
      secrets: schema.plugin.secrets,
    })
    .from(schema.plugin)
    .where(and(...conditions))
    // The SAME ranking /plugins/lookup resolves with (own org → parent;
    // default; highest semver), so the contract checked is the contract synth
    // will get.
    .orderBy(...pluginResolutionOrderBy(orgId, parentOrgId))
    .limit(1));
  // A parent-org row sits outside the caller's RLS scope; the access-control
  // WHERE above is the gate for it (same as the plugin service's reads).
  const rows = parentOrgId ? await runWithTenantContext({ isSuperAdmin: true }, read) : await read();
  const row = rows[0] as (Omit<ResolvedContractPlugin, 'publisher' | 'scan' | 'requiredSecrets'> & { scanSummary: unknown; scanFlag: unknown; scanFlaggedAt: Date | null; secrets?: unknown }) | undefined;
  if (!row) return null;
  const { scanSummary, scanFlag, scanFlaggedAt, secrets, ...plugin } = row;
  return {
    ...plugin,
    publisher: null,
    requiredSecrets: requiredSecretNames(secrets),
    scan: { imageDigest: plugin.imageDigest ?? null, scanSummary, scanFlag, scanFlaggedAt },
  };
}

/**
 * Resolve the plugin a lookup filter selects for the caller (see module doc).
 * Exported for tests.
 */
export async function resolveContractPlugin(
  filter: Partial<PluginFilter>,
  orgId: string,
  parentOrgId?: string,
  opts: { releasePin?: string } = {},
): Promise<ContractResolution> {
  const { publisher, ...rowFilter } = filter;
  // A managed toolchain name resolves through the toolchain resolver only, with
  // or without a publisher, for the system org too.
  if (typeof rowFilter.name === 'string' && isManagedToolchainPlugin(rowFilter.name)) {
    return resolveManagedContractPlugin(rowFilter.name.trim().toLowerCase() as ManagedToolchainPlugin, rowFilter, orgId, opts.releasePin);
  }
  if (!publisher) {
    const row = await resolveOwnRow(rowFilter, orgId, parentOrgId);
    if (row) return { plugin: row };
  }
  // Listings resolve by name; an `id` pins an org row, which didn't match.
  if (typeof rowFilter.name !== 'string' || rowFilter.id !== undefined) return null;
  const name = rowFilter.name;
  const scope = { orgId, ...(parentOrgId ? { rootOrgId: parentOrgId } : {}) };
  // The ecosystem tables are app-role only and a team reads its ROOT org's
  // install and policy rows: an elevated read, scoped by the explicit org ids.
  const res = await runWithTenantContext({ isSuperAdmin: true }, () => withTenantTx((tx) =>
    resolveListingReference(listingSourceFor(tx as never), { ...(publisher ? { publisher } : {}), name, ...(rowFilter.version ? { version: rowFilter.version } : {}) }, scope)));
  if (!res) {
    return publisher
      ? { refusal: { code: 'NOT_FOUND', reason: 'no_listing', message: `No listing ${publisher}/${name}.` } }
      : null;
  }
  if (!res.ok) return { refusal: res.refusal };
  const record = listedPluginRecord(res);
  return {
    plugin: {
      id: res.version.id,
      orgId: null,
      publisher: res.publisher.handle,
      name: res.listing.name,
      version: res.version.version,
      category: record.category as string | null,
      policyEnv: record.policyEnv as PluginPolicyEnv | null,
      requiredMetadata: record.requiredMetadata as string[],
      requiredVars: record.requiredVars as string[],
      metadataTypes: record.metadataTypes as ResolvedContractPlugin['metadataTypes'],
      varsTypes: record.varsTypes as ResolvedContractPlugin['varsTypes'],
      imageDigest: res.version.imageDigest,
      buildType: record.buildType as string,
      pluginType: record.pluginType as string,
      scannedAt: res.version.scannedAt,
      vulnHighFixable: res.version.vulnHighFixable,
      suggestedVersion: res.suggestedVersion,
      requiredSecrets: requiredSecretNames(record.secrets),
      scan: {
        imageDigest: res.version.imageDigest,
        scanSummary: res.version.scanSummary,
        scanFlag: res.version.scanFlag,
        scanFlaggedAt: res.version.scanFlaggedAt,
      },
    },
  };
}

/** The org's effective consumption policy (its fixable-High threshold), read elevated like the listing resolution. */
async function vulnPolicyFor(orgId: string, parentOrgId?: string): Promise<VulnConsumptionPolicy> {
  const orgIds = scopeOrgIds({ orgId, ...(parentOrgId ? { rootOrgId: parentOrgId } : {}) });
  const rows = await runWithTenantContext({ isSuperAdmin: true }, () => withTenantTx((tx) => listingSourceFor(tx as never).policiesForOrgs(orgIds)));
  return effectiveConsumptionPolicy(rows, orgIds[0]!, orgIds[1]);
}

/**
 * Grade each resolved step with the shared assessment. Steps without an image
 * of their own say nothing. NEVER throws: a failed read grades nothing rather
 * than failing the save (the lookup grades again at synth).
 */
async function gradeSteps(
  resolved: ReadonlyArray<{ path: string; step: string; plugin: ResolvedContractPlugin }>,
  orgId: string,
  parentOrgId: string | undefined,
  pipelineId: string | undefined,
): Promise<StepVulnWarnings[]> {
  const imaged = resolved.filter((r) => r.plugin.imageDigest && pluginRunsOwnImage({ buildType: r.plugin.buildType ?? undefined, pluginType: r.plugin.pluginType ?? undefined }));
  if (imaged.length === 0) return [];
  try {
    const [policy, acceptances] = await Promise.all([
      vulnPolicyFor(orgId, parentOrgId),
      pipelineId ? activeAcceptances(orgId, pipelineId) : Promise.resolve(null),
    ]);
    const memo = new Map<string, Promise<Awaited<ReturnType<typeof assessVersionVulns>>>>();
    const out: StepVulnWarnings[] = [];
    for (const r of imaged) {
      const p = r.plugin;
      const key = `${p.publisher ?? ''}/${p.name}@${p.version}@${p.imageDigest}`;
      let pending = memo.get(key);
      if (!pending) {
        pending = assessVersionVulns({
          orgId,
          record: {
            name: p.name,
            version: p.version,
            imageDigest: p.imageDigest ?? null,
            buildType: p.buildType ?? undefined,
            pluginType: p.pluginType ?? undefined,
            scannedAt: p.scannedAt ?? null,
            scanSummary: p.scan?.scanSummary,
            scanFlag: p.scan?.scanFlag,
            scanFlaggedAt: p.scan?.scanFlaggedAt ?? null,
            vulnHighFixable: p.vulnHighFixable ?? null,
          },
          policy,
          acceptance: acceptances?.byKey.get(acceptanceKey(p.name, p.version, p.imageDigest ?? null)) ?? null,
          ...(p.suggestedVersion ? { suggestedVersion: p.suggestedVersion } : {}),
        });
        memo.set(key, pending);
      }
      const assessment = await pending;
      if (!assessment.severity) continue;
      out.push({
        path: r.path,
        step: r.step,
        plugin: qualifiedName(p),
        version: p.version,
        severity: assessment.severity,
        warnings: assessment.warnings.map((w) => ({
          code: w.code,
          severity: w.severity,
          message: w.message,
          ...('suggestedVersion' in w && typeof w.suggestedVersion === 'string' ? { suggestedVersion: w.suggestedVersion } : {}),
        })),
      });
    }
    return out;
  } catch (err) {
    logger.warn('Save-time vulnerability grading skipped', { orgId, error: errorMessage(err) });
    return [];
  }
}

function toViolation(path: string, step: string, plugin: ResolvedContractPlugin, issues: ContractIssue[]): StepContractViolation {
  return {
    path,
    step,
    plugin: qualifiedName(plugin),
    version: plugin.version,
    missing: issues.filter((i) => i.problem === 'missing').map((i) => `${i.kind}.${i.key}`),
    invalid: issues
      .filter((i) => i.problem === 'type')
      .map((i) => ({ key: `${i.kind}.${i.key}`, expected: i.expected ?? 'string', message: i.message })),
  };
}

/**
 * A step whose reference resolves to NOTHING (no org / parent row, no listing,
 * or a filter the lookup rejects). Not a save refusal — a draft may reference a
 * plugin it is about to create (the from-URL flow's confirmed placeholders) —
 * but `POST /pipelines/validate` reports it as a problem: the synth would fail
 * on it (PLUGIN_RESOLUTION_FAILED at deploy).
 */
export interface UnresolvedPluginStep {
  path: string;
  step: string;
  plugin: string;
  version: string;
}

/** What a step's lookup filter resolves to for a pipeline with `props` (its release pin applies); null for an invalid filter too. */
function resolveLookup(lookupFilter: Record<string, unknown>, props: unknown, orgId: string, parentOrgId?: string): Promise<ContractResolution> {
  const filter = parseStepPluginFilter(lookupFilter);
  if (!filter) return Promise.resolve(null);
  const releasePin = toolchainReleasePin(props);
  return resolveContractPlugin(filter, orgId, parentOrgId, releasePin ? { releasePin } : {});
}

/**
 * The save-time check in full: the violations that refuse the save (400) — an
 * unmet contract, or a reference that can't resolve (not installed, blocked by
 * policy, …) — and every resolved step's vulnerability grade, which never does
 * (plugin-save-check flattens them into the save response's `pluginWarnings`),
 * and the references that resolve to nothing ({@link UnresolvedPluginStep}).
 * Each distinct lookup filter is resolved once; an invalid filter (which the
 * plugin lookup would reject) is skipped. Pass the pipeline's id on an UPDATE so
 * its risk acceptances downgrade what they accepted.
 */
export async function checkPluginContracts(
  props: unknown,
  orgId: string,
  parentOrgId?: string,
  opts: { pipelineId?: string; deferTemplates?: boolean } = {},
): Promise<{ violations: StepContractViolation[]; vulnerabilities: StepVulnWarnings[]; unresolved: UnresolvedPluginStep[]; secretNeeds: StepSecretNeeds[] }> {
  const steps = collectPluginSteps(props);
  if (steps.length === 0) return { violations: [], vulnerabilities: [], unresolved: [], secretNeeds: [] };
  const scope = pipelineContractScope((props ?? {}) as ContractScopeProps);

  const resolved = new Map<string, Promise<ContractResolution>>();
  const resolve = (filter: Record<string, unknown>) => {
    const key = JSON.stringify(Object.entries(filter).sort(([a], [b]) => a.localeCompare(b)));
    let hit = resolved.get(key);
    if (!hit) {
      hit = resolveLookup(filter, props, orgId, parentOrgId);
      resolved.set(key, hit);
    }
    return hit;
  };

  const violations: StepContractViolation[] = [];
  const unresolved: UnresolvedPluginStep[] = [];
  const resolvedSteps: Array<{ path: string; step: string; plugin: ResolvedContractPlugin }> = [];
  for (const step of steps) {
    const stepVersion = typeof step.filter?.version === 'string' ? step.filter.version : '';
    const managed = managedToolchainRefName(step);
    if (managed === MANAGED_TOOLCHAIN.bootstrap) {
      violations.push(buildImageStepViolation(step, stepVersion));
      continue;
    }
    if (managed && managedRefPinsVersion(step.filter)) {
      violations.push(pinViaReleaseViolation(step, stepVersion));
      continue;
    }
    const resolution = await resolve(pluginLookupFilter(step));
    if (!resolution) {
      unresolved.push({ path: step.path, step: step.label, plugin: qualifiedName(step), version: stepVersion });
      continue;
    }
    if ('refusal' in resolution) {
      const { code, reason, message } = resolution.refusal;
      violations.push(stepRefusal(step, stepVersion, { code, reason, message }));
      continue;
    }
    if (resolution.plugin.pluginType === BUILD_IMAGE) {
      violations.push(buildImageStepViolation(step, resolution.plugin.version));
      continue;
    }
    resolvedSteps.push({ path: step.path, step: step.label, plugin: resolution.plugin });
    const behavior = failureBehaviorViolation(step, resolution.plugin);
    if (behavior) violations.push(behavior);
    const floor = policyEnvViolation(step, resolution.plugin, props, opts.deferTemplates === true);
    if (floor) violations.push(floor);
    const issues = checkPluginContract(resolution.plugin, scope);
    if (issues.length > 0) violations.push(toViolation(step.path, step.label, resolution.plugin, issues));
  }
  const vulnerabilities = await gradeSteps(resolvedSteps, orgId, parentOrgId, opts.pipelineId);
  const secretNeeds = resolvedSteps.flatMap(({ step, plugin }) => ((plugin.requiredSecrets ?? []).length > 0
    ? [{ step, plugin: qualifiedName(plugin), secrets: plugin.requiredSecrets! }]
    : []));
  return { violations, vulnerabilities, unresolved, secretNeeds };
}

/** Does any layer of the props set a step env var (a step `env`, or a metadata key or env door)? */
function setsStepEnv(props: unknown): boolean {
  const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
  const metaSetsEnv = (m: unknown) => Object.keys(rec(m)).some((k) => !k.startsWith('aws:cdk:')
    || k === 'aws:cdk:pipelines:codebuildstep:env' || k === 'aws:cdk:codebuild:buildenvironment:environmentvariables' || k === 'aws:cdk:pipelines:codebuildstep:buildenvironment');
  const p = rec(props);
  const steps = [rec(p.synth), ...(Array.isArray(p.stages) ? p.stages : []).flatMap((st) => (Array.isArray(rec(st).steps) ? rec(st).steps as unknown[] : []).map(rec))];
  return metaSetsEnv(p.global) || metaSetsEnv(rec(p.defaults).metadata)
    || steps.some((st) => Object.keys(rec(st.env)).length > 0 || metaSetsEnv(st.metadata) || metaSetsEnv(rec(st.plugin).metadata));
}

/**
 * Only the run-policy refusals of {@link checkPluginContracts} (failure
 * behavior and scan threshold floors), for a pipeline TEMPLATE save: a template
 * is checked for the rules every pipeline it makes must meet, but not for the
 * contract keys its inputs fill in later, and a `{{ … }}` value is left to the
 * pipeline it becomes. Resolves nothing when no step declares `warn` / `ignore`
 * and nothing sets a step env var.
 */
export async function checkStepFailureBehaviors(props: unknown, orgId: string, parentOrgId?: string): Promise<StepContractViolation[]> {
  const declared = collectPluginSteps(props).some((s) => s.failureBehavior !== undefined && s.failureBehavior !== 'fail');
  if (!declared && !setsStepEnv(props)) return [];
  const { violations } = await checkPluginContracts(props, orgId, parentOrgId, { deferTemplates: true });
  return violations.filter(isRunPolicyRefusal);
}

/**
 * The 400 message: a heading that says what was refused — a failure behavior,
 * a scan threshold, both (the run policy), or the plugin contract — for a
 * pipeline or a template, then one line per step.
 */
export function formatContractViolations(violations: StepContractViolation[], subject: 'pipeline' | 'template' = 'pipeline'): string {
  const who = subject === 'template' ? 'Template' : 'Pipeline';
  const n = violations.length;
  const steps = (noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;
  const code = contractRefusalCode(violations);
  const heading = code === ErrorCode.FAILURE_BEHAVIOR_NOT_ALLOWED
    ? `${who} sets a failure behavior its security step${n === 1 ? '' : 's'} can't have (${steps('step')})`
    : code === ErrorCode.SCAN_THRESHOLD_BELOW_FLOOR
      ? `${who} weakens the scan threshold of ${steps('security step')}`
      : violations.every(isRunPolicyRefusal)
        ? `${who} breaks the run policy of ${steps('security step')}`
        : `${who} does not meet the contract of ${steps('plugin step')}`;
  const lines = violations.map((v) => {
    if (v.refusal) return `  • ${v.step} (${v.plugin}): ${v.refusal.message}`;
    const parts = [
      ...(v.missing.length > 0 ? [`missing ${v.missing.join(', ')}`] : []),
      ...v.invalid.map((i) => `${i.key} must be a ${i.expected}`),
    ];
    return `  • ${v.step} (${v.plugin}@${v.version}): ${parts.join('; ')}`;
  });
  return `${heading}:\n${lines.join('\n')}`;
}

/**
 * Record what every plugin step of a saved pipeline resolves to — the DECLARED
 * side of the vulnerability and outdated-plugin report sections
 * (`pipeline_plugin_resolution`) — and bring the pipeline's DECLARED exposures in
 * line with it.
 *
 * Resolves each step exactly as the contract check (and so synth) does, plus what
 * an UNVERSIONED reference resolves to now, as the "latest" the version gap is
 * measured against. A refused reference is recorded with no resolved version and
 * `withinPolicy: false` rather than dropped: "this step can no longer resolve" is
 * precisely what the outdated section should show.
 *
 * Called after a pipeline write lands, and NEVER throws: this is reporting, and a
 * pipeline save must not fail because the report table could not be written.
 */
export async function recordPipelineResolution(
  pipelineId: string,
  orgId: string,
  parentOrgId: string | undefined,
  props: unknown,
): Promise<void> {
  try {
    // The assembly is shared with the plugin service, which re-resolves the
    // declared side when a publish / yank / delete moves a range (pipeline-data
    // `declaredResolution`); the resolver is this module's, so a save records
    // exactly what the contract check (and so synth) resolves.
    const { rows, exposureSteps } = await declaredResolution({
      pipelineId,
      orgId,
      rootOrgId: parentOrgId ?? null,
      steps: collectPluginSteps(props).map((step) => ({
        label: step.label,
        name: step.name,
        ...(step.publisher ? { publisher: step.publisher } : {}),
        ...(step.filter ? { filter: step.filter as Record<string, unknown> } : {}),
        lookupFilter: pluginLookupFilter(step),
      })),
      resolve: (filter) => resolveLookup(filter, props, orgId, parentOrgId),
    });
    await replacePipelineResolution(pipelineId, rows);
    await reconcilePipelineExposures({ orgId, pipelineId, source: 'declared', steps: exposureSteps });
  } catch (err) {
    logger.warn('Pipeline plugin resolution not recorded', { pipelineId, error: errorMessage(err) });
  }
}
