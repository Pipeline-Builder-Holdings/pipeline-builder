// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Plugin catalog vocabulary: the descriptive (editable) fields of a plugin
 * version, the category ids, the per-field provenance values and the size
 * limits. Dependency-free so the browser imports it through the
 * `@pipeline-builder/api-core/plugin-catalog` subpath; the Zod validators built
 * on it live in `validation/plugin-catalog-metadata.ts`.
 */

/** Card one-liner cap. */
export const PLUGIN_SUMMARY_MAX = 160;
/** `description` cap, characters. */
export const PLUGIN_DESCRIPTION_MAX = 2000;
/** `displayName` cap, characters. */
export const PLUGIN_DISPLAY_NAME_MAX = 100;
/** Max keywords, and max characters per keyword. */
export const PLUGIN_KEYWORDS_MAX = 10;
export const PLUGIN_KEYWORD_MAX_LENGTH = 32;
/** README.md cap, bytes (UTF-8). */
export const PLUGIN_README_MAX_BYTES = 64 * 1024;
/** `changelog` cap, bytes (UTF-8). */
export const PLUGIN_CHANGELOG_MAX_BYTES = 32 * 1024;
/** Project URL cap, characters. */
export const PLUGIN_URL_MAX = 2048;

/**
 * `BuildImage` is the managed toolchain's build image (`pipeline-bootstrap`): a prebuilt image with no
 * commands, never a pipeline step. {@link STEP_PLUGIN_TYPES} is the subset a
 * step (or a generator) may use.
 */
export const PLUGIN_TYPES = ['CodeBuildStep', 'ShellStep', 'ManualApprovalStep', 'BuildImage'] as const;
/** The plugin types a pipeline step can use — every type except `BuildImage`. */
export const STEP_PLUGIN_TYPES = ['CodeBuildStep', 'ShellStep', 'ManualApprovalStep'] as const;
/** CodeBuild compute sizes a plugin may declare. */
export const PLUGIN_COMPUTE_TYPES = ['SMALL', 'MEDIUM', 'LARGE', 'X2_LARGE'] as const;
/** What a failing step does to its pipeline: fail (stop), warn (log and continue), ignore (silent continue). */
export const PLUGIN_FAILURE_BEHAVIORS = ['fail', 'warn', 'ignore'] as const;
export type PluginFailureBehavior = typeof PLUGIN_FAILURE_BEHAVIORS[number];

/**
 * Plugin categories whose steps always stop the pipeline when they fail. A
 * failed scan is red, never a false green, so `warn` and `ignore` are not
 * accepted on them: not in a plugin's spec, not on a pipeline or template
 * step, not from a generated draft. A version's category is part of how it
 * runs, so it can't be edited into or out of this list after upload
 * (PLUGIN_CATEGORY_LOCKED). Passing a specific finding is a risk acceptance,
 * not a failure behavior.
 *
 * An explicit list, not a name match: a stored category is always one of
 * {@link PLUGIN_CATEGORIES} or `unknown`.
 */
export const FAIL_ONLY_PLUGIN_CATEGORIES: readonly PluginCatalogCategory[] = ['security'];

/** Do steps of a plugin in `category` always fail the pipeline on failure? */
export function isFailOnlyCategory(category: string | null | undefined): boolean {
  return typeof category === 'string'
    && (FAIL_ONLY_PLUGIN_CATEGORIES as readonly string[]).includes(category.trim().toLowerCase());
}

/**
 * Why `behavior` can't be used with a plugin in `category`, or null when it
 * can. The one rule every entry point applies (FAILURE_BEHAVIOR_NOT_ALLOWED).
 */
export function failureBehaviorProblem(category: string | null | undefined, behavior: unknown): string | null {
  if (behavior === undefined || behavior === null || behavior === 'fail') return null;
  if (!isFailOnlyCategory(category)) return null;
  return `failureBehavior "${String(behavior)}" is not allowed on a ${String(category).trim().toLowerCase()} plugin: `
    + 'a failed scan always stops the pipeline. Remove failureBehavior (or set it to "fail").';
}

/**
 * Why a new version in `newCategory` can't join a plugin whose versions are in
 * `existingCategory`, or null when it can. A plugin's fail-only status is fixed
 * by its first version: a later version that flipped it would silently change
 * how every unpinned step fails (fail to warn, or the reverse). The one rule
 * upload, bulk, community submissions and publisher listings apply
 * (PLUGIN_CATEGORY_LOCKED).
 */
