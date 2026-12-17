// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Plugin reads: what a plugin IS (its commands, Dockerfile, env, secrets,
 * requirements), how two of its versions differ, which of the org's pipelines
 * use it, and what one pipeline STEP actually runs — read from the real records
 * instead of guessed. Every call is a GET on the CALLER'S OWN forwarded token,
 * so the plugin and pipeline services re-check permissions and tenancy exactly
 * as they would for the user's own dashboard.
 *
 * The rules every tool here follows (plan R1-R7):
 *  - Allowlists, never pass-through: each result is built field by field
 *    (plugins/shape.ts), so a new column cannot leak into the model's context.
 *    Scan and vulnerability data are NOT read here — that is
 *    `inspect_plugin_build` / `diagnose_installs`.
 *  - Text someone else wrote (descriptions, commands, Dockerfiles, changelogs,
 *    env values) goes through `asUntrusted` — masked, then capped per field.
 *  - Env values a PIPELINE set, and any value under a secret-looking name, are
 *    withheld (`value: null`): the step inspector explains where a value comes
 *    from; `inspect_pipeline` (placeholder-redacted) is where a pipeline's own
 *    values are read.
 *  - A failed leg is a structured `unavailable` (`settleRead`), never a throw;
 *    at most three forwarded calls per tool, in parallel where independent.
 *  - Scope: the caller's org and its parent org's rows, the public catalog
 *    (where the platform's plugins are listed), and the system org's managed
 *    toolchain plugins (`/plugins/find` answers those through the toolchain
 *    resolver). Anything else is dropped — defence in depth: the plugin
 *    service already scopes every read to the caller's org.
 */

import { tool } from '@pipeline-builder/ai-core';
import type { ToolSet } from '@pipeline-builder/ai-core';
import { isManagedToolchainPlugin, managedToolchainRefName, PUBLISHER_HANDLE_MAX, PUBLISHER_HANDLE_MIN, PUBLISHER_HANDLE_PATTERN } from '@pipeline-builder/api-core';
import type { AskToolName } from '@pipeline-builder/api-core';
import { collectPluginSteps, pluginLookupFilter } from '@pipeline-builder/pipeline-core';
import { z } from 'zod';

import type { AgentToolDeps, ToolMeta } from '../tool-deps.js';
import { ResourceId } from '../tool-deps.js';
import { asArray, asRecord, asUntrusted, ListFilter, listPage, listQuery, settleRead, unwrap } from '../tool-helpers.js';
import type { Unavailable } from '../tool-helpers.js';
import {
  catalogCandidates, catalogInScope, catalogItems, catalogVersion, listingOf, MAX, OWNER_ORDER, pluginLink, pluginScope,
  publisherOf, resolveWarnings, sameIdentity, SECURITY_ELSEWHERE, shapeCatalogDetail, shapeCatalogRow, shapeListRow, shapePluginDetail,
  shapeUsedBy, SPARSE_FIELDS, UNTRUSTED, usagePath, versionCounts,
} from './plugins/shape.js';
import type { UsageIdentity } from './plugins/shape.js';
import { explainStep, stepConfigOf, stepSummary } from './plugins/step-plan.js';
import { diffVersions, pickPair, usedByPair } from './plugins/version-diff.js';
import { CAP, compareVersions, LINK, MAX_ROWS, OUT_OF_SCOPE, ownerOf } from './shapes.js';
import type { Owner } from './shapes.js';

// -----------------------------------------------------------------------------
// Inputs
// -----------------------------------------------------------------------------

/** A plugin name the model supplies (query value, never a path segment). */
const PluginName = z.string().trim().min(1).max(CAP.name).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, 'must be a plugin name (letters, digits, . _ -)');
/** A publisher handle (api-core PUBLISHER_HANDLE_PATTERN). */
const PublisherHandle = z.string().trim().min(PUBLISHER_HANDLE_MIN).max(PUBLISHER_HANDLE_MAX).regex(PUBLISHER_HANDLE_PATTERN, 'must be a publisher handle (lowercase letters, digits, -)');
/** An exact version. */
const VersionString = z.string().trim().min(1).max(50).regex(/^[A-Za-z0-9.+_-]+$/, 'must be a version (e.g. 1.4.2)');

const enc = encodeURIComponent;

// -----------------------------------------------------------------------------
// Offering + scope (R5)
// -----------------------------------------------------------------------------

