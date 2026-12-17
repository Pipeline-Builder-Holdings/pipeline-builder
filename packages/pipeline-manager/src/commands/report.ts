// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `pipeline-manager report …` — the stakeholder-report add-on from a terminal.
 *
 * The verbs match the API surface a lead actually drives: definitions (`list`,
 * `create`, `update`, `delete`, `transfer`), runs (`runs`, `run --period`,
 * `publish`, `redeliver`, `pdf`), share links (`link`, `links`, `link-revoke`) and
 * the org's distribution list (`recipients`). Every list and every write that
 * returns something takes `--json`, which prints the response's unwrapped `data`
 * and nothing else on stdout, so a script can chain `run` → `publish` → `pdf`.
 *
 * WHY A CLI FOR THIS AT ALL. Two jobs the dashboard is the wrong shape for. The first is
 * BACKFILL: `report run --period 2026-W34` for each of five weeks is a loop in a shell and
 * five careful clicks in a browser. The second is UNATTENDED OPERATION — a team that wants
 * its report produced by its own scheduler rather than ours, or wants publishing gated on a
 * release finishing, needs a command with an exit code.
 *
 * EVERY GATE IS THE SERVER'S. The CLI checks only the shape of what it sends (choices,
 * bounds): `reports:write` for create, update, delete and run, `reports:publish` for publish,
 * redeliver and links, `reports:read` for reads and pdf, the `stakeholder_reports` feature for
 * all of them, and the org's admin-owned policy for whether a link may be minted at all. The
 * caller's token decides, and a 403 is printed as the server worded it.
 */

import { writeFileSync } from 'node:fs';
import {
  REPORT_CADENCES,
  REPORT_DEFINITION_LIMITS,
  REPORT_SCOPE_KINDS,
  REPORT_SECTION_IDS,
  REPORT_SHARE_LINK_TTL_DAYS,
  REPORT_TEMPLATE_IDS,
  REPORT_TEMPLATES,
  WEEK_STARTS,
  type ReportSectionId,
  type ReportTemplateId,
} from '@pipeline-builder/api-core';
import { Command, Option } from 'commander';
import pico from 'picocolors';
import type { ApiClient } from '../utils/api-client.js';
import { createAuthenticatedClient, printCommandHeader, printExecutionSummary, printSslWarning, withSslOptions } from '../utils/command-utils.js';
import { ERROR_CODES, handleError } from '../utils/error-handler.js';
import { printInfo, printKeyValue, printSection, printSuccess, printWarning } from '../utils/output-utils.js';

const { bold, dim, green, yellow } = pico;


/** The API shape the CLI reads. Narrowed to what it prints. */
interface ReportDefinition {
  id: string;
  name: string;
  template: string;
  cadence: string;
  timezone: string;
  weekStart: string;
  isActive: boolean;
  pausedReason?: string | null;
  nextRunAt?: string | null;
  lastRunAt?: string | null;
  recipients: string[];
  autoSend: boolean;
}

interface ReportRun {
  id: string;
  periodLabel: string;
  version: number;
  status: string;
  publishedAt?: string | null;
  supersededBy?: string | null;
}

interface ShareLink {
  id: string;
  runId: string;
  expiresAt: string;
  revokedAt: string | null;
  redactNames: boolean;
  viewCount: number;
  lastViewedAt: string | null;
}

interface Recipient {
  id: string;
  email: string;
  displayName?: string | null;
  deliverable: boolean;
  blockedReason?: string;
}

const BASE = '/api/reports/stakeholder';

/** The response envelope every route here returns. */
interface Envelope<T> { success?: boolean; data?: T; message?: string }

/** Unwrap an envelope, or fail with the server's own words. */
export function unwrap<T>(response: unknown, what: string): T {
  const env = response as Envelope<T> | undefined;
  if (!env || env.success === false || !env.data) {
    throw new Error(env?.message ?? `The server returned no ${what}`);
  }
  return env.data;
}

/** The largest PDF `report pdf` accepts from the server. */
export const REPORT_PDF_MAX_BYTES = 50 * 1024 * 1024;

/**
 * The file name `report pdf` writes when the caller gave no `-o`. The server's
 * name comes from the report's title, which any `reports:write` member can edit,
 * so it is reduced to `[A-Za-z0-9._ -]`, loses leading dots (no `.npmrc`,
 * `.bashrc`) and always ends in `.pdf` (no `package.json`, `Makefile`).
 */
