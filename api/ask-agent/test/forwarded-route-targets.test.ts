// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Every call an agent tool forwards must land on a route the TARGET service
 * actually serves.
 *
 * Each tool client is bound to one service's host (`internal-http.ts`). When a
 * surface moves between services — the operations surface split out of
 * platform into ops-center — a tool that still asks the old host gets a 404 on
 * every call, which the tool reports as "unavailable" and the diagnosis quietly
 * loses a leg. The unit tests cannot see it: they mock each client to answer
 * whatever path it is asked.
 *
 * So this runs every tool that needs no input against recording clients and
 * checks each (client, method, path) against the generated route table of the
 * service that client is bound to — the same table each service's own
 * route-coverage test keeps in step with its code.
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { jest, describe, it, expect } from '@jest/globals';
import type { AnyFn } from '@pipeline-builder/api-core/testing';
import { stubModule } from '@pipeline-builder/api-core/testing';

jest.unstable_mockModule('@pipeline-builder/ai-core', () => stubModule('@pipeline-builder/ai-core', {
  tool: (def: unknown) => def,
}));

const { buildAgentTools } = await import('../src/services/agent-tools.js');

const here = dirname(fileURLToPath(import.meta.url));
const tableDir = resolve(here, '../../../frontend/src/generated/route-table');

type Route = { method: string; path: string };
function servedBy(service: string): Route[] {
  return JSON.parse(readFileSync(resolve(tableDir, `${service}.json`), 'utf8')) as Route[];
}
function routeMatches(route: Route, method: string, path: string): boolean {
  if (route.method !== method) return false;
  const pattern = new RegExp(`^${route.path.split('/').map((seg) => (seg.startsWith(':') ? '[^/]+' : seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('/')}$`);
  return pattern.test(path.split('?')[0]);
}

/** Which service's host each tool client is bound to (internal-http.ts). */
const CLIENT_SERVICE = {
  pipeline: 'pipeline',
  plugin: 'plugin',
  platform: 'platform',
  opsCenter: 'ops-center',
  compliance: 'compliance',
  reporting: 'reporting',
  quota: 'quota',
} as const;

type ClientName = keyof typeof CLIENT_SERVICE;
const calls: Array<{ client: ClientName; method: string; path: string }> = [];
const recording = (client: ClientName) => ({
  get: jest.fn<AnyFn>(async (path: string) => { calls.push({ client, method: 'GET', path }); return { data: {} }; }),
  post: jest.fn<AnyFn>(async (path: string) => { calls.push({ client, method: 'POST', path }); return { data: {} }; }),
});

describe('forwarded tool calls reach a served route', () => {
  it('asks each service only for routes that service serves', async () => {
    const clients = Object.fromEntries(Object.keys(CLIENT_SERVICE).map((name) => [name, recording(name as ClientName)])) as unknown as Record<ClientName, never>;
    const tools = buildAgentTools({
      index: { size: 0, search: () => [] } as never,
      ...clients,
      emailStatus: async () => 'enabled',
      selection: () => ({ model: { id: 'm' }, provider: 'anthropic', modelId: 'm', keySource: 'platform' }) as never,
      defaults: {},
      orgId: 'o',
      chargeAiCall: async () => null,
      generations: { claim: () => false, delegated: () => undefined },
      maxOutputTokens: 16,
      onRefusedFields: () => undefined,
      holdsPermission: () => true,
    }) as unknown as Record<string, { execute: (i: unknown, o: unknown) => Promise<unknown>; inputSchema: { safeParse: (v: unknown) => { success: boolean } } }>;

    const ran: string[] = [];
    for (const [name, entry] of Object.entries(tools)) {
      if (!entry.inputSchema.safeParse({}).success) continue;
      ran.push(name);
      await entry.execute({}, {}).catch(() => undefined);
    }
    // The tool this guards first: its alert-destination leg moved to ops-center.
    expect(ran).toContain('diagnose_notifications');
    expect(calls.length).toBeGreaterThan(0);

    const tables = new Map<string, Route[]>();
    const unserved = calls.filter(({ client, method, path }) => {
      const service = CLIENT_SERVICE[client];
      if (!tables.has(service)) tables.set(service, servedBy(service));
      return !tables.get(service)!.some((r) => routeMatches(r, method, path));
    }).map(({ client, method, path }) => `${client} ${method} ${path}`);
    expect(unserved).toEqual([]);
  });
});
