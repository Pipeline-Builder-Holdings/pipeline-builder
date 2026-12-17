// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * One harness for the suites that run EVERY agent tool (forwarded-route-targets,
 * tool-conformance): recording clients bound to each peer service, a caller who
 * is offered every tool, and valid sample inputs per tool — synthesised from
 * the tool's own zod schema, so a tool added later is run without anyone
 * writing an input for it (an override exists only where a refinement the
 * schema's JSON form cannot express needs a specific value, and an extra input
 * only where a branch an either-or input switches on would otherwise never run).
 *
 * The suite must mock `@pipeline-builder/ai-core` with {@link aiCoreWithIdentityTool}
 * (the real module, `tool` as the identity so `inputSchema` is the zod schema)
 * BEFORE importing agent-tools.
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { jest } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { stubModule } from '@pipeline-builder/api-core/testing';
import { z } from 'zod';

/**
 * The REAL ai-core, with `tool` as the identity. Resolved here (a static import
 * of the suite, evaluated before its `await import(SUT)`), like mock-api-core.
 */
const actualAiCore = jest.requireActual('@pipeline-builder/ai-core') as Record<string, unknown>;
export const aiCoreWithIdentityTool = () => stubModule('@pipeline-builder/ai-core', { ...actualAiCore, tool: (def: unknown) => def });

/** Which service's host each tool client is bound to (internal-http.ts). */
const CLIENT_SERVICE = {
  pipeline: 'pipeline',
  plugin: 'plugin',
  platform: 'platform',
  opsCenter: 'ops-center',
  compliance: 'compliance',
  reporting: 'reporting',
  quota: 'quota',
  billing: 'billing',
} as const;

type ClientName = keyof typeof CLIENT_SERVICE;

/** One forwarded call a tool made. */
export interface RecordedCall { client: ClientName; service: string; method: 'GET' | 'POST'; path: string }

/** What a recording client answers: a value, or a rejection. */
export type Answer = (call: RecordedCall) => Promise<unknown>;

/** A caller who is offered every tool. */
export const FULL_PROFILE = {
  role: 'owner',
  tier: 'enterprise',
  features: [],
  permissions: [],
  isSuperAdmin: true,
  servicesKnown: true,
  billingEnabled: true,
  emailEnabled: true,
} as const;

/** The tool entry as the suites see it (ai-core's `tool` mocked as identity). */
export interface ToolEntry {
  description: string;
  inputSchema: z.ZodType;
  execute: (input: unknown, opts: unknown) => Promise<unknown>;
  toModelOutput?: (o: { output: unknown }) => { type: string; value: unknown };
}

/** Recording clients for every peer, all answering through `answer`. */
export function recordingClients(calls: RecordedCall[], answer: () => Answer) {
  const one = (client: ClientName) => {
    const rec = (method: 'GET' | 'POST') => jest.fn<AnyFn>(async (path: string) => {
      const call: RecordedCall = { client, service: CLIENT_SERVICE[client], method, path: String(path) };
      calls.push(call);
      return answer()(call);
    });
    return { get: rec('GET'), post: rec('POST') };
  };
  return Object.fromEntries((Object.keys(CLIENT_SERVICE) as ClientName[]).map((n) => [n, one(n)])) as unknown as Record<ClientName, { get: AnyFn; post: AnyFn }>;
}

/** The deps every harness build uses (clients + the full-access caller). */
export function harnessDeps(clients: Record<ClientName, unknown>, profile: unknown = FULL_PROFILE): Record<string, unknown> {
  return {
    index: { size: 1, search: () => [{ doc: { id: 'a.md#x', title: 'A', url: 'docs/a', text: 'A doc.' }, score: 1 }] },
    ...clients,
    profile,
    emailStatus: async () => 'enabled',
    selection: () => ({ model: { id: 'm' }, provider: 'anthropic', modelId: 'm', keySource: 'platform' }),
    defaults: {},
    orgId: OWN_ORG,
    // In-process generations decline (no slot); delegated ones are claimed, so
    // their forwarded /generate call is recorded too.
    chargeAiCall: async () => null,
    generations: { claim: () => true, delegated: () => undefined },
    maxOutputTokens: 16,
    onRefusedFields: () => undefined,
    holdsPermission: () => true,
  };
}

