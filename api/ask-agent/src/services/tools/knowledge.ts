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

import { ASK_TOP_K, askSources, buildGroundingContext, tokenize, tool } from '@pipeline-builder/ai-core';
import type { AskSource, GroundingHit, GroundingIndex, ToolSet } from '@pipeline-builder/ai-core';
import {
  ALL_FEATURE_FLAGS,
  ASK_PROPOSAL_PERMISSION,
  DENIALS,
  ErrorCode,
  FEATURE_METADATA,
  getStatusForErrorCode,
  getTierLimits,
  hasPermission,
  isValidFeatureFlag,
  isValidPermission,
  NON_QUOTA_CONSUMABLE_CATALOG,
  PERMISSION_CATALOG,
  PLAN_TIERS,
  QUOTA_CATALOG,
  ROLE_PERMISSIONS,
  STANDARD_TIERS,
  TIER_FEATURES,
  VALID_QUOTA_TYPES,
  type AskToolName,
  type FeatureFlag,
  type Permission,
  type PlanTier,
  type PlanTierLimits,
  type QuotaType,
} from '@pipeline-builder/api-core';
import { z } from 'zod';

import type { AgentToolDeps, CallerProfile, ToolMeta } from '../tool-deps.js';

/** Docs/catalog only, offered to everyone. */
export const knowledgeToolMeta = {
  answer_how_to: { scope: 'catalog' },
  explain_capability: { scope: 'catalog' },
  explain_error: { scope: 'catalog' },
} as const satisfies Partial<Record<AskToolName, ToolMeta>>;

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

/** A tier limit's name, as the quota catalog spells one. */
interface LimitInfo { label: string; labelPlural: string; description: string }

/**
 * The tier limits that are neither quotas (`QUOTA_CATALOG`) nor seats
 * (`NON_QUOTA_CONSUMABLE_CATALOG`): levels the account holds, never counted.
 * Keyed, so a limit added to `PlanTierLimits` fails to compile until it is named.
 */
const LEVEL_LIMITS: Readonly<Record<Exclude<keyof PlanTierLimits, QuotaType | 'seats'>, LimitInfo>> = {
  supportContacts: { label: 'Support contact', labelPlural: 'Support contacts', description: 'Members designated to open support cases; a support add-on raises it per contact' },
  supportPremiumContacts: { label: 'Premium support contact', labelPlural: 'Premium support contacts', description: 'Support contacts upgraded to Premium (24x7, may open an urgent case)' },
  eventRetentionDays: { label: 'Pipeline event retention', labelPlural: 'Pipeline event retention (days)', description: 'How long non-deploy pipeline events (stages, actions, builds) are kept for reporting' },
  doraRetentionDays: { label: 'DORA history', labelPlural: 'DORA history (days)', description: 'How long deploy events, outcomes and incidents are kept, and the widest DORA report window' },
};

/** Every tier limit's name and meaning. */
const LIMIT_INFO: Readonly<Record<keyof PlanTierLimits, LimitInfo>> = {
  ...QUOTA_CATALOG,
  seats: NON_QUOTA_CONSUMABLE_CATALOG.seats as LimitInfo,
  ...LEVEL_LIMITS,
};

/** The limits `explain_capability` answers on their own; the levels are explained with their feature. */
const TOPIC_LIMITS: readonly (QuotaType | 'seats')[] = [...VALID_QUOTA_TYPES, 'seats'];

/** Permission metadata by id. */
const PERMISSION_META: ReadonlyMap<Permission, (typeof PERMISSION_CATALOG)[number]> = new Map(PERMISSION_CATALOG.map((m) => [m.id, m]));

/** Topic filler beyond the docs index's own stopwords. */
const TOPIC_STOPWORDS: ReadonlySet<string> = new Set(['feature', 'plan']);

/** A topic's or candidate's word tokens, folded exactly as the docs index folds them. */
const words = (text: string): string[] => tokenize(text, TOPIC_STOPWORDS);

type Candidate =
  | { kind: 'feature'; key: FeatureFlag; label: string; text: string }
  | { kind: 'limit'; key: QuotaType | 'seats'; label: string; text: string }
  | { kind: 'permission'; key: Permission; label: string; text: string };

