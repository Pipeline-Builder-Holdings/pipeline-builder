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