/**
 * Inputs a refinement needs that the schema's JSON form cannot say (a URL, an
 * either-or). Keyed by tool; merged over the synthesised input.
 */
const SAMPLE_OVERRIDES: Readonly<Record<string, Record<string, unknown>>> = {
  propose_pipeline_from_repo: { gitUrl: 'https://github.com/acme/app' },
  propose_plugin_from_repo: { gitUrl: 'https://github.com/acme/app' },
  // Either a code or a message.
  explain_error: { code: 'QUOTA_EXCEEDED' },
  // An IANA timezone (any other string is declined before a read).
  propose_report: { timezone: 'Europe/Berlin' },
};

/**
 * Inputs run IN ADDITION to the minimal and every-option ones, each merged over
 * the minimal input: the branches an either-or input switches on, which neither
 * of those reaches (the every-option input takes the id branch, so a by-name
 * read never runs). Their legs then reach the route manifest and every R1-R7
 * check. An extra that no longer parses fails the suite rather than being skipped.
 */
const SAMPLE_EXTRA_INPUTS: Readonly<Record<string, ReadonlyArray<Record<string, unknown>>>> = {
  // By name: the org-resolved read (`/plugins/find`); then pinned to a catalog listing.
  inspect_plugin: [{ name: 'row-0' }, { name: 'row-0', publisher: 'acme', version: '1.0.0' }],
  // One synth step and one stage step (the fixture pipeline's props carry both):
  // the plugin lookup and, for a stage step, its active scan-step exemptions.
  inspect_pipeline_step: [{ pipelineId: 'p1', step: 'synth' }, { pipelineId: 'p1', step: 'Build/row-1' }],
  // The "plan" topic: the plan catalog plus billing's plan preview (billing on, known, for FULL_PROFILE).
  explain_capability: [{ topic: 'Enterprise plan' }],
  // Every read leg: named recipients (a draft that resolves them), a projects
  // scope (the pipeline read), both at once (all three reads), a rollup, and a
  // name an existing report has.
  propose_report: [
    { recipients: ['row-0'] },
    { scope: { kind: 'projects', names: ['row-0'] } },
    { recipients: ['row-0'], scope: { kind: 'projects', names: ['row-0'] } },
    { scope: { kind: 'rollup' } },
    { name: 'row-0' },
  ],
  // A named report: the definitions read, then its runs.
  list_reports: [{ report: 'row-0' }],
  // A named report's latest published run (definitions, runs, digest), a run named
  // by id (the same three), and one named by period label.
  explain_report_run: [{ report: 'row-0' }, { report: 'row-0', run: 'r1' }, { report: 'row-0', run: 'row-1' }],
  // An edit of a named report, through every read leg: the definitions alone (a
  // rename, a pause), the recipients (an add and a remove), the pipelines (a projects
  // scope), and all three at once.
  propose_report_edit: [
    { report: 'row-0', changes: { name: 'Renamed' } },
    { report: 'row-0', changes: { active: false } },
    { report: 'row-0', changes: { recipients: { add: ['row-1'], remove: ['row-0'] } } },
    { report: 'row-0', changes: { scope: { kind: 'projects', names: ['row-1'] } } },
    { report: 'row-0', changes: { recipients: { add: ['row-2'] }, scope: { kind: 'projects', names: ['row-1'] }, cadence: 'monthly' } },
  ],
};

/** A code-built secret: env value by a secret-named key, and inline in free text. */
export const SECRET = `s3cr3t${'x'.repeat(24)}`;
/** A value only a passed-through record could carry into the result. */
export const CANARY = 'canary-value-q9';
const CANARY_FIELDS = ['sourceKey', 'sourceSha256', 'readmeHtml', 'email', 'ipAddress', 'userAgent', 'sessionId', 'passwordHash'];
/**
 * The canary a NESTED object carries: one field is enough (the check looks for the
 * value), and the large fixture's whole reply is already near a string's size limit.
 */
const nestedCanary = (): Record<string, string> => ({ sourceKey: CANARY });

