// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Platform knowledge: what the docs say, what the product can do, and what an
 * error means.
 *
 *  - `answer_how_to` searches the docs index with one to three phrasings of a
 *    question, so a question worded unlike the docs still lands.
 *  - `explain_capability` answers "can we / which plan / who may" from the
 *    api-core catalogs AT RUNTIME (feature metadata, tier features, tier limits,
 *    the permission catalog and role bundles, the Ask proposal permissions) plus
 *    the caller's own profile — nothing generated, so nothing to drift.
 *  - `explain_error` maps an `ErrorCode` (or a pasted error message) to its HTTP
 *    status, its row in docs/error-handling.md and any runbook naming it.
 *
 * All three read only the docs corpus and api-core's own tables: no peer call,
 * no org data beyond the caller profile the turn already holds.
 */

import { ASK_TOP_K, askSources, buildGroundingContext, tool } from '@pipeline-builder/ai-core';
import type { AskSource, GroundingHit, GroundingIndex, ToolSet } from '@pipeline-builder/ai-core';
import {
  ALL_FEATURE_FLAGS,
  ALL_PERMISSIONS,
  ASK_PROPOSAL_PERMISSION,
  ErrorCode,
  FEATURE_METADATA,
  getStatusForErrorCode,
  getTierLimits,
  hasPermission,
  PERMISSION_CATALOG,
  PLAN_TIERS,
  QUOTA_CATALOG,
  ROLE_PERMISSIONS,
  STANDARD_TIERS,
  TIER_FEATURES,
  VALID_QUOTA_TYPES,
  type FeatureFlag,
  type Permission,
  type PlanTier,
  type PlanTierLimits,
  type QuotaType,
} from '@pipeline-builder/api-core';
import { z } from 'zod';

import type { AgentToolDeps, CallerProfile, ToolMeta } from '../tool-deps.js';

/** Docs/catalog only, offered to everyone. */
export const knowledgeToolMeta: Record<string, ToolMeta> = {
  answer_how_to: { scope: 'catalog' },
  explain_capability: { scope: 'catalog' },
  explain_error: { scope: 'catalog' },
};

// ---------------------------------------------------------------------------
// Docs search
// ---------------------------------------------------------------------------

/** How many phrasings one `answer_how_to` call may search. */
export const MAX_QUERIES = 3;

/**
 * Search several phrasings and merge: one hit per chunk id, its BEST score
 * across the phrasings, best first, cut to `k`.
 */
export function searchMerged(index: GroundingIndex, queries: readonly string[], k: number): GroundingHit[] {
  const best = new Map<string, GroundingHit>();
  for (const q of queries) {
    for (const hit of index.search(q, k)) {
      const seen = best.get(hit.doc.id);
      if (!seen || hit.score > seen.score) best.set(hit.doc.id, hit);
    }
  }
  return [...best.values()].sort((a, b) => b.score - a.score).slice(0, k);
}

/** The few docs that cover a topic, for a "read more" list (no context text). */
function docsFor(index: GroundingIndex, query: string, k = 3): AskSource[] {
  return askSources(index.search(query, k));
}

// ---------------------------------------------------------------------------
// explain_capability
// ---------------------------------------------------------------------------

/** The tier limits a feature is metered or bounded by. */
export const FEATURE_LIMITS: Readonly<Record<FeatureFlag, readonly (keyof PlanTierLimits)[]>> = {
  ai_generation: ['aiCalls'],
  bulk_operations: [],
  custom_integrations: [],
  sso: ['idpConfigs'],
  advanced_reporting: ['doraRetentionDays'],
  team_usage_analytics: [],
  compliance_standard: [],
  compliance_advanced: [],
  stakeholder_reports: [],
  verified_publisher: [],
  support_standard: ['supportContacts'],
  support_priority: ['supportContacts'],
  support_premium: ['supportPremiumContacts'],
};

/**
 * The permissions that USE each feature: every permission a route gated by the
 * feature requires (`test/knowledge-tools.test.ts` holds this to the generated
 * route table), plus, for a feature checked inside a handler instead of by a
 * route gate, the permissions of the routes that handler serves.
 */