/** Everything `explain_capability` can explain, with the text it is matched on. */
const CANDIDATES: readonly Candidate[] = [
  ...ALL_FEATURE_FLAGS.map((key): Candidate => ({ kind: 'feature', key, label: FEATURE_METADATA[key].label, text: FEATURE_METADATA[key].description })),
  ...TOPIC_LIMITS.map((key): Candidate => ({ kind: 'limit', key, label: LIMIT_INFO[key].labelPlural, text: `${LIMIT_INFO[key].label} ${LIMIT_INFO[key].description}` })),
  ...PERMISSION_CATALOG.map((p): Candidate => ({ kind: 'permission', key: p.id, label: p.label, text: `${p.description} ${p.category}` })),
];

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
    label: PERMISSION_META.get(p)?.label ?? p,
    builtInRoles: rolesHolding(p),
    youHold: hasPermission(profile.permissions, p, profile.isSuperAdmin),
  };
}

/** A tier limit by plan, and on the caller's plan. */
function limitFacts(field: keyof PlanTierLimits, profile: CallerProfile) {
  const tiers = profile.billingEnabled ? STANDARD_TIERS : [profile.tier];
  return {
    limit: field,
    label: LIMIT_INFO[field].labelPlural,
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
    limits: meta.limits.map((f) => limitFacts(f, profile)),
    whoMayUse: meta.permissions.map((p) => permissionFacts(p, profile)),
    ...(askDrafts ? { askDrafts } : {}),
    ...(meta.note ? { note: meta.note } : {}),
    docs: docsFor(deps.index, `${meta.label} ${meta.description}`),
  };
}

function explainLimit(key: QuotaType | 'seats', deps: AgentToolDeps) {
  return {
    kind: 'limit' as const,
    key,
    description: LIMIT_INFO[key].description,
    ...(key === 'seats' ? {} : { resets: QUOTA_CATALOG[key].accrual === 'flow' ? 'every period' : 'never: it is a level you free or raise' }),
    ...limitFacts(key, deps.profile),
    raisedBy: deps.profile.billingEnabled ? 'A higher plan or an add-on bundle (Billing).' : 'Nothing to raise: billing is off and limits are uncapped.',
    docs: docsFor(deps.index, `${LIMIT_INFO[key].labelPlural} quota limit`),
  };
}

