// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Every call an agent tool forwards must land on a route the TARGET service
 * actually serves — and the set of those routes is pinned for the deploy.
 *
 * Each tool client is bound to one service's host (`internal-http.ts`). When a
 * surface moves between services — the operations surface split out of
 * platform into ops-center — a tool that still asks the old host gets a 404 on
 * every call, which the tool reports as "unavailable" and the diagnosis quietly
 * loses a leg. The unit tests cannot see it: they mock each client to answer
 * whatever path it is asked.
 *
 * So this runs EVERY tool (with a sample input synthesised from its own schema)
 * against recording clients — once answered with empty bodies and once with
 * populated ones, so a leg a tool only reads once an earlier read found rows is
 * recorded too — plus the turn's own caller-token read (the instance switches,
 * platform `/config`), and checks each (client, method, path) against the
 * generated route table of the service that client is bound to — the same table
 * each service's own route-coverage test keeps in step with its code.
 *
 * The (service, method, route) set is then held EQUAL to the committed
 * manifest test/deploy-contracts/fixtures/ask-agent-forwarded-routes.json,
 * which the deploy contract `ask-agent-reachability.test.ts` checks against the
 * mesh policy of every target (rule R1/G1: a route Ask calls must be reachable
 * from sa/ask-agent). A new call therefore cannot ship without the deploy side
 * seeing it. Regenerate with `UPDATE_ASK_ROUTES=1 npx jest test/forwarded-route-targets.test.ts`.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { jest, describe, it, expect } from '@jest/globals';

import { aiCoreWithIdentityTool, harnessDeps, recordingClients, routeMatches, sampleInputs, universalReply, type RecordedCall, type Route, type ToolEntry } from './helpers/tool-harness.js';

jest.unstable_mockModule('@pipeline-builder/ai-core', aiCoreWithIdentityTool);

const { buildAgentTools } = await import('../src/services/agent-tools.js');
const { readServiceSwitches, resetServiceSwitches } = await import('../src/services/caller-profile.js');

const here = dirname(fileURLToPath(import.meta.url));
const tableDir = resolve(here, '../../../frontend/src/generated/route-table');
const MANIFEST = resolve(here, '../../../test/deploy-contracts/fixtures/ask-agent-forwarded-routes.json');

const tables = new Map<string, Route[]>();
function servedBy(service: string): Route[] {
  if (!tables.has(service)) tables.set(service, JSON.parse(readFileSync(resolve(tableDir, `${service}.json`), 'utf8')) as Route[]);
  return tables.get(service)!;
}

/** The most specific served route for a call (fewest `:params`), or undefined. */
function routeOf(call: RecordedCall): Route | undefined {
  return servedBy(call.service)
    .filter((r) => routeMatches(r, call.method, call.path))
    .sort((a, b) => (a.path.match(/:/g)?.length ?? 0) - (b.path.match(/:/g)?.length ?? 0))[0];
}

/** What the peers answer: empty bodies, then rows under every list key. */
const REPLIES: readonly unknown[] = [{ data: {} }, universalReply(2, 10)];

/**
 * Run every tool with each of its sample inputs (minimal, every option set)
 * against each of {@link REPLIES}, and the turn's own `/config` read; every
 * call forwarded on the caller's token is recorded.
 */
async function runEveryTool(): Promise<{ calls: RecordedCall[]; ran: string[]; noInput: string[] }> {
  const calls: RecordedCall[] = [];
  const ran = new Set<string>();
  const noInput = new Set<string>();
  for (const reply of REPLIES) {
    const clients = recordingClients(calls, () => async () => reply);
    resetServiceSwitches();
    await readServiceSwitches(clients.platform as never);
    const tools = buildAgentTools(harnessDeps(clients) as never) as unknown as Record<string, ToolEntry>;
    for (const [name, entry] of Object.entries(tools)) {
      const inputs = sampleInputs(name, entry.inputSchema);
      if (inputs.length === 0) { noInput.add(name); continue; }
      ran.add(name);
      for (const input of inputs) await entry.execute(input, {}).catch(() => undefined);
    }
  }
  return { calls, ran: [...ran], noInput: [...noInput] };
}

describe('forwarded tool calls reach a served route', () => {
  it('runs every tool (each schema yields a sample input)', async () => {
    const { ran, noInput } = await runEveryTool();
    expect(noInput).toEqual([]);
    // The tool this guards first: its alert-destination leg moved to ops-center.
    expect(ran).toContain('diagnose_notifications');
  });

  it('records the turn\'s own caller-token read too (the instance switches)', async () => {
    const { calls } = await runEveryTool();
    expect(calls).toContainEqual({ client: 'platform', service: 'platform', method: 'GET', path: '/config' });
  });

  it('asks each service only for routes that service serves', async () => {
    const { calls } = await runEveryTool();
    expect(calls.length).toBeGreaterThan(0);
    const unserved = calls.filter((c) => !routeOf(c)).map((c) => `${c.client} ${c.method} ${c.path}`);
    expect(unserved).toEqual([]);
  });

  it('the (service, method, route) set equals the deploy manifest the reachability contract checks', async () => {
    const { calls } = await runEveryTool();
    const recorded = [...new Set(calls.map((c) => {
      const route = routeOf(c);
      return route ? JSON.stringify({ service: c.service, method: c.method, path: route.path }) : null;
    }).filter((x): x is string => x !== null))].map((s) => JSON.parse(s) as { service: string; method: string; path: string })
      .sort((a, b) => `${a.service} ${a.path} ${a.method}`.localeCompare(`${b.service} ${b.path} ${b.method}`));
    if (process.env.UPDATE_ASK_ROUTES === '1') writeFileSync(MANIFEST, `${JSON.stringify(recorded, null, 2)}\n`);
    const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8')) as unknown;
    expect(recorded).toEqual(manifest);
  });
});
