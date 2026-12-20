// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `exemption list | request | revoke` against a local HTTP server: the routes
 * and bodies they send, the client-side checks that mirror the server's, and
 * `--yes` on the revoke (the CLI never prompts).
 */

import { rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { useTempHome } from './helpers/temp-home.js';

const HOME = useTempHome('pm-step-exemption-');
process.env.CLI_CONFIG_PATH = join(HOME, 'missing-config.yml');

const PIPE = '00000000-0000-4000-8000-000000000001';
const EX = '00000000-0000-4000-8000-0000000000e1';
const view = {
  id: EX,
  pipelineId: PIPE,
  stepKey: 'Security/npm-audit',
  plugin: 'npm-audit',
  pluginName: 'npm-audit',
  pluginVersion: '1.0.5',
  pluginDigest: null,
  reason: 'Fix ships upstream next sprint',
  status: 'pending',
  active: false,
  expiresAt: '2026-12-17T12:00:00.000Z',
  requestedBy: 'u-req',
  requestedAt: '2026-12-10T12:00:00.000Z',
  decidedBy: null,
  decidedAt: null,
  approval: null,
  rejectionReason: null,
  revokedBy: null,
  revokedAt: null,
};

const seen: Array<{ method?: string; url?: string; body?: unknown }> = [];
let server: Server;
beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, ...(raw ? { body: JSON.parse(raw) } : {}) });
      const data = req.method === 'GET' ? { exemptions: [view] } : { exemption: view };
      res.writeHead(req.method === 'POST' ? 201 : 200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, data }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  process.env.PLATFORM_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((r) => server.close(r));
  rmSync(HOME, { recursive: true, force: true });
});

const { stepExemption, buildStepExemptionRequest } = await import('../src/commands/step-exemption.js');
const { setMachineOutput } = await import('../src/utils/output-utils.js');
const { Command } = await import('commander');

const logged: string[] = [];
class ExitError extends Error { constructor(readonly code?: number) { super(`__EXIT_${code}__`); } }

beforeEach(() => {
  seen.length = 0;
  logged.length = 0;
  process.env.PLATFORM_TOKEN = `pb_ses_${'x'.repeat(24)}`;
  for (const m of ['log', 'error', 'warn', 'info'] as const) {
    jest.spyOn(console, m).mockImplementation((...a: unknown[]) => { logged.push(a.map(String).join(' ')); });
  }
  jest.spyOn(process, 'exit').mockImplementation(((c?: number) => { throw new ExitError(c); }) as never);
});

async function run(args: string[]): Promise<number | undefined> {
  const program = new Command();
  program.exitOverride();
  stepExemption(program);
  try {
    await program.parseAsync(['node', 'pm', 'exemption', ...args]);
    return undefined;
  } catch (e) {
    return (e as ExitError).code;
  }
}

describe('exemption request', () => {
  it('POSTs the step, reason and days to the pipeline\'s step-exemptions', async () => {
    expect(await run(['request', '-p', PIPE, '--step', 'Security/npm-audit', '--reason', 'Fix ships upstream next sprint', '--days', '7'])).toBeUndefined();
    expect(seen).toEqual([{ method: 'POST', url: `/api/pipelines/${PIPE}/step-exemptions`, body: { stepKey: 'Security/npm-audit', reason: 'Fix ships upstream next sprint', days: 7 } }]);
    expect(logged.join('\n')).toContain('second person');
  });

  it.each([
    [{ step: 'npm-audit', reason: 'long enough reason', days: '7' }, /--step/],
    [{ step: 'Security/npm-audit', reason: 'short', days: '7' }, /--reason/],
    [{ step: 'Security/npm-audit', reason: 'long enough reason', days: '15' }, /--days/],
    [{ step: 'Security/npm-audit', reason: 'long enough reason', days: '1.5' }, /--days/],
  ])('refuses a bad request before sending it (%#)', (opts, why) => {
    expect(() => buildStepExemptionRequest(opts)).toThrow(why);
  });
});

describe('exemption list', () => {
  it('GETs every exemption, or only the active ones', async () => {
    expect(await run(['list', '-p', PIPE])).toBeUndefined();
    expect(await run(['list', '-p', PIPE, '--active', '--format', 'json'])).toBeUndefined();
    expect(seen.map((s) => s.url)).toEqual([`/api/pipelines/${PIPE}/step-exemptions`, `/api/pipelines/${PIPE}/step-exemptions?active=true`]);
    expect(logged.join('\n')).toContain('Security/npm-audit');
  });
});

describe('exemption list --format', () => {
  afterEach(() => setMachineOutput(false));

  it('prints only the document on stdout for a machine format', async () => {
    const out: string[] = [];
    jest.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { out.push(a.map(String).join(' ')); });
    expect(await run(['list', '-p', PIPE, '--format', 'json'])).toBeUndefined();
    expect(JSON.parse(out.join('\n'))).toEqual([expect.objectContaining({ stepKey: 'Security/npm-audit' })]);
  });

  it('refuses a format it does not know, calling nothing', async () => {
    jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const program = new Command();
    program.exitOverride();
    stepExemption(program);
    await expect(program.parseAsync(['node', 'pm', 'exemption', 'list', '-p', PIPE, '--format', 'xml'])).rejects.toBeDefined();
    expect(seen).toHaveLength(0);
  });
});

describe('exemption revoke', () => {
  it('DELETEs the exemption with --yes', async () => {
    expect(await run(['revoke', '-p', PIPE, '-i', EX, '--yes'])).toBeUndefined();
    expect(seen).toEqual([{ method: 'DELETE', url: `/api/pipelines/${PIPE}/step-exemptions/${EX}` }]);
    expect(logged.join('\n')).toContain('next synth');
  });

  it('refuses without --yes and calls nothing', async () => {
    expect(await run(['revoke', '-p', PIPE, '-i', EX])).toBe(2);
    expect(seen).toHaveLength(0);
  });
});
