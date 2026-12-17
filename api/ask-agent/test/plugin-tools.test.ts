// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The plugin read tools (plan Phase 3): list_plugins, inspect_plugin,
 * compare_plugin_versions, inspect_pipeline_step.
 *
 * Per tool: the routes it reads (GET only, at most three, parallel where
 * independent), the allowlisted shape (no scan/vulnerability data, no readme
 * HTML, icons or source keys), text someone else wrote masked + capped, secret
 * and pipeline-set env values withheld, the scope drop for rows of another org,
 * and a structured `unavailable` per leg — never a throw. Masking is asserted on
 * the copy the MODEL reads (`redactForModel`, what `toModelOutput` applies).
 */

import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';

import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { stubModule } from '@pipeline-builder/api-core/testing';

jest.unstable_mockModule('@pipeline-builder/ai-core', () => stubModule('@pipeline-builder/ai-core', {
  tool: (def: unknown) => def,
}));

const { pluginTools, pluginToolMeta } = await import('../src/services/tools/plugins.js');
const { lineDiff } = await import('../src/services/tools/plugins/version-diff.js');
const { LINK } = await import('../src/services/tools/shapes.js');
const { DownstreamError } = await import('../src/services/downstream-error.js');
const { redactForModel } = await import('../src/services/secret-redaction.js');
const { SYSTEM_ORG_ID } = await import('@pipeline-builder/api-core');
const { STEP_BOOTSTRAP_CMD } = await import('@pipeline-builder/pipeline-core');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ORG = 'org-own';
const PARENT = 'org-parent';
const OTHER = 'org-other';
/** A secret-shaped value, built in code (never a literal key-shaped string). */
const SECRET = 'x'.repeat(24);
const PIPELINE_ID = '11111111-2222-3333-4444-555555555555';

type Client = { get: jest.Mock<AnyFn>; post: jest.Mock<AnyFn> };
const client = (): Client => ({ get: jest.fn<AnyFn>(), post: jest.fn<AnyFn>() });

let plugin: Client;
let pipeline: Client;

beforeEach(() => {
  plugin = client();
  pipeline = client();
});

type Exec = (input: Record<string, unknown>) => Promise<Record<string, unknown>>;
function run(name: string, input: Record<string, unknown> = {}, orgId = ORG): Promise<Record<string, unknown>> {
  const deps = { orgId, plugin, pipeline, profile: { parentOrgId: PARENT } } as never;
  const tools = pluginTools(deps) as unknown as Record<string, { execute: Exec }>;
  return tools[name]!.execute(input);
}

/** Route the plugin client's GETs by path prefix; unmatched → 404. */
function routes(c: Client, table: Array<[RegExp, unknown | (() => unknown)]>) {
  c.get.mockImplementation(async (url: unknown) => {
    for (const [re, answer] of table) {
      if (re.test(String(url))) {
        if (answer instanceof Error) throw answer;
        return typeof answer === 'function' ? (answer as () => unknown)() : answer;
      }
    }
    throw new DownstreamError(`GET ${String(url)} -> 404`, 404);
  });
}

/** What the model reads of a result. */
const modelCopy = (out: unknown) => JSON.stringify(redactForModel(out));
const paths = (c: Client) => c.get.mock.calls.map((a) => String(a[0]));

/** A stored plugin version, carrying fields the tools must NOT pass on. */
function row(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'p1',
    orgId: ORG,
    name: 'node-build',
    version: '1.2.0',
    category: 'build',
    pluginType: 'CodeBuildStep',
    computeType: 'SMALL',
    buildType: 'build_image',
    isActive: true,
    isDefault: true,
    lifecycle: 'production',
    description: 'Builds node',
    summary: 'Node build',
    displayName: 'Node build',
    installCommands: ['npm ci'],
    commands: ['npm run build', 'echo {{ pipeline.vars.TARGET }}'],
    dockerfile: 'FROM node:20\nRUN npm i -g pnpm',
    smokeTest: 'node --version',
    env: { NODE_VERSION: '20' },
    buildArgs: { NPM_REGISTRY: 'https://r' },
    metadata: { 'WORKDIR': 'app', 'aws:cdk:x': 'y' },
    secrets: [{ name: 'NPM_TOKEN', required: true, description: 'publish token' }],
    requiredMetadata: ['TARGET'],
    requiredVars: [],
    metadataTypes: { TARGET: 'string' },
    varsTypes: {},
    timeout: 30,
    failureBehavior: 'fail',
    primaryOutputDirectory: 'dist',
    networkEgress: ['registry.npmjs.org'],
    license: 'MIT',
    changelog: 'Faster',
    homepageUrl: 'https://h',
    sourceUrl: 'https://s',
    // Never passed on:
    readmeHtml: '<b>readme</b>',
    readmeMd: 'readme',
    sourceKey: 'k',
    sourceSha256: 'sha',
    icon: { key: 'i' },
    uploadedIcon: { key: 'u' },
    vulnCritical: 3,
    vulnHigh: 4,
    scanFlag: { gated: 1 },
    scanSummary: { x: 1 },
    scannedAt: 'T',
    imageDigest: 'sha256:abc',
    createdBy: 'user-1',
    ...over,
  };
}

const FORBIDDEN_FIELDS = /readmeHtml|readmeMd|sourceKey|sourceSha256|uploadedIcon|"icon"|vulnCritical|vulnHigh|scanFlag|scanSummary|scannedAt|imageDigest|createdBy|supplyChain|advisories|detailsHtml/;

describe('pluginToolMeta + descriptions', () => {
  it('declares requires + scope for every tool, and every description is ≤ 600 chars', () => {
    const tools = pluginTools({ orgId: ORG, plugin, pipeline, profile: {} } as never) as unknown as Record<string, { description: string }>;
    const meta: Record<string, { scope: string; requires?: { permission?: string } }> = pluginToolMeta;
    expect(Object.keys(pluginToolMeta).sort()).toEqual(Object.keys(tools).sort());
    for (const [name, t] of Object.entries(tools)) {
      expect(meta[name]!.scope).toBe('own-and-parent');
      expect(meta[name]!.requires?.permission).toBeDefined();
      expect(t.description.length).toBeLessThanOrEqual(600);
    }
    expect(pluginToolMeta.inspect_pipeline_step!.requires?.permission).toBe('pipelines:read');
  });
});

describe('links', () => {
  /** The frontend page file a path routes to (Next.js pages: a literal segment, else a [param] one). */
  function pageFor(href: string): string | null {
    const pages = path.resolve(__dirname, '../../../frontend/pages');
    let dir = pages;
    const segs = href.split('?')[0]!.split('/').filter(Boolean);
    for (const [i, seg] of segs.entries()) {
      const entries = fs.readdirSync(dir);
      const last = i === segs.length - 1;
      const pick = (name: string) => (last ? entries.find((e) => e === `${name}.tsx`) ?? (entries.includes(name) ? `${name}/index.tsx` : undefined) : entries.find((e) => e === name));
      const hit = pick(decodeURIComponent(seg)) ?? pick(entries.map((e) => e.replace(/\.tsx$/, '')).find((e) => /^\[[^.]+\]$/.test(e)) ?? '\u0000');
      if (!hit) return null;
      dir = path.join(dir, hit);
    }
    return fs.existsSync(dir) ? dir : null;
  }

  it('every link any tool result carries (the one shared LINK table) routes to a frontend page', () => {
    const hrefs = Object.values(LINK).map((l) => (typeof l === 'string' ? l : (l as (...a: string[]) => string)('acme', 'lint')));
    expect(hrefs).toEqual(expect.arrayContaining([LINK.listing('acme', 'lint'), LINK.orgPlugin('node-build').replace('node-build', 'acme'), LINK.pipeline(PIPELINE_ID).replace(PIPELINE_ID, 'acme')]));
    for (const href of [...hrefs, LINK.pipeline(PIPELINE_ID), LINK.pipeline(undefined)]) {
      expect([href, pageFor(href)]).toEqual([href, expect.stringMatching(/\.tsx$/)]);
    }
    // The org plugins page seeds its search from ?q=.
    expect(fs.readFileSync(pageFor(LINK.orgPlugin('x'))!, 'utf8')).toMatch(/router\.query\.q/);
  });

  it('a report and a run link open the Reports page\'s stakeholder tab with the keys the page reads (frontend lib/report-links)', () => {
    const def = '0b6f8e2a-4c1d-4e7a-9b3f-2d5c8a1e6f40';
    const runId = '1c7a9f3b-5d2e-4f8b-8c4a-3e6d9b2f7a51';
    const links = fs.readFileSync(path.resolve(__dirname, '../../../frontend/src/lib/report-links.ts'), 'utf8');
    const key = (name: string) => links.match(new RegExp(`export const ${name} = '([^']+)'`))?.[1];
    const [definitionKey, runKey] = [key('REPORT_DEFINITION_PARAM'), key('REPORT_RUN_PARAM')];
    expect([definitionKey, runKey]).toEqual(['definition', 'run']);
    for (const href of [LINK.reports, LINK.report(def), LINK.reportRun(def, runId)]) {
      expect(pageFor(href)).toMatch(/reports\.tsx$/);
      expect(new URL(href, 'https://x').searchParams.get('tab')).toBe('stakeholder');
    }
    const report = new URL(LINK.report(def), 'https://x').searchParams;
    expect([report.get(definitionKey!), report.get(runKey!)]).toEqual([def, null]);
    const runLink = new URL(LINK.reportRun(def, runId), 'https://x').searchParams;
    expect([runLink.get(definitionKey!), runLink.get(runKey!)]).toEqual([def, runId]);
  });
});