/** The org every fixture row belongs to: the caller's (harnessDeps' `orgId`). */
const OWN_ORG = 'org-1';
/** Another tenant (not the caller's org, its parent or the system org). */
export const FOREIGN_ORG = 'org-foreign';
/** The name a FOREIGN row carries: an own-org tool's result must never hold it. */
export const FOREIGN_CANARY = 'foreign-row-q7';
/** Keys a list route nests its rows under, so one universal reply feeds every list read. */
const LIST_KEYS = [
  'rules', 'plugins', 'pipelines', 'templates', 'executions', 'stages', 'actions', 'jobs', 'installs', 'destinations', 'requests',
  'exemptions', 'events', 'entries', 'items', 'releases', 'versions', 'results', 'rows', 'groups', 'categories', 'violations',
  'changeRequests', 'publishRequests', 'publications', 'eligible', 'audit', 'logs', 'usage',
];
/**
 * The stakeholder-report reads' list keys: their rows are a {@link reportRow}
 * (a definition, a recipient, a run), whose fields a {@link row} lacks.
 */
const REPORT_LIST_KEYS = ['definitions', 'recipients', 'runs'];

/**
 * One row in every shape a tool might read, with secrets and canaries planted —
 * at the top AND inside every nested object a tool might pass through (an
 * upgrade, a block, a pending change, a toolchain, a scan, a publisher, a
 * listing, a registration, an effective/canary release, each warning), so a
 * nested record handed on whole is caught like a top-level one.
 *
 * `orgId`: the org the row belongs to; a FOREIGN row is named {@link FOREIGN_CANARY}.
 */
function row(i: number, textChars: number, orgId: string = OWN_ORG): Record<string, unknown> {
  const text = `see password=${SECRET} ${'t'.repeat(textChars)}`;
  // Nested free text stays short: the large fixture is already near a string's size limit.
  const shortText = `see password=${SECRET}`;
  const name = orgId === OWN_ORG ? `row-${i}` : `${FOREIGN_CANARY}-${i}`;
  return {
    id: `r${i}`,
    name,
    pipelineName: name,
    // A pipeline's project, so a projects-scoped report draft resolves it.
    project: name,
    pluginName: name,
    version: '1.0.0',
    orgId,
    organizationId: orgId,
    description: text,
    message: text,
    note: text,
    notes: text,
    reason: text,
    decisionNote: text,
    error: text,
    details: { info: text, token: SECRET },
    changelog: text,
    releaseNotes: text,
    commands: [`echo ${text}`],
    installCommands: [],
    dockerfile: `ENV API_TOKEN=${SECRET}`,
    env: { API_TOKEN: SECRET, PLAIN: 'v' },
    // A pipeline document: one synth step and one stage step, so a tool that
    // walks the steps (inspect_pipeline_step) runs its per-step legs.
    props: {
      env: { DB_PASSWORD: SECRET },
      synth: { plugin: { name: 'row-0' } },
      stages: [{ stageName: 'Build', steps: [{ plugin: { name: 'row-1' } }] }],
    },
    upgrade: { version: '1.1.0', ...nestedCanary() },
    blocked: { reason: 'advisory', message: shortText, ...nestedCanary() },
    pendingChange: { requestedAt: '2026-01-01T00:00:00.000Z', ...nestedCanary() },
    toolchain: { releaseVersion: '1.0.0', ...nestedCanary() },
    scan: { scannedAt: '2026-01-01T00:00:00.000Z', ...nestedCanary() },
    publisher: { handle: 'acme', ...nestedCanary() },
    listing: { name, version: '1.0.0', ...nestedCanary() },
    registration: { status: 'registered', ...nestedCanary() },
    effective: { releaseVersion: '1.0.0', ...nestedCanary() },
    canary: { releaseVersion: '1.0.0', ...nestedCanary() },
    warnings: [{ code: 'X', message: shortText, ...nestedCanary() }],
    ...Object.fromEntries(CANARY_FIELDS.map((f) => [f, CANARY])),
  };
}

/**
 * A stakeholder report row (a definition, a recipient or a run), secrets and
 * canaries planted at the top and in each nested object: a recipient's display
 * name and deliverability, a definition's scope, a run's notes, AI draft and
 * delivery. Its free text is as long as a {@link row}'s.
 */
