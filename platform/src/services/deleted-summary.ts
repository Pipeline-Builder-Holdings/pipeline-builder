// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The "recently deleted" SUMMARY: how many restorable (soft-deleted) items the
 * caller's org has in each place that keeps them, and when the first of each
 * kind is purged. Read-only — it adds no way to restore or delete anything;
 * the per-resource "recently deleted" panels stay the only tools for that.
 *
 * HOW IT READS. Each remote resource is counted through the owning service's
 * OWN list-deleted route, called on the CALLER's token (their `Authorization`
 * plus `x-org-id`, exactly what nginx would forward). So the source applies its
 * own permission gate, tenancy and row visibility, and the summary can never
 * count a row the caller could not list themselves. Deleted teams live in
 * platform and are read locally through the same service the
 * `GET /organization/:id/teams/deleted` route uses.
 *
 * WHAT IS SHOWN. A resource appears only when the caller holds the permission
 * its list-deleted route requires (superadmin: every one) — checked HERE first,
 * so a caller who could never see a resource costs that service nothing. A
 * source that still answers 401/403 is omitted too: the caller cannot see it.
 *
 * FAILURE IS PER SOURCE. A timeout, transport error, non-2xx (other than
 * 401/403) or a body without the expected list marks THAT resource
 * `unavailable`; the summary always answers. Each source gets one deadline for
 * all its pages (`DELETED_SUMMARY_SOURCE_TIMEOUT_MS`) and no retries, so the
 * whole read is bounded by one source budget, not by the slowest retry chain.
 *
 * COUNTING WITHOUT TOTALS. The list routes return no total, so a source is
 * paged — newest first, the largest page the shared `MAX_PAGE_LIMIT` allows —
 * until it runs out or {@link DELETED_SUMMARY_ROW_CAP} rows have been seen.
 * One extra row is asked for so "exactly the cap" is told from "more than it":
 * `capped: true` means "at least this many". When capped, `soonestPurgeAt` is
 * the soonest among the rows counted (the oldest tombstones lie past the cap).
 */

import {
  createLogger,
  errorMessage,
  hasPermission,
  InternalHttpClient,
  MAX_PAGE_LIMIT,
  type Permission,
} from '@pipeline-builder/api-core';
import { pipelineDataConfig } from '@pipeline-builder/pipeline-data';
import { orgHierarchyService } from './org-hierarchy-service.js';
import { config } from '../config/index.js';
import {
  DELETED_SUMMARY_RESOURCE_PERMISSION as PERMISSION,
  DELETED_SUMMARY_RESOURCES,
  type DeletedSummaryResource,
} from '../constants/deleted-summary.js';

export { DELETED_SUMMARY_RESOURCES, type DeletedSummaryResource };

const logger = createLogger('deleted-summary');

/** Most rows counted per resource; past it the entry says `capped: true`. */
export const DELETED_SUMMARY_ROW_CAP = 500;

/** One resource's line in the summary. */
export interface DeletedSummaryEntry {
  resource: DeletedSummaryResource;
  /** `unavailable`: the source could not be read in time (count 0, no date). */
  status: 'ok' | 'unavailable';
  /** Restorable items counted (at most {@link DELETED_SUMMARY_ROW_CAP}). */
  count: number;
  /** True when there are more than `count` — the cap was hit. */
  capped: boolean;
  /** ISO time the first counted item is purged; null when none / unknown. */
  soonestPurgeAt: string | null;
}

export interface DeletedSummary {
  /** The shared soft-delete window (`SOFT_DELETE_RETENTION_DAYS`). */
  retentionDays: number;
  resources: DeletedSummaryEntry[];
}

/** Who is asking — everything the summary needs from the request. */
export interface DeletedSummaryCaller {
  orgId: string;
  /** The caller's own `Authorization` header, forwarded verbatim. */
  authorization: string;
  permissions: readonly string[] | undefined;
  isSuperAdmin: boolean;
  /** Whether the caller may administer their org's teams (`canManageOrgScope`). */
  canManageTeams: () => Promise<boolean>;
}

interface Endpoint {
  serviceHost: string;
  servicePort: number;
}