export function categoryLockProblem(name: string, existingCategory: string | null | undefined, newCategory: string | null | undefined): string | null {
  if (isFailOnlyCategory(existingCategory) === isFailOnlyCategory(newCategory)) return null;
  const was = isFailOnlyCategory(existingCategory) ? 'a security plugin' : 'not a security plugin';
  return `${name} is ${was}, and a new or re-uploaded version can't change that (category "${newCategory ?? 'unknown'}"): `
    + 'a security plugin always stops the pipeline when it fails, so steps using it would change how they fail. '
    + 'Publish it under a new name instead.';
}

// -----------------------------------------------------------------------------
// Scan threshold floors (`policyEnv`)
// -----------------------------------------------------------------------------

/**
 * A plugin's floor for one env key that sets how strict its scan is. A step may
 * make the scan stricter, never weaker than the floor (SCAN_THRESHOLD_BELOW_FLOOR).
 * - `levels` + `floor`: one value from `levels`, listed STRICTEST FIRST; any
 *   level up to and including `floor` is accepted (npm-audit `AUDIT_LEVEL`).
 * - `includes`: a comma-separated list that must name every one of these
 *   (trivy `TRIVY_FAIL_ON` must keep `HIGH,CRITICAL`).
 * - `atMost`: a number no greater than this (dependency-check `DC_FAIL_ON_CVSS`).
 * Values compare case-insensitively, after trimming.
 */
export type PluginPolicyEnvRule =
  | { readonly levels: readonly string[]; readonly floor: string }
  | { readonly includes: readonly string[] }
  | { readonly atMost: number };

/** A plugin's floors, keyed by env key. */
export type PluginPolicyEnv = Readonly<Record<string, PluginPolicyEnvRule>>;

const normLevel = (s: string): string => s.trim().toLowerCase();

/** What `rule` accepts, for a message. */
function floorText(rule: PluginPolicyEnvRule): string {
  if ('levels' in rule) {
    const accepted = rule.levels.slice(0, rule.levels.findIndex((l) => normLevel(l) === normLevel(rule.floor)) + 1);
    return `one of ${accepted.join(', ')}`;
  }
  if ('includes' in rule) return `a comma-separated list that includes ${rule.includes.join(',')}`;
  return `a number no greater than ${rule.atMost}`;
}

/**
 * Why `value` for env `key` is weaker than the plugin's floor `rule`, or null
 * when it is at or above it. A `{{ … }}` template is refused: what it resolves
 * to can't be checked when the pipeline is saved.
 */
export function policyEnvProblem(key: string, rule: PluginPolicyEnvRule, value: unknown): string | null {
  if (typeof value === 'string' && value.includes('{{')) {
    return `${key} must be a literal value on this plugin: a {{ … }} template can't be checked against its scan threshold floor (${floorText(rule)}).`;
  }
  const raw = value === undefined || value === null ? '' : String(value);
  let ok: boolean;
  if ('levels' in rule) {
    const at = rule.levels.findIndex((l) => normLevel(l) === normLevel(raw));
    ok = at >= 0 && at <= rule.levels.findIndex((l) => normLevel(l) === normLevel(rule.floor));
  } else if ('includes' in rule) {
    const given = new Set(raw.split(',').map(normLevel).filter(Boolean));
    ok = rule.includes.every((s) => given.has(normLevel(s)));
  } else {
    const n = raw.trim() === '' ? NaN : Number(raw);
    ok = Number.isFinite(n) && n <= rule.atMost;
  }
  return ok ? null : `${key}="${raw}" is weaker than this plugin's scan threshold floor: it must be ${floorText(rule)}.`;
}

/** Words in a plugin's name or keywords that say it is a scanner. */
export const SCANNER_HINT_WORDS = ['sast', 'vuln', 'vulnerability', 'vulnerabilities', 'secret', 'secrets', 'cve', 'scan', 'scanner', 'scanning'] as const;

/**
 * A warning when a plugin's name or keywords look like a scanner but its
 * category isn't a fail-only one (so its steps may be `warn`), else null.
 * Category is self-declared: this is a nudge at upload, not a refusal.
 */
export function scannerCategoryHint(name: string, keywords: readonly string[] | null | undefined, category: string | null | undefined): string | null {
  if (isFailOnlyCategory(category)) return null;
  const words = new Set([name, ...(keywords ?? [])].flatMap((w) => w.toLowerCase().split(/[^a-z0-9]+/)).filter(Boolean));
  const hit = SCANNER_HINT_WORDS.find((w) => words.has(w));
  if (!hit) return null;
  return `${name} looks like a scanner ("${hit}") but its category is "${category ?? 'unknown'}", not security: `
    + 'its steps may be set to warn or ignore, so a failed scan would not stop the pipeline. If it is a scanner, upload it with category security.';
}