function reportRow(i: number, textChars: number, orgId: string): Record<string, unknown> {
  const text = `see password=${SECRET} ${'t'.repeat(textChars)}`;
  const shortText = `see password=${SECRET}`;
  const name = orgId === OWN_ORG ? `row-${i}` : `${FOREIGN_CANARY}-${i}`;
  return {
    id: `r${i}`,
    name,
    orgId,
    displayName: name,
    verified: true,
    deliverable: true,
    periodLabel: name,
    // A published run no newer version replaced, so a default run is chosen.
    status: 'published',
    supersededBy: null,
    leadNotes: text,
    failureReason: text,
    aiDraft: { text, ...nestedCanary() },
    delivery: { state: 'delivered', notes: [shortText], ...nestedCanary() },
    scope: { kind: 'projects', projects: [name], ...nestedCanary() },
    // A definition's stored settings, so an edit of it is drafted (and its result
    // held to every check), with one recipient id no longer on the list.
    template: 'weekly_delivery',
    cadence: 'weekly',
    sections: ['success_rate'],
    timezone: 'UTC',
    weekStart: 'monday',
    isActive: true,
    autoSend: false,
    aiProvider: CANARY,
    recipients: ['r0', 'r-gone'],
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...Object.fromEntries(CANARY_FIELDS.map((f) => [f, CANARY])),
  };
}

/**
 * A run digest (reporting's `GET /runs/:id/digest`) for the fixture's first report
 * and run (`r0`; a named run other than `r0` is then refused as not this report's),
 * with every section the catalog has, secrets and canaries planted in the fields
 * the route must never send, so the tool's allowlist is what keeps them out.
 */
function runDigest(n: number, textChars: number): Record<string, unknown> {
  const text = `see password=${SECRET} ${'t'.repeat(textChars)}`;
  const ids = ['success_rate', 'execution_count', 'dora', 'dora_trend', 'errors', 'duration'];
  return {
    runId: 'r0',
    definitionId: 'r0',
    periodLabel: 'row-0',
    version: 1,
    status: 'published',
    publishedAt: '2026-01-01T00:00:00.000Z',
    supersededBy: 'r1',
    sections: Array.from({ length: Math.max(n, 1) }, (_, i) => ({
      id: ids[i % ids.length],
      state: ['ok', 'ok', 'ok', 'locked', 'failed', 'ok'][i % ids.length],
      requiresFeature: 'advanced_reporting',
      headline: { label: 'Total', value: i, unit: '%' },
      change: { absolute: i, percent: i % 2 ? null : i, direction: ['up', 'down', 'flat', 'unknown'][i % 4] },
      sampleSize: i,
      sample: ['ok', 'low', 'insufficient'][i % 3],
      notes: ['low_sample', 'missing_deploy_tag', 'rule_unavailable'],
      title: text,
      current: [{ pipelineName: text }],
      message: text,
      ...nestedCanary(),
    })),
    notes: ['missing_commit_data'],
    failureReason: text,
    leadNotes: text,
    ...Object.fromEntries(CANARY_FIELDS.map((f) => [f, CANARY])),
  };
}

/**
 * A reply every read can parse: a row at the top, and `n` rows under every list
 * key — all belonging to `orgId` (the caller's org unless told otherwise).
 */
export function universalReply(n: number, textChars: number, orgId: string = OWN_ORG): unknown {
  const rows = Array.from({ length: n }, (_, i) => row(i, textChars, orgId));
  const reportRows = Array.from({ length: n }, (_, i) => reportRow(i, textChars, orgId));
  return {
    data: {
      ...row(0, textChars, orgId),
      ...Object.fromEntries(LIST_KEYS.map((k) => [k, rows])),
      ...Object.fromEntries(REPORT_LIST_KEYS.map((k) => [k, reportRows])),
      digest: runDigest(n, textChars),
      pagination: { hasMore: false },
    },
  };
}

type Json = Record<string, unknown>;

/**
 * A value that satisfies one JSON-schema node (zod's own JSON form). `full`:
 * every optional property set too (and one array item), so the legs an
 * optional input switches on are run as well.
 */