export function reportPdfFileName(serverName: string | undefined, runId: string): string {
  const clean = (s: string) => s.replace(/[^A-Za-z0-9._ -]/g, '_').replace(/^[.\s]+/, '').trim();
  let base = clean(serverName ?? '').replace(/\.pdf$/i, '').trim();
  if (!base) base = clean(`report-${runId}`) || 'report';
  return `${base}.pdf`;
}

/**
 * Write the PDF without clobbering: an existing file is refused unless `force`
 * (`wx` is atomic, so nothing can appear between a check and the write).
 */
export function writeReportPdf(target: string, data: Buffer, force: boolean): void {
  try {
    writeFileSync(target, data, { flag: force ? 'w' : 'wx' });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new Error(`${target} exists — pass --force to overwrite it, or -o to choose another file`);
    }
    throw err;
  }
}

/** `--expires-days`: a whole number of days within the server's bounds. */
export function parseExpiresDays(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  const raw = String(value).trim();
  const days = Number(raw);
  if (!/^\d+$/.test(raw) || days < 1 || days > REPORT_SHARE_LINK_TTL_DAYS.max) {
    throw new Error(`--expires-days must be a whole number of days from 1 to ${REPORT_SHARE_LINK_TTL_DAYS.max}`);
  }
  return days;
}

/** `--sections`: catalog section ids, within the definition's bound; absent ⇒ the template's own. */
export function parseSections(value: unknown): ReportSectionId[] | undefined {
  if (value === undefined) return undefined;
  const ids = splitList(value);
  const unknown = ids.find((s) => !(REPORT_SECTION_IDS as readonly string[]).includes(s));
  if (unknown !== undefined) throw new Error(`Unknown section "${unknown}". Sections: ${REPORT_SECTION_IDS.join(', ')}`);
  if (ids.length === 0 || ids.length > REPORT_DEFINITION_LIMITS.sections) {
    throw new Error(`--sections takes 1 to at most ${REPORT_DEFINITION_LIMITS.sections} section ids`);
  }
  return ids as ReportSectionId[];
}

/** A paused report's state with its reason: "paused" on its own is a support ticket. */
const pauseLabel = (d: ReportDefinition): string => `paused${d.pausedReason ? ` (${d.pausedReason})` : ''}`;

/** `"a, b ,c"` → `['a','b','c']`; empty or absent → `[]`. */
function splitList(value: unknown): string[] {
  if (typeof value !== 'string') return [];
  return value.split(',').map((s) => s.trim()).filter((s) => s.length > 0);
}

interface Ctx {
  client: ApiClient;
  /** The stakeholder-report route `path` (under /api/reports/stakeholder) as an absolute URL. */
  url: (path: string) => string;
  /** `--json`: print only the unwrapped data. */
  json: boolean;
}

type CommonOptions = { verifySsl?: boolean; json?: boolean } & Record<string, unknown>;

/** Print the unwrapped data as JSON, the only thing on stdout in `--json` mode. */
const emit = (data: unknown): void => { console.log(JSON.stringify(data, null, 2)); };
const id = (v: unknown): string => encodeURIComponent(String(v));