describe('list_plugins', () => {
  it('reads own rows (sparse fieldset) and the catalog in parallel; groups versions with lifecycle labels; drops another org\'s rows', async () => {
    routes(plugin, [
      [/^\/plugins\?/, {
        data: {
          plugins: [
            row({ id: 'a', version: '1.0.0', isDefault: false, deprecatedAt: 'T', deprecationMessage: `old password=${SECRET}` }),
            row({ id: 'b', version: '1.10.0', isDefault: true }),
            row({ id: 'c', version: '2.0.0-rc.1', isDefault: false, yankedAt: 'T' }),
            row({ id: 'd', orgId: PARENT, name: 'shared', version: '1.0.0' }),
            row({ id: 'e', orgId: SYSTEM_ORG_ID, name: 'trivy', version: '1.0.0', lifecycle: 'experimental' }),
            row({ id: 'f', orgId: OTHER, name: 'leak', version: '1.0.0' }),
          ],
          pagination: { hasMore: false },
        },
      }],
      [/^\/public\/plugins\?/, { data: { items: [{ publisher: { handle: 'acme', tier: 'verified', displayName: 'Acme' }, name: 'lint', summary: 's', category: 'quality', latestVersion: '3.0.0', license: 'MIT', state: 'unmaintained', iconUrl: 'u', iconKey: 'k', installCount: 5 }] } }],
    ]);
    const out = await run('list_plugins', { search: 'node&x', category: 'build' });
    expect(paths(plugin)).toEqual([
      '/plugins?limit=100&fields=id,orgId,name,displayName,summary,version,category,pluginType,isDefault,isActive,lifecycle,deprecatedAt,yankedAt&name=node%26x&category=build',
      '/public/plugins?limit=20&q=node%26x&category=build',
    ]);
    const plugins = out.plugins as Array<Record<string, unknown>>;
    // A system-org row is never served to a tenant (the platform's plugins reach it as listings); one that came anyway is dropped.
    expect(plugins.map((p) => [p.name, p.owner])).toEqual([['node-build', 'your-org'], ['shared', 'parent-org']]);
    const node = plugins[0]!;
    expect(node.defaultVersion).toBe('1.10.0');
    // SemVer order (1.10.0 above 1.0.0; the prerelease 2.0.0-rc.1 above both).
    expect(node.versions).toEqual([
      { version: '2.0.0-rc.1', id: 'c', lifecycle: 'yanked' },
      { version: '1.10.0', id: 'b', lifecycle: 'production' },
      { version: '1.0.0', id: 'a', lifecycle: 'deprecated' },
    ]);
    expect(node.link).toBe('/dashboard/plugins?q=node-build');
    expect((plugins[1]!.versions as Array<Record<string, unknown>>)[0]!.lifecycle).toBe('production');
    expect(out.catalog).toEqual([{ publisher: 'acme', publisherTier: 'verified', name: 'lint', summary: 's', category: 'quality', latestVersion: '3.0.0', license: 'MIT', state: 'unmaintained', link: '/plugins/acme/lint' }]);
    const text = modelCopy(out);
    expect(text).not.toContain('leak');
    expect(text).not.toContain('trivy');
    expect(text).not.toMatch(FORBIDDEN_FIELDS);
    expect(plugin.post).not.toHaveBeenCalled();
  });

  it('says there are more plugins when it grouped more than it shows, even when the route had no more rows', async () => {
    routes(plugin, [
      [/^\/plugins\?/, { data: { plugins: Array.from({ length: 25 }, (_, i) => row({ id: `p${i}`, name: `plugin-${i}` })), pagination: { hasMore: false } } }],
      [/^\/public\/plugins\?/, { data: { items: [] } }],
    ]);
    const out = await run('list_plugins');
    expect((out.plugins as unknown[]).length).toBe(20);
    expect(out.pluginsHasMore).toBe(true);
  });

  it('caps author-written license and category text on a catalog row', async () => {
    routes(plugin, [
      [/^\/plugins\?/, { data: { plugins: [row({ category: 'C'.repeat(5000) })], pagination: { hasMore: false } } }],
      [/^\/public\/plugins\?/, { data: { items: [{ publisher: { handle: 'acme' }, name: 'lint', license: 'L'.repeat(5000), category: `quality password=${SECRET}` }] } }],
    ]);
    const out = await run('list_plugins');
    const cat = (out.catalog as Array<Record<string, unknown>>)[0]!;
    expect(String(cat.license).length).toBeLessThan(200);
    expect(String(cat.license)).toMatch(/\[CUT: \d+ more characters\]$/);
    expect(String((out.plugins as Array<Record<string, unknown>>)[0]!.category).length).toBeLessThan(200);
    expect(modelCopy(out)).not.toContain(SECRET);
  });

  it('reports each failing leg as a structured unavailable and still returns the other', async () => {
    routes(plugin, [
      [/^\/plugins\?/, new DownstreamError('GET /plugins -> 403', 403, 'INSUFFICIENT_PERMISSIONS')],
      [/^\/public\/plugins/, { data: { items: [] } }],
    ]);
    const out = await run('list_plugins');
    expect(out.plugins).toEqual({ unavailable: expect.objectContaining({ kind: 'forbidden' }) });
    expect(out.catalog).toEqual([]);
  });
});