export const FEATURE_PERMISSIONS: Readonly<Record<FeatureFlag, readonly Permission[]>> = {
  ai_generation: ['pipelines:read', 'pipelines:write', 'plugins:read', 'plugins:write', 'templates:read'],
  bulk_operations: ['pipelines:write', 'plugins:write'],
  custom_integrations: [],
  sso: ['org_idp:write'],
  advanced_reporting: ['reports:read', 'reports:rollup', 'pipelines:read', 'pipelines:write', 'org_settings:write'],
  team_usage_analytics: ['billing:read'],
  compliance_standard: ['compliance:read', 'compliance:write'],
  compliance_advanced: ['compliance:read', 'compliance:write'],
  stakeholder_reports: ['reports:read', 'reports:write', 'reports:publish', 'org_settings:write'],
  verified_publisher: ['publishers:manage'],
  support_standard: ['messages:read', 'org_settings:write'],
  support_priority: ['messages:read', 'org_settings:write'],
  support_premium: ['messages:read', 'org_settings:write'],
};

/** What the catalogs alone do not say about a feature, in one line. */
const FEATURE_NOTES: Partial<Record<FeatureFlag, string>> = {
  ai_generation: 'On Developer it is a trial bounded by the tier\'s AI calls. A call answered by the organization\'s own provider key spends no AI calls.',
  custom_integrations: 'An Enterprise entitlement: no route checks it today, so nothing is locked without it.',
  sso: 'IdP configuration needs org_idp:write; group-to-Role mappings need roles:manage.',
  compliance_standard: 'Gates subscribing to the curated CI/CD best-practice rule set; your own rules need no add-on.',
  compliance_advanced: 'Gates subscribing to the SOC2 / PCI-DSS / CIS rule libraries; requires Standard Compliance.',
  stakeholder_reports: 'On-demand dashboards stay available under reports:read; this gates saving, scheduling and publishing reports.',
  verified_publisher: 'Eligibility to APPLY for the Verified badge; the badge itself is awarded by system-org review, never bought.',
  support_standard: 'Sold only as an add-on, at every plan. Cases are opened by the organization\'s designated support contacts, named by an admin (org_settings:write).',
  support_priority: 'Sold only as an add-on, at every plan. Cases are opened by the organization\'s designated support contacts, named by an admin (org_settings:write).',
  support_premium: 'Sold only as an add-on, at every plan, as an upgrade of a Standard or Priority contact; the only level that may open an urgent case.',
};

/** Words too common to say which capability a topic means. */
const TOPIC_STOPWORDS = new Set(['a', 'an', 'the', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'with', 'by', 'my', 'our', 'we', 'i', 'is', 'are', 'can', 'do', 'how', 'what', 'who', 'which', 'use', 'feature', 'plan']);

/** Lowercase word tokens (stopwords dropped, plurals folded), for matching a topic against names and descriptions. */
function words(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9]+/g) ?? [])
    .filter((w) => !TOPIC_STOPWORDS.has(w))
    .map((w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w));
}

type Candidate =
  | { kind: 'feature'; key: FeatureFlag; label: string; text: string }
  | { kind: 'limit'; key: QuotaType | 'seats'; label: string; text: string }
  | { kind: 'permission'; key: Permission; label: string; text: string };

/** Everything `explain_capability` can explain, with the text it is matched on. */
function candidates(): Candidate[] {
  return [
    ...ALL_FEATURE_FLAGS.map((key): Candidate => ({ kind: 'feature', key, label: FEATURE_METADATA[key].label, text: FEATURE_METADATA[key].description })),
    ...VALID_QUOTA_TYPES.map((key): Candidate => ({ kind: 'limit', key, label: QUOTA_CATALOG[key].labelPlural, text: `${QUOTA_CATALOG[key].label} ${QUOTA_CATALOG[key].description}` })),
    { kind: 'limit', key: 'seats', label: 'Member seats', text: 'Members users people on the account' },
    ...PERMISSION_CATALOG.map((p): Candidate => ({ kind: 'permission', key: p.id, label: p.label, text: `${p.description} ${p.category}` })),
  ];
}

/**
 * How well `topic` names a candidate: an exact key or label wins outright;
 * otherwise the share of the topic's words found in the key and label (heavy)
 * or the description (light).
 */
function matchScore(topic: string, c: Candidate): number {
  const t = topic.trim().toLowerCase();
  if (t === c.key.toLowerCase() || t === c.label.toLowerCase()) return 100;
  const tw = words(topic);
  if (tw.length === 0) return 0;
  const name = new Set([...words(c.key), ...words(c.label)]);
  const desc = new Set(words(c.text));
  let score = 0;
  for (const w of tw) {
    if (name.has(w)) score += 10;
    else if (desc.has(w)) score += 3;
  }
  // A feature outranks a permission that merely shares a word ("reports").
  const bias = c.kind === 'feature' ? 1 : c.kind === 'limit' ? 0.5 : 0;
  return score > 0 ? (score / tw.length) + bias : 0;
}