export const pluginToolMeta = {
  list_plugins: { requires: { permission: 'plugins:read' }, scope: 'own-and-parent' },
  inspect_plugin: { requires: { permission: 'plugins:read' }, scope: 'own-and-parent' },
  compare_plugin_versions: { requires: { permission: 'plugins:read' }, scope: 'own-and-parent' },
  inspect_pipeline_step: { requires: { permission: 'pipelines:read' }, scope: 'own-and-parent' },
} as const satisfies Partial<Record<AskToolName, ToolMeta>>;

type PluginToolName = keyof typeof pluginToolMeta;

// -----------------------------------------------------------------------------
// Tools
// -----------------------------------------------------------------------------

export function pluginTools(deps: AgentToolDeps): ToolSet {
  const { plugin, pipeline } = deps;

  const usageOf = (identity: UsageIdentity) => settleRead(async () => plugin.get(usagePath(identity)));

  /** Exact-name catalog candidates (for a name that resolved to nothing in the org). */
  const catalogSearch = (name: string) => settleRead(async () => plugin.get(`/public/plugins?q=${enc(name)}&limit=${MAX_ROWS}`));

  /**
   * Usage under the RESOLVED identity. Read in parallel under the requested
   * one; re-read (the third call) only when resolution named another — an
   * unqualified name that fell back to a listing, or a differently-cased name.
   */
  const usageFor = async (resolved: UsageIdentity, requested: UsageIdentity, read: Awaited<ReturnType<typeof usageOf>>) => (
    sameIdentity(resolved, requested) ? read : usageOf(resolved)
  );

  const tools = {
    list_plugins: tool({
      description: 'List the plugins this organization can use: its own (and its parent org\'s), each with its versions and '
        + 'lifecycle label (production, experimental, deprecated, yanked, inactive), plus matching listings from the public '
        + `catalog, where the platform's plugins are (publisher, latest version, maintained or not). At most ${MAX_ROWS} of each. `
        + 'Pass search (part of a name) or category to narrow. Use inspect_plugin for one plugin\'s commands and configuration. Read-only.',
      inputSchema: z.object({
        search: ListFilter.describe('Part of a plugin name'),
        category: ListFilter.describe('A plugin category, e.g. security, build, deploy'),
      }),
      execute: async ({ search, category }) => {
        const [own, catalog] = await Promise.all([
          settleRead(async () => listPage(await plugin.get(
            `/plugins?limit=${MAX_ROWS * MAX.listVersions}&fields=${SPARSE_FIELDS.listRow.join(',')}${listQuery({ name: search, category })}`,
          ), 'plugins')),
          settleRead(async () => plugin.get(`/public/plugins?limit=${MAX_ROWS}${listQuery({ q: search, category })}`)),
        ]);

        let plugins: unknown;
        let pluginsHasMore = false;
        if (own.ok) {
          // One entry per plugin (owner + name), newest version first.
          const groups = new Map<string, { owner: Owner | undefined; rows: Record<string, unknown>[] }>();
          for (const r of own.value.rows) {
            const owner = ownerOf(r.orgId, deps);
            if (owner === null) continue;
            const key = `${owner ?? ''}/${String(r.name)}`;
            const g = groups.get(key) ?? { owner, rows: [] };
            g.rows.push(r);
            groups.set(key, g);
          }
          plugins = [...groups.values()].slice(0, MAX_ROWS).map(({ owner, rows }) => shapeListRow(owner, rows));
          // More than shown: the route had more rows, or its rows held more plugins than one page.
          pluginsHasMore = own.value.hasMore || groups.size > MAX_ROWS;
        } else {
          plugins = { unavailable: own.unavailable };
        }

        return {
          plugins,
          ...(pluginsHasMore ? { pluginsHasMore: true } : {}),
          catalog: catalog.ok
            ? catalogItems(catalog.value, deps).slice(0, MAX_ROWS).map(shapeCatalogRow)
            : { unavailable: catalog.unavailable },
          untrusted: UNTRUSTED,
        };
      },
    }),

    inspect_plugin: tool({
      description: 'Read one plugin version as the org resolves it: install and build commands, Dockerfile, smoke test, env '
        + 'defaults, secret NAMES, required metadata/vars, timeout, network egress, license, changelog, lifecycle and resolve '
        + 'warnings, plus usedBy (the org\'s pipelines and steps on it, per version). Give id, or name (+ publisher for a catalog '
        + 'listing, + version to pin). A catalog plugin the org has not installed returns its catalog configuration. '
        + 'No scan data (inspect_plugin_build). Read-only.',
      inputSchema: z.object({
        id: ResourceId.optional().describe('A plugin version id (from list_plugins)'),
        name: PluginName.optional().describe('The plugin name, when no id is known'),
        publisher: PublisherHandle.optional().describe('A catalog publisher handle, for a listing'),
        version: VersionString.optional().describe('An exact version; default is what the org resolves'),
      }),
      execute: async ({ id, name, publisher, version }) => {
        if (id) {
          const rec = await settleRead(async () => plugin.get(`/plugins/${enc(id)}`));
          if (!rec.ok) return { id, unavailable: rec.unavailable };
          const row = asRecord(asRecord(unwrap(rec.value)).plugin ?? unwrap(rec.value));
          const owner = ownerOf(row.orgId, deps, pluginScope(row.name));
          if (owner === null) return { id, unavailable: OUT_OF_SCOPE };
          const identity = typeof row.name === 'string' ? { name: row.name, publisher: publisherOf(row) } : null;
          const usage = identity ? await usageOf(identity) : null;
          return {
            plugin: shapePluginDetail(row, owner),
            usedBy: !identity || !usage ? null : usage.ok ? shapeUsedBy(usage.value, identity, deps) : { unavailable: usage.unavailable },
            security: SECURITY_ELSEWHERE,
            untrusted: UNTRUSTED,
          };
        }
        if (!name) return { error: 'Pass id or name.' };

        if (version && isManagedToolchainPlugin(name)) {
          return {
            name,
            error: `${name} is part of the managed toolchain: its version moves with the toolchain release (a pipeline pins toolchain.release), not on its own. Read it without a version.`,
          };
        }
        const requested: UsageIdentity = { name, publisher: publisher ?? null };
        const q = new URLSearchParams({ name });
        if (publisher) q.set('publisher', publisher);
        if (version) q.set('version', version);
        const [found, usage] = await Promise.all([
          settleRead(async () => plugin.get(`/plugins/find?${q.toString()}`)),
          usageOf(requested),
        ]);

        if (found.ok) {
          const body = asRecord(unwrap(found.value));
          const row = asRecord(body.plugin);
          const resolved: UsageIdentity = { name: typeof row.name === 'string' ? row.name : name, publisher: publisherOf(row) };
          // A listing carries no org (catalog scope); an org row must be in the
          // caller's scope (a managed toolchain plugin answers from the system org's rows).
          const owner = ownerOf(row.orgId, deps, pluginScope(row.name));
          if (owner === null) return { name, unavailable: OUT_OF_SCOPE };
          const toolchain = asRecord(body.toolchain);
          const used = await usageFor(resolved, requested, usage);
          return {
            plugin: shapePluginDetail(row, owner),
            resolveWarnings: resolveWarnings(body.warnings),
            ...(toolchain.releaseVersion ? { toolchainRelease: toolchain.releaseVersion } : {}),
            usedBy: used.ok ? shapeUsedBy(used.value, resolved, deps) : { unavailable: used.unavailable },
            security: SECURITY_ELSEWHERE,
            untrusted: UNTRUSTED,
          };
        }

        // Not resolvable for this org (not installed, not found, or refused):
        // the catalog still says what the plugin is.
        if (publisher) {
          const cat = await settleRead(async () => plugin.get(`/public/plugins/${enc(publisher)}/${enc(name)}`));
          if (!cat.ok) return { name, publisher, unavailable: found.unavailable, catalog: { unavailable: cat.unavailable } };
          if (!catalogInScope(listingOf(cat.value), deps)) return { name, publisher, unavailable: OUT_OF_SCOPE };
          const catalog = shapeCatalogDetail(cat.value);
          return {
            installed: false,
            lookup: { unavailable: found.unavailable },
            catalog,
            note: `${publisher}/${name} does not resolve for this organization (most often: it is not installed). This is its catalog `
              + `configuration; its commands, Dockerfile and env are readable once it is installed — from ${String(catalog.link)}.`,
            untrusted: UNTRUSTED,
          };
        }
        const search = await catalogSearch(name);
        return {
          name,
          unavailable: found.unavailable,
          catalogMatches: search.ok ? catalogCandidates(search.value, name, deps) : { unavailable: search.unavailable },
          hint: 'If a catalog listing matches, call inspect_plugin again with its publisher to read its configuration.',
        };
      },
    }),

    compare_plugin_versions: tool({
      description: 'Compare two versions of one plugin: per-field changes (commands and Dockerfile as +/- lines, env defaults, '
        + 'secret names, required metadata/vars, egress, timeout, lifecycle) and how many of the org\'s pipelines are on each. '
        + 'Defaults: the version the org resolves (for a listing: through its install\'s pin or version policy) and the newer '
        + 'one (or, when it is the newest, the one before it). For a catalog listing pass publisher (changelog + lifecycle '
        + 'only). Managed toolchain plugins are refused. Read-only.',
      inputSchema: z.object({
        name: PluginName.describe('The plugin name'),
        publisher: PublisherHandle.optional().describe('A catalog publisher handle, for a listing'),
        from: VersionString.optional().describe('The older version'),
        to: VersionString.optional().describe('The newer version'),
      }),
      execute: async ({ name, publisher, from, to }) => {
        if (isManagedToolchainPlugin(name)) {
          return {
            name,
            error: `${name} is part of the managed toolchain: its versions move with the toolchain release, not one by one. `
              + 'Compare toolchain releases instead (toolchain_releases), and pin one with the pipeline\'s toolchain.release.',
          };
        }

        if (publisher) {
          // The listing (its versions) and what the ORG resolves it to through
          // its install — a pinned version or a version policy — in parallel.
          const [cat, found] = await Promise.all([
            settleRead(async () => plugin.get(`/public/plugins/${enc(publisher)}/${enc(name)}`)),
            settleRead(async () => plugin.get(`/plugins/find?${new URLSearchParams({ name, publisher }).toString()}`)),
          ]);
          if (!cat.ok) return { name, publisher, unavailable: cat.unavailable };
          const l = listingOf(cat.value);
          if (!catalogInScope(l, deps)) return { name, publisher, unavailable: OUT_OF_SCOPE };
          // Only this publisher's listing, in scope, anchors the default.
          const lookedUp = found.ok ? asRecord(asRecord(unwrap(found.value)).plugin) : {};
          const row = ownerOf(lookedUp.orgId, deps) !== null && publisherOf(lookedUp) === publisher ? lookedUp : {};
          const resolved: UsageIdentity = { name: typeof row.name === 'string' ? row.name : typeof l.name === 'string' ? l.name : name, publisher };
          const versions = asArray(l.versions).map(asRecord).filter((v) => typeof v.version === 'string')
            .sort((x, y) => compareVersions(String(y.version), String(x.version)));
          const listed = versions.map((v) => String(v.version));
          // The org's resolved version; with no install to resolve through, the
          // resolver's default for a listing: its newest version that is not yanked.
          const resolvedVersion = typeof row.version === 'string' && listed.includes(row.version) ? row.version : null;
          const newestLive = String(versions.find((v) => v.yanked !== true)?.version ?? '') || null;
          const pick = pickPair(listed, from, to, resolvedVersion ?? newestLive);
          if (!('from' in pick)) return { name, publisher, ...pick, versions: listed.slice(0, MAX.catalogVersions) };
          const used = await usageOf(resolved);
          // Every version after `from` up to `to`: its lifecycle and changelog.
          const between = versions.filter((v) => compareVersions(String(v.version), pick.from) > 0 && compareVersions(String(v.version), pick.to) <= 0);
          return {
            name: resolved.name,
            publisher,
            from: pick.from,
            to: pick.to,
            ...(resolvedVersion ? { resolvedVersion } : { lookup: found.ok ? null : { unavailable: found.unavailable } }),
            changes: {
              versions: between.slice(0, MAX.catalogVersions).map((v) => ({ ...catalogVersion(v), changelog: asUntrusted(v.changelog, CAP.changelog) })),
              ...(between.length > MAX.catalogVersions ? { moreVersions: between.length - MAX.catalogVersions } : {}),
            },
            usedBy: used.ok ? usedByPair(versionCounts(asRecord(unwrap(used.value)), resolved), pick.from, pick.to) : { unavailable: used.unavailable },
            note: 'Catalog versions carry only their changelog and lifecycle; the commands/env/Dockerfile diff is read for plugins in your organization.',
            link: pluginLink(resolved.name, publisher),
            untrusted: UNTRUSTED,
          };
        }

        // The org's own versions (own, then parent).
        const [list, usage] = await Promise.all([
          // `nameMatch=exact`: the list's `name` is otherwise a substring match,
          // and other plugins' rows (node-build-extra for node-build) would
          // fill the window and push this plugin's versions out.
          settleRead(async () => listPage(await plugin.get(`/plugins?name=${enc(name)}&nameMatch=exact&limit=${MAX.versionWindow}&fields=${SPARSE_FIELDS.versionRow.join(',')}`), 'plugins')),
          // Without `name`: every identity's per-version counts, so the counts
          // follow the rows' RESOLVED name (decided below) in one read.
          settleRead(async () => plugin.get('/plugins/plugin-usage')),
        ]);
        if (!list.ok) return { name, unavailable: list.unavailable };
        const scoped = list.value.rows
          .filter((r) => typeof r.name === 'string' && r.name.toLowerCase() === name.toLowerCase())
          .map((r) => ({ r, owner: ownerOf(r.orgId, deps) }))
          .filter((x): x is { r: Record<string, unknown>; owner: Owner | undefined } => x.owner !== null);
        const owner = OWNER_ORDER.find((o) => scoped.some((x) => x.owner === o));
        const rows = scoped.filter((x) => x.owner === owner).map((x) => x.r)
          .sort((x, y) => compareVersions(String(y.version), String(x.version)));
        if (rows.length === 0) {
          const search = await catalogSearch(name);
          return {
            name,
            unavailable: { kind: 'not_found', message: `No version of ${name} in this organization or its parent.` } satisfies Unavailable,
            catalogMatches: search.ok ? catalogCandidates(search.value, name, deps) : { unavailable: search.unavailable },
            hint: 'For a catalog listing (the platform\'s plugins are listed there), call compare_plugin_versions again with its publisher.',
          };
        }
        const listed = rows.map((r) => String(r.version));
        // What the resolver picks: the default among the versions that are
        // not yanked, else the newest of them (pipeline-data
        // pluginResolutionOrderBy with excludeYanked).
        const live = rows.filter((r) => r.yankedAt == null && r.lifecycle !== 'yanked');
        const resolvedRow = live.find((r) => r.isDefault === true) ?? live[0];
        const resolved = typeof resolvedRow?.version === 'string' ? resolvedRow.version : null;
        const pick = pickPair(listed, from, to, resolved);
        if (!('from' in pick)) return { name, ...pick, versions: listed.slice(0, MAX.catalogVersions) };

        const unreadable = { name, from: pick.from, to: pick.to, unavailable: { kind: 'not_found', message: 'One of the two versions could not be read.' } satisfies Unavailable };
        const ids = [pick.from, pick.to].map((v) => rows.find((r) => r.version === v)?.id).filter((x): x is string => typeof x === 'string');
        // Without both ids the list read would not be pinned to them.
        if (ids.length !== 2) return unreadable;
        const full = await settleRead(async () => listPage(await plugin.get(`/plugins?${ids.map((x) => `id=${enc(x)}`).join('&')}&limit=2`), 'plugins'));
        if (!full.ok) return { name, from: pick.from, to: pick.to, unavailable: full.unavailable };
        const byVersion = new Map(full.value.rows
          .filter((r) => ownerOf(r.orgId, deps) !== null && typeof r.name === 'string' && r.name.toLowerCase() === name.toLowerCase())
          .map((r) => [String(r.version), r]));
        const a = byVersion.get(pick.from);
        const b = byVersion.get(pick.to);
        if (!a || !b) return unreadable;
        // The org's (or its parent's) stored rows are counted with no publisher.
        const identity: UsageIdentity = { name: String(a.name ?? name), publisher: null };
        return {
          name: identity.name,
          ...(owner ? { owner } : {}),
          from: pick.from,
          to: pick.to,
          ...(resolved ? { resolvedVersion: resolved } : {}),
          changes: diffVersions(a, b),
          changelog: asUntrusted(b.changelog, CAP.changelog),
          usedBy: usage.ok ? usedByPair(versionCounts(asRecord(unwrap(usage.value)), identity), pick.from, pick.to) : { unavailable: usage.unavailable },
          link: pluginLink(identity.name, null),
          untrusted: UNTRUSTED,
        };
      },
    }),

    inspect_pipeline_step: tool({
      description: 'Explain what a pipeline step runs. Without step: the pipeline\'s steps (key, stage, plugin). With step '
        + '(a key, e.g. "synth" or "Build/nodejs-build"): the plugin version it resolves to, its install and build commands '
        + 'in run order (scan-step exemption applied), and each env variable with setBy in build order (platform, plugin, '
        + 'metadata, step, metadata-env, secret, build); platform-, pipeline-set and secret-named values withheld. Covers the '
        + 'platform\'s sample pipelines; managed toolchain steps follow toolchain.release. Read-only.',
      inputSchema: z.object({
        pipelineId: ResourceId.describe('The pipeline id (from list_pipelines)'),
        step: z.string().trim().min(1).max(CAP.stepKey).optional().describe('The step key from the step list'),
      }),
      execute: async ({ pipelineId, step }) => {
        const res = await settleRead(async () => pipeline.get(`/pipelines/${enc(pipelineId)}`));
        if (!res.ok) return { pipelineId, unavailable: res.unavailable };
        const body = asRecord(unwrap(res.value));
        const doc = asRecord(body.pipeline ?? body);
        // Pipelines, unlike plugins, include the platform's public sample
        // pipelines for every org (list_pipelines and inspect_pipeline show them).
        const owner = ownerOf(doc.orgId, deps, { system: true });
        if (owner === null) return { pipelineId, unavailable: OUT_OF_SCOPE };
        const props = asRecord(doc.props);
        const refs = collectPluginSteps(props);
        const steps = refs.slice(0, MAX.steps).map((r) => stepSummary(r, props));
        const base = {
          pipelineId,
          pipelineName: asUntrusted(doc.pipelineName, CAP.name),
          ...(owner === 'platform' ? { owner, ownerNote: 'A platform sample pipeline, shown to every organization.' } : {}),
          link: LINK.pipeline(pipelineId),
        };
        if (!step) {
          return { ...base, steps, ...(refs.length > MAX.steps ? { moreSteps: refs.length - MAX.steps } : {}), hint: 'Pass step (a key) to read what it runs.' };
        }
        const ref = refs.find((r) => r.label === step) ?? refs.find((r) => r.label.toLowerCase() === step.toLowerCase());
        if (!ref) {
          return { ...base, unavailable: { kind: 'not_found', message: `No step "${step}" in this pipeline.` } satisfies Unavailable, stepKeys: steps.map((s) => s.key) };
        }

        const managed = managedToolchainRefName(ref);
        const release = typeof asRecord(props.toolchain).release === 'string' ? String(asRecord(props.toolchain).release) : null;
        const q = new URLSearchParams();
        if (managed) {
          q.set('name', managed);
          if (release) q.set('releasePin', release);
        } else {
          for (const [k, v] of Object.entries(pluginLookupFilter(ref))) {
            if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') q.set(k, String(v));
          }
        }
        // Only a stage step can be exempted (stage-builder); synth never is.
        const [found, exemptions] = await Promise.all([
          settleRead(async () => plugin.get(`/plugins/find?${q.toString()}`)),
          ref.path === 'synth' ? null : settleRead(async () => pipeline.get(`/pipelines/${enc(pipelineId)}/step-exemptions?active=true`)),
        ]);
        const summary = stepSummary(ref, props);
        const toolchain = managed
          ? {
            releasePin: release,
            resolvedRelease: found.ok ? asRecord(asRecord(unwrap(found.value)).toolchain).releaseVersion ?? null : null,
            note: release
              ? 'This step\'s plugin version is pinned by the pipeline\'s toolchain.release.'
              : 'The pipeline has no toolchain.release pin: this step follows the organization\'s default toolchain release.',
          }
          : undefined;
        if (!found.ok) return { ...base, step: summary, ...(toolchain ? { toolchain } : {}), plugin: { unavailable: found.unavailable } };

        const rec = asRecord(asRecord(unwrap(found.value)).plugin);
        const recPublisher = publisherOf(rec);
        return {
          ...base,
          step: summary,
          ...(toolchain ? { toolchain } : {}),
          plugin: { id: rec.id ?? null, name: rec.name, version: rec.version, publisher: recPublisher, link: pluginLink(rec.name, recPublisher) },
          resolveWarnings: resolveWarnings(asRecord(unwrap(found.value)).warnings),
          ...explainStep(rec, props, ref, stepConfigOf(props, ref), exemptions),
          untrusted: UNTRUSTED,
        };
      },
    }),
  } satisfies Record<PluginToolName, unknown>;
  return tools;
}
