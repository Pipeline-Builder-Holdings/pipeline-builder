// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Platform reads (plan Phase 4f): the org's compliance rules, its open and
 * decided requests, its managed toolchain, what changed recently, and what it
 * uses and pays for. Every call is a GET on the CALLER'S OWN forwarded token —
 * each owning service re-checks the permission and pins the org — and every
 * route was side-effect reviewed before use (no write, no audit row, no
 * resolved-version move; each is metered against `apiCalls` exactly like the
 * dashboard read it mirrors).
 *
 * Scope (R5/I6). Everything here is OWN-ORG data (rules: own + parent's
 * propagated + the system org's published catalog). The services already pin
 * a tenant caller; a platform superadmin or a system-org operator is NOT pinned
 * by every one of them (`GET /audit` without a pin reads every tenant), so each
 * leg drops any row outside the declared scope, whoever asks — the
 * `inspect_plugin_build` precedent (diagnose.ts), applied per row.
 *
 * Shaping (R3/R6). Records go through `pickFields` allowlists; text someone else
 * wrote (rule descriptions, request and decision notes, audit details, release
 * notes) through `asUntrusted`. No emails, IPs, user agents, session ids or
 * user ids: a person appears by ROLE only. The records these routes return carry
 * no display names (only user ids), and resolving names would cost a roster
 * read per answer that still could not name a system-org moderator — so the
 * role is what is said.
 *
 * Failure (R2). Each leg is `settleRead`: a refused or failed read is a
 * structured `unavailable` beside the legs that answered, never a throw.
 */

import { tool } from '@pipeline-builder/ai-core';
import type { ToolSet } from '@pipeline-builder/ai-core';
import { SYSTEM_ORG_ID, SYSTEM_ACTOR_ID } from '@pipeline-builder/api-core';
import { z } from 'zod';

import type { AgentToolDeps, ToolMeta } from '../tool-deps.js';
import { ResourceId } from '../tool-deps.js';
import { asArray, asRecord, asUntrusted, ListFilter, listPage, listQuery, pickFields, settleRead, unwrap } from '../tool-helpers.js';
import type { Unavailable } from '../tool-helpers.js';

/** The most rows any one list here puts in front of the model. */
const MAX_ROWS = 20;
/** When a NAMED entity's compliance checks are looked for, how far back (the route has no entity filter). */
const NAMED_ENTITY_WINDOW = 100;
/** Character caps for text someone else wrote. */
const NAME_CHARS = 120;
const DESCRIPTION_CHARS = 200;
const NOTE_CHARS = 300;
const DETAILS_CHARS = 300;
const RELEASE_NOTES_CHARS = 400;
/** How many violations of one compliance check are listed. */
const MAX_VIOLATIONS = 3;
/** How many tags of one rule are listed. */
const MAX_TAGS = 10;

/** App routes the answers link to (frontend/pages/dashboard). */
const LINKS = {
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
} as const;

const pipelineLink = (id: unknown): string => (typeof id === 'string' && id ? `/dashboard/pipelines/${encodeURIComponent(id)}` : '/dashboard/pipelines');

/** What a leg says when its service is switched off on this instance. */
const COMPLIANCE_OFF: Unavailable = { kind: 'disabled', message: 'Compliance is turned off on this instance.' };
const BILLING_OFF: Unavailable = { kind: 'disabled', message: 'Billing is turned off on this instance: there is no plan price or invoice to read, only quota usage.' };

/** The rows a leg may keep: those whose org is in `allowed` (case-insensitive). */
function orgIn(allowed: ReadonlyArray<string | undefined>): (orgId: unknown) => boolean {
  const set = new Set(allowed.filter((o): o is string => typeof o === 'string' && o.length > 0).map((o) => o.toLowerCase()));
  return (orgId) => typeof orgId === 'string' && set.has(orgId.toLowerCase());
}

/** Keys of an audit `details` object that are personal or secret-bearing: dropped before anything is shown. */
const PII_KEY = /e-?mail|^ip$|ipaddress|^ips$|useragent|user_agent|session|token|password|secret|cookie|phone/i;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const IPV4 = /\b\d{1,3}(?:\.\d{1,3}){3}\b/g;

/** `details` without personal keys (recursively), as JSON with any email or IPv4 left in a value replaced. */
function scrubDetails(details: unknown): string | null {
  const strip = (v: unknown, depth: number): unknown => {
    if (depth > 4) return '[…]';
    if (Array.isArray(v)) return v.slice(0, MAX_ROWS).map((x) => strip(x, depth + 1));
    if (v && typeof v === 'object') {
      return Object.fromEntries(Object.entries(v as Record<string, unknown>)
        .filter(([k]) => !PII_KEY.test(k))
        .map(([k, x]) => [k, strip(x, depth + 1)]));
    }
    return v;
  };
  if (details === undefined || details === null) return null;
  const rec = asRecord(details);
  if (Object.keys(rec).length === 0) return null;
  return JSON.stringify(strip(rec, 0)).replace(EMAIL, '[email]').replace(IPV4, '[ip]');
}

/** A rule's check in one line: `field op value` per condition, joined by the rule's mode. */
function ruleCheck(r: Record<string, unknown>): string | null {
  const conditions = asArray(r.conditions).map(asRecord);
  const one = (c: Record<string, unknown>) => `${String(c.field ?? '?')} ${String(c.operator ?? '?')}${c.value === undefined ? '' : ` ${JSON.stringify(c.value)}`}`;
  if (conditions.length > 0) return conditions.map(one).join(r.conditionMode === 'any' ? ' OR ' : ' AND ');
  return r.field ? one(r) : null;
}

/** One quota dimension, as check_quota_headroom shapes it. */
function quotaDimensions(quota: unknown) {
  const q = asRecord(asRecord(quota).quota ?? quota);
  const dims = Object.entries(asRecord(q.quotas)).map(([type, v]) => {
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
    dimensions: dims,
    atRisk: dims.filter((d) => !d.unlimited && typeof d.remaining === 'number' && typeof d.limit === 'number'
      && d.limit > 0 && d.remaining <= d.limit * 0.1).map((d) => d.type),
  };
}

/** The entity kinds `recent_changes` filters on (platform audit `targetType`s). */
const CHANGE_ENTITIES = ['pipeline', 'plugin', 'plugin-install', 'rule', 'policy', 'exemption', 'pipeline_template', 'organization'] as const;
type ChangeEntity = typeof CHANGE_ENTITIES[number];
/** The entities the compliance check log also records (its `target`). */
const CHECKED_ENTITIES: ReadonlySet<string> = new Set<ChangeEntity>(['pipeline', 'plugin']);
/** Audit targets whose id is a PERSON's: the id is withheld. */
const PERSON_TARGETS: ReadonlySet<string> = new Set(['user', 'invitation', 'access-key', 'service-account', 'device-authorization', 'step-up']);

function changeLink(targetType: unknown, targetId: unknown): string {
  switch (targetType) {
    case 'pipeline': return pipelineLink(targetId);
    case 'plugin': case 'plugin-listing': case 'plugin-listing-version': return LINKS.plugins;
    case 'plugin-install': return LINKS.installs;
    case 'rule': return LINKS.rules;
    case 'policy': return LINKS.policies;
    case 'exemption': return LINKS.exemptions;
    case 'pipeline_template': return LINKS.templates;
    case 'organization': return LINKS.settings;
    default: return LINKS.audit;
  }
}

/** Who decides each kind of request, by role (no person is named): the approver while it waits, the decider once decided. */
const DECIDERS = {
  exemption: 'a compliance reviewer in your organization (compliance:write)',
  install: 'a plugin approver in your organization (plugin_installs:manage)',
  publish: 'platform moderation (the system organization)',
  publishAuto: 'an auto-approval rule',
  publishWithdrawn: 'your publisher (withdrawn)',
} as const;

export const platformReadToolMeta: Record<string, ToolMeta> = {
  list_compliance_rules: { requires: { permission: 'compliance:read', service: 'compliance' }, scope: 'own-and-parent' },
  my_requests: { scope: 'own-org' },
  toolchain_releases: { requires: { permission: 'pipelines:read' }, scope: 'own-org' },
  recent_changes: { requires: { permission: 'audit:read' }, scope: 'own-org' },
  usage_spend: { requires: { permission: 'quotas:read' }, scope: 'own-org' },
};

export function platformReadTools(deps: AgentToolDeps): ToolSet {
  const { compliance, plugin, platform, quota, billing, profile } = deps;
  const ownOrg = orgIn([deps.orgId]);

  return {
    list_compliance_rules: tool({
      description:
        "List the compliance rules that apply to the organization: its own, its parent org's propagated ones, and the "
        + 'published catalog with whether the org subscribed. Each rule: name, target (pipeline/plugin), severity, scope, '
        + 'what it checks, and whether it is enforced (active, and its policy active). Use it for "why was this blocked?" '
        + 'and "which rules do we have?". Read-only.',
      inputSchema: z.object({
        search: ListFilter.describe('Part of a rule name'),
      }),
      execute: async ({ search }) => {
        if (!profile.complianceEnabled) return { unavailable: COMPLIANCE_OFF };
        const name = listQuery({ name: search });
        const [rules, catalog] = await Promise.all([
          settleRead(async () => compliance.get(`/compliance/rules?limit=${MAX_ROWS}&sortBy=priority&sortOrder=desc${name}`)),
          settleRead(async () => compliance.get(`/compliance/published-rules?limit=${MAX_ROWS}${name}`)),
        ]);
        // Own + parent (propagated) + the system org's published rules — what the route itself widens to.
        const ruleScope = orgIn([deps.orgId, profile.parentOrgId, SYSTEM_ORG_ID]);
        const catalogScope = orgIn([SYSTEM_ORG_ID]);

        const shapeRule = (r: Record<string, unknown>) => ({
          ...pickFields(r, ['id', 'target', 'severity', 'scope', 'priority', 'isActive', 'policyInactive', 'inherited', 'sourceOrgName', 'propagateToChildren', 'effectiveFrom', 'effectiveUntil']),
          name: asUntrusted(r.name, NAME_CHARS),
          enforced: r.isActive === true && r.policyInactive !== true,
          tags: asArray<unknown>(r.tags).filter((t) => typeof t === 'string').slice(0, MAX_TAGS),
          description: asUntrusted(r.description, DESCRIPTION_CHARS),
          checks: asUntrusted(ruleCheck(r), NOTE_CHARS),
          link: LINKS.rules,
        });

        let rulesOut: unknown;
        if (rules.ok) {
          const page = listPage(rules.value, 'rules');
          rulesOut = { rows: page.rows.filter((r) => ruleScope(r.orgId)).slice(0, MAX_ROWS).map(shapeRule), hasMore: page.hasMore, link: LINKS.rules };
        } else {
          rulesOut = { unavailable: rules.unavailable };
        }
        let catalogOut: unknown;
        if (catalog.ok) {
          const page = listPage(catalog.value, 'rules');
          catalogOut = {
            rows: page.rows.filter((r) => r.orgId === undefined || catalogScope(r.orgId)).slice(0, MAX_ROWS).map((r) => ({
              ...pickFields(r, ['id', 'target', 'severity', 'subscribed', 'isActive']),
              name: asUntrusted(r.name, NAME_CHARS),
              description: asUntrusted(r.description, DESCRIPTION_CHARS),
              checks: asUntrusted(ruleCheck(r), NOTE_CHARS),
            })),
            hasMore: page.hasMore,
            link: LINKS.catalog,
          };
        } else {
          catalogOut = { unavailable: catalog.unavailable };
        }
        return { ...(search ? { search } : {}), rules: rulesOut, publishedCatalog: catalogOut };
      },
    }),

    my_requests: tool({
      description:
        "List the organization's requests and where each stands: compliance exemption requests, plugin install requests "
        + 'and install change requests, and plugin publish requests. Each: what was asked, status, when, who decides (by '
        + 'role), and the decision note. Use it for "is my exemption approved?", "why was my request rejected?", "what is '
        + 'waiting?". Read-only.',
      inputSchema: z.object({
        kind: z.enum(['exemption', 'install', 'publish']).optional().describe('Only one kind of request'),
      }),
      execute: async ({ kind }) => {
        const want = (k: 'exemption' | 'install' | 'publish') => kind === undefined || kind === k;
        const [exemptions, installs, publish] = await Promise.all([
          !want('exemption') ? null
            : !profile.complianceEnabled ? { ok: false as const, unavailable: COMPLIANCE_OFF }
              : settleRead(async () => compliance.get(`/compliance/exemptions?limit=${MAX_ROWS}`)),
          // `/plugins/installs` (plugins:read), not `/installs/change-requests`: the
          // latter is the APPROVERS' queue (plugin_installs:manage), so it refused
          // exactly the members who file requests. The install rows carry both the
          // install requests (pending_approval / denied) and each pending change.
          want('install') ? settleRead(async () => plugin.get('/plugins/installs')) : null,
          want('publish') ? settleRead(async () => plugin.get(`/plugins/publish-requests?limit=${MAX_ROWS}`)) : null,
        ]);

        const out: Record<string, unknown> = {};
        if (exemptions) {
          out.exemptions = exemptions.ok
            ? {
              rows: listPage(exemptions.value, 'exemptions').rows.filter((r) => ownOrg(r.orgId)).slice(0, MAX_ROWS).map((r) => ({
                ...pickFields(r, ['id', 'ruleId', 'entityType', 'entityId', 'status', 'expiresAt', 'createdAt', 'updatedAt']),
                entityName: asUntrusted(r.entityName, NAME_CHARS),
                reason: asUntrusted(r.reason, NOTE_CHARS),
                decider: DECIDERS.exemption,
                decisionNote: asUntrusted(r.rejectionReason, NOTE_CHARS),
                link: LINKS.exemptions,
              })),
              link: LINKS.exemptions,
            }
            : { unavailable: exemptions.unavailable };
        }
        if (installs) {
          out.installs = installs.ok
            ? {
              rows: asArray(unwrap<{ installs?: unknown[] }>(installs.value)?.installs).map(asRecord)
                // Own rows only: an inherited (parent org's) install is not this org's request.
                .filter((r) => r.inherited !== true && (r.status === 'pending_approval' || r.status === 'denied' || asRecord(r.pendingChange).requestedAt !== undefined))
                .slice(0, MAX_ROWS)
                .map((r) => {
                  const change = r.pendingChange ? asRecord(r.pendingChange) : null;
                  return {
                    installId: r.id ?? null,
                    listing: `${String(r.publisherHandle ?? '')}/${String(r.name ?? '')}`,
                    request: change ? 'change' : 'install',
                    status: change ? 'pending' : r.status,
                    current: pickFields(r, ['versionPolicy', 'pinnedVersion', 'resolvedVersion']),
                    ...(change
                      ? { requested: { ...pickFields(change, ['version', 'versionPolicy', 'requestedAt']), note: asUntrusted(change.note, NOTE_CHARS) } }
                      : { requestedAt: r.createdAt ?? null }),
                    decidedAt: change ? null : r.decidedAt ?? null,
                    decider: DECIDERS.install,
                    link: LINKS.installs,
                  };
                }),
              link: LINKS.installs,
            }
            : { unavailable: installs.unavailable };
        }
        if (publish) {
          const inScope = orgIn([deps.orgId, profile.parentOrgId]);
          out.publishRequests = publish.ok
            ? {
              rows: asArray(unwrap<{ requests?: unknown[] }>(publish.value)?.requests).map(asRecord)
                .filter((r) => r.submittedOrgId === null || r.submittedOrgId === undefined || inScope(r.submittedOrgId))
                .slice(0, MAX_ROWS)
                .map((r) => ({
                  ...pickFields(r, ['id', 'kind', 'status', 'listingName', 'version', 'submittedAt', 'decidedAt', 'executing']),
                  decider: r.status === 'withdrawn' ? DECIDERS.publishWithdrawn : r.autoRuleId ? DECIDERS.publishAuto : DECIDERS.publish,
                  decisionNote: asUntrusted(r.reason, NOTE_CHARS),
                  executionError: asUntrusted(r.executionError, NOTE_CHARS),
                  link: LINKS.publishRequests,
                })),
              hasMore: typeof asRecord(unwrap(publish.value)).nextCursor === 'string',
              link: LINKS.publishRequests,
            }
            : { unavailable: publish.unavailable };
        }
        return out;
      },
    }),

    toolchain_releases: tool({
      description:
        "Read the organization's managed toolchain (the build image + cdk-synth release its pipelines run): the effective "
        + 'release and why (org default, inherited, canary, platform default), how many pipelines pin or lag a release, and '
        + 'the releases it may choose with their tool versions, release notes and scan findings. Use it for "which '
        + 'toolchain do we run?" and "should we upgrade?". Read-only.',
      inputSchema: z.object({}),
      execute: async () => {
        // The org's own panel + its eligible releases (pipelines:read). NOT the
        // Toolchain console's `/releases` (+ `/adoption`): those are system-org
        // `toolchain:operate` at aal2 and adoption spans every tenant.
        const [panel, eligible] = await Promise.all([
          settleRead(async () => plugin.get('/plugins/toolchain/org-default')),
          settleRead(async () => plugin.get('/plugins/toolchain/eligible')),
        ]);
        const release = (v: unknown) => {
          const r = asRecord(v);
          return {
            ...pickFields(r, ['releaseVersion', 'status', 'relation']),
            toolchain: pickFields(r.toolchain, ['pipelineManager', 'awsCdk', 'cdkAssets', 'node']),
            releaseNotes: asUntrusted(r.releaseNotes, RELEASE_NOTES_CHARS),
            scan: pickFields(r.scan, ['scannedAt', 'criticalFixable', 'highFixable', 'kev']),
          };
        };
        let org: unknown;
        if (panel.ok) {
          const p = asRecord(unwrap(panel.value));
          const own = p.orgDefault ? asRecord(p.orgDefault) : null;
          org = {
            effective: pickFields(p.effective, ['releaseVersion', 'resolvedVia']),
            orgDefault: own ? { ...pickFields(own, ['releaseVersion', 'setAt']), reason: asUntrusted(own.reason, NOTE_CHARS) } : null,
            inheritedFromParent: typeof p.inheritedFrom === 'string' && p.inheritedFrom.length > 0,
            canary: pickFields(p.canary, ['member', 'releaseVersion', 'effective']),
            platformDefault: p.platformDefault ?? null,
            pipelines: pickFields(p.counts, ['pipelines', 'pinned', 'behind']),
            pinnedReleases: asArray(p.pinnedReleases).slice(0, MAX_ROWS).map((x) => pickFields(x, ['releaseVersion', 'pipelines'])),
          };
        } else {
          org = { unavailable: panel.unavailable };
        }
        let choices: unknown;
        if (eligible.ok) {
          const e = asRecord(unwrap(eligible.value));
          const releases = asArray(e.releases);
          choices = {
            platformDefault: e.platformDefault ?? null,
            releases: releases.slice(0, MAX_ROWS).map(release),
            hasMore: releases.length > MAX_ROWS,
            retiredInUse: asArray(e.retiredInUse).slice(0, MAX_ROWS).map(release),
          };
        } else {
          choices = { unavailable: eligible.unavailable };
        }
        return { organization: org, eligible: choices, link: LINKS.toolchain };
      },
    }),

    recent_changes: tool({
      description:
        "Read who changed what and when in the organization: the platform audit trail (action, target, outcome, the actor's "
        + 'role) and the compliance check log (which entity was checked, the verdict and the rules it failed). Filter by '
        + 'entity kind and id. No emails, IPs, user agents or session ids. Use it for "who changed this pipeline?" and '
        + '"what changed before it broke?". Read-only.',
      inputSchema: z.object({
        entity: z.enum(CHANGE_ENTITIES).optional().describe('Only changes to this kind of entity'),
        id: ResourceId.optional().describe('Only changes to this entity id'),
      }),
      execute: async ({ entity, id }) => {
        // `orgId=` pins a platform superadmin, whom `GET /audit` does not pin
        // itself (a tenant caller is pinned by the route and the param is ignored).
        const auditQs = `limit=${MAX_ROWS}${listQuery({ orgId: deps.orgId, targetType: entity, targetId: id })}`;
        const readChecks = entity === undefined || CHECKED_ENTITIES.has(entity);
        const [events, checks] = await Promise.all([
          settleRead(async () => platform.get(`/audit?${auditQs}`)),
          !readChecks ? null
            : !profile.complianceEnabled ? { ok: false as const, unavailable: COMPLIANCE_OFF }
              : settleRead(async () => compliance.get(`/compliance/audit?limit=${id ? NAMED_ENTITY_WINDOW : MAX_ROWS}${listQuery({ target: entity })}`)),
        ]);

        let platformEvents: unknown;
        if (events.ok) {
          const body = asRecord(unwrap(events.value));
          const rows = asArray(body.events).map(asRecord)
            .filter((e) => ownOrg(e.orgId) || ownOrg(e.affectedOrgId));
          platformEvents = {
            rows: rows.slice(0, MAX_ROWS).map((e) => {
              const personTarget = PERSON_TARGETS.has(String(e.targetType));
              return {
                ...pickFields(e, ['action', 'targetType', 'outcome']),
                ...(personTarget ? {} : pickFields(e, ['targetId'])),
                at: e.occurredAt ?? e.createdAt ?? null,
                who: {
                  actor: e.actorId === SYSTEM_ACTOR_ID ? 'system' : 'person',
                  role: typeof e.actorRole === 'string' ? e.actorRole : null,
                  impersonated: typeof e.impersonatorId === 'string' && e.impersonatorId.length > 0,
                },
                details: asUntrusted(scrubDetails(e.details), DETAILS_CHARS),
                link: changeLink(e.targetType, e.targetId),
              };
            }),
            hasMore: asRecord(body.pagination).hasMore === true,
            link: LINKS.audit,
          };
        } else {
          platformEvents = { unavailable: events.unavailable };
        }

        let complianceChecks: unknown;
        if (checks) {
          if (checks.ok) {
            const page = listPage(checks.value, 'entries');
            const rows = page.rows.filter((r) => ownOrg(r.orgId) && (!id || r.entityId === id));
            complianceChecks = {
              rows: rows.slice(0, MAX_ROWS).map((r) => {
                const violations = asArray(r.violations).map(asRecord);
                return {
                  ...pickFields(r, ['action', 'target', 'entityId', 'result', 'ruleCount']),
                  entityName: asUntrusted(r.entityName, NAME_CHARS),
                  at: r.createdAt ?? null,
                  violationCount: violations.length,
                  violations: violations.slice(0, MAX_VIOLATIONS).map((v) => ({
                    ruleName: asUntrusted(v.ruleName, NAME_CHARS),
                    severity: v.severity ?? null,
                    message: asUntrusted(v.message, DESCRIPTION_CHARS),
                  })),
                  link: r.target === 'pipeline' ? pipelineLink(r.entityId) : LINKS.plugins,
                };
              }),
              hasMore: page.hasMore || rows.length > MAX_ROWS,
            };
          } else {
            complianceChecks = { unavailable: checks.unavailable };
          }
        }
        return {
          ...(entity ? { entity } : {}),
          ...(id ? { id } : {}),
          platformEvents,
          ...(complianceChecks !== undefined ? { complianceChecks } : {}),
        };
      },
    }),

    usage_spend: tool({
      description:
        'Read what the organization uses and pays for this period: its plan, price, billing period and seats (from '
        + 'billing), and per-dimension quota use vs limit with reset times and the dimensions near their cap (AI calls, '
        + 'API calls, pipelines, plugins, storage…). Both are the live CURRENT period. Use it for "how much have we used?", '
        + '"what does our plan cost?", "are we near a limit?". Read-only.',
      inputSchema: z.object({}),
      execute: async () => {
        // `GET /quotas` is the same route check_quota_headroom reads (the
        // token's org). NOT `/quotas/:orgId/own-usage`: the waypoint admits only
        // sa/billing to it. Billing's own usage block is that same pooled
        // snapshot, so it is not repeated here.
        const [bill, quotas] = await Promise.all([
          profile.billingEnabled
            ? settleRead(async () => billing.get('/billing/usage'))
            : { ok: false as const, unavailable: BILLING_OFF },
          settleRead(async () => quota.get('/quotas')),
        ]);
        let billingOut: unknown;
        if (bill.ok) {
          const b = asRecord(unwrap(bill.value));
          billingOut = {
            period: pickFields(b.period, ['start', 'end', 'daysElapsed', 'daysRemaining']),
            subscription: b.subscription ? pickFields(b.subscription, ['planName', 'tier', 'interval', 'priceCents']) : null,
            cost: pickFields(b.cost, ['subscriptionCents', 'currency']),
            seats: b.seats ? pickFields(b.seats, ['used', 'limit']) : null,
            link: LINKS.billing,
          };
        } else {
          billingOut = { unavailable: bill.unavailable };
        }
        return {
          billing: billingOut,
          quotas: quotas.ok ? { ...quotaDimensions(unwrap(quotas.value)), link: LINKS.quotas } : { unavailable: quotas.unavailable },
        };
      },
    }),
  };
}