function explainPermission(key: Permission, deps: AgentToolDeps) {
  const meta = PERMISSION_META.get(key)!;
  const features = ALL_FEATURE_FLAGS.filter((f) => FEATURE_METADATA[f].permissions.includes(key));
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
/** Most code-shaped words of one message looked up (each is a docs search): platform codes first. */
const MAX_CODES_EXAMINED = MAX_CODES * 2;
/** Chunks searched per code before the literal-match filter. */
const CODE_SEARCH_K = 20;
/** Cap on one documented meaning (a table row's "When" cell). */
const MEANING_CHARS = 1200;
/**
 * A first cell naming only codes (`` `A` ``, `` `A`, `B` ``, `` `A` or `B` ``):
 * the code's entry. A cell that qualifies it (`` `INTERNAL_ERROR` (provider
 * 401/403) ``) is a situational answer, used only when no plain row exists.
 * The rule `packages/api-core/test/error-codes-documented.test.ts` reads rows by.
 */
const PLAIN_CODES_CELL = /^`[A-Z][A-Z0-9_]{3,}`(?:\s*(?:,|\/|or)\s*`[A-Z][A-Z0-9_]{3,}`)*$/;

const KNOWN_CODES: ReadonlySet<string> = new Set(Object.values(ErrorCode));

interface CodeRow { status: number | null; meaning: string; plain: boolean }

/** The `| \`CODE\` … | status | when |` row naming `code` in a chunk, parsed: its plain row, else a qualified one. */
function tableRow(text: string, code: string): CodeRow | null {
  let qualified: CodeRow | null = null;
  for (const line of text.split('\n')) {
    if (!line.startsWith('|')) continue;
    const cells = line.slice(1).split(/(?<!\\)\|/).map((c) => c.trim());
    const first = cells[0] ?? '';
    if (!first.includes(`\`${code}\``)) continue;
    const status = /^\d{3}\b/.exec(cells[1] ?? '')?.[0];
    const meaning = (status ? cells.slice(2) : cells.slice(1)).filter(Boolean).join(' — ').replace(/\\\|/g, '|');
    const row: CodeRow = {
      status: status ? Number(status) : null,
      meaning: meaning.length > MEANING_CHARS ? `${meaning.slice(0, MEANING_CHARS)}… [CUT: read the linked section for the rest]` : meaning,
      plain: PLAIN_CODES_CELL.test(first),
    };
    if (row.plain) return row;
    qualified ??= row;
  }
  return qualified;
}

const docOf = (h: GroundingHit): string => h.doc.doc ?? h.doc.id;

function explainCode(code: string, index: GroundingIndex) {
  const hits = index.search(code, CODE_SEARCH_K).filter((h) => h.doc.text.includes(`\`${code}\``) || new RegExp(`\\b${code}\\b`).test(h.doc.text));
  // The entry: a plain row before a qualified one, docs/error-handling.md's before another page's, then by rank.
  const rank = (r: { hit: GroundingHit; row: CodeRow }) => (r.row.plain ? 0 : 2) + (docOf(r.hit).startsWith('error-handling.md') ? 0 : 1);
  const entry = hits
    .map((hit) => ({ hit, row: tableRow(hit.doc.text, code) }))
    .filter((r): r is { hit: GroundingHit; row: CodeRow } => r.row !== null)
    .reduce<{ hit: GroundingHit; row: CodeRow } | null>((best, r) => (best && rank(best) <= rank(r) ? best : r), null);
  const known = KNOWN_CODES.has(code);
  const runbooks = hits.filter((h) => docOf(h).startsWith('runbooks/'));
  const seeAlso = hits.filter((h) => h !== entry?.hit && !runbooks.includes(h)).slice(0, 3);
  return {
    code,
    // An ErrorCode's status is the platform's (the docs row is held to it); a narrower code has its docs row's.
    status: known ? getStatusForErrorCode(code as ErrorCode) : entry?.row.status ?? null,
    known: known || entry !== null,
    meaning: entry?.row.meaning ?? null,
    section: entry ? askSources([entry.hit])[0] : null,
    runbooks: askSources(runbooks.slice(0, 3)),
    seeAlso: askSources(seeAlso),
  };
}

/** What the platform's own refusal sentences name, read from a pasted message. */
function refusalHints(message: string): { permissions?: string[]; feature?: string } {
  const permissions = DENIALS.permission.fromMessage(message).filter(isValidPermission);
  const feature = DENIALS.feature.fromMessage(message);
  return {
    ...(permissions.length > 0 ? { permissions } : {}),
    ...(feature && isValidFeatureFlag(feature) ? { feature } : {}),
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
        const ranked = CANDIDATES
          .map((c) => ({ c, score: matchScore(topic, c) }))
          .filter((r) => r.score > 0)
          .sort((a, b) => b.score - a.score);
        const best = ranked[0];
        if (!best || best.score < MATCH_FLOOR) {
          return {
            found: false,
            message: `No feature, limit or permission matches "${topic}". Pick one of these, or ask answer_how_to.`,
            candidates: (ranked.length > 0 ? ranked.slice(0, 8).map((r) => r.c) : CANDIDATES.filter((c) => c.kind !== 'permission'))
              .map((c) => ({ kind: c.kind, key: c.key, label: c.label })),
          };
        }
        const { c } = best;
        const { docs, ...answer } = c.kind === 'feature' ? explainFeature(c.key, deps) : c.kind === 'limit' ? explainLimit(c.key, deps) : explainPermission(c.key, deps);
        const others = ranked.slice(1, 4).filter((r) => r.score >= MATCH_FLOOR).map((r) => ({ kind: r.c.kind, key: r.c.key, label: r.c.label }));
        // The covering docs go out once, as the turn's sources.
        return { found: true, ...answer, ...(others.length > 0 ? { alsoMatched: others } : {}), sources: docs };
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
        const shaped = code ? [code.toUpperCase()] : [...new Set(message!.match(CODE_PATTERN) ?? [])];
        const examined = [...shaped.filter((c) => KNOWN_CODES.has(c)), ...shaped.filter((c) => !KNOWN_CODES.has(c) && (code !== undefined || c.includes('_')))]
          .slice(0, MAX_CODES_EXAMINED)
          .map((c) => explainCode(c, deps.index));
        const hints = message ? refusalHints(message) : {};
        const explained = examined.filter((e) => e.known).slice(0, MAX_CODES);
        const unknownCodes = examined.filter((e) => !e.known).map((e) => e.code).slice(0, MAX_CODES);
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