describe('inspect_plugin', () => {
  const usage = {
    data: {
      counts: {},
      versions: [
        { plugin: 'node-build', publisher: null, version: '1.2.0', declaredPipelines: 2, deployedPipelines: 1 },
        { plugin: 'node-build', publisher: 'acme', version: '9.9.9', declaredPipelines: 7, deployedPipelines: 7 },
      ],
      pipelines: [
        { id: 'pl1', name: 'api', version: '1.2.0', stepKeys: ['Build/node-build'] },
        { id: 'pl1', name: 'api', version: null, stepKeys: ['Test/node-build'] },
        { id: 'pl2', name: 'web', version: '1.2.0', stepKeys: ['synth'] },
      ],
      truncated: false,
    },
  };

  it('by id: an allowlisted detail with usedBy grouped per pipeline (a null version is unresolved)', async () => {
    routes(plugin, [[/^\/plugins\/p1$/, { data: { plugin: row() } }], [/^\/plugins\/plugin-usage\?name=node-build$/, usage]]);
    const out = await run('inspect_plugin', { id: 'p1' });
    expect(paths(plugin)).toEqual(['/plugins/p1', '/plugins/plugin-usage?name=node-build']);
    const p = out.plugin as Record<string, unknown>;
    expect(p).toMatchObject({
      id: 'p1',
      name: 'node-build',
      version: '1.2.0',
      publisher: null,
      source: 'org',
      owner: 'your-org',
      commands: { install: ['npm ci'], build: ['npm run build', 'echo {{ pipeline.vars.TARGET }}'], templates: expect.any(String) },
      dockerfile: 'FROM node:20\nRUN npm i -g pnpm',
      envDefaults: [{ name: 'NODE_VERSION', value: '20' }],
      metadataDefaults: [{ name: 'WORKDIR', value: 'app' }],
      buildArgNames: ['NPM_REGISTRY'],
      secrets: [{ name: 'NPM_TOKEN', required: true, description: 'publish token' }],
      requirements: { requiredMetadata: ['TARGET'], requiredVars: [], metadataTypes: { TARGET: 'string' }, varsTypes: {} },
      timeoutMinutes: 30,
      networkEgress: ['registry.npmjs.org'],
      license: 'MIT',
      changelog: 'Faster',
      lifecycle: { label: 'production' },
      link: '/dashboard/plugins?q=node-build',
    });
    expect(out.usedBy).toEqual({
      pipelines: [
        { id: 'pl1', name: 'api', versions: [{ version: '1.2.0', stepKeys: ['Build/node-build'] }, { version: null, unresolved: true, stepKeys: ['Test/node-build'] }], link: '/dashboard/pipelines/pl1' },
        { id: 'pl2', name: 'web', versions: [{ version: '1.2.0', stepKeys: ['synth'] }], link: '/dashboard/pipelines/pl2' },
      ],
      truncated: false,
      // Only the org's own identity (publisher null), not the acme listing's.
      versions: [{ version: '1.2.0', declaredPipelines: 2, deployedPipelines: 1 }],
    });
    expect(out.security).toMatch(/inspect_plugin_build/);
    expect(modelCopy(out)).not.toMatch(FORBIDDEN_FIELDS);
  });

  it('masks every text it returns: Dockerfile ENV/ARG, commands, env values, changelog, smoke test, deprecation note', async () => {
    routes(plugin, [
      [/^\/plugins\/p1$/, {
        data: {
          plugin: row({
            dockerfile: `FROM node\nENV API_TOKEN=${SECRET}\nARG NPM_TOKEN=${SECRET}`,
            commands: [`curl -H "x" https://h?token=${SECRET}`],
            installCommands: [`npm login password=${SECRET}`],
            env: { DB_PASSWORD: SECRET, URL: `https://h?api_key=${SECRET}` },
            changelog: `rotated secret=${SECRET}`,
            smokeTest: { run: `x token=${SECRET}` },
            deprecatedAt: 'T',
            deprecationMessage: `use password=${SECRET}`,
          }),
        },
      }],
      [/plugin-usage/, usage],
    ]);
    const out = await run('inspect_plugin', { id: 'p1' });
    expect(modelCopy(out)).not.toContain(SECRET);
    // The secret-NAMED env entry is withheld outright, not merely masked.
    expect((out.plugin as Record<string, unknown>).envDefaults).toContainEqual({ name: 'DB_PASSWORD', value: null, withheld: 'secret-named' });
  });

  it('caps and masks author-written license, output directory, category and build-arg names', async () => {
    const longArg = 'A'.repeat(500);
    routes(plugin, [[/^\/plugins\/p1$/, {
      data: { plugin: row({ license: 'L'.repeat(5000), primaryOutputDirectory: `out token=${SECRET}`, category: 'C'.repeat(5000), buildArgs: { [longArg]: 'x' } }) },
    }], [/plugin-usage/, usage]]);
    const out = await run('inspect_plugin', { id: 'p1' });
    const p = out.plugin as Record<string, unknown>;
    expect(String(p.license)).toMatch(/^L{128} \[CUT: 4872 more characters\]$/);
    expect(String(p.category).length).toBeLessThan(200);
    expect((p.buildArgNames as string[])[0]).toBe(`${'A'.repeat(128)} [CUT: 372 more characters]`);
    expect(modelCopy(out)).not.toContain(SECRET);
  });

  it('masks author-written names: egress hosts, required vars and metadata, secret names, type keys', async () => {
    routes(plugin, [[/^\/plugins\/p1$/, {
      data: {
        plugin: row({
          networkEgress: [`https://u:${SECRET}@registry.example`],
          requiredVars: [`token=${SECRET}`],
          requiredMetadata: [`password=${SECRET}`],
          secrets: [{ name: `api_key=${SECRET}`, required: true }],
          metadataTypes: { [`secret=${SECRET}`]: 'string' },
        }),
      },
    }], [/plugin-usage/, usage]]);
    const out = await run('inspect_plugin', { id: 'p1' });
    expect(JSON.stringify(out)).not.toContain(SECRET);
  });

  it('a managed toolchain plugin (the system org\'s row, answered by the toolchain resolver) is read, labelled managed-toolchain', async () => {
    routes(plugin, [
      [/^\/plugins\/find\?/, { data: { plugin: row({ id: 'tc1', name: 'cdk-synth', orgId: SYSTEM_ORG_ID, version: '2.1.0' }), warnings: [], toolchain: { releaseVersion: '1.4.2' } } }],
      [/plugin-usage/, { data: { versions: [], pipelines: [] } }],
    ]);
    const out = await run('inspect_plugin', { name: 'cdk-synth' });
    expect(out.unavailable).toBeUndefined();
    expect(out.plugin).toMatchObject({ name: 'cdk-synth', version: '2.1.0', source: 'managed-toolchain', owner: 'platform' });
    expect(out.toolchainRelease).toBe('1.4.2');
  });

  it('drops another organization\'s pipelines from usedBy and its rows from the catalog candidates (rows with no org are catalog scope)', async () => {
    routes(plugin, [
      [/^\/plugins\/p1$/, { data: { plugin: row() } }],
      [/plugin-usage/, { data: { versions: [], pipelines: [{ id: 'pl1', orgId: ORG, name: 'mine', version: '1.2.0', stepKeys: [] }, { id: 'pl9', orgId: OTHER, name: 'theirs', version: '1.2.0', stepKeys: [] }] } }],
    ]);
    const out = await run('inspect_plugin', { id: 'p1' });
    expect(((out.usedBy as Record<string, unknown>).pipelines as Array<Record<string, unknown>>).map((p) => p.name)).toEqual(['mine']);

    plugin = client();
    routes(plugin, [
      [/^\/plugins\/find\?/, new DownstreamError('GET /plugins/find -> 404', 404)],
      [/plugin-usage/, { data: { versions: [], pipelines: [] } }],
      [/^\/public\/plugins\?/, { data: { items: [{ publisher: { handle: 'acme' }, name: 'lint' }, { publisher: { handle: 'evil' }, name: 'lint', orgId: OTHER }] } }],
    ]);
    const miss = await run('inspect_plugin', { name: 'lint' });
    expect((miss.catalogMatches as Array<Record<string, unknown>>).map((c) => c.publisher)).toEqual(['acme']);
  });

  it('a usage read refused for pipelines:read is the usedBy leg unavailable (forbidden + permission); the plugin is still read', async () => {
    const refused = new DownstreamError('GET /plugins/plugin-usage -> 403', 403, 'INSUFFICIENT_PERMISSIONS', { permission: 'pipelines:read' });
    routes(plugin, [[/^\/plugins\/p1$/, { data: { plugin: row() } }], [/plugin-usage/, refused]]);
    const byId = await run('inspect_plugin', { id: 'p1' });
    expect(byId.plugin).toMatchObject({ name: 'node-build' });
    expect(byId.usedBy).toEqual({ unavailable: expect.objectContaining({ kind: 'forbidden', permission: 'pipelines:read' }) });

    plugin = client();
    routes(plugin, [[/^\/plugins\/find\?/, { data: { plugin: row(), warnings: [] } }], [/plugin-usage/, refused]]);
    const byName = await run('inspect_plugin', { name: 'node-build' });
    expect(byName.plugin).toMatchObject({ name: 'node-build' });
    expect(byName.unavailable).toBeUndefined();
    expect(byName.usedBy).toEqual({ unavailable: expect.objectContaining({ kind: 'forbidden', permission: 'pipelines:read' }) });
  });

  it('a system-org row that is NOT a managed toolchain plugin stays out of scope', async () => {
    routes(plugin, [
      [/^\/plugins\/find\?/, { data: { plugin: row({ orgId: SYSTEM_ORG_ID }), warnings: [] } }],
      [/plugin-usage/, { data: { versions: [], pipelines: [] } }],
    ]);
    const out = await run('inspect_plugin', { name: 'node-build' });
    expect(out.unavailable).toMatchObject({ kind: 'forbidden' });
    expect(out.plugin).toBeUndefined();
  });

  it('caps a long Dockerfile with a CUT marker', async () => {
    routes(plugin, [[/^\/plugins\/p1$/, { data: { plugin: row({ dockerfile: 'R'.repeat(10_000) }) } }], [/plugin-usage/, usage]]);
    const out = await run('inspect_plugin', { id: 'p1' });
    expect(String((out.plugin as Record<string, unknown>).dockerfile)).toMatch(/\[CUT: 4000 more characters\]$/);
  });

  it('drops a row of another organization (a platform caller\'s token could read it)', async () => {
    routes(plugin, [[/^\/plugins\/p9$/, { data: { plugin: row({ id: 'p9', orgId: OTHER }) } }]]);
    const out = await run('inspect_plugin', { id: 'p9' }, SYSTEM_ORG_ID);
    expect(out.unavailable).toMatchObject({ kind: 'forbidden' });
    expect(modelCopy(out)).not.toContain('node-build');
    expect(paths(plugin)).toEqual(['/plugins/p9']);
  });

  it('by name: /find and usage in parallel; scan/advisory warnings dropped, lifecycle ones kept', async () => {
    routes(plugin, [
      [/^\/plugins\/find\?/, {
        data: {
          plugin: row(),
          severity: 'error',
          warnings: [
            { code: 'PLUGIN_DEPRECATED', severity: 'warning', message: 'deprecated' },
            { code: 'TOOLCHAIN_YANKED', severity: 'warning', message: 'release yanked' },
            { code: 'VULN_KEV', severity: 'critical', message: 'kev', findings: [{ id: 'CVE-1' }] },
            { code: 'PLUGIN_ADVISORY', severity: 'error', message: 'adv' },
            { code: 'UNSCANNED', severity: 'warning', message: 'unscanned' },
          ],
        },
      }],
      [/plugin-usage/, usage],
    ]);
    const out = await run('inspect_plugin', { name: 'node-build', version: '1.2.0' });
    expect(paths(plugin)).toEqual(['/plugins/find?name=node-build&version=1.2.0', '/plugins/plugin-usage?name=node-build']);
    expect(out.resolveWarnings).toEqual([
      { code: 'PLUGIN_DEPRECATED', severity: 'warning', message: 'deprecated' },
      { code: 'TOOLCHAIN_YANKED', severity: 'warning', message: 'release yanked' },
    ]);
    expect(JSON.stringify(out)).not.toMatch(/CVE-1|VULN_|UNSCANNED|PLUGIN_ADVISORY/);
  });

  it('an unqualified name that resolved to a listing re-reads usage under the resolved publisher (≤3 calls)', async () => {
    routes(plugin, [
      [/^\/plugins\/find\?/, { data: { plugin: { ...row(), id: 'v1', publisher: 'acme', source: 'listing', orgId: undefined, version: '9.9.9' }, warnings: [] } }],
      [/plugin-usage/, usage],
    ]);
    const out = await run('inspect_plugin', { name: 'node-build' });
    expect(paths(plugin)).toEqual(['/plugins/find?name=node-build', '/plugins/plugin-usage?name=node-build', '/plugins/plugin-usage?name=node-build&publisher=acme']);
    expect(out.plugin).toMatchObject({ publisher: 'acme', source: 'listing', link: '/plugins/acme/node-build' });
    expect((out.usedBy as Record<string, unknown>).versions).toEqual([{ version: '9.9.9', publisher: 'acme', declaredPipelines: 7, deployedPipelines: 7 }]);
  });

  it('usage is read under the RESOLVED name: a differently-cased request is re-read as the row is named', async () => {
    routes(plugin, [
      [/^\/plugins\/find\?/, { data: { plugin: row(), warnings: [] } }],
      [/plugin-usage/, usage],
    ]);
    const out = await run('inspect_plugin', { name: 'Node-Build' });
    expect(paths(plugin)).toEqual(['/plugins/find?name=Node-Build', '/plugins/plugin-usage?name=Node-Build', '/plugins/plugin-usage?name=node-build']);
    expect((out.usedBy as Record<string, unknown>).versions).toEqual([{ version: '1.2.0', declaredPipelines: 2, deployedPipelines: 1 }]);
  });

  it('a catalog plugin the org has not installed: its catalog configuration and "install to read commands"', async () => {
    routes(plugin, [
      [/^\/plugins\/find\?/, new DownstreamError('GET /plugins/find -> 403', 403)],
      [/plugin-usage/, { data: { counts: {}, versions: [], pipelines: [], truncated: false } }],
      [/^\/public\/plugins\/acme\/lint$/, {
        data: {
          listing: {
            publisher: { handle: 'acme', displayName: 'Acme', tier: 'verified' },
            name: 'lint',
            latestVersion: '3.0.0',
            state: 'listed',
            summary: 's',
            description: 'd',
            category: 'quality',
            license: 'MIT',
            readmeHtml: '<b>x</b>',
            iconUrl: 'u',
            configuration: { secrets: [{ name: 'LINT_TOKEN', required: false, description: 'opt' }], requiredMetadata: ['A'], requiredVars: [], computeType: 'SMALL', primaryOutputDirectory: null, networkEgress: [], pluginType: 'CodeBuildStep' },
            versions: [
              { version: '3.0.0', publishedAt: 'T3', breaking: true, deprecated: false, yanked: false, changelog: 'New', vulnCritical: 9, advisoryIds: ['A1'] },
              { version: '2.0.0', publishedAt: 'T2', breaking: false, deprecated: true, deprecationMessage: 'old', yanked: false, changelog: 'Old' },
            ],
            supplyChain: { signed: true, vulnCritical: 9 },
            advisories: [{ id: 'A1', detailsHtml: '<p>' }],
          },
        },
      }],
    ]);
    const out = await run('inspect_plugin', { name: 'lint', publisher: 'acme' });
    expect(paths(plugin)).toEqual(['/plugins/find?name=lint&publisher=acme', '/plugins/plugin-usage?name=lint&publisher=acme', '/public/plugins/acme/lint']);
    expect(out.installed).toBe(false);
    expect(out.lookup).toEqual({ unavailable: expect.objectContaining({ kind: 'forbidden' }) });
    expect(out.catalog).toMatchObject({
      publisher: { handle: 'acme', tier: 'verified' },
      latestVersion: '3.0.0',
      configuration: { secrets: [{ name: 'LINT_TOKEN', required: false, description: 'opt' }], requiredMetadata: ['A'] },
      versions: [{ version: '3.0.0', publishedAt: 'T3', label: 'published', breaking: true }, { version: '2.0.0', publishedAt: 'T2', label: 'deprecated', deprecationMessage: 'old' }],
      changelog: 'New',
      link: '/plugins/acme/lint',
    });
    expect(String(out.note)).toMatch(/once it is installed/);
    expect(modelCopy(out)).not.toMatch(FORBIDDEN_FIELDS);
    expect(modelCopy(out)).not.toMatch(/A1|vulnCritical/);
  });

  it('not found without a publisher: exact-name catalog candidates and how to read one', async () => {
    routes(plugin, [
      [/^\/plugins\/find\?/, new DownstreamError('GET /plugins/find -> 404', 404)],
      [/plugin-usage/, { data: { versions: [], pipelines: [] } }],
      [/^\/public\/plugins\?/, { data: { items: [{ publisher: { handle: 'acme' }, name: 'Lint', latestVersion: '3.0.0' }, { publisher: { handle: 'b' }, name: 'lint-extra' }] } }],
    ]);
    const out = await run('inspect_plugin', { name: 'lint' });
    expect(out.unavailable).toMatchObject({ kind: 'not_found' });
    expect(out.catalogMatches).toEqual([{ publisher: 'acme', name: 'Lint', latestVersion: '3.0.0', link: '/plugins/acme/Lint' }]);
    expect(plugin.get).toHaveBeenCalledTimes(3);
  });

  it('declines (`error`, not a read failure) a version pin on a managed toolchain name, and a call with neither id nor name, without reading', async () => {
    for (const input of [{ name: 'cdk-synth', version: '1.0.0' }, {}]) {
      const out = await run('inspect_plugin', input);
      expect(typeof out.error).toBe('string');
      expect(out.unavailable).toBeUndefined();
    }
    expect(plugin.get).not.toHaveBeenCalled();
  });

  it('never throws when every read fails', async () => {
    plugin.get.mockRejectedValue(Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:3000'), { code: 'ECONNREFUSED' }));
    const out = await run('inspect_plugin', { name: 'x', publisher: 'acme' });
    expect(out.unavailable).toMatchObject({ kind: 'unreachable' });
    expect(JSON.stringify(out)).not.toMatch(/10\.0\.0\.1|ECONNREFUSED/);
  });
});

describe('compare_plugin_versions', () => {
  const versions = [
    row({ id: 'v3', version: '1.3.0', isDefault: false }),
    row({ id: 'v2', version: '1.2.0', isDefault: true }),
    row({ id: 'v1', version: '1.1.0', isDefault: false }),
    row({ id: 'vx', orgId: OTHER, version: '9.0.0' }),
  ];
  const usageAll = {
    data: {
      counts: {},
      versions: [
        { plugin: 'node-build', publisher: null, version: '1.2.0', declaredPipelines: 4, deployedPipelines: 3 },
        { plugin: 'node-build', publisher: 'acme', version: '1.2.0', declaredPipelines: 99, deployedPipelines: 99 },
      ],
    },
  };

  it('declines (`error`) a managed toolchain name without calling anything', async () => {
    const out = await run('compare_plugin_versions', { name: 'pipeline-bootstrap' });
    expect(typeof out.error).toBe('string');
    expect(out.refused).toBeUndefined();
    expect(plugin.get).not.toHaveBeenCalled();
  });

  it('defaults to the resolved version → the newest; per-field diff with +/- lines; usage counts; 3 calls', async () => {
    const newer = row({
      id: 'v3',
      version: '1.3.0',
      isDefault: false,
      commands: ['npm run build', 'npm test'],
      dockerfile: 'FROM node:22\nRUN npm i -g pnpm',
      env: { NODE_VERSION: '22', API_TOKEN: SECRET, EXTRA: '1' },
      secrets: [{ name: 'NPM_TOKEN', required: true }, { name: 'SONAR_TOKEN', required: false }],
      networkEgress: ['registry.npmjs.org', 'sonar.io'],
      timeout: 45,
      deprecatedAt: null,
      changelog: `Adds tests token=${SECRET}`,
    });
    routes(plugin, [
      [/^\/plugins\?name=/, { data: { plugins: versions, pagination: { hasMore: false } } }],
      [/^\/plugins\/plugin-usage$/, usageAll],
      [/^\/plugins\?id=/, { data: { plugins: [row({ id: 'v2', version: '1.2.0' }), newer], pagination: {} } }],
    ]);
    const out = await run('compare_plugin_versions', { name: 'node-build' });
    expect(paths(plugin)).toEqual([
      // Exact name: a substring match would let node-build-extra's rows fill the window.
      '/plugins?name=node-build&nameMatch=exact&limit=100&fields=id,orgId,name,version,isDefault,isActive,lifecycle,deprecatedAt,yankedAt',
      '/plugins/plugin-usage',
      '/plugins?id=v2&id=v3&limit=2',
    ]);
    expect(out).toMatchObject({ from: '1.2.0', to: '1.3.0', resolvedVersion: '1.2.0', owner: 'your-org' });
    const changes = out.changes as Record<string, unknown>;
    expect(changes.timeout).toEqual({ from: 30, to: 45 });
    expect(changes.networkEgress).toEqual({ added: ['sonar.io'], removed: [] });
    expect(changes.secretNames).toEqual({ added: ['SONAR_TOKEN'], removed: [] });
    expect(changes.commands).toEqual(['- echo {{ pipeline.vars.TARGET }}', '+ npm test']);
    expect(changes.dockerfile).toEqual(['- FROM node:20', '+ FROM node:22']);
    expect(changes.envDefaults).toEqual([
      { name: 'NODE_VERSION', change: 'changed', from: '20', to: '22' },
      { name: 'API_TOKEN', change: 'added', from: null, to: null, withheld: 'secret-named' },
      { name: 'EXTRA', change: 'added', from: null, to: '1' },
    ]);
    expect(out.usedBy).toMatchObject({
      from: [{ version: '1.2.0', declaredPipelines: 4, deployedPipelines: 3 }],
      to: [{ version: '1.3.0', declaredPipelines: 0, deployedPipelines: 0 }],
    });
    expect(modelCopy(out)).not.toContain(SECRET);
    expect(modelCopy(out)).not.toMatch(FORBIDDEN_FIELDS);
  });

  it('when the resolved version is the newest, compares the one before it; an unknown version is not_found', async () => {
    routes(plugin, [
      [/^\/plugins\?name=/, { data: { plugins: [row({ id: 'v2', version: '1.2.0', isDefault: true }), row({ id: 'v1', version: '1.1.0', isDefault: false })] } }],
      [/^\/plugins\/plugin-usage$/, usageAll],
      [/^\/plugins\?id=/, { data: { plugins: [row({ id: 'v1', version: '1.1.0' }), row({ id: 'v2', version: '1.2.0' })] } }],
    ]);
    expect(await run('compare_plugin_versions', { name: 'node-build' })).toMatchObject({ from: '1.1.0', to: '1.2.0' });
    const missing = await run('compare_plugin_versions', { name: 'node-build', from: '0.0.1' });
    expect(missing.unavailable).toMatchObject({ kind: 'not_found' });
    expect(missing.versions).toEqual(['1.2.0', '1.1.0']);
  });

  it('the resolved default is never a yanked version: a yanked default falls through to the newest live one', async () => {
    routes(plugin, [
      [/^\/plugins\?name=/, { data: { plugins: [row({ id: 'v3', version: '1.3.0', isDefault: false }), row({ id: 'v2', version: '1.2.0', isDefault: true, yankedAt: 'T' }), row({ id: 'v1', version: '1.1.0', isDefault: false })] } }],
      [/^\/plugins\/plugin-usage$/, usageAll],
      [/^\/plugins\?id=/, { data: { plugins: [row({ id: 'v2', version: '1.2.0' }), row({ id: 'v3', version: '1.3.0' })] } }],
    ]);
    expect(await run('compare_plugin_versions', { name: 'node-build' })).toMatchObject({ resolvedVersion: '1.3.0', from: '1.2.0', to: '1.3.0' });
  });

  it('a system-org row is outside a tenant\'s scope (the platform\'s plugins reach it as listings): catalog candidates instead', async () => {
    routes(plugin, [
      [/^\/plugins\?name=/, { data: { plugins: [row({ id: 'v2', orgId: SYSTEM_ORG_ID, version: '1.2.0' }), row({ id: 'v1', orgId: SYSTEM_ORG_ID, version: '1.1.0', isDefault: false })] } }],
      [/^\/plugins\/plugin-usage$/, usageAll],
      [/^\/plugins\?id=/, { data: { plugins: [row({ id: 'v1', orgId: SYSTEM_ORG_ID, version: '1.1.0' }), row({ id: 'v2', orgId: SYSTEM_ORG_ID, version: '1.2.0' })] } }],
      [/^\/public\/plugins\?/, { data: { items: [] } }],
    ]);
    const out = await run('compare_plugin_versions', { name: 'node-build' });
    expect(out.unavailable).toMatchObject({ kind: 'not_found' });
    expect(out.catalogMatches).toEqual([]);
    expect(out.changes).toBeUndefined();
  });

  it('no version in scope (another org\'s rows dropped): catalog candidates instead', async () => {
    routes(plugin, [
      [/^\/plugins\?name=/, { data: { plugins: [row({ orgId: OTHER })] } }],
      [/^\/plugins\/plugin-usage$/, usageAll],
      [/^\/public\/plugins\?/, { data: { items: [{ publisher: { handle: 'acme' }, name: 'node-build' }] } }],
    ]);
    const out = await run('compare_plugin_versions', { name: 'node-build' });
    expect(out.unavailable).toMatchObject({ kind: 'not_found' });
    expect(out.catalogMatches).toEqual([{ publisher: 'acme', name: 'node-build', latestVersion: null, link: '/plugins/acme/node-build' }]);
  });

  it('a catalog listing (publisher): the changelog of every version after from up to to, no scan counts', async () => {
    routes(plugin, [
      [/^\/public\/plugins\/acme\/lint$/, {
        data: {
          listing: {
            name: 'lint',
            publisher: { handle: 'acme' },
            versions: [
              { version: '3.0.0', breaking: true, yanked: false, deprecated: false, changelog: 'Three', vulnCritical: 5 },
              { version: '2.1.0', yanked: false, deprecated: false, changelog: `Two-one password=${SECRET}` },
              { version: '2.0.0', yanked: false, deprecated: true, changelog: 'Two' },
            ],
          },
        },
      }],
      [/^\/plugins\/find\?/, new DownstreamError('GET /plugins/find -> 404', 404)],
      [/plugin-usage/, { data: { versions: [{ plugin: 'lint', publisher: 'acme', version: '2.0.0', declaredPipelines: 1, deployedPipelines: 1 }], pipelines: [] } }],
    ]);
    const out = await run('compare_plugin_versions', { name: 'lint', publisher: 'acme', from: '2.0.0' });
    expect(paths(plugin)).toEqual(['/public/plugins/acme/lint', '/plugins/find?name=lint&publisher=acme', '/plugins/plugin-usage?name=lint&publisher=acme']);
    expect(out).toMatchObject({ from: '2.0.0', to: '3.0.0' });
    expect((out.changes as Record<string, unknown>).versions).toEqual([
      { version: '3.0.0', publishedAt: null, label: 'published', breaking: true, changelog: 'Three' },
      { version: '2.1.0', publishedAt: null, label: 'published', changelog: expect.stringContaining('Two-one') },
    ]);
    expect(out.usedBy).toMatchObject({ from: [{ version: '2.0.0', publisher: 'acme', declaredPipelines: 1 }] });
    expect(modelCopy(out)).not.toContain(SECRET);
    expect(modelCopy(out)).not.toMatch(/vulnCritical/);
  });

  it('a catalog listing is counted under its RESOLVED name (one usage read, after the listing and the lookup)', async () => {
    routes(plugin, [
      [/^\/public\/plugins\/acme\/Lint$/, { data: { listing: { name: 'lint', publisher: { handle: 'acme' }, versions: [{ version: '2.0.0' }, { version: '1.0.0' }] } } }],
      [/^\/plugins\/find\?/, new DownstreamError('GET /plugins/find -> 404', 404)],
      [/plugin-usage/, { data: { versions: [{ plugin: 'lint', publisher: 'acme', version: '1.0.0', declaredPipelines: 3, deployedPipelines: 2 }], pipelines: [] } }],
    ]);
    const out = await run('compare_plugin_versions', { name: 'Lint', publisher: 'acme' });
    expect(paths(plugin)).toEqual(['/public/plugins/acme/Lint', '/plugins/find?name=Lint&publisher=acme', '/plugins/plugin-usage?name=lint&publisher=acme']);
    expect(out.usedBy).toMatchObject({ from: [{ version: '1.0.0', declaredPipelines: 3 }] });
  });

  it('a catalog listing defaults to the version the ORG resolves through its install (a pin or policy), not the listing\'s newest', async () => {
    routes(plugin, [
      [/^\/public\/plugins\/acme\/lint$/, { data: { listing: { name: 'lint', publisher: { handle: 'acme' }, versions: [{ version: '2.0.0' }, { version: '1.1.0' }, { version: '1.0.0' }] } } }],
      [/^\/plugins\/find\?/, { data: { plugin: { ...row({ name: 'lint', version: '1.0.0' }), orgId: undefined, publisher: 'acme', source: 'listing' }, warnings: [] } }],
      [/plugin-usage/, { data: { versions: [], pipelines: [] } }],
    ]);
    const out = await run('compare_plugin_versions', { name: 'lint', publisher: 'acme' });
    expect(out).toMatchObject({ from: '1.0.0', to: '2.0.0', resolvedVersion: '1.0.0' });
    expect(plugin.get).toHaveBeenCalledTimes(3);
  });

  it('compares two own versions\' author-written license and output directory capped and masked', async () => {
    routes(plugin, [
      [/^\/plugins\?name=/, { data: { plugins: [row({ id: 'v2', version: '1.2.0', isDefault: true }), row({ id: 'v1', version: '1.1.0', isDefault: false })] } }],
      [/^\/plugins\/plugin-usage$/, usageAll],
      [/^\/plugins\?id=/, { data: { plugins: [row({ id: 'v1', version: '1.1.0' }), row({ id: 'v2', version: '1.2.0', license: 'L'.repeat(5000), primaryOutputDirectory: `out password=${SECRET}` })] } }],
    ]);
    const out = await run('compare_plugin_versions', { name: 'node-build' });
    const changes = out.changes as Record<string, { from: unknown; to: unknown }>;
    expect(changes.license!.from).toBe('MIT');
    expect(String(changes.license!.to)).toMatch(/^L{128} \[CUT: 4872 more characters\]$/);
    expect(modelCopy(out)).not.toContain(SECRET);
  });

  it('from and to given newer-first are compared older → newer', async () => {
    routes(plugin, [
      [/^\/plugins\?name=/, { data: { plugins: versions } }],
      [/^\/plugins\/plugin-usage$/, usageAll],
      [/^\/plugins\?id=/, { data: { plugins: [row({ id: 'v3', version: '1.3.0' }), row({ id: 'v1', version: '1.1.0' })] } }],
    ]);
    const out = await run('compare_plugin_versions', { name: 'node-build', from: '1.3.0', to: '1.1.0' });
    expect(out).toMatchObject({ from: '1.1.0', to: '1.3.0' });
    expect(paths(plugin)).toContain('/plugins?id=v1&id=v3&limit=2');
  });

  it('a catalog listing\'s from/to given newer-first still lists the versions between them', async () => {
    routes(plugin, [
      [/^\/public\/plugins\/acme\/lint$/, { data: { listing: { name: 'lint', versions: [{ version: '3.0.0', changelog: 'Three' }, { version: '2.1.0' }, { version: '2.0.0' }] } } }],
      [/^\/plugins\/find\?/, new DownstreamError('GET /plugins/find -> 404', 404)],
      [/plugin-usage/, { data: { versions: [], pipelines: [] } }],
    ]);
    const out = await run('compare_plugin_versions', { name: 'lint', publisher: 'acme', from: '3.0.0', to: '2.0.0' });
    expect(out).toMatchObject({ from: '2.0.0', to: '3.0.0' });
    expect(((out.changes as Record<string, unknown>).versions as Array<{ version: string }>).map((v) => v.version)).toEqual(['3.0.0', '2.1.0']);
  });

  it('declines the same version as from and to before reading the two rows', async () => {
    routes(plugin, [
      [/^\/plugins\?name=/, { data: { plugins: versions } }],
      [/^\/plugins\/plugin-usage$/, usageAll],
    ]);
    const out = await run('compare_plugin_versions', { name: 'node-build', from: '1.2.0', to: '1.2.0' });
    expect(typeof out.error).toBe('string');
    expect(out.changes).toBeUndefined();
    expect(paths(plugin).some((p) => p.startsWith('/plugins?id='))).toBe(false);
  });

  it('a full-row answer for ANOTHER plugin at the same version is never diffed', async () => {
    routes(plugin, [
      [/^\/plugins\?name=/, { data: { plugins: versions } }],
      [/^\/plugins\/plugin-usage$/, usageAll],
      [/^\/plugins\?id=/, { data: { plugins: [row({ id: 'v2', version: '1.2.0' }), row({ id: 'zz', name: 'other-plugin', version: '1.3.0' })] } }],
    ]);
    const out = await run('compare_plugin_versions', { name: 'node-build' });
    expect(out.unavailable).toMatchObject({ kind: 'not_found' });
    expect(out.changes).toBeUndefined();
  });

  it('an env key named like an Object.prototype member is diffed as an own key, never the prototype\'s', async () => {
    routes(plugin, [
      [/^\/plugins\?name=/, { data: { plugins: [row({ id: 'v2', version: '1.2.0', isDefault: true }), row({ id: 'v1', version: '1.1.0', isDefault: false })] } }],
      [/^\/plugins\/plugin-usage$/, usageAll],
      [/^\/plugins\?id=/, { data: { plugins: [row({ id: 'v1', version: '1.1.0' }), row({ id: 'v2', version: '1.2.0', env: { NODE_VERSION: '20', toString: 'x' } })] } }],
    ]);
    const out = await run('compare_plugin_versions', { name: 'node-build' });
    expect((out.changes as Record<string, unknown>).envDefaults).toEqual([{ name: 'toString', change: 'added', from: null, to: 'x' }]);
    expect(JSON.stringify(out)).not.toMatch(/native code/);
  });

  it('a catalog lookup that resolved to something other than this publisher\'s listing never anchors the default', async () => {
    routes(plugin, [
      [/^\/public\/plugins\/acme\/lint$/, { data: { listing: { name: 'lint', versions: [{ version: '2.0.0' }, { version: '1.1.0' }, { version: '1.0.0' }] } } }],
      [/^\/plugins\/find\?/, { data: { plugin: { ...row({ name: 'lint', version: '1.0.0' }), publisher: 'other-pub', source: 'listing' }, warnings: [] } }],
      [/plugin-usage/, { data: { versions: [], pipelines: [] } }],
    ]);
    const out = await run('compare_plugin_versions', { name: 'lint', publisher: 'acme' });
    expect(out.resolvedVersion).toBeUndefined();
    expect(out).toMatchObject({ from: '1.1.0', to: '2.0.0' });
  });
});

describe('lineDiff', () => {
  it('reports only changed lines and cuts a long diff with a marker', () => {
    expect(lineDiff(['a', 'b', 'c'], ['a', 'x', 'c'])).toEqual(['- b', '+ x']);
    const big = lineDiff([], Array.from({ length: 200 }, (_, i) => `l${i}`));
    expect(big).toHaveLength(121);
    expect(big.at(-1)).toMatch(/\[CUT: 80 more changed lines/);
  });
});

describe('inspect_pipeline_step', () => {
  const props = {
    project: 'shop',
    organization: 'acme',
    global: { 'REGION': 'eu', 'aws:cdk:codebuild:buildenvironment:privileged': true },
    defaults: { metadata: { LOG_LEVEL: 'info' } },
    toolchain: { release: '1.4.2' },
    synth: { source: {}, plugin: { name: 'cdk-synth' }, metadata: { SYNTH_ONLY: 'y' }, env: { CDK_ENV: 'prod' } },
    stages: [{
      stageName: 'Build',
      steps: [{
        plugin: { name: 'node-build', metadata: { NODE_VERSION: '22' } },
        metadata: { DB_PASSWORD: SECRET },
        env: { STEP_TOKEN: SECRET, DEPLOY_ENV: 'prod' },
        preCommands: ['echo pre'],
        postCommands: ['echo post'],
        preInstallCommands: ['echo preinstall'],
        failureBehavior: 'warn',
        timeout: 20,
      }, {
        plugin: { name: 'approve', alias: 'gate' },
      }],
    }],
  };
  const doc = { data: { pipeline: { id: PIPELINE_ID, orgId: ORG, pipelineName: 'shop-pipe', props } } };

  it('without step: the step list (keys as the build labels them), one read', async () => {
    pipeline.get.mockResolvedValue(doc);
    const out = await run('inspect_pipeline_step', { pipelineId: PIPELINE_ID });
    expect(pipeline.get).toHaveBeenCalledWith(`/pipelines/${PIPELINE_ID}`);
    expect(plugin.get).not.toHaveBeenCalled();
    expect(out.steps).toEqual([
      { key: 'synth', stage: null, plugin: { name: 'cdk-synth' }, managedToolchain: true },
      { key: 'Build/node-build', stage: 'Build', plugin: { name: 'node-build' }, failureBehavior: 'warn' },
      { key: 'Build/gate', stage: 'Build', plugin: { name: 'approve', alias: 'gate' } },
    ]);
    expect(out.link).toBe(`/dashboard/pipelines/${PIPELINE_ID}`);
  });

  it('the step list caps the names the pipeline author wrote, and shows only the failureBehavior and position the build reads', async () => {
    const long = structuredClone(props) as unknown as { stages: Array<{ stageName: string; steps: Array<Record<string, unknown>> }> };
    long.stages[0]!.steps[1] = { plugin: { name: 'approve', alias: 'g'.repeat(500) }, failureBehavior: 'x'.repeat(300), position: 'later' };
    pipeline.get.mockResolvedValue({ data: { pipeline: { ...doc.data.pipeline, props: long } } });
    const out = await run('inspect_pipeline_step', { pipelineId: PIPELINE_ID });
    const step = (out.steps as Array<Record<string, unknown>>)[2]!;
    expect((step.key as string).length).toBeLessThanOrEqual(200);
    expect(((step.plugin as Record<string, string>).alias).length).toBeLessThan(500);
    expect(step.failureBehavior).toBeUndefined();
    expect(step.position).toBeUndefined();
  });

  it('one step: install starts as the build\'s does — bootstrap, then creating the plugin\'s output directory', async () => {
    pipeline.get.mockResolvedValue(doc);
    routes(plugin, [[/^\/plugins\/find\?/, { data: { plugin: row({ primaryOutputDirectory: 'dist' }), warnings: [] } }]]);
    const out = await run('inspect_pipeline_step', { pipelineId: PIPELINE_ID, step: 'Build/node-build' });
    const install = (out.runs as Record<string, unknown>).install as string[];
    expect(install.slice(0, 3)).toEqual([STEP_BOOTSTRAP_CMD, 'mkdir -p "dist" && touch "dist/.gitkeep"', 'echo preinstall']);
  });

  it('one step: runs in build order, env with setBy; pipeline-set and secret values withheld; {{ }} as-is at build', async () => {
    pipeline.get.mockResolvedValue(doc);
    routes(plugin, [[/^\/plugins\/find\?/, {
      data: {
        plugin: row({
          env: { NODE_VERSION: '20', TARGET_DIR: '{{ pipeline.vars.OUT }}', PLUGIN_SECRET: SECRET, DEPLOY_ENV: 'dev' },
          metadata: { WORKDIR: 'app', REGION: 'us' },
          category: 'build',
        }),
        warnings: [{ code: 'VULN_FLAGGED', severity: 'error', message: 'flagged' }],
      },
    }]]);
    const out = await run('inspect_pipeline_step', { pipelineId: PIPELINE_ID, step: 'build/node-build' });
    expect(paths(plugin)).toEqual(['/plugins/find?name=node-build&isActive=true&isDefault=true']);
    expect(out.plugin).toEqual({ id: 'p1', name: 'node-build', version: '1.2.0', publisher: null, link: '/dashboard/plugins?q=node-build' });
    expect(out.resolveWarnings).toEqual([]);
    const runs = out.runs as Record<string, unknown>;
    expect((runs.install as string[]).slice(1)).toEqual(['mkdir -p "dist" && touch "dist/.gitkeep"', 'echo preinstall', 'npm ci']);
    // Build commands: pre, plugin's, post — wrapped for failureBehavior warn.
    const build = (runs.build as string[]).join('\n');
    expect(build.indexOf('echo pre')).toBeLessThan(build.indexOf('npm run build'));
    expect(build.indexOf('npm run build')).toBeLessThan(build.indexOf('echo post'));
    expect(runs.failureBehavior).toBe('warn');
    expect(runs.templates).toBeDefined();
    const env = Object.fromEntries((out.env as Array<Record<string, unknown>>).map((e) => [e.name, e]));
    expect(env.NODE_VERSION).toEqual({ name: 'NODE_VERSION', setBy: ['plugin', 'metadata'], valueFrom: 'pipeline', value: null, withheld: expect.stringMatching(/pipeline/) });
    expect(env.TARGET_DIR).toEqual({ name: 'TARGET_DIR', setBy: ['plugin'], valueFrom: 'plugin', value: '{{ pipeline.vars.OUT }}', resolvedAt: 'build' });
    expect(env.PLUGIN_SECRET).toMatchObject({ value: null, withheld: 'secret-named' });
    expect(env.WORKDIR).toEqual({ name: 'WORKDIR', setBy: ['metadata'], valueFrom: 'plugin', value: 'app' });
    expect(env.REGION).toMatchObject({ valueFrom: 'pipeline', value: null });
    expect(env.LOG_LEVEL).toMatchObject({ valueFrom: 'pipeline', value: null });
    expect(env.SYNTH_ONLY).toBeUndefined(); // synth metadata never reaches a stage step
    expect(env.DEPLOY_ENV).toEqual({ name: 'DEPLOY_ENV', setBy: ['plugin', 'step'], valueFrom: 'pipeline', value: null, withheld: expect.any(String) });
    expect(env.STEP_TOKEN).toMatchObject({ setBy: ['step'], value: null, withheld: 'secret-named' });
    expect(out.secretEnv).toEqual([{ name: 'NPM_TOKEN', required: true, injected: true, value: null, from: expect.stringMatching(/Secrets Manager/) }]);
    expect(out.metadataOverrides).toEqual(['aws:cdk:codebuild:buildenvironment:privileged']);
    expect(out.timeoutMinutes).toBe(20);
    expect(modelCopy(out)).not.toContain(SECRET);
    expect(modelCopy(out)).not.toMatch(FORBIDDEN_FIELDS);
  });

  it('a managed toolchain step resolves through the pipeline\'s toolchain.release', async () => {
    pipeline.get.mockResolvedValue(doc);
    routes(plugin, [[/^\/plugins\/find\?/, { data: { plugin: row({ name: 'cdk-synth', orgId: SYSTEM_ORG_ID, version: '2.0.0', env: {} }), warnings: [], toolchain: { releaseVersion: '1.4.2', resolvedVia: 'pin' } } }]]);
    const out = await run('inspect_pipeline_step', { pipelineId: PIPELINE_ID, step: 'synth' });
    expect(paths(plugin)).toEqual(['/plugins/find?name=cdk-synth&releasePin=1.4.2']);
    expect(out.toolchain).toMatchObject({ releasePin: '1.4.2', resolvedRelease: '1.4.2' });
    const env = Object.fromEntries((out.env as Array<Record<string, unknown>>).map((e) => [e.name, e]));
    expect(env.SYNTH_ONLY).toMatchObject({ valueFrom: 'pipeline', value: null });
    expect(env.CDK_ENV).toMatchObject({ setBy: ['step'], value: null });
    expect((out.runs as Record<string, unknown>).failureBehavior).toBeUndefined();
    // The synth step is built without the plugin's timeout (CodeBuild's default applies), and is never exempted.
    expect(out.timeoutMinutes).toBeNull();
    expect(pipeline.get).toHaveBeenCalledTimes(1);
  });

  it('a manual approval step runs no commands', async () => {
    pipeline.get.mockResolvedValue(doc);
    routes(plugin, [[/^\/plugins\/find\?/, { data: { plugin: row({ name: 'approve', pluginType: 'ManualApprovalStep' }), warnings: [] } }]]);
    const out = await run('inspect_pipeline_step', { pipelineId: PIPELINE_ID, step: 'Build/gate' });
    expect((out.runs as Record<string, unknown>).note).toMatch(/manual approval/);
    // A ManualApprovalStep carries no env, secrets or timeout.
    expect(out.env).toEqual([]);
    expect(out.secretEnv).toEqual([]);
    expect(out.timeoutMinutes).toBeNull();
  });

  it('env the build adds itself: the execution id, a required secret over a same-named env value, the report-upload key; a metadata timeout wins', async () => {
    const withMeta = structuredClone(props) as unknown as { stages: Array<{ steps: Array<Record<string, unknown>> }> };
    withMeta.stages[0]!.steps[0]!.metadata = { 'aws:cdk:pipelines:codebuildstep:timeout': '90' };
    withMeta.stages[0]!.steps[0]!.env = { PB_UPLOAD_SECURITY_REPORTS: 'true' };
    pipeline.get.mockResolvedValue({ data: { pipeline: { ...doc.data.pipeline, props: withMeta } } });
    routes(plugin, [[/^\/plugins\/find\?/, {
      data: { plugin: row({ env: { SONAR_HOST_URL: 'https://sonarcloud.io' }, secrets: [{ name: 'SONAR_HOST_URL', required: true }] }), warnings: [] },
    }]]);
    const out = await run('inspect_pipeline_step', { pipelineId: PIPELINE_ID, step: 'Build/node-build' });
    const env = Object.fromEntries((out.env as Array<Record<string, unknown>>).map((e) => [e.name, e]));
    expect(env.SONAR_HOST_URL).toMatchObject({ setBy: ['plugin', 'secret'], value: null });
    expect(env.PIPELINE_EXECUTION_ID).toMatchObject({ setBy: ['build'], valueFrom: 'build', value: '#{codepipeline.PipelineExecutionId}' });
    expect((out.secretEnv as Array<Record<string, unknown>>).map((s) => s.name)).toEqual(['SONAR_HOST_URL', 'PB_SECURITY_REPORT_KEY']);
    expect(out.timeoutMinutes).toBe(90);
  });

  it('an approved, unexpired exemption of a security step gates its build commands, as synth applies it (third read)', async () => {
    const scanProps = structuredClone(props) as unknown as { stages: Array<{ steps: Array<Record<string, unknown>> }> };
    scanProps.stages[0]!.steps[0] = { plugin: { name: 'trivy' } };
    const scanDoc = { data: { pipeline: { ...doc.data.pipeline, props: scanProps } } };
    const exemption = (over: Record<string, unknown> = {}) => ({
      id: 'ex-1',
      stepKey: 'Build/trivy',
      plugin: 'trivy',
      pluginName: 'trivy',
      pluginVersion: '1.2.0',
      pluginDigest: 'sha256:abc',
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      requestedBy: 'a',
      approvedBy: 'b',
      approval: 'two_person',
      ...over,
    });
    routes(plugin, [[/^\/plugins\/find\?/, { data: { plugin: row({ name: 'trivy', category: 'security', commands: ['trivy fs .'] }), warnings: [] } }]]);

    routes(pipeline, [[/step-exemptions\?active=true$/, { data: { exemptions: [exemption()] } }], [/^\/pipelines\/[^/]+$/, scanDoc]]);
    const out = await run('inspect_pipeline_step', { pipelineId: PIPELINE_ID, step: 'Build/trivy' });
    expect(paths(pipeline)).toEqual([`/pipelines/${PIPELINE_ID}`, `/pipelines/${PIPELINE_ID}/step-exemptions?active=true`]);
    expect(((out.runs as Record<string, unknown>).build as string[]).join('\n')).toMatch(/EXEMPT until/);
    expect(out.exemption).toMatchObject({ id: 'ex-1', applies: true });

    // Granted for another version: synth does not apply it, and neither does the explanation.
    routes(pipeline, [[/step-exemptions\?active=true$/, { data: { exemptions: [exemption({ pluginVersion: '1.0.0' })] } }], [/^\/pipelines\/[^/]+$/, scanDoc]]);
    const stale = await run('inspect_pipeline_step', { pipelineId: PIPELINE_ID, step: 'Build/trivy' });
    expect(((stale.runs as Record<string, unknown>).build as string[]).join('\n')).not.toMatch(/EXEMPT/);
    expect(stale.exemption).toMatchObject({ id: 'ex-1', applies: false, reason: expect.stringMatching(/1\.0\.0/) });

    // An unreadable exemption list is said, not guessed.
    routes(pipeline, [[/step-exemptions/, new DownstreamError('GET -> 403', 403)], [/^\/pipelines\/[^/]+$/, scanDoc]]);
    const unknown = await run('inspect_pipeline_step', { pipelineId: PIPELINE_ID, step: 'Build/trivy' });
    expect(unknown.exemption).toEqual({ unavailable: expect.objectContaining({ kind: 'forbidden' }) });
  });

  it('an unknown step lists the keys; an unresolvable plugin is an unavailable leg; another org\'s pipeline is dropped', async () => {
    pipeline.get.mockResolvedValue(doc);
    const unknown = await run('inspect_pipeline_step', { pipelineId: PIPELINE_ID, step: 'Deploy/x' });
    expect(unknown.unavailable).toMatchObject({ kind: 'not_found' });
    expect(unknown.stepKeys).toEqual(['synth', 'Build/node-build', 'Build/gate']);

    routes(plugin, [[/^\/plugins\/find\?/, new DownstreamError('GET /plugins/find -> 404', 404)]]);
    const unresolved = await run('inspect_pipeline_step', { pipelineId: PIPELINE_ID, step: 'Build/node-build' });
    expect(unresolved.plugin).toEqual({ unavailable: expect.objectContaining({ kind: 'not_found' }) });

    pipeline.get.mockResolvedValue({ data: { pipeline: { ...doc.data.pipeline, orgId: OTHER } } });
    const foreign = await run('inspect_pipeline_step', { pipelineId: PIPELINE_ID }, SYSTEM_ORG_ID);
    expect(foreign.unavailable).toMatchObject({ kind: 'forbidden' });
    expect(foreign.steps).toBeUndefined();
  });

  // T4: the platform's sample pipelines reach every org (list_pipelines / inspect_pipeline show them).
  it('a platform sample pipeline (system org) is read, labelled as the platform\'s', async () => {
    pipeline.get.mockResolvedValue({ data: { pipeline: { ...doc.data.pipeline, orgId: SYSTEM_ORG_ID } } });
    routes(plugin, [[/^\/plugins\/find\?/, { data: { plugin: row(), warnings: [] } }]]);
    const list = await run('inspect_pipeline_step', { pipelineId: PIPELINE_ID });
    expect(list.unavailable).toBeUndefined();
    expect(list.steps).toBeDefined();
    expect(list.owner).toBe('platform');
    const one = await run('inspect_pipeline_step', { pipelineId: PIPELINE_ID, step: 'Build/node-build' });
    expect(one.env).toBeDefined();
  });

  // P1: the env the BUILT step has beyond the plan — the pipeline-wide env and the metadata env doors.
  it('lists the platform-wide env (withheld) and a metadata env door\'s value as the pipeline\'s, winning over the plugin\'s', async () => {
    const withDoors = structuredClone(props) as unknown as { stages: Array<{ steps: Array<Record<string, unknown>> }> };
    withDoors.stages[0]!.steps[0]!.metadata = {
      'aws:cdk:codebuild:buildenvironment:environmentvariables': { NODE_VERSION: { value: '24' }, DB_URL: { value: 'arn:db', type: 'SECRETS_MANAGER' } },
    };
    pipeline.get.mockResolvedValue({ data: { pipeline: { ...doc.data.pipeline, props: withDoors } } });
    routes(plugin, [[/^\/plugins\/find\?/, { data: { plugin: row({ metadata: {} }), warnings: [] } }]]);
    const out = await run('inspect_pipeline_step', { pipelineId: PIPELINE_ID, step: 'Build/node-build' });
    const env = Object.fromEntries((out.env as Array<Record<string, unknown>>).map((e) => [e.name, e]));
    expect(env.PLATFORM_BASE_URL).toMatchObject({ setBy: ['platform'], valueFrom: 'platform', value: null, withheld: expect.stringMatching(/platform/) });
    expect(env.PB_IMAGE_REGISTRY).toMatchObject({ valueFrom: 'platform', when: expect.any(String) });
    expect(env.NODE_VERSION).toMatchObject({ setBy: ['plugin', 'metadata', 'metadata-env'], valueFrom: 'pipeline', value: null });
    expect(env.DB_URL).toBeUndefined();
    expect(out.secretEnv).toEqual(expect.arrayContaining([
      { name: 'DB_URL', injected: true, value: null, from: expect.stringMatching(/aws:cdk:codebuild:buildenvironment:environmentvariables/) },
    ]));
    expect(out.builtAs).toBe('CodeBuildStep');
    expect(modelCopy(out)).not.toContain('arn:db');
  });

  it('a ShellStep names only its own command-replacing keys; a door the build refuses is an unavailable, never a throw', async () => {
    const shellProps = structuredClone(props) as unknown as { global: Record<string, unknown>; stages: Array<{ steps: Array<Record<string, unknown>> }> };
    // The pipeline's global `privileged` alone would make it a CodeBuildStep (build-environment metadata).
    shellProps.global = { REGION: 'eu' };
    shellProps.stages[0]!.steps[0]!.metadata = { 'aws:cdk:pipelines:shellstep:commands': ['x'], 'aws:cdk:pipelines:codebuildstep:commands': ['y'] };
    shellProps.stages[0]!.steps[0]!.timeout = undefined;
    pipeline.get.mockResolvedValue({ data: { pipeline: { ...doc.data.pipeline, props: shellProps } } });
    const shellRow = row({ pluginType: 'ShellStep', buildType: 'metadata_only', secrets: [], timeout: null });
    routes(plugin, [[/^\/plugins\/find\?/, { data: { plugin: shellRow, warnings: [] } }]]);
    // A codebuildstep:* key promotes it: the CodeBuildStep key applies.
    const promoted = await run('inspect_pipeline_step', { pipelineId: PIPELINE_ID, step: 'Build/node-build' });
    expect((promoted.runs as Record<string, unknown>).replacedByMetadata).toEqual(['aws:cdk:pipelines:codebuildstep:commands']);
    shellProps.stages[0]!.steps[0]!.metadata = { 'aws:cdk:pipelines:shellstep:commands': ['x'] };
    const shell = await run('inspect_pipeline_step', { pipelineId: PIPELINE_ID, step: 'Build/node-build' });
    expect(shell.builtAs).toBe('ShellStep');
    expect((shell.runs as Record<string, unknown>).replacedByMetadata).toEqual(['aws:cdk:pipelines:shellstep:commands']);
    expect(shell.timeoutMinutes).toBeNull();

    shellProps.stages[0]!.steps[0]!.metadata = { 'aws:cdk:pipelines:shellstep:env': 'not json' };
    const refused = await run('inspect_pipeline_step', { pipelineId: PIPELINE_ID, step: 'Build/node-build' });
    expect(refused.unavailable).toMatchObject({ kind: 'error', message: expect.stringMatching(/refuse/) });
    expect(modelCopy(refused)).not.toContain('not json');

    // A step field the build cannot run with is refused the same way, never quoted back.
    shellProps.stages[0]!.steps[0]!.metadata = {};
    shellProps.stages[0]!.steps[0]!.failureBehavior = 'IGNORE-ME';
    const badField = await run('inspect_pipeline_step', { pipelineId: PIPELINE_ID, step: 'Build/node-build' });
    expect(badField.unavailable).toMatchObject({ kind: 'error', message: expect.stringMatching(/refuse/) });
    expect(modelCopy(badField)).not.toContain('IGNORE-ME');
  });

  // T9: a cut list says how many it left out.
  it('says how many env rows and metadata overrides it did not show', async () => {
    const big = structuredClone(props) as unknown as { stages: Array<{ steps: Array<Record<string, unknown>> }> };
    big.stages[0]!.steps[0]!.metadata = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`aws:cdk:pipelines:codebuildstep:x${i}`, 'v']));
    pipeline.get.mockResolvedValue({ data: { pipeline: { ...doc.data.pipeline, props: big } } });
    const env = Object.fromEntries(Array.from({ length: 120 }, (_, i) => [`V${i}`, 'v']));
    routes(plugin, [[/^\/plugins\/find\?/, { data: { plugin: row({ env }), warnings: [] } }]]);
    const out = await run('inspect_pipeline_step', { pipelineId: PIPELINE_ID, step: 'Build/node-build' });
    expect((out.env as unknown[]).length).toBe(100);
    expect(out.envNotShown).toBeGreaterThanOrEqual(20);
    expect((out.metadataOverrides as unknown[]).length).toBe(50);
    expect(out.metadataOverridesNotShown).toBeGreaterThanOrEqual(10);
  });

  it('a failing pipeline read is a structured unavailable, never a throw; only GETs anywhere', async () => {
    pipeline.get.mockRejectedValue(new DownstreamError('GET /pipelines/x -> 500', 500));
    const out = await run('inspect_pipeline_step', { pipelineId: PIPELINE_ID, step: 'synth' });
    expect(out.unavailable).toMatchObject({ kind: 'error' });
    expect(pipeline.post).not.toHaveBeenCalled();
    expect(plugin.post).not.toHaveBeenCalled();
  });
});