/**
 * The plugin health score's components, in display order. The score itself is
 * computed in `plugin-health.ts`; the names and display bands live here so the
 * browser renders the breakdown from the same list.
 */
export const HEALTH_COMPONENTS = ['runtime', 'vulns', 'freshness', 'signed', 'smokeTest', 'docs', 'rating'] as const;
export type HealthComponent = (typeof HEALTH_COMPONENTS)[number];

/** Display band for a score: good ≥ 80, fair ≥ 50, poor below, unknown when null. */
export type HealthBand = 'good' | 'fair' | 'poor' | 'unknown';
export const HEALTH_BAND_GOOD = 80;
export const HEALTH_BAND_FAIR = 50;

export function healthBand(score: number | null | undefined): HealthBand {
  if (score === null || score === undefined || !Number.isFinite(score)) return 'unknown';
  if (score >= HEALTH_BAND_GOOD) return 'good';
  if (score >= HEALTH_BAND_FAIR) return 'fair';
  return 'poor';
}

/** Canonical plugin categories (the directory's category grid, `plugin-spec.yaml`, `report-schema.json`). */
export const PLUGIN_CATEGORIES = [
  'language', 'security', 'quality', 'monitoring', 'artifact',
  'deploy', 'infrastructure', 'testing', 'notification', 'ai',
] as const;
export type PluginCatalogCategory = typeof PLUGIN_CATEGORIES[number];

/** Every descriptive (editable) catalog field, in display order. */
export const PLUGIN_CATALOG_FIELDS = [
  'displayName', 'summary', 'description', 'category', 'keywords', 'license',
  'homepageUrl', 'sourceUrl', 'documentationUrl', 'icon', 'changelog', 'readme',
] as const;
export type PluginCatalogField = typeof PLUGIN_CATALOG_FIELDS[number];

/** The link fields — a user-edited link is highlighted in review. */
export const PLUGIN_CATALOG_LINK_FIELDS: ReadonlyArray<PluginCatalogField> = ['homepageUrl', 'sourceUrl', 'documentationUrl'];

/** Where a catalog field's value came from (stored per version in `metadata_sources`; `user` = edited by a person). */
export const METADATA_SOURCES = ['spec', 'readme', 'dockerfile', 'derived', 'user'] as const;
export type MetadataSource = typeof METADATA_SOURCES[number];
/** Per-field provenance of a version's catalog metadata. */
export type MetadataSources = Partial<Record<PluginCatalogField, MetadataSource>>;

// -----------------------------------------------------------------------------
// Managed toolchain names
// -----------------------------------------------------------------------------

/**
 * The managed toolchain plugins. `pipeline-bootstrap` (the CodeBuild image the
 * synth and self-mutation run on) and `cdk-synth` (the synth step) are ONE
 * release, published by the system org. Their names are reserved: only the
 * system org creates rows with them, they are never listed in the ecosystem,
 * an upload never promotes or overwrites them, and their lifecycle (default,
 * deprecate, yank, delete) is driven only by the Toolchain console, never the
 * generic plugin routes. Here (dependency-free) so the browser shares the list.
 */
export const MANAGED_TOOLCHAIN = { bootstrap: 'pipeline-bootstrap', synth: 'cdk-synth' } as const;
/** Both halves' names (every consumer that needs one half by role reads {@link MANAGED_TOOLCHAIN}). */
export const MANAGED_TOOLCHAIN_PLUGINS = [MANAGED_TOOLCHAIN.bootstrap, MANAGED_TOOLCHAIN.synth] as const;
export type ManagedToolchainPlugin = typeof MANAGED_TOOLCHAIN_PLUGINS[number];

/** How a managed toolchain release was chosen for a caller (never anything about any other org). */
export const TOOLCHAIN_RESOLVED_VIA = ['pin', 'org-default', 'canary', 'default'] as const;
export type ToolchainResolvedVia = typeof TOOLCHAIN_RESOLVED_VIA[number];

/**
 * Where a managed toolchain release sits, as the Toolchain console and an org's
 * eligible-release selector both report it (the selector never shows
 * `deprecated` / `yanked`: those cannot be newly chosen).
 */
export const TOOLCHAIN_RELEASE_STATUSES = ['default', 'canary', 'available', 'deprecated', 'yanked'] as const;
export type ToolchainReleaseStatus = typeof TOOLCHAIN_RELEASE_STATUSES[number];