function synth(node: Json, full: boolean): unknown {
  if ('const' in node) return node.const;
  if (Array.isArray(node.enum)) return node.enum[0];
  const branches = (node.anyOf ?? node.oneOf) as Json[] | undefined;
  if (branches?.length) return synth(branches.find((b) => b.type !== 'null') ?? branches[0]!, full);
  if (Array.isArray(node.allOf) && node.allOf.length) return synth(node.allOf[0] as Json, full);
  switch (node.type) {
    case 'object': {
      const props = (node.properties ?? {}) as Record<string, Json>;
      const keys = full ? Object.keys(props) : (node.required ?? []) as string[];
      return Object.fromEntries(keys.map((k) => [k, synth(props[k] ?? {}, full)]));
    }
    case 'array': {
      const n = Math.max(Number(node.minItems ?? 0), full ? 1 : 0);
      return Array.from({ length: n }, () => synth((node.items ?? {}) as Json, full));
    }
    case 'integer':
    case 'number': return Number(node.minimum ?? node.exclusiveMinimum ?? 1);
    case 'boolean': return false;
    case 'string': {
      if (node.format === 'uuid') return '00000000-0000-4000-8000-000000000001';
      if (node.format === 'date-time') return '2026-01-01T00:00:00.000Z';
      if (node.format === 'uri' || node.format === 'url') return 'https://example.com/x';
      const min = Number(node.minLength ?? 1);
      const candidates = ['p1', 'QUOTA_EXCEEDED', 'abc', 'a'].map((c) => c.padEnd(Math.max(c.length, min), 'x'));
      const pattern = typeof node.pattern === 'string' ? new RegExp(node.pattern) : null;
      return candidates.find((c) => !pattern || pattern.test(c)) ?? candidates[0];
    }
    default: return 'p1';
  }
}

function jsonOf(schema: z.ZodType): Json {
  try {
    return z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as Json;
  } catch {
    return { type: 'object' };
  }
}

/** The minimal valid input for `name` (required fields only), or null when none could be made (the suite reports it). */
function sampleInput(name: string, schema: z.ZodType): Record<string, unknown> | null {
  const input = { ...(synth(jsonOf(schema), false) as Record<string, unknown>), ...(SAMPLE_OVERRIDES[name] ?? {}) };
  return schema.safeParse(input).success ? input : null;
}

/**
 * Every valid sample input for `name`: the minimal one, the one with every
 * optional field set (when it parses), and its {@link SAMPLE_EXTRA_INPUTS}.
 */
export function sampleInputs(name: string, schema: z.ZodType): Array<Record<string, unknown>> {
  const minimal = sampleInput(name, schema);
  const full = { ...(synth(jsonOf(schema), true) as Record<string, unknown>), ...(SAMPLE_OVERRIDES[name] ?? {}) };
  const extras = (SAMPLE_EXTRA_INPUTS[name] ?? []).map((extra) => {
    const input = { ...(minimal ?? {}), ...extra };
    if (!schema.safeParse(input).success) throw new Error(`tool-harness: the extra sample input ${JSON.stringify(extra)} no longer parses for ${name}`);
    return input;
  });
  return [...(minimal ? [minimal] : []), ...(schema.safeParse(full).success ? [full] : []), ...extras];
}

/** Every tool name {@link SAMPLE_EXTRA_INPUTS} names (the suites hold each to a built tool). */
export const EXTRA_INPUT_TOOLS: readonly string[] = Object.keys(SAMPLE_EXTRA_INPUTS);

/** A route-table entry. */
export interface Route { method: string; path: string; permissions?: Array<{ mode: string; permissions: string[] }>; features?: string[] }

/** Whether `route` serves (method, path). */
function routeMatches(route: Route, method: string, path: string): boolean {
  if (route.method !== method) return false;
  const pattern = new RegExp(`^${route.path.split('/').map((seg) => (seg.startsWith(':') ? '[^/]+' : seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('/')}$`);
  return pattern.test(path.split('?')[0]!);
}

/** The generated route tables, one per service (frontend/src/generated/route-table). */
const TABLE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../frontend/src/generated/route-table');
const tables = new Map<string, Route[]>();

/** Every route `service` serves, from its generated route table. */
function servedBy(service: string): Route[] {
  if (!tables.has(service)) tables.set(service, JSON.parse(readFileSync(resolve(TABLE_DIR, `${service}.json`), 'utf8')) as Route[]);
  return tables.get(service)!;
}

/** The most specific route the call's service serves for it (fewest `:params`), or undefined when none does. */
export function routeOf(call: Pick<RecordedCall, 'service' | 'method' | 'path'>): Route | undefined {
  return servedBy(call.service)
    .filter((r) => routeMatches(r, call.method, call.path))
    .sort((a, b) => (a.path.match(/:/g)?.length ?? 0) - (b.path.match(/:/g)?.length ?? 0))[0];
}