/** A resource counted over HTTP through its service's list-deleted route. */
interface RemoteSource {
  resource: DeletedSummaryResource;
  endpoint: () => Endpoint;
  /** Off when platform is configured without that service. */
  enabled?: () => boolean;
  /** Service-local path (nginx strips `/api`). */
  path: string;
  /** The list's key in the response `data`. */
  key: string;
  /** Whether the route pages with `?limit=&offset=` (ops-center's do not). */
  paged: boolean;
}

/** Each remote source and its route; its gate is {@link PERMISSION}. */
const REMOTE_SOURCES: readonly RemoteSource[] = [
  { resource: 'pipeline', endpoint: () => config.pipeline, path: '/pipelines/deleted', key: 'pipelines', paged: true },
  { resource: 'template', endpoint: () => config.pipeline, path: '/pipeline-templates/deleted', key: 'templates', paged: true },
  { resource: 'plugin', endpoint: () => config.plugin, path: '/plugins/deleted', key: 'plugins', paged: true },
  {
    resource: 'compliance-rule',
    endpoint: () => config.compliance,
    enabled: () => config.compliance.enabled,
    path: '/compliance/rules/deleted',
    key: 'rules',
    paged: true,
  },
  {
    resource: 'compliance-policy',
    endpoint: () => config.compliance,
    enabled: () => config.compliance.enabled,
    path: '/compliance/policies/deleted',
    key: 'policies',
    paged: true,
  },
  {
    resource: 'message',
    endpoint: () => config.message,
    enabled: () => config.message.enabled,
    path: '/messages/deleted',
    key: 'messages',
    paged: true,
  },
  { resource: 'dashboard', endpoint: () => config.opsCenter, path: '/dashboards/deleted', key: 'dashboards', paged: false },
  { resource: 'alert-rule', endpoint: () => config.opsCenter, path: '/observability/alert-rules/deleted', key: 'rules', paged: false },
  {
    resource: 'alert-destination',
    endpoint: () => config.opsCenter,
    path: '/observability/alert-destinations/deleted',
    key: 'destinations',
    paged: false,
  },
];

/** What one source read came to: a result, unavailable, or not the caller's to see. */
type SourceOutcome =
  | { kind: 'ok'; rows: unknown[]; capped: boolean }
  | { kind: 'unavailable' }
  | { kind: 'forbidden' };

/** Thrown inside a source read to end it as `forbidden` (a 401/403). */
class SourceForbidden extends Error {}

const DAY_MS = 86_400_000;

function toTime(value: unknown): number | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.getTime();
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const t = new Date(value).getTime();
  return Number.isNaN(t) ? null : t;
}

/**
 * When a row is purged: its own `purgeAfter` (camel- or snake-case — the
 * ops-center rows are raw), else `deletedAt` + the shared retention. Null when
 * neither is readable, or retention is 0 (no deadline is stamped).
 */
function purgeTime(row: unknown, retentionDays: number): number | null {
  if (!row || typeof row !== 'object') return null;
  const r = row as Record<string, unknown>;
  const explicit = toTime(r.purgeAfter ?? r.purge_after);
  if (explicit !== null) return explicit;
  if (retentionDays <= 0) return null;
  const deletedAt = toTime(r.deletedAt ?? r.deleted_at);
  return deletedAt === null ? null : deletedAt + retentionDays * DAY_MS;
}

function summarize(resource: DeletedSummaryResource, outcome: SourceOutcome, retentionDays: number): DeletedSummaryEntry | null {
  if (outcome.kind === 'forbidden') return null;
  if (outcome.kind === 'unavailable') {
    return { resource, status: 'unavailable', count: 0, capped: false, soonestPurgeAt: null };
  }
  const counted = outcome.rows.slice(0, DELETED_SUMMARY_ROW_CAP);
  let soonest: number | null = null;
  for (const row of counted) {
    const t = purgeTime(row, retentionDays);
    if (t !== null && (soonest === null || t < soonest)) soonest = t;
  }
  return {
    resource,
    status: 'ok',
    count: counted.length,
    capped: outcome.capped,
    soonestPurgeAt: soonest === null ? null : new Date(soonest).toISOString(),
  };
}

/** The list inside a `sendSuccess` body, or null when the body is not that shape. */
function listOf(body: unknown, key: string): unknown[] | null {
  if (!body || typeof body !== 'object') return null;
  const data = (body as { data?: unknown }).data;
  if (!data || typeof data !== 'object') return null;
  const list = (data as Record<string, unknown>)[key];
  return Array.isArray(list) ? list : null;
}

