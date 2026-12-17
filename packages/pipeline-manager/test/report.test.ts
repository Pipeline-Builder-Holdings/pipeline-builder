// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `pipeline-manager report …` against a local HTTP server standing in for the
 * reporting service: the envelope unwrap, the shape of what each verb sends,
 * `--json` (the unwrapped data, alone on stdout), the bounds the CLI checks
 * itself, and `report pdf`'s file handling — the server's file name comes from
 * a title other members can edit, so it is made safe and never clobbers.
 */

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { REPORT_CADENCES, REPORT_DEFINITION_LIMITS, REPORT_SCOPE_KINDS, REPORT_SECTION_IDS, REPORT_SHARE_LINK_TTL_DAYS, REPORT_TEMPLATE_IDS, REPORT_TEMPLATES } from '@pipeline-builder/api-core';
import { useTempHome } from './helpers/temp-home.js';

const HOME = useTempHome('pm-report-');
process.env.CLI_CONFIG_PATH = join(HOME, 'missing-config.yml');

type Handler = (req: IncomingMessage, body: string, res: ServerResponse) => void;
let handler: Handler = (_req, _body, res) => { res.end('{}'); };
const seen: Array<{ method?: string; url?: string; body: string }> = [];
let server: Server;
let baseUrl = '';
const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
};
const ok = (data: unknown) => ({ success: true, data });

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => { seen.push({ method: req.method, url: req.url, body }); handler(req, body, res); });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.PLATFORM_BASE_URL = baseUrl;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  rmSync(HOME, { recursive: true, force: true });
});

const { Command } = await import('commander');
const reportModule = await import('../src/commands/report.js');
const { report } = reportModule;

const stdout: string[] = [];
const stderr: string[] = [];
let cwd: string;
const realCwd = process.cwd();
class ExitError extends Error { constructor(readonly code?: number) { super(`__EXIT_${code}__`); } }

beforeEach(() => {
  seen.length = 0;
  stdout.length = 0;
  stderr.length = 0;
  process.env.PLATFORM_TOKEN = 'tok-report';
  cwd = mkdtempSync(join(os.tmpdir(), 'pm-report-cwd-'));
  process.chdir(cwd);
  jest.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { stdout.push(a.map(String).join(' ')); });
  jest.spyOn(console, 'info').mockImplementation((...a: unknown[]) => { stdout.push(a.map(String).join(' ')); });
  for (const m of ['error', 'warn'] as const) jest.spyOn(console, m).mockImplementation((...a: unknown[]) => { stderr.push(a.map(String).join(' ')); });
  jest.spyOn(process, 'exit').mockImplementation(((c?: number) => { throw new ExitError(c); }) as never);
});
afterEach(() => {
  process.chdir(realCwd);
  rmSync(cwd, { recursive: true, force: true });
});

async function cli(...args: string[]): Promise<unknown> {
  const program = new Command();
  program.exitOverride();
  program.option('--debug');
  report(program);
  try {
    await program.parseAsync(['node', 'pm', 'report', ...args]);
    return undefined;
  } catch (e) {
    return e;
  }
}
const all = () => [...stdout, ...stderr].join('\n');
const definition = { id: 'd-1', name: 'Weekly', template: 'weekly_delivery', cadence: 'weekly', timezone: 'UTC', weekStart: 'monday', isActive: true, recipients: ['r-1'], autoSend: false };

describe('envelope unwrap', () => {
  it('fails with the server\'s own message on success:false', async () => {
    handler = (_req, _body, res) => json(res, 200, { success: false, message: 'feature not enabled' });
    expect(await cli('list')).toBeInstanceOf(ExitError);
    expect(all()).toContain('feature not enabled');
  });

  it('fails when the envelope carries no data', () => {
    expect(() => reportModule.unwrap({ success: true }, 'runs')).toThrow('The server returned no runs');
  });
});

describe('--json', () => {
  it('prints only the unwrapped data for list, create, run, publish and link', async () => {
    const answers: Record<string, unknown> = {
      'GET /api/reports/stakeholder/definitions': { definitions: [definition] },
      'POST /api/reports/stakeholder/definitions': { definition },
      'POST /api/reports/stakeholder/definitions/d-1/runs': { run: { id: 'run-1', periodLabel: '2026-W50', version: 1, status: 'draft' } },
      'POST /api/reports/stakeholder/runs/run-1/publish': { run: { id: 'run-1', periodLabel: '2026-W50', version: 1, status: 'published' } },
      'POST /api/reports/stakeholder/runs/run-1/links': { url: 'https://x/s/abc', expiresAt: '2027-01-01T00:00:00Z' },
    };
    handler = (req, _body, res) => json(res, 200, ok(answers[`${req.method} ${req.url}`]));
    for (const [args, key] of [
      [['list'], 'GET /api/reports/stakeholder/definitions'],
      [['create', '-n', 'Weekly'], 'POST /api/reports/stakeholder/definitions'],
      [['run', '-i', 'd-1'], 'POST /api/reports/stakeholder/definitions/d-1/runs'],
      [['publish', '-r', 'run-1'], 'POST /api/reports/stakeholder/runs/run-1/publish'],
      [['link', '-r', 'run-1'], 'POST /api/reports/stakeholder/runs/run-1/links'],
    ] as Array<[string[], string]>) {
      stdout.length = 0;
      expect(await cli(...args, '--json')).toBeUndefined();
      expect(JSON.parse(stdout.join('\n'))).toEqual(answers[key]);
    }
  });
});