/**
 * Where a managed build image's `toolchain` is persisted: its plugin row's
 * `metadata`, one flat `toolchain.<field>` key per tool (the column is a flat
 * string map, and a `BuildImage` spec may carry no step `metadata` of its own,
 * so the keys never collide). Written at upload by `toolchainMetadata`, read by
 * `toolchainFromMetadata` (validation/plugin-spec-schema.ts) and by
 * pipeline-core's lookup envelope.
 */
export const TOOLCHAIN_METADATA_PREFIX = 'toolchain.';

/** Whether `name` is one of the reserved {@link MANAGED_TOOLCHAIN_PLUGINS} (exact, case-insensitive). */
export function isManagedToolchainPlugin(name: string | null | undefined): name is ManagedToolchainPlugin {
  if (typeof name !== 'string') return false;
  return (MANAGED_TOOLCHAIN_PLUGINS as readonly string[]).includes(name.trim().toLowerCase());
}

/**
 * The managed toolchain name a plugin REFERENCE resolves, or null: the
 * reference's `filter.name` wins over its `name` (as in pipeline-core's
 * `pluginLookupFilter`), so `{ name: 'BuildSynth', filter: { name: 'cdk-synth' } }`
 * is a managed `cdk-synth`.
 */
export function managedToolchainRefName(ref: { name?: unknown; filter?: unknown } | null | undefined): ManagedToolchainPlugin | null {
  if (!ref) return null;
  const filterName = ref.filter && typeof ref.filter === 'object' ? (ref.filter as { name?: unknown }).name : undefined;
  const name = typeof filterName === 'string' && filterName !== '' ? filterName : ref.name;
  return typeof name === 'string' && isManagedToolchainPlugin(name) ? name.trim().toLowerCase() as ManagedToolchainPlugin : null;
}

/**
 * Whether a managed reference's filter pins its own version (exact or range) or
 * row id. Refused: a managed half is pinned only as a whole release
 * (`toolchain.release`, TOOLCHAIN_PIN_VIA_RELEASE).
 */
export function managedRefPinsVersion(filter: unknown): boolean {
  if (!filter || typeof filter !== 'object') return false;
  const { version, id } = filter as { version?: unknown; id?: unknown };
  return (typeof version === 'string' && version.trim() !== '') || id !== undefined;
}

/** A pipeline's `toolchain.release` pin (its props), when it carries one. */
export function toolchainReleasePin(props: unknown): string | undefined {
  const toolchain = props && typeof props === 'object' ? (props as { toolchain?: unknown }).toolchain : undefined;
  const release = toolchain && typeof toolchain === 'object' ? (toolchain as { release?: unknown }).release : undefined;
  return typeof release === 'string' && release.trim() !== '' ? release.trim() : undefined;
}

/**
 * Where a pipeline's BUILD IMAGE (the toolchain release's `pipeline-bootstrap`
 * half) is recorded in its deployed step manifest. The bootstrap is not a step, so its entry
 * is a non-step row: `step_key` is {@link BUILD_IMAGE_STEP_KEY} (the key its
 * lookup warnings are recorded under too) and its (stage, action) are these
 * sentinels. The stage name holds characters CodePipeline never allows in a
 * stage name, so event ingest's (pipeline, stage, action) join can never match
 * it to a real action.
 */
export const BUILD_IMAGE_STEP_KEY = 'build-image';
export const BUILD_IMAGE_MANIFEST_STAGE = '(toolchain)';
export const BUILD_IMAGE_MANIFEST_ACTION = 'build-image';

/**
 * Why a plugin lookup found nothing, as the plugin service's 404
 * `details.state` reports it — ONE keyed catalog shared by the service (which
 * classifies the org's rows) and the CLI (which reads the state back): each
 * state and what an exact pin that hit it is told
 * (`Plugin "<label>" version <pin> <pinRefusal>`). The service's row check can
 * also find the org's row `live` while the lookup still did not resolve it (the
 * reference's other filters rule it out); that 404 says `excluded`, never `live`.
 */
export const PLUGIN_LOOKUP_NOT_FOUND_STATES = {
  deleted: { pinRefusal: 'was deleted from your organization' },
  inactive: { pinRefusal: 'is inactive' },
  yanked: { pinRefusal: 'was yanked' },
  missing: { pinRefusal: 'does not exist' },
  excluded: { pinRefusal: 'exists in your organization but the lookup excluded it (check the reference\'s other fields, such as its plugin type or image digest)' },
} as const satisfies Record<string, { pinRefusal: string }>;
export type PluginLookupNotFoundState = keyof typeof PLUGIN_LOOKUP_NOT_FOUND_STATES;
