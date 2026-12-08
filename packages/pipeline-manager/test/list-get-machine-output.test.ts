// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `pipeline list` / `pipeline get` (and the plugin twins, which share the same
 * runners) with `-f json|yaml|csv` to STDOUT: stdout must carry ONLY the
 * document. The header, filter and pagination blocks, the result summary and
 * the `--show-props` block all went to stdout ahead of the payload, so
 * `pipeline list -f json | jq` failed to parse.
 */

import { rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import YAML from 'yaml';
import { useTempHome } from './helpers/temp-home.js';

const HOME = useTempHome('pm-machine-output-');
process.env.CLI_CONFIG_PATH = join(HOME, 'missing-config.yml');

const PIPELINE = { id: '00000000-0000-4000-8000-000000000001', project: 'web', organization: 'acme', pipelineName: 'acme-web', isActive: true, props: { project: 'web' } };

let server: Server;
beforeAll(async () => {
  server = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(req.url?.startsWith('/api/pipelines?') || req.url === '/api/pipelines'
      ? { success: true, data: { pipelines: [PIPELINE], pagination: { total: 1, hasMore: false } } }
      : { success: true, data: { pipeline: PIPELINE } }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  process.env.PLATFORM_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((r) => server.close(r));
  rmSync(HOME, { recursive: true, force: true });
});

const { Command } = await import('commander');
const { listPipelines } = await import('../src/commands/list-pipelines.js');
const { getPipeline } = await import('../src/commands/get-pipeline.js');
const { setMachineOutput } = await import('../src/utils/output-utils.js');

const stdout: string[] = [];
const stderr: string[] = [];

beforeEach(() => {
  stdout.length = 0;
  stderr.length = 0;
  process.env.PLATFORM_TOKEN = 'x'.repeat(24);
  jest.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { stdout.push(a.map(String).join(' ')); });
  for (const m of ['error', 'warn', 'info'] as const) {
    jest.spyOn(console, m).mockImplementation((...a: unknown[]) => { stderr.push(a.map(String).join(' ')); });
  }
});
afterEach(() => { setMachineOutput(false); });

async function run(args: string[]): Promise<void> {
  const program = new Command();
  program.exitOverride();
  const group = program.command('pipeline');
  listPipelines(group);
  getPipeline(group);
  await program.parseAsync(['node', 'pm', 'pipeline', ...args]);
}

describe('machine formats write only the document to stdout', () => {
  it('pipeline list -f json', async () => {
    await run(['list', '-f', 'json']);
    expect(JSON.parse(stdout.join('\n'))).toEqual([expect.objectContaining({ ID: PIPELINE.id, Project: 'web' })]);
  });

  it('pipeline list -f yaml', async () => {
    await run(['list', '-f', 'yaml']);
    expect(YAML.parse(stdout.join('\n'))).toEqual([expect.objectContaining({ ID: PIPELINE.id })]);
  });

  it('pipeline list -f csv: the header row is the first line', async () => {
    await run(['list', '-f', 'csv']);
    expect(stdout.join('\n').split('\n')[0]).toMatch(/^ID,Project,/);
  });

  it('pipeline get -f json --show-props', async () => {
    await run(['get', '--id', PIPELINE.id, '-f', 'json', '--show-props']);
    expect(JSON.parse(stdout.join('\n'))).toMatchObject({ id: PIPELINE.id, project: 'web' });
  });

  it('a table keeps its chrome on stdout', async () => {
    await run(['list']);
    expect(stdout.join('\n')).toContain('Query Complete');
  });
});