describe('create', () => {
  it('sends the template\'s cadence (the API requires one) and the scope', async () => {
    handler = (_req, _body, res) => json(res, 201, ok({ definition }));
    await cli('create', '-n', 'Q', '-t', 'quarterly_review', '--scope', 'projects', '--projects', 'a, b', '--json');
    expect(JSON.parse(seen[0]!.body)).toMatchObject({ name: 'Q', template: 'quarterly_review', cadence: 'quarterly', scope: { kind: 'projects', projects: ['a', 'b'] } });
  });

  it('refuses --scope projects without --projects before calling the API', async () => {
    expect(await cli('create', '-n', 'Q', '--scope', 'projects')).toBeInstanceOf(ExitError);
    expect(all()).toContain('--scope projects needs --projects');
    expect(seen).toHaveLength(0);
  });

  it('refuses a template, cadence, scope or week start the API does not know', async () => {
    for (const bad of [['-t', 'weekly'], ['--cadence', 'daily'], ['--scope', 'team'], ['--week-start', 'friday']]) {
      const err = await cli('create', '-n', 'Q', ...bad);
      expect(String((err as Error).message)).toMatch(/Allowed choices/);
    }
    expect(seen).toHaveLength(0);
  });

  it('sends --sections as catalog ids, and omits them for the template\'s own', async () => {
    handler = (_req, _body, res) => json(res, 201, ok({ definition }));
    await cli('create', '-n', 'S', '--sections', 'dora, needs_attention', '--json');
    expect(JSON.parse(seen[0]!.body)).toMatchObject({ sections: ['dora', 'needs_attention'] });
    seen.length = 0;
    await cli('create', '-n', 'S', '--json');
    expect(JSON.parse(seen[0]!.body)).not.toHaveProperty('sections');
  });

  it.each([
    [['--sections', 'dora,not_a_section'], 'Unknown section "not_a_section"'],
    [['--sections', REPORT_SECTION_IDS.slice(0, REPORT_DEFINITION_LIMITS.sections + 1).join(',')], `at most ${REPORT_DEFINITION_LIMITS.sections}`],
    [['--projects', 'a'], '--projects is only used with --scope projects'],
  ])('refuses %s before calling the API', async (args, message) => {
    expect(await cli('create', '-n', 'Q', ...args)).toBeInstanceOf(ExitError);
    expect(all()).toContain(message);
    expect(seen).toHaveLength(0);
  });
});

describe('link --expires-days bounds (1..the catalog maximum)', () => {
  it.each(['0', String(REPORT_SHARE_LINK_TTL_DAYS.max + 1), '1.5', 'x'])('refuses %s without calling the API', async (days) => {
    expect(await cli('link', '-r', 'run-1', '--expires-days', days)).toBeInstanceOf(ExitError);
    expect(all()).toContain(`--expires-days must be a whole number of days from 1 to ${REPORT_SHARE_LINK_TTL_DAYS.max}`);
    expect(seen).toHaveLength(0);
  });

  it('sends the catalog maximum under the route\'s own keys (its schema is strict)', async () => {
    handler = (_req, _body, res) => json(res, 201, ok({ url: 'u', expiresAt: 'e' }));
    await cli('link', '-r', 'run-1', '--expires-days', String(REPORT_SHARE_LINK_TTL_DAYS.max), '--redact-names', '--json');
    expect(JSON.parse(seen[0]!.body)).toEqual({ ttlDays: REPORT_SHARE_LINK_TTL_DAYS.max, redactNames: true });
  });
});