/** Below this a candidate is not a match, only a suggestion: at least one topic word in its description. */
const MATCH_FLOOR = 3;

const tierName = (t: PlanTier): string => PLAN_TIERS[t].label;
const limitValue = (n: number): number | 'unlimited' => (n === -1 ? 'unlimited' : n);

/** The built-in Roles whose bundle carries a permission. */
function rolesHolding(p: Permission): string[] {
  return (Object.keys(ROLE_PERMISSIONS) as Array<keyof typeof ROLE_PERMISSIONS>).filter((r) => ROLE_PERMISSIONS[r].includes(p));
}

function permissionFacts(p: Permission, profile: CallerProfile) {
  return {
    id: p,
    label: PERMISSION_CATALOG.find((m) => m.id === p)?.label ?? p,
    builtInRoles: rolesHolding(p),
    youHold: hasPermission(profile.permissions, p, profile.isSuperAdmin),
  };
}

/** A tier limit by plan, and on the caller's plan. */
function limitFacts(field: keyof PlanTierLimits, profile: CallerProfile) {
  const label = field in QUOTA_CATALOG ? QUOTA_CATALOG[field as QuotaType].labelPlural : field === 'seats' ? 'Member seats' : field;
  const tiers = profile.billingEnabled ? STANDARD_TIERS : [profile.tier];
  return {
    limit: field,
    label,
    onYourPlan: limitValue(getTierLimits(profile.tier)[field]),
    byPlan: Object.fromEntries(tiers.map((t) => [tierName(t), limitValue(getTierLimits(t)[field])])),
  };
}

function explainFeature(key: FeatureFlag, deps: AgentToolDeps) {
  const { profile } = deps;
  const meta = FEATURE_METADATA[key];
  const inTier = TIER_FEATURES[profile.tier]?.includes(key) ?? false;
  const has = profile.isSuperAdmin || profile.features.includes(key);
  const askDrafts = key === 'ai_generation'
    ? Object.entries(ASK_PROPOSAL_PERMISSION).map(([kind, perm]) => ({ draft: kind, applyNeeds: perm ?? 'the permission of each setting it changes' }))
    : undefined;
  return {
    kind: 'feature' as const,
    key,
    label: meta.label,
    description: meta.description,
    plans: profile.billingEnabled
      ? { includedIn: STANDARD_TIERS.filter((t) => TIER_FEATURES[t].includes(key)).map(tierName), notIncludedIn: STANDARD_TIERS.filter((t) => !TIER_FEATURES[t].includes(key)).map(tierName) }
      : { billing: 'off', note: 'Billing is off on this instance: plans are not sold, and every organization is on the uncapped tier.' },
    yourOrganization: {
      plan: tierName(profile.tier),
      hasIt: has,
      // An org can hold a feature its tier lacks: an add-on bundle or an override grants it.
      via: !has ? null : profile.isSuperAdmin ? 'platform administrator' : inTier ? 'plan' : 'add-on or grant',
    },
    limits: FEATURE_LIMITS[key].map((f) => limitFacts(f, profile)),
    whoMayUse: FEATURE_PERMISSIONS[key].map((p) => permissionFacts(p, profile)),
    ...(askDrafts ? { askDrafts } : {}),
    ...(FEATURE_NOTES[key] ? { note: FEATURE_NOTES[key] } : {}),
    docs: docsFor(deps.index, `${meta.label} ${meta.description}`),
  };
}

function explainLimit(key: QuotaType | 'seats', deps: AgentToolDeps) {
  const label = key === 'seats' ? 'Member seats' : QUOTA_CATALOG[key].labelPlural;
  return {
    kind: 'limit' as const,
    key,
    ...(key === 'seats' ? { description: 'Members (active users and pending invitations) the account may have' } : { description: QUOTA_CATALOG[key].description, resets: QUOTA_CATALOG[key].accrual === 'flow' ? 'every period' : 'never: it is a level you free or raise' }),
    ...limitFacts(key, deps.profile),
    raisedBy: deps.profile.billingEnabled ? 'A higher plan or an add-on bundle (Billing).' : 'Nothing to raise: billing is off and limits are uncapped.',
    docs: docsFor(deps.index, `${label} quota limit`),
  };
}

