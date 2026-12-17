// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * What more than one tool module shares (rules R3-R6), one definition each:
 *  - the row budget ({@link MAX_ROWS}), the per-field text caps ({@link CAP})
 *    and the app links ({@link LINK}) every result uses;
 *  - the scope check ({@link ownerOf}) that drops rows outside a tool's scope;
 *  - result shapes two tools return — `check_quota_headroom` and `usage_spend`
 *    (both read `GET /quotas`), `diagnose_installs` and `my_requests` (both
 *    list installs), the lookup warnings `inspect_plugin` and
 *    `diagnose_installs` relay — so they cannot drift.
 */

import { compareSemver, isSemver, SYSTEM_ORG_ID } from '@pipeline-builder/api-core';

import type { AgentToolDeps } from '../tool-deps.js';
import { asArray, asRecord, asUntrusted, unavailableMessage } from '../tool-helpers.js';
import type { Unavailable } from '../tool-helpers.js';

// -----------------------------------------------------------------------------
// Budgets, caps, links
// -----------------------------------------------------------------------------

/** The most rows any one list in a tool result puts in front of the model (rule R4). */
export const MAX_ROWS = 20;

/**
 * Per-field character caps for text someone else wrote (rule R4/R6), applied
 * through `asUntrusted(text, CAP.<field>)`, which marks a cut.
 */
export const CAP = {
  /** A name, display name, label, license, category, path or key. */
  name: 128,
  /** A one-line summary, or a catalog row's short description. */
  summary: 200,
  /** A full description. */
  description: 1000,
  /** A note, reason or decision note someone typed; an audit detail. */
  note: 300,
  /** A message (deprecation, yank, warning, refusal). */
  message: 300,
  /** Release notes of one toolchain release. */
  releaseNotes: 400,
  /** One piece of build or run output (a failure message, a build error, an error pattern). */
  buildOutput: 500,
  /** One keyword or tag. */
  keyword: 100,
  /** One install or build command line. */
  command: 500,
  /** A plugin's whole Dockerfile. */
  dockerfile: 6000,
  /** A plugin version's changelog. */
  changelog: 2000,
  /** A plugin's smoke test. */
  smokeTest: 1000,
  /** One env or metadata default value. */
  envValue: 200,
  /** What a declared secret is for (never its value). */
  secretDescription: 200,
  /** A homepage, source or documentation URL. */
  url: 300,
  /** One `- old` / `+ new` line of a version diff. */
  diffLine: 300,
  /** A pipeline step key. */
  stepKey: 200,
  /** A closed-vocabulary word: a declared value type, a warning severity. */
  typeName: 20,
} as const satisfies Record<string, number>;

const EMAIL_ADDRESS = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
/** Text with every email address replaced by `[email]` (rule R3). */
export function noAddress(text: string): string { return text.replace(EMAIL_ADDRESS, '[email]'); }

const enc = encodeURIComponent;

/**
 * The Reports page's stakeholder tab, and one report on it. The query keys are
 * the page's (frontend lib/report-links; the plugin-tools link test holds them).
 */
const REPORTS = '/dashboard/reports?tab=stakeholder';
const reportHref = (definitionId: string): string => `${REPORTS}&definition=${enc(definitionId)}`;

/** The app pages a result links to (frontend/pages; the plugin-tools link test resolves every one). */
export const LINK = {
  /** A catalog listing's page. */
  listing: (publisher: string, name: string): string => `/plugins/${enc(publisher)}/${enc(name)}`,
  /** The org's plugins page, searched for one name. */
  orgPlugin: (name: string): string => `/dashboard/plugins?q=${enc(name)}`,
  /** One pipeline's page, or the pipelines list when there is no id. */
  pipeline: (id: unknown): string => (typeof id === 'string' && id ? `/dashboard/pipelines/${enc(id)}` : '/dashboard/pipelines'),
  rules: '/dashboard/compliance?view=rules',
  policies: '/dashboard/compliance?view=policies',
  catalog: '/dashboard/compliance?view=subscriptions',
  exemptions: '/dashboard/compliance?view=exemptions',
  installs: '/dashboard/plugins?tab=installs',
  plugins: '/dashboard/plugins',
  publishRequests: '/dashboard/publisher?tab=requests&section=requests',
  toolchain: '/dashboard/settings?tab=organization&section=pipelines',
  audit: '/dashboard/audit',
  templates: '/dashboard/templates',
  settings: '/dashboard/settings?tab=organization',
  quotas: '/dashboard/usage?tab=quotas',
  billing: '/dashboard/usage?tab=billing',
  deployments: '/dashboard/deployments',
  connectors: '/dashboard/runners',
  alerts: '/dashboard/observability/alerts',
  roles: '/dashboard/members?tab=roles',
  /** The Reports page's stakeholder tab (the org's report definitions). */
  reports: REPORTS,
  /** One stakeholder report, opened on the Reports page. */
  report: reportHref,
  /** One run of a report: its review screen, where the PDF and Share link buttons are. */
  reportRun: (definitionId: string, runId: string): string => `${reportHref(definitionId)}&run=${enc(runId)}`,
} as const;

// -----------------------------------------------------------------------------
// Scope (rule R5)
// -----------------------------------------------------------------------------