describe('the verbs the API had and the CLI did not', () => {
  it('runs, links, recipients, redeliver, link-revoke, update and delete reach their routes', async () => {
    handler = (req, _body, res) => {
      const data = req.url!.endsWith('/runs') ? { runs: [] } : req.url!.endsWith('/links') ? { links: [] } : req.url!.endsWith('/recipients') ? { recipients: [] }
        : req.url!.startsWith('/api/reports/stakeholder/links/') ? { link: { id: 'l-1' } } : req.method === 'DELETE' ? { deleted: true }
          : req.url!.endsWith('/redeliver') ? { run: { id: 'run-1', periodLabel: 'p', version: 1 } } : { definition };
      json(res, 200, ok(data));
    };
    await cli('runs', '-i', 'd-1', '--json');
    await cli('links', '-r', 'run-1', '--json');
    await cli('recipients', '--json');
    await cli('redeliver', '-r', 'run-1');
    await cli('link-revoke', '--link', 'l-1');
    await cli('update', '-i', 'd-1', '--name', 'New', '--paused');
    await cli('delete', '-i', 'd-1', '--yes');
    expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual([
      'GET /api/reports/stakeholder/definitions/d-1/runs',
      'GET /api/reports/stakeholder/runs/run-1/links',
      'GET /api/reports/stakeholder/recipients',
      'POST /api/reports/stakeholder/runs/run-1/redeliver',
      'DELETE /api/reports/stakeholder/links/l-1',
      'PUT /api/reports/stakeholder/definitions/d-1',
      'DELETE /api/reports/stakeholder/definitions/d-1',
    ]);
    expect(JSON.parse(seen[5]!.body)).toEqual({ name: 'New', isActive: false });
  });

  it('delete needs --yes, update needs something to change', async () => {
    expect(await cli('delete', '-i', 'd-1')).toBeInstanceOf(ExitError);
    expect(await cli('update', '-i', 'd-1')).toBeInstanceOf(ExitError);
    expect(seen).toHaveLength(0);
  });
});

describe('report pdf file handling', () => {
  const pdf = (filename: string): Handler => (_req, _body, res) => {
    res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${filename}"` });
    res.end(Buffer.from('%PDF-1.7'));
  };

  it.each([
    ['package.json', 'package.json.pdf'],
    ['.npmrc', 'npmrc.pdf'],
    ['Makefile', 'Makefile.pdf'],
    ['Weekly report — W50.pdf', 'Weekly report _ W50.pdf'],
    ['...', 'report-run-1.pdf'],
  ])('makes the server name %p safe: %p', (given, expected) => {
    expect(reportModule.reportPdfFileName(given, 'run-1')).toBe(expected);
  });

  it('writes the server\'s (sanitized) name, and refuses to overwrite an existing file without --force', async () => {
    handler = pdf('package.json');
    writeFileSync(join(cwd, 'package.json.pdf'), 'mine');
    expect(await cli('pdf', '-r', 'run-1')).toBeInstanceOf(ExitError);
    expect(all()).toMatch(/package\.json\.pdf exists — pass --force/);
    expect(readFileSync(join(cwd, 'package.json.pdf'), 'utf-8')).toBe('mine');
    expect(existsSync(join(cwd, 'package.json'))).toBe(false);

    expect(await cli('pdf', '-r', 'run-1', '--force')).toBeUndefined();
    expect(readFileSync(join(cwd, 'package.json.pdf'), 'utf-8')).toBe('%PDF-1.7');
  });

  it('writes to -o as given', async () => {
    handler = pdf('x.pdf');
    expect(await cli('pdf', '-r', 'run-1', '-o', 'board.pdf')).toBeUndefined();
    expect(readFileSync(join(cwd, 'board.pdf'), 'utf-8')).toBe('%PDF-1.7');
  });
});

describe('the CLI\'s choices are the report catalog the reporting service validates with', () => {
  it.each(REPORT_TEMPLATE_IDS)('create -t %s sends that template\'s catalog cadence when --cadence is omitted', async (template) => {
    handler = (_req, _body, res) => json(res, 201, ok({ definition }));
    expect(await cli('create', '-n', 'R', '-t', template, '--json')).toBeUndefined();
    expect(JSON.parse(seen[0]!.body)).toMatchObject({ template, cadence: REPORT_TEMPLATES[template].cadence });
  });

  it('accepts every catalog cadence and scope kind', async () => {
    handler = (_req, _body, res) => json(res, 201, ok({ definition }));
    for (const cadence of REPORT_CADENCES) {
      for (const scope of REPORT_SCOPE_KINDS) {
        seen.length = 0;
        const extra = scope === 'projects' ? ['--projects', 'a'] : [];
        expect(await cli('create', '-n', 'R', '--cadence', cadence, '--scope', scope, ...extra, '--json')).toBeUndefined();
        expect(JSON.parse(seen[0]!.body)).toMatchObject({ cadence, scope: { kind: scope } });
      }
    }
  });

  it('states --expires-days\' bound and default from the report catalog', () => {
    const program = new Command();
    report(program);
    const link = program.commands.find((c) => c.name() === 'report')!.commands.find((c) => c.name() === 'link')!;
    expect(link.helpInformation()).toContain(`1-${REPORT_SHARE_LINK_TTL_DAYS.max} (server default ${REPORT_SHARE_LINK_TTL_DAYS.default})`);
  });
});