function explainPermission(key: Permission, deps: AgentToolDeps) {
  const meta = PERMISSION_CATALOG.find((m) => m.id === key)!;
  const features = ALL_FEATURE_FLAGS.filter((f) => FEATURE_PERMISSIONS[f].includes(key));
  return {
    kind: 'permission' as const,
    ...permissionFacts(key, deps.profile),
    description: meta.description,
    category: meta.category,
    grantedBy: 'A Role that carries it; an organization admin assigns Roles (roles:manage, members:manage).',
    ...(features.length > 0 ? { usedByFeatures: features.map((f) => FEATURE_METADATA[f].label) } : {}),
    askDraftsItApplies: Object.entries(ASK_PROPOSAL_PERMISSION).filter(([, p]) => p === key).map(([kind]) => kind),
    docs: docsFor(deps.index, `${meta.label} permission ${key}`),
  };
}

// ---------------------------------------------------------------------------
// explain_error
// ---------------------------------------------------------------------------

/** An error code as it appears in a message or a docs table. */
const CODE_PATTERN = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b|\b[A-Z]{4,}\b/g;
/** Most codes one pasted message is explained for. */
const MAX_CODES = 3;
/** Chunks searched per code before the literal-match filter. */
const CODE_SEARCH_K = 20;
/** Cap on one documented meaning (a table row's "When" cell). */
const MEANING_CHARS = 1200;

const KNOWN_CODES: ReadonlySet<string> = new Set(Object.values(ErrorCode));

/** The `| \`CODE\` … | status | when |` row naming `code` in a chunk, parsed. */
function tableRow(text: string, code: string): { status: string | null; meaning: string } | null {
  for (const line of text.split('\n')) {
    if (!line.startsWith('|')) continue;
    const cells = line.slice(1).split(/(?<!\\)\|/).map((c) => c.trim());
    if (!cells[0]?.includes(`\`${code}\``)) continue;
    const status = /^\d{3}\b/.exec(cells[1] ?? '')?.[0] ?? null;
    const meaning = (status ? cells.slice(2) : cells.slice(1)).filter(Boolean).join(' — ').replace(/\\\|/g, '|');
    return { status, meaning: meaning.length > MEANING_CHARS ? `${meaning.slice(0, MEANING_CHARS)}… [CUT: read the linked section for the rest]` : meaning };
  }
  return null;
}

function explainCode(code: string, index: GroundingIndex) {
  const hits = index.search(code, CODE_SEARCH_K).filter((h) => h.doc.text.includes(`\`${code}\``) || new RegExp(`\\b${code}\\b`).test(h.doc.text));
  const reference = hits.find((h) => (h.doc.doc ?? h.doc.id).startsWith('error-handling.md') && tableRow(h.doc.text, code));
  const anyRow = reference ?? hits.find((h) => tableRow(h.doc.text, code));
  const row = anyRow ? tableRow(anyRow.doc.text, code) : null;
  const known = KNOWN_CODES.has(code);
  const runbooks = hits.filter((h) => (h.doc.doc ?? h.doc.id).startsWith('runbooks/'));
  const seeAlso = hits.filter((h) => h !== anyRow && !runbooks.includes(h)).slice(0, 3);
  return {
    code,
    // An ErrorCode's status is the platform's; a narrower code (one carried in `details`) has its docs row's.
    status: known ? getStatusForErrorCode(code as ErrorCode) : row?.status ? Number(row.status) : null,
    known: known || row !== null,
    meaning: row?.meaning ?? null,
    section: anyRow ? askSources([anyRow])[0] : null,
    runbooks: askSources(runbooks.slice(0, 3)),
    seeAlso: askSources(seeAlso),
  };
}

/** What the platform's own refusal sentences name, read from a pasted message. */
function refusalHints(message: string): { permissions?: string[]; feature?: string } {
  const perm = /Missing required permission:\s*([a-z_]+:[a-z]+(?:\s+(?:or|and)\s+[a-z_]+:[a-z]+)*)/.exec(message)?.[1];
  const feature = /requires a higher plan \(([a-z_]+)\)/.exec(message)?.[1];
  const permissions = perm?.split(/\s+(?:or|and)\s+/).filter((p) => (ALL_PERMISSIONS as readonly string[]).includes(p));
  return {
    ...(permissions && permissions.length > 0 ? { permissions } : {}),
    ...(feature && (ALL_FEATURE_FLAGS as readonly string[]).includes(feature) ? { feature } : {}),
  };
}

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