export function report(program: Command): void {
  const group = program.command('report').description('Create, run, publish and share stakeholder reports');

  /** The shared header, client, timing and error handling of every verb. */
  const action = (title: string, command: string, run: (options: CommonOptions, ctx: Ctx) => Promise<void>) =>
    async (options: CommonOptions): Promise<void> => {
      const json = options.json === true;
      const executionId = printCommandHeader(title, undefined, { quiet: json });
      try {
        if (json) {
          if (options.verifySsl === false) console.error('SSL certificate verification is DISABLED');
        } else {
          printSslWarning(options.verifySsl);
        }
        const client = createAuthenticatedClient(options);
        const start = Date.now();
        await run(options, { client, url: (path) => `${client.getConfig().api.baseUrl}${BASE}${path}`, json });
        if (!json) printExecutionSummary(executionId, Date.now() - start);
      } catch (error) {
        handleError(error, ERROR_CODES.API_REQUEST, {
          debug: program.opts().debug,
          exit: true,
          context: { command, executionId },
        });
      }
    };
  const jsonOption = (cmd: Command): Command => cmd.option('--json', 'Print the response data as JSON (nothing else on stdout)', false);

  // ── list ──────────────────────────────────────────────────────────────────
  jsonOption(withSslOptions(group
    .command('list')
    .description('List this organization\'s saved reports, their schedule and pause state.')))
    .action(action('Report List', 'report-list', async (_options, { client, url, json }) => {
      const data = unwrap<{ definitions: ReportDefinition[] }>(await client.get(url('/definitions')), 'reports');
      if (json) return emit(data);
      printSection('Saved Reports');
      if (data.definitions.length === 0) {
        printInfo('No saved reports yet. Create one with `pipeline-manager report create`.');
      }
      for (const d of data.definitions) {
        const state = d.isActive ? green('active') : yellow(pauseLabel(d));
        printKeyValue({
          [bold(d.name)]: `${state} ${dim(`· ${d.cadence} · ${d.timezone} · ${d.recipients.length} recipient(s)${d.autoSend ? ' · auto-send' : ''}`)}`,
          '  id': d.id,
          '  next run': d.nextRunAt ?? '(not scheduled)',
          '  last run': d.lastRunAt ?? '(never)',
        });
      }
    }));

  // ── create ────────────────────────────────────────────────────────────────
  jsonOption(withSslOptions(group
    .command('create')
    .description('Save a new scheduled report. The creator owns it; a scheduled run is authorized as the owner.')
    .requiredOption('-n, --name <name>', 'Report name, as its recipients will see it')
    .addOption(new Option('-t, --template <template>', 'The report template').choices(REPORT_TEMPLATE_IDS).default('weekly_delivery'))
    .addOption(new Option('--cadence <cadence>', 'How often it runs (default: the template\'s own)').choices(REPORT_CADENCES))
    .option('--sections <ids>', 'Comma-separated section ids (default: the template\'s own)')
    .option('-z, --timezone <tz>', 'IANA timezone the period is cut in (default: the organization\'s report timezone, then UTC)')
    .addOption(new Option('--week-start <day>', 'The first day of a weekly period (default: the organization\'s, then monday)').choices(WEEK_STARTS))
    .addOption(new Option('--scope <kind>', 'What the report covers').choices(REPORT_SCOPE_KINDS).default('org'))
    .option('--projects <names>', 'Comma-separated project names (with --scope projects)')
    .option('--recipients <ids>', 'Comma-separated recipient IDs from the org\'s distribution list (`report recipients`)')
    .option('--auto-send', 'Publish without review. Off by default — the review step is where the context goes.')))
    .action(action('Report Create', 'report-create', async (options, { client, url, json }) => {
      const projects = splitList(options.projects);
      if (options.scope === 'projects' && projects.length === 0) {
        throw new Error('--scope projects needs --projects with at least one project name');
      }
      if (options.scope !== 'projects' && projects.length > 0) {
        throw new Error('--projects is only used with --scope projects');
      }
      const sections = parseSections(options.sections);
      const template = options.template as ReportTemplateId;
      const body: Record<string, unknown> = {
        name: options.name,
        template,
        cadence: options.cadence ?? REPORT_TEMPLATES[template].cadence,
        ...(sections ? { sections } : {}),
        scope: options.scope === 'projects' ? { kind: 'projects', projects } : { kind: options.scope },
        recipients: splitList(options.recipients),
        autoSend: options.autoSend === true,
        ...(options.timezone ? { timezone: options.timezone } : {}),
        ...(options.weekStart ? { weekStart: options.weekStart } : {}),
      };
      const data = unwrap<{ definition: ReportDefinition }>(await client.post(url('/definitions'), body), 'report');
      if (json) return emit(data);
      printSection('Report Saved');
      printKeyValue({
        'Name': green(bold(data.definition.name)),
        'ID': data.definition.id,
        'Cadence': `${data.definition.cadence} · ${data.definition.timezone}`,
        'Next run': data.definition.nextRunAt ?? '(not scheduled)',
      });
      if (data.definition.recipients.length === 0) {
        // Said here because it is the most common way a new report reaches nobody: the
        // distribution list is per ORG and an address confirms by email before delivery.
        printWarning('No recipients yet — `report recipients` lists the distribution list; an external address confirms by email before anything is delivered.');
      }
      printSuccess('Report created');
    }));

  // ── update ────────────────────────────────────────────────────────────────
  jsonOption(withSslOptions(group
    .command('update')
    .description('Rename a report, replace its recipients, or pause / resume it.')
    .requiredOption('-i, --id <id>', 'Report definition ID')
    .option('-n, --name <name>', 'New name')
    .option('--recipients <ids>', 'Comma-separated recipient IDs: REPLACES the list ("" clears it)')
    .option('--active', 'Resume the schedule')
    .option('--paused', 'Pause the schedule')))
    .action(action('Report Update', 'report-update', async (options, { client, url, json }) => {
      if (options.active && options.paused) throw new Error('--active and --paused contradict each other');
      const body: Record<string, unknown> = {
        ...(typeof options.name === 'string' ? { name: options.name } : {}),
        ...(typeof options.recipients === 'string' ? { recipients: splitList(options.recipients) } : {}),
        ...(options.active ? { isActive: true } : options.paused ? { isActive: false } : {}),
      };
      if (Object.keys(body).length === 0) throw new Error('Nothing to update: pass --name, --recipients, --active or --paused');
      const data = unwrap<{ definition: ReportDefinition }>(await client.put(url(`/definitions/${id(options.id)}`), body), 'report');
      if (json) return emit(data);
      printSection('Report Updated');
      printKeyValue({
        Name: green(bold(data.definition.name)),
        State: data.definition.isActive ? 'active' : pauseLabel(data.definition),
        Recipients: String(data.definition.recipients.length),
      });
      printSuccess('Report updated');
    }));

  // ── delete ────────────────────────────────────────────────────────────────
  jsonOption(withSslOptions(group
    .command('delete')
    .description('Delete a report definition and stop its schedule.')
    .requiredOption('-i, --id <id>', 'Report definition ID')
    .option('-y, --yes', 'Confirm the delete (required)', false)))
    .action(action('Report Delete', 'report-delete', async (options, { client, url, json }) => {
      if (!options.yes) throw new Error('Deleting a report stops its schedule: pass --yes to confirm');
      const data = unwrap<{ deleted: boolean }>(await client.delete(url(`/definitions/${id(options.id)}`)), 'result');
      if (json) return emit(data);
      printSuccess(`Report ${String(options.id)} deleted`);
    }));

  // ── runs ──────────────────────────────────────────────────────────────────
  jsonOption(withSslOptions(group
    .command('runs')
    .description('List a report\'s runs (snapshots): the run IDs `publish`, `redeliver`, `link` and `pdf` take.')
    .requiredOption('-i, --id <id>', 'Report definition ID')))
    .action(action('Report Runs', 'report-runs', async (options, { client, url, json }) => {
      const data = unwrap<{ runs: ReportRun[] }>(await client.get(url(`/definitions/${id(options.id)}/runs`)), 'runs');
      if (json) return emit(data);
      printSection('Runs');
      if (data.runs.length === 0) printInfo('No runs yet. Compose one with `pipeline-manager report run`.');
      for (const r of data.runs) {
        printKeyValue({
          [bold(`${r.periodLabel} v${r.version}`)]: `${r.status}${r.publishedAt ? ` · published ${r.publishedAt}` : ''}${r.supersededBy ? dim(' · superseded') : ''}`,
          '  run id': r.id,
        });
      }
    }));

  // ── run ───────────────────────────────────────────────────────────────────
  jsonOption(withSslOptions(group
    .command('run')
    .description('Compose one period into a frozen snapshot. Without --period, the last complete period.')
    .requiredOption('-i, --id <id>', 'Report definition ID')
    .option('-p, --period <label>', 'Period label: 2026-W38 (weekly), 2026-08 (monthly), 2026-Q3 (quarterly)')
    .option('--regenerate', 'Produce version N+1 instead of reusing an existing snapshot')))
    .action(action('Report Run', 'report-run', async (options, { client, url, json }) => {
      const data = unwrap<{ run: ReportRun; reused?: boolean }>(
        await client.post(url(`/definitions/${id(options.id)}/runs`), {
          ...(options.period ? { period: options.period } : {}),
          ...(options.regenerate ? { regenerate: true } : {}),
        }), 'run',
      );
      if (json) return emit(data);
      printSection(data.reused ? 'Existing Snapshot' : 'Snapshot Composed');
      printKeyValue({
        'Period': green(bold(data.run.periodLabel)),
        'Run ID': data.run.id,
        'Version': String(data.run.version),
        'Status': data.run.status,
      });
      if (data.reused) {
        // Not a no-op to hide: a frozen snapshot's numbers do not change, so re-running
        // returns what exists. `--regenerate` is how you ask for a new version.
        printInfo('This period already had a snapshot, so it was returned unchanged. Use --regenerate for a new version.');
      }
    }));

  // ── publish ───────────────────────────────────────────────────────────────
  jsonOption(withSslOptions(group
    .command('publish')
    .description('Publish a composed run. Needs reports:publish — publishing is when numbers leave the platform.')
    .requiredOption('-r, --run <id>', 'Run ID to publish (`report runs` lists them)')))
    .action(action('Report Publish', 'report-publish', async (options, { client, url, json }) => {
      const data = unwrap<{ run: ReportRun; alreadyPublished?: boolean }>(await client.post(url(`/runs/${id(options.run)}/publish`), {}), 'run');
      if (json) return emit(data);
      printSection('Published');
      printKeyValue({
        'Period': green(bold(data.run.periodLabel)),
        'Published at': data.run.publishedAt ?? '(unknown)',
      });
      if (data.alreadyPublished) {
        // Idempotent by design: two publishes send one report, so a retried script is
        // safe. Reported rather than silent, so a wrapper can tell the difference.
        printInfo('This run was already published; nothing was sent again.');
      } else {
        printSuccess('Published — delivery is under way');
      }
    }));

  // ── redeliver ─────────────────────────────────────────────────────────────
  jsonOption(withSslOptions(group
    .command('redeliver')
    .description('Re-send a published run to the recipients and destinations its delivery missed (not a correction).')
    .requiredOption('-r, --run <id>', 'Published run ID')))
    .action(action('Report Redeliver', 'report-redeliver', async (options, { client, url, json }) => {
      const data = unwrap<{ run: ReportRun }>(await client.post(url(`/runs/${id(options.run)}/redeliver`), {}), 'run');
      if (json) return emit(data);
      printSuccess(`Redelivering ${data.run.periodLabel} v${data.run.version} to whoever it missed`);
    }));

  // ── link ──────────────────────────────────────────────────────────────────
  jsonOption(withSslOptions(group
    .command('link')
    .description('Mint an expiring read-only link to a published run. The token is shown ONCE.')
    .requiredOption('-r, --run <id>', 'Published run ID')
    .option('--expires-days <days>', `Link lifetime in days, 1-${REPORT_SHARE_LINK_TTL_DAYS.max} (server default ${REPORT_SHARE_LINK_TTL_DAYS.default})`)
    .option('--redact-names', 'Replace project and pipeline names in the shared view')))
    .action(action('Report Link', 'report-link', async (options, { client, url, json }) => {
      const days = parseExpiresDays(options.expiresDays);
      const data = unwrap<{ link?: ShareLink; url?: string; token?: string; expiresAt: string }>(
        await client.post(url(`/runs/${id(options.run)}/links`), {
          ...(days !== undefined ? { ttlDays: days } : {}),
          ...(options.redactNames ? { redactNames: true } : {}),
        }), 'link',
      );
      if (json) return emit(data);
      printSection('Share Link');
      printKeyValue({
        Link: green(bold(data.url ?? data.token ?? '(not returned)')),
        Expires: data.expiresAt,
        ...(data.link?.id ? { 'Link ID': data.link.id } : {}),
      });
      // Said every time, because it is true every time and the consequence is permanent:
      // the server stores only a hash, so a lost token cannot be recovered, only replaced.
      printWarning('Copy this now — only a hash is stored, so it cannot be shown again. Revoke it with `pipeline-manager report link-revoke --link <id>` if it leaks.');
    }));

  // ── links ─────────────────────────────────────────────────────────────────
  jsonOption(withSslOptions(group
    .command('links')
    .description('List a run\'s share links (never their tokens): expiry, views, revocation.')
    .requiredOption('-r, --run <id>', 'Run ID')))
    .action(action('Report Links', 'report-links', async (options, { client, url, json }) => {
      const data = unwrap<{ links: ShareLink[] }>(await client.get(url(`/runs/${id(options.run)}/links`)), 'links');
      if (json) return emit(data);
      printSection('Share Links');
      if (data.links.length === 0) printInfo('No share links for this run.');
      for (const l of data.links) {
        printKeyValue({
          [bold(l.id)]: l.revokedAt ? yellow(`revoked ${l.revokedAt}`) : `expires ${l.expiresAt}`,
          '  views': `${l.viewCount}${l.lastViewedAt ? ` (last ${l.lastViewedAt})` : ''}${l.redactNames ? ' · names redacted' : ''}`,
        });
      }
    }));

  // ── link-revoke ───────────────────────────────────────────────────────────
  jsonOption(withSslOptions(group
    .command('link-revoke')
    .description('Revoke a share link at once (a leaked link stops working).')
    .requiredOption('--link <id>', 'Share link ID (`report links -r <run>` lists them)')))
    .action(action('Report Link Revoke', 'report-link-revoke', async (options, { client, url, json }) => {
      const data = unwrap<{ link: ShareLink }>(await client.delete(url(`/links/${id(options.link)}`)), 'link');
      if (json) return emit(data);
      printSuccess(`Link ${data.link.id} revoked`);
    }));

  // ── recipients ────────────────────────────────────────────────────────────
  jsonOption(withSslOptions(group
    .command('recipients')
    .description('List the organization\'s distribution list (the recipient IDs `create --recipients` takes) and whether each is deliverable.')))
    .action(action('Report Recipients', 'report-recipients', async (_options, { client, url, json }) => {
      const data = unwrap<{ recipients: Recipient[] }>(await client.get(url('/recipients')), 'recipients');
      if (json) return emit(data);
      printSection('Recipients');
      if (data.recipients.length === 0) printInfo('The distribution list is empty. Add addresses in the dashboard.');
      for (const r of data.recipients) {
        printKeyValue({
          [bold(r.displayName ? `${r.displayName} <${r.email}>` : r.email)]: r.deliverable ? green('deliverable') : yellow(`not deliverable${r.blockedReason ? ` (${r.blockedReason})` : ''}`),
          '  id': r.id,
        });
      }
    }));

  // ── pdf ───────────────────────────────────────────────────────────────────
  withSslOptions(group
    .command('pdf')
    .description('Download a run as a PDF. Needs reports:read — the same permission as reading the run.')
    .requiredOption('-r, --run <id>', 'Run ID to download')
    .option('-o, --out <file>', 'Where to write it (default: the report\'s name as the server gives it, made safe, ending .pdf, in the working directory)')
    .option('--force', 'Overwrite the file if it exists', false))
    .action(action('Report PDF', 'report-pdf', async (options, { client, url }) => {
      // A 503 here is not a failure of the report: this instance has no Chromium, and the
      // server says so in words. It still exits non-zero, because a script that asked for a
      // file and got none must not carry on as though it has one.
      const { data, filename } = await client.getBinary(url(`/runs/${id(options.run)}/pdf`), undefined, { maxBytes: REPORT_PDF_MAX_BYTES });
      // `-o` is the caller's own choice; the server's name is built from a title other
      // members can edit, so it is made safe (see reportPdfFileName).
      const target = typeof options.out === 'string' && options.out.length > 0
        ? options.out
        : reportPdfFileName(filename, String(options.run));
      writeReportPdf(target, data, options.force === true);
      printSection('Downloaded');
      printKeyValue({ File: green(bold(target)), Size: `${(data.length / 1024).toFixed(1)} KiB` });
      printSuccess('Saved');
    }));

  // ── transfer ──────────────────────────────────────────────────────────────
  withSslOptions(group
    .command('transfer')
    .description('Hand a report to a new owner. A scheduled run is authorized AS the owner, so this is a privilege move.')
    .requiredOption('-i, --id <id>', 'Report definition ID')
    .requiredOption('-o, --owner <userId>', 'New owner\'s user ID — must be a live member of this org'))
    .action(action('Report Transfer', 'report-transfer', async (options, { client, url }) => {
      const data = unwrap<{ definition: ReportDefinition }>(
        await client.post(url(`/definitions/${id(options.id)}/transfer`), { ownerId: options.owner }), 'report',
      );
      printSection('Ownership Transferred');
      printKeyValue({ 'Report': green(bold(data.definition.name)), 'New owner': String(options.owner) });
      // The consequence, in one line: from now on the report computes with a different
      // person's access, which can change what it contains.
      printInfo('Future runs are authorized as the new owner, so the report now computes with their access.');
    }));
}
