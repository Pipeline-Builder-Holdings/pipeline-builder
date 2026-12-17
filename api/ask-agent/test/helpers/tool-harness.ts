// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * One harness for the suites that run EVERY agent tool (forwarded-route-targets,
 * tool-conformance): recording clients bound to each peer service, a caller who
 * is offered every tool, and a valid sample input per tool — synthesised from
 * the tool's own zod schema, so a tool added later is run without anyone
 * writing an input for it (an override exists only where a refinement the
 * schema's JSON form cannot express needs a specific value).
 *
 * The suite must mock `@pipeline-builder/ai-core` with {@link aiCoreWithIdentityTool}
 * (the real module, `tool` as the identity so `inputSchema` is the zod schema)
 * BEFORE importing agent-tools.
 */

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
export const CLIENT_SERVICE = {
  pipeline: 'pipeline',
  plugin: 'plugin',
  platform: 'platform',
  opsCenter: 'ops-center',
  compliance: 'compliance',
  reporting: 'reporting',
  quota: 'quota',
  billing: 'billing',
} as const;

export type ClientName = keyof typeof CLIENT_SERVICE;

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
  askEnabled: true,
  platformModelEnabled: true,
  billingEnabled: true,
  complianceEnabled: true,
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
    orgId: 'org-1',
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
};

/** A code-built secret: env value by a secret-named key, and inline in free text. */
export const SECRET = `s3cr3t${'x'.repeat(24)}`;
/** A value only a passed-through record could carry into the result. */
export const CANARY = 'canary-value-q9';
const CANARY_FIELDS = ['sourceKey', 'sourceSha256', 'readmeHtml', 'email', 'ipAddress', 'userAgent', 'sessionId', 'passwordHash'];
/** Keys a list route nests its rows under, so one universal reply feeds every list read. */
const LIST_KEYS = [
  'rules', 'plugins', 'pipelines', 'templates', 'executions', 'stages', 'actions', 'jobs', 'installs', 'destinations', 'requests',
  'exemptions', 'events', 'entries', 'items', 'releases', 'versions', 'results', 'rows', 'groups', 'categories', 'violations',
  'changeRequests', 'publishRequests', 'publications', 'eligible', 'audit', 'logs', 'usage',
];

/** One row in every shape a tool might read, with secrets and canaries planted. */
function row(i: number, textChars: number): Record<string, unknown> {
  const text = `see password=${SECRET} ${'t'.repeat(textChars)}`;
  return {
    id: `r${i}`,
    name: `row-${i}`,
    pipelineName: `row-${i}`,
    pluginName: `row-${i}`,
    version: '1.0.0',
    orgId: 'org-1',
    organizationId: 'org-1',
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
    props: { env: { DB_PASSWORD: SECRET } },
    ...Object.fromEntries(CANARY_FIELDS.map((f) => [f, CANARY])),
  };
}

/** A reply every read can parse: a row at the top, and `n` rows under every list key. */
export function universalReply(n: number, textChars: number): unknown {
  const rows = Array.from({ length: n }, (_, i) => row(i, textChars));
  return { data: { ...row(0, textChars), ...Object.fromEntries(LIST_KEYS.map((k) => [k, rows])), pagination: { hasMore: false } } };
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
export function sampleInput(name: string, schema: z.ZodType): Record<string, unknown> | null {
  const input = { ...(synth(jsonOf(schema), false) as Record<string, unknown>), ...(SAMPLE_OVERRIDES[name] ?? {}) };
  return schema.safeParse(input).success ? input : null;
}

/** Every valid sample input for `name`: the minimal one, and the one with every optional field set (when it parses). */
export function sampleInputs(name: string, schema: z.ZodType): Array<Record<string, unknown>> {
  const minimal = sampleInput(name, schema);
  const full = { ...(synth(jsonOf(schema), true) as Record<string, unknown>), ...(SAMPLE_OVERRIDES[name] ?? {}) };
  return [...(minimal ? [minimal] : []), ...(schema.safeParse(full).success ? [full] : [])];
}

/** A route-table entry. */
export interface Route { method: string; path: string; permissions?: Array<{ mode: string; permissions: string[] }>; features?: string[] }

/** Whether `route` serves (method, path). */
export function routeMatches(route: Route, method: string, path: string): boolean {
  if (route.method !== method) return false;
  const pattern = new RegExp(`^${route.path.split('/').map((seg) => (seg.startsWith(':') ? '[^/]+' : seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('/')}$`);
  return pattern.test(path.split('?')[0]!);
}