/** The knowledge tools. Docs and catalogs only: no peer call. */
export function knowledgeTools(deps: AgentToolDeps): ToolSet {
  return {
    answer_how_to: tool({
      description:
        'Look up platform documentation to answer a how-to or functionality question. Pass 1-3 phrasings of the question '
        + '(the user\'s words, plus the docs\' likely terms, e.g. "waiver" and "compliance exemption"). Returns grounded context '
        + 'and its sources — call this before answering any "how do I…" question, and answer only from what it returns.',
      inputSchema: z.object({
        queries: z.array(z.string().trim().min(1).max(300)).min(1).max(MAX_QUERIES)
          .describe('1-3 phrasings of the question to look up in the docs'),
      }),
      execute: async ({ queries }) => {
        const hits = searchMerged(deps.index, queries, ASK_TOP_K);
        deps.onRetrieval?.(hits.length);
        return { context: buildGroundingContext(hits), sources: askSources(hits) };
      },
    }),

    explain_capability: tool({
      description:
        'Explain a platform capability from the live catalogs: a plan feature (e.g. "SSO", "DORA", "bulk operations"), a limit '
        + '(e.g. "pipelines", "AI calls", "seats") or a permission (e.g. "compliance:write"). Says which plans include it, whether '
        + 'THIS organization has it, the limit on its plan, who may use it (permissions, built-in Roles, whether the user holds them) '
        + 'and the docs that cover it. Lists close matches when the topic is unclear.',
      inputSchema: z.object({
        topic: z.string().trim().min(1).max(120).describe('A feature, limit or permission, by name or key'),
      }),
      execute: async ({ topic }) => {
        const ranked = candidates()
          .map((c) => ({ c, score: matchScore(topic, c) }))
          .filter((r) => r.score > 0)
          .sort((a, b) => b.score - a.score);
        const best = ranked[0];
        if (!best || best.score < MATCH_FLOOR) {
          return {
            found: false,
            message: `No feature, limit or permission matches "${topic.slice(0, 120)}". Pick one of these, or ask answer_how_to.`,
            candidates: (ranked.length > 0 ? ranked.slice(0, 8).map((r) => r.c) : candidates().filter((c) => c.kind !== 'permission'))
              .map((c) => ({ kind: c.kind, key: c.key, label: c.label })),
          };
        }
        const { c } = best;
        const answer = c.kind === 'feature' ? explainFeature(c.key, deps) : c.kind === 'limit' ? explainLimit(c.key, deps) : explainPermission(c.key, deps);
        const others = ranked.slice(1, 4).filter((r) => r.score >= MATCH_FLOOR).map((r) => ({ kind: r.c.kind, key: r.c.key, label: r.c.label }));
        return { found: true, ...answer, ...(others.length > 0 ? { alsoMatched: others } : {}), sources: answer.docs };
      },
    }),

    explain_error: tool({
      description:
        'Explain a platform error: give its code (e.g. "QUOTA_EXCEEDED") or paste the error message. Returns the HTTP status, '
        + 'what the code means (its docs/error-handling.md entry), runbooks that name it, and — for a permission or plan '
        + 'refusal — the permission or feature it names. With no code in the message, returns the docs that best match it.',
      inputSchema: z.object({
        code: z.string().trim().regex(/^[A-Za-z][A-Za-z0-9_]{2,63}$/, 'an error code such as QUOTA_EXCEEDED').optional(),
        message: z.string().trim().min(1).max(2000).optional().describe('The error text as the user saw it'),
      }).refine((v) => v.code !== undefined || v.message !== undefined, { message: 'Give a code or a message' }),
      execute: async ({ code, message }) => {
        const found = code
          ? [code.toUpperCase()]
          : [...new Set(message!.match(CODE_PATTERN) ?? [])].filter((c) => KNOWN_CODES.has(c) || c.includes('_'));
        const hints = message ? refusalHints(message) : {};
        const explained = found.map((c) => explainCode(c, deps.index)).filter((e) => e.known).slice(0, MAX_CODES);
        const unknownCodes = found.filter((c) => !explained.some((e) => e.code === c)).slice(0, MAX_CODES);
        if (explained.length > 0) {
          const sources = explained.flatMap((e) => [e.section, ...e.runbooks].filter((s): s is AskSource => s !== null));
          return { codes: explained, ...(unknownCodes.length > 0 ? { unknownCodes } : {}), ...hints, sources };
        }
        // No code we know: answer from the docs that best match the text.
        const hits = deps.index.search(message ?? code!, ASK_TOP_K);
        return {
          codes: [],
          ...(unknownCodes.length > 0 ? { unknownCodes, note: 'Not a platform error code: it may come from AWS, a provider or a build tool.' } : {}),
          ...hints,
          context: buildGroundingContext(hits),
          sources: askSources(hits),
        };
      },
    }),
  };
}