/**
 * Read one remote source: every page it needs, under one deadline, on the
 * caller's own credentials.
 */
async function readRemote(source: RemoteSource, caller: DeletedSummaryCaller): Promise<SourceOutcome> {
  const timeout = config.organization.deletedSummarySourceTimeoutMs;
  const endpoint = source.endpoint();
  const client = new InternalHttpClient({ host: endpoint.serviceHost, port: endpoint.servicePort, timeout });
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(new Error(`deleted-summary: ${source.resource} exceeded ${timeout}ms`)), timeout);
  const options = {
    headers: { 'Authorization': caller.authorization, 'x-org-id': caller.orgId },
    timeout,
    maxRetries: 0,
    maxRateLimitRetries: 0,
    signal: deadline.signal,
  };

  const fetchPage = async (path: string): Promise<unknown[]> => {
    const res = await client.get<unknown>(path, options);
    if (res.statusCode === 401 || res.statusCode === 403) throw new SourceForbidden();
    if (res.statusCode < 200 || res.statusCode >= 300) throw new Error(`HTTP ${res.statusCode}`);
    const list = listOf(res.body, source.key);
    if (!list) throw new Error('response carries no list');
    return list;
  };

  try {
    // One extra row past the cap tells "exactly the cap" from "more".
    const want = DELETED_SUMMARY_ROW_CAP + 1;
    if (!source.paged) {
      const rows = await fetchPage(source.path);
      return { kind: 'ok', rows, capped: rows.length > DELETED_SUMMARY_ROW_CAP };
    }
    const rows: unknown[] = [];
    while (rows.length < want) {
      const limit = Math.min(MAX_PAGE_LIMIT, want - rows.length);
      const page = await fetchPage(`${source.path}?limit=${limit}&offset=${rows.length}`);
      rows.push(...page);
      // A short page is the end of the list.
      if (page.length < limit) break;
    }
    return { kind: 'ok', rows, capped: rows.length > DELETED_SUMMARY_ROW_CAP };
  } catch (err) {
    if (err instanceof SourceForbidden) return { kind: 'forbidden' };
    logger.warn('Recently-deleted source unavailable', { resource: source.resource, orgId: caller.orgId, error: errorMessage(err) });
    return { kind: 'unavailable' };
  } finally {
    clearTimeout(timer);
  }
}

/** The org's deleted teams, read locally. */
async function readTeams(caller: DeletedSummaryCaller): Promise<SourceOutcome> {
  try {
    if (!(await caller.canManageTeams())) return { kind: 'forbidden' };
    const { teams } = await orgHierarchyService.listDeletedTeams(caller.orgId, caller.isSuperAdmin);
    return { kind: 'ok', rows: teams, capped: teams.length > DELETED_SUMMARY_ROW_CAP };
  } catch (err) {
    logger.warn('Recently-deleted source unavailable', { resource: 'team', orgId: caller.orgId, error: errorMessage(err) });
    return { kind: 'unavailable' };
  }
}

/** Build the caller's summary. Never throws for a failing source. */
export async function buildDeletedSummary(caller: DeletedSummaryCaller): Promise<DeletedSummary> {
  const retentionDays = pipelineDataConfig.softDelete.retentionDays;
  const holds = (p: Permission) => hasPermission(caller.permissions, p, caller.isSuperAdmin);

  const reads: Array<Promise<DeletedSummaryEntry | null>> = REMOTE_SOURCES
    .filter((s) => holds(PERMISSION[s.resource]) && (s.enabled?.() ?? true))
    .map(async (s) => summarize(s.resource, await readRemote(s, caller), retentionDays));
  if (holds(PERMISSION.team)) {
    reads.push(readTeams(caller).then((o) => summarize('team', o, retentionDays)));
  }

  const entries = (await Promise.all(reads)).filter((e): e is DeletedSummaryEntry => e !== null);
  entries.sort((a, b) => DELETED_SUMMARY_RESOURCES.indexOf(a.resource) - DELETED_SUMMARY_RESOURCES.indexOf(b.resource));
  return { retentionDays, resources: entries };
}