/** Whose row it is, within a tool's scope: the caller's org, its parent, or the platform (system org). */
export type Owner = 'your-org' | 'parent-org' | 'platform';

/** Which orgs' rows a read keeps besides the caller's own: its parent's (default on) and the system org's (default off). */
export interface ScopeOptions { parent?: boolean; system?: boolean }

/** What the scope check reads of the tool deps. */
export type ScopeDeps = Pick<AgentToolDeps, 'orgId' | 'profile'>;

/**
 * Whose row it is, or null when it is OUTSIDE the scope. Defence in depth: the
 * peer services already scope by org, and this drops anything outside the
 * tool's declared scope before it can reach the caller's model context. A row
 * with no `orgId` (a sparse read) is the owning service's own scoping: kept,
 * unlabelled (undefined). Compare `!= null` to keep only labelled rows.
 */
export function ownerOf(
  orgId: unknown,
  deps: ScopeDeps,
  { parent = true, system = false }: ScopeOptions = {},
): Owner | null | undefined {
  if (typeof orgId !== 'string' || orgId === '') return undefined;
  const id = orgId.toLowerCase();
  if (id === deps.orgId.toLowerCase()) return 'your-org';
  const parentId = deps.profile.parentOrgId;
  if (parent && parentId && id === parentId.toLowerCase()) return 'parent-org';
  if (system && id === SYSTEM_ORG_ID.toLowerCase()) return 'platform';
  return null;
}

// -----------------------------------------------------------------------------
// Values
// -----------------------------------------------------------------------------

/** Total order over version strings: SemVer where both are (1.10.0 above 1.9.0, a prerelease below its release), any version above a non-version, else string order. */
export function compareVersions(a: string, b: string): number {
  const sa = isSemver(a);
  const sb = isSemver(b);
  if (sa && sb) return compareSemver(a, b);
  if (sa !== sb) return sa ? 1 : -1;
  return a.localeCompare(b);
}

/**
 * A plugin lookup's warnings (`{ code, severity, message }`, api-core
 * LookupWarning) the model may relay: those whose code `keep` accepts, at most
 * {@link MAX_ROWS}, each message masked and capped. Nothing else of a warning
 * (findings, advisory bodies) is passed on.
 */
export function lookupWarnings(v: unknown, keep: (code: string) => boolean): Array<{ code: string; severity: unknown; message: string | null }> {
  return asArray(v).map(asRecord)
    .filter((w): w is Record<string, unknown> & { code: string } => typeof w.code === 'string' && keep(w.code))
    .slice(0, MAX_ROWS)
    .map((w) => ({ code: w.code.slice(0, CAP.name), severity: typeof w.severity === 'string' ? w.severity.slice(0, CAP.typeName) : null, message: asUntrusted(w.message, CAP.message) }));
}

// -----------------------------------------------------------------------------
// Shared result shapes
// -----------------------------------------------------------------------------

/** A quota dimension is "at risk" once no more than this share of its limit remains. */
const AT_RISK_REMAINING_SHARE = 0.1;

/** One quota dimension as the model reads it. */
export interface QuotaDimension {
  type: string;
  limit: unknown;
  used: unknown;
  remaining: unknown;
  unlimited: boolean;
  resetAt: unknown;
}

/**
 * The org's `GET /quotas` answer (`{ quota: { tier, quotas } }`, or the bare
 * quota): its tier, every dimension, and the dimensions near their cap — named,
 * so the model does not do arithmetic to answer "are we about to run out?".
 */
export function quotaHeadroom(value: unknown): { tier: unknown; dimensions: QuotaDimension[]; atRisk: string[] } {
  const q = asRecord(asRecord(value).quota ?? value);
  const dimensions = Object.entries(asRecord(q.quotas)).map(([type, v]): QuotaDimension => {
    const s = asRecord(v);
    return {
      type,
      limit: s.limit,
      used: s.used,
      remaining: s.remaining,
      unlimited: s.unlimited === true || s.limit === -1,
      resetAt: s.resetAt ?? null,
    };
  });
  return {
    tier: q.tier ?? null,
    dimensions,
    atRisk: dimensions.filter((d) => !d.unlimited && typeof d.remaining === 'number' && typeof d.limit === 'number'
      && d.limit > 0 && d.remaining <= d.limit * AT_RISK_REMAINING_SHARE).map((d) => d.type),
  };
}

/** An install row's listing, as `publisher/name`. */
export function listingRef(install: Record<string, unknown>): string {
  return `${String(install.publisherHandle ?? '')}/${String(install.name ?? '')}`;
}

/**
 * A failed read in one sentence, for the text of a declined draft or a
 * proposal's `unavailable` note: our fixed wording for its kind (plus the
 * permission it named) — never the error's own text, which names the peer's
 * method and path (rule R2).
 */
/** A record outside the tool's declared scope (another organization's). */
export const OUT_OF_SCOPE: Unavailable = {
  kind: 'forbidden',
  message: 'This record belongs to another organization. Ask reads only your organization, its parent organization and the platform catalog.',
};

export function unavailableText(u: Unavailable): string {
  return `${u.message ?? unavailableMessage(u.kind)}${u.permission ? ` (needs ${u.permission})` : ''}`;
}
