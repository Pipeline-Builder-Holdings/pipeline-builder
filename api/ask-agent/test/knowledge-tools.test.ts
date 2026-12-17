// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * tools/knowledge.ts — `answer_how_to` (multi-phrasing docs search),
 * `explain_capability` (plans, limits, permissions from the api-core catalogs +
 * the caller profile) and `explain_error` (ErrorCode → status + docs entry).
 *
 * Runs on the REAL api-core catalogs and the REAL ai-core index (and, for
 * explain_error, the real docs corpus): the point of these tools is that their
 * figures ARE the catalogs' and their entries ARE the docs', so neither is mocked.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it, jest } from '@jest/globals';
import { ASK_TOP_K, buildDocsIndexFromFiles, tokenize } from '@pipeline-builder/ai-core';
import type { GroundingIndex } from '@pipeline-builder/ai-core';
import {
  ALL_FEATURE_FLAGS,
  ASK_PROPOSAL_PERMISSION,
  ErrorCode,
  FEATURE_ADDONS,
  FEATURE_METADATA,
  getStatusForErrorCode,
  getTierLimits,
  PLAN_TIERS,
  QUOTA_CATALOG,
  ROLE_PERMISSIONS,
  STANDARD_TIERS,
  TIER_FEATURES,
  type FeatureFlag,
  type Permission,
} from '@pipeline-builder/api-core';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..', '..');
process.env.ASK_DOCS_DIR = join(REPO, 'docs');
const { knowledgeToolMeta, knowledgeTools, MAX_QUERIES, searchMerged } = await import('../src/services/tools/knowledge.js');
const { getDocsIndex, OPERATOR_DOCS } = await import('../src/services/docs-index.js');

type Exec = (input: unknown, opts?: unknown) => Promise<Record<string, unknown>>;
type Profile = {
  role: string;
  tier: 'developer' | 'pro' | 'team' | 'business' | 'enterprise' | 'unlimited';
  features: string[];
  permissions: Permission[];
  isSuperAdmin: boolean;
  servicesKnown: boolean;
  billingEnabled: boolean;
  emailEnabled: boolean | null;
};

const memberProfile = (over: Partial<Profile> = {}): Profile => ({
  role: 'member',
  tier: 'pro',
  features: [...TIER_FEATURES.pro],
  permissions: [...ROLE_PERMISSIONS.member],
  isSuperAdmin: false,
  servicesKnown: true,
  billingEnabled: true,
  emailEnabled: true,
  ...over,
});

let realIndex: GroundingIndex;
beforeAll(async () => {
  realIndex = await getDocsIndex();
});

type Billing = { get: (path: string) => Promise<unknown> };
/** A billing client that must not be called: explain_capability reads billing only for a plan's price. */
const noBilling = (): Billing => ({ get: jest.fn(async (path: string) => { throw new Error(`unexpected billing read ${path}`); }) });

function tools(over: { profile?: Profile; index?: GroundingIndex; onRetrieval?: (n: number) => void; billing?: Billing } = {}) {
  const profile = over.profile ?? memberProfile();
  const deps = {
    index: over.index ?? realIndex,
    profile,
    onRetrieval: over.onRetrieval,
    billing: over.billing ?? noBilling(),
    holdsPermission: (p: Permission) => profile.isSuperAdmin || profile.permissions.includes(p),
  };
  const set = knowledgeTools(deps as never) as unknown as Record<string, { execute: Exec; description: string; inputSchema: { safeParse: (v: unknown) => { success: boolean } } }>;
  return set;
}
const run = (name: string, input: unknown, over?: Parameters<typeof tools>[0]) => tools(over)[name]!.execute(input, {});

describe('tool metadata', () => {
  it('declares every tool it defines, offered to everyone; only the plan price reads org data', () => {
    expect(Object.keys(tools()).sort()).toEqual(Object.keys(knowledgeToolMeta).sort());
    expect(knowledgeToolMeta).toEqual({
      answer_how_to: { scope: 'catalog' },
      explain_capability: { scope: 'own-org' },
      explain_error: { scope: 'catalog' },
    });
  });

  it('keeps every description under 600 characters', () => {
    for (const t of Object.values(tools())) expect(t.description.length).toBeLessThanOrEqual(600);
  });
});

describe('answer_how_to', () => {
  const doc = (id: string) => ({ id, text: id, title: id, url: `docs/${id.split('#')[0]}`, doc: id.split('#')[0] });

  it('merges phrasings: one hit per chunk, its best score, best first, at most ASK_TOP_K', () => {
    const byQuery: Record<string, Array<{ doc: ReturnType<typeof doc>; score: number }>> = {
      waiver: [{ doc: doc('a.md#x'), score: 2 }, { doc: doc('b.md#y'), score: 1 }],
      exemption: [{ doc: doc('b.md#y'), score: 5 }, { doc: doc('c.md#z'), score: 3 }],
    };
    const index = { size: 3, search: jest.fn((q: string) => byQuery[q] ?? []) } as unknown as GroundingIndex;
    const merged = searchMerged(index, ['waiver', 'exemption'], ASK_TOP_K);
    expect(merged.map((h) => [h.doc.id, h.score])).toEqual([['b.md#y', 5], ['c.md#z', 3], ['a.md#x', 2]]);
    expect(searchMerged(index, ['waiver', 'exemption'], 2)).toHaveLength(2);
  });

  it('accepts 1-3 phrasings and nothing else', () => {
    const schema = tools().answer_how_to!.inputSchema;
    expect(schema.safeParse({ queries: ['how do I deploy'] }).success).toBe(true);
    expect(schema.safeParse({ queries: Array(MAX_QUERIES).fill('q') }).success).toBe(true);
    expect(schema.safeParse({ queries: [] }).success).toBe(false);
    expect(schema.safeParse({ queries: Array(MAX_QUERIES + 1).fill('q') }).success).toBe(false);
    expect(schema.safeParse({ query: 'how do I deploy' }).success).toBe(false);
  });

  it('returns grounded context + sources and reports the merged hit count', async () => {
    const onRetrieval = jest.fn();
    const out = await run('answer_how_to', { queries: ['compliance waiver', 'exemption request'] }, { onRetrieval });
    const sources = out.sources as Array<{ id: string; doc: string }>;
    expect(sources.length).toBeGreaterThan(0);
    expect(sources.length).toBeLessThanOrEqual(ASK_TOP_K);
    expect(new Set(sources.map((s) => s.id)).size).toBe(sources.length);
    expect(sources.map((s) => s.doc)).toContain('compliance.md');
    expect(typeof out.context).toBe('string');
    expect(onRetrieval).toHaveBeenCalledWith(sources.length);
  });
});

describe('operator-only docs', () => {
  const docsOf = (out: Record<string, unknown>) => (out.sources as Array<{ doc: string }>).map((s) => s.doc);
  const operator = (docs: string[]) => docs.filter((d) => OPERATOR_DOCS.has(d));

  it('never ground a tenant\'s how-to answer, and do ground a superadmin\'s', async () => {
    const queries = ['where do I download my invoices', 'Stripe billing provider setup'];
    expect(operator(docsOf(await run('answer_how_to', { queries })))).toEqual([]);
    expect(operator(docsOf(await run('answer_how_to', { queries }, { profile: memberProfile({ isSuperAdmin: true }) })))).toContain('billing-providers.md');
  });

  it('never ground a tenant\'s error explanation (codes, runbooks or the fallback search)', async () => {
    const message = 'SECRET_ENCRYPTION_KEY_PREVIOUS lingering after rotation; DB_REPLICATION_PASSWORD failover';
    expect(operator(docsOf(await run('explain_error', { message })))).toEqual([]);
    expect(operator(docsOf(await run('explain_error', { message }, { profile: memberProfile({ isSuperAdmin: true }) }))).length).toBeGreaterThan(0);
  });

  it('never cite one in a tenant\'s capability answer', async () => {
    expect(operator(docsOf(await run('explain_capability', { topic: 'seats' })))).toEqual([]);
  });
});

describe('explain_capability', () => {
  it.each(ALL_FEATURE_FLAGS.map((f) => [f]))('answers %s by key and by label, with the catalogs\' figures', async (flag) => {
    const f = flag as FeatureFlag;
    for (const topic of [f, FEATURE_METADATA[f].label]) {
      const out = await run('explain_capability', { topic });
      expect(out).toEqual(expect.objectContaining({ found: true, kind: 'feature', key: f, label: FEATURE_METADATA[f].label }));
      const plans = out.plans as { includedIn: string[]; notIncludedIn: string[] };
      expect(plans.includedIn).toEqual(STANDARD_TIERS.filter((t) => TIER_FEATURES[t].includes(f)).map((t) => PLAN_TIERS[t].label));
      expect(plans.notIncludedIn).toEqual(STANDARD_TIERS.filter((t) => !TIER_FEATURES[t].includes(f)).map((t) => PLAN_TIERS[t].label));
      const limits = out.limits as Array<{ limit: string; onYourPlan: unknown; byPlan: Record<string, unknown> }>;
      expect(limits.map((l) => l.limit)).toEqual(FEATURE_METADATA[f].limits);
      for (const l of limits) {
        const field = l.limit as keyof ReturnType<typeof getTierLimits>;
        const fig = (n: number) => (n === -1 ? 'unlimited' : n);
        expect(l.onYourPlan).toBe(fig(getTierLimits('pro')[field]));
        expect(l.byPlan).toEqual(Object.fromEntries(STANDARD_TIERS.map((t) => [PLAN_TIERS[t].label, fig(getTierLimits(t)[field])])));
      }
      expect((out.whoMayUse as Array<{ id: string }>).map((p) => p.id)).toEqual(FEATURE_METADATA[f].permissions);
      expect(out.note).toBe(FEATURE_METADATA[f].note);
    }
  });

  it('says which plans can buy a feature as an add-on, what it needs held first, and whether the caller\'s plan can', async () => {
    for (const f of ALL_FEATURE_FLAGS) {
      const out = await run('explain_capability', { topic: f });
      const sold = FEATURE_ADDONS[f];
      if (!sold) {
        expect([f, out.addOn]).toEqual([f, undefined]);
        continue;
      }
      expect([f, out.addOn]).toEqual([f, {
        buyableOn: sold.availableForTiers.map((t) => PLAN_TIERS[t].label),
        onYourPlan: sold.availableForTiers.includes('pro'),
        ...(sold.requires ? { requires: sold.requires.map((r) => FEATURE_METADATA[r].label) } : {}),
        ...(sold.requiresAnyOf ? { requiresOneOf: sold.requiresAnyOf.map((r) => FEATURE_METADATA[r].label) } : {}),
        ...(sold.perContact ? { pricedPer: 'support contact' } : {}),
      }]);
    }
    // Developer cannot buy stakeholder reports; with billing off nothing is sold.
    const dev = await run('explain_capability', { topic: 'stakeholder_reports' }, { profile: memberProfile({ tier: 'developer', features: [...TIER_FEATURES.developer] }) });
    expect(dev.addOn).toEqual(expect.objectContaining({ onYourPlan: false }));
    const off = await run('explain_capability', { topic: 'stakeholder_reports' }, { profile: memberProfile({ tier: 'unlimited', billingEnabled: false, features: [...TIER_FEATURES.unlimited] }) });
    expect(off).not.toHaveProperty('addOn');
  });

  it('says whether THIS organization has the feature, and how', async () => {
    const pro = await run('explain_capability', { topic: 'bulk_operations' });
    expect(pro.yourOrganization).toEqual({ plan: 'Pro', hasIt: true, via: 'plan' });
    const sso = await run('explain_capability', { topic: 'SSO' });
    expect(sso.yourOrganization).toEqual({ plan: 'Pro', hasIt: false, via: null });
    const addOn = await run('explain_capability', { topic: 'DORA' }, { profile: memberProfile({ features: [...TIER_FEATURES.pro, 'advanced_reporting'] }) });
    expect(addOn).toEqual(expect.objectContaining({ key: 'advanced_reporting', yourOrganization: { plan: 'Pro', hasIt: true, via: 'add-on or grant' } }));
    const admin = await run('explain_capability', { topic: 'sso' }, { profile: memberProfile({ isSuperAdmin: true }) });
    expect(admin.yourOrganization).toEqual({ plan: 'Pro', hasIt: true, via: 'platform administrator' });
  });

  it('says who may use it: the permission, its built-in Roles, and whether the caller holds it', async () => {
    const out = await run('explain_capability', { topic: 'SSO' });
    expect(out.whoMayUse).toEqual([{ id: 'org_idp:write', label: 'Manage SSO/IdP', builtInRoles: ['admin', 'owner'], youHold: false }]);
    const asAdmin = await run('explain_capability', { topic: 'SSO' }, { profile: memberProfile({ permissions: [...ROLE_PERMISSIONS.admin] }) });
    expect((asAdmin.whoMayUse as Array<{ youHold: boolean }>)[0]!.youHold).toBe(true);
  });

  it('lists what each Ask draft needs to apply, for AI generation', async () => {
    const out = await run('explain_capability', { topic: 'AI generation' });
    expect(out.askDrafts).toEqual(Object.entries(ASK_PROPOSAL_PERMISSION).map(([draft, perm]) => ({ draft, applyNeeds: perm ?? 'the permission of each setting it changes' })));
  });

  it('cites the docs that cover a feature', async () => {
    const out = await run('explain_capability', { topic: 'stakeholder reports' });
    expect((out.sources as Array<{ doc: string }>).map((s) => s.doc)).toContain('stakeholder-reports.md');
    // Once, as the sources: not a second copy beside them.
    expect(out).not.toHaveProperty('docs');
  });

  it('answers a limit with every plan\'s figure and the caller\'s', async () => {
    const out = await run('explain_capability', { topic: 'pipelines' }, { profile: memberProfile({ tier: 'team', features: [...TIER_FEATURES.team] }) });
    expect(out).toEqual(expect.objectContaining({ found: true, kind: 'limit', key: 'pipelines', onYourPlan: getTierLimits('team').pipelines }));
    expect(out.byPlan).toEqual(Object.fromEntries(STANDARD_TIERS.map((t) => [PLAN_TIERS[t].label, getTierLimits(t).pipelines])));
    const seats = await run('explain_capability', { topic: 'seats' });
    expect(seats).toEqual(expect.objectContaining({ kind: 'limit', key: 'seats', onYourPlan: getTierLimits('pro').seats }));
  });

  it('names every limit a feature is bounded by, never by its raw key', async () => {
    const support = await run('explain_capability', { topic: 'support_standard' });
    expect(support.limits).toEqual([expect.objectContaining({ limit: 'supportContacts', label: 'Support contacts' })]);
    for (const f of ALL_FEATURE_FLAGS) {
      const out = await run('explain_capability', { topic: f });
      for (const l of out.limits as Array<{ limit: string; label: string }>) expect(l.label).not.toBe(l.limit);
    }
  });

  it('answers a permission: its Roles, whether the caller holds it, the drafts it applies', async () => {
    const out = await run('explain_capability', { topic: 'plugins:install' });
    expect(out).toEqual(expect.objectContaining({
      found: true,
      kind: 'permission',
      id: 'plugins:install',
      builtInRoles: (Object.keys(ROLE_PERMISSIONS) as Array<keyof typeof ROLE_PERMISSIONS>).filter((r) => ROLE_PERMISSIONS[r].includes('plugins:install')),
      youHold: ROLE_PERMISSIONS.member.includes('plugins:install'),
      askDraftsItApplies: ['install-change-request'],
    }));
  });

  it('with billing off, reports no plans to buy and the caller\'s uncapped tier', async () => {
    const out = await run('explain_capability', { topic: 'AI calls' }, { profile: memberProfile({ tier: 'unlimited', billingEnabled: false, features: [...TIER_FEATURES.unlimited] }) });
    expect(out).toEqual(expect.objectContaining({ kind: 'limit', key: 'aiCalls', onYourPlan: 'unlimited', byPlan: { Unlimited: 'unlimited' } }));
    const feat = await run('explain_capability', { topic: 'sso' }, { profile: memberProfile({ tier: 'unlimited', billingEnabled: false, features: [...TIER_FEATURES.unlimited] }) });
    expect(feat.plans).toEqual(expect.objectContaining({ billing: 'off' }));
  });

  it('with the instance\'s billing switch unknown, states plans and limits from the catalog without claiming billing is on', async () => {
    const unknown = memberProfile({ servicesKnown: false, billingEnabled: true });
    const feat = await run('explain_capability', { topic: 'sso' }, { profile: unknown });
    expect(feat.plans).toEqual(expect.objectContaining({
      includedIn: STANDARD_TIERS.filter((t) => TIER_FEATURES[t].includes('sso')).map((t) => PLAN_TIERS[t].label),
      billing: 'unknown',
    }));
    const limit = await run('explain_capability', { topic: 'AI calls' }, { profile: unknown });
    expect(limit.raisedBy).not.toMatch(/add-on bundle \(Billing\)/);
    expect(String(limit.raisedBy)).toMatch(/could not be read/);
  });

  it('folds a topic\'s plurals the way the docs index does ("policies" finds a policy)', async () => {
    const out = await run('explain_capability', { topic: 'policies' });
    expect(out.found).toBe(true);
    expect(String(out.label).toLowerCase()).toContain('policy');
  });

  it('folds a topic exactly as the docs index folds the same word (one tokenizer)', async () => {
    // "publishes" folds to "publish" only under the docs index's -es rule.
    expect(tokenize('publishes')).toEqual(tokenize('publish'));
    const out = await run('explain_capability', { topic: 'publishes reports' });
    expect(out).toEqual(expect.objectContaining({ found: true, kind: 'permission', id: 'reports:publish' }));
  });

  it('lists candidates when nothing matches', async () => {
    const out = await run('explain_capability', { topic: 'teleportation' });
    expect(out.found).toBe(false);
    const listed = (out.candidates as Array<{ key: string }>).map((c) => c.key);
    expect(listed).toEqual(expect.arrayContaining([...ALL_FEATURE_FLAGS]));
  });

  it('holds FEATURE_METADATA permissions to the route table: every permission a feature-gated route requires is listed', () => {
    const dir = join(REPO, 'frontend', 'src', 'generated', 'route-table');
    const required = new Map<string, Set<string>>();
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
      const routes = JSON.parse(readFileSync(join(dir, file), 'utf8')) as Array<{ features: string[]; permissions: Array<{ permissions: string[] }> }>;
      for (const r of routes) {
        for (const f of r.features) {
          const set = required.get(f) ?? new Set<string>();
          for (const g of r.permissions) for (const p of g.permissions) set.add(p);
          required.set(f, set);
        }
      }
    }
    expect(required.size).toBeGreaterThan(0);
    for (const [feature, perms] of required) {
      expect({ feature, missing: [...perms].filter((p) => !FEATURE_METADATA[feature as FeatureFlag].permissions.includes(p as Permission)) }).toEqual({ feature, missing: [] });
    }

    // ...and the other way: a feature that lists NO permissions (its note says no
    // route checks it) has no gated route, and every listed permission that no
    // feature-gated route requires is one a HANDLER checks the feature for —
    // named here with the handler, so a stale entry fails instead of rotting.
    const HANDLER_CHECKED: Partial<Record<FeatureFlag, { handler: string; permissions: Permission[] }>> = {
      sso: { handler: 'platform/src/helpers/sso-enforcement.ts', permissions: ['org_idp:write'] },
      compliance_standard: { handler: 'api/compliance/src/routes/subscriptions.ts', permissions: ['compliance:read', 'compliance:write'] },
      compliance_advanced: { handler: 'api/compliance/src/routes/subscriptions.ts', permissions: ['compliance:read', 'compliance:write'] },
      support_standard: { handler: 'platform/src/helpers/support-entitlement.ts', permissions: ['messages:read', 'org_settings:write'] },
      support_priority: { handler: 'platform/src/helpers/support-entitlement.ts', permissions: ['messages:read', 'org_settings:write'] },
      support_premium: { handler: 'platform/src/helpers/support-entitlement.ts', permissions: ['messages:read', 'org_settings:write'] },
      verified_publisher: { handler: 'api/plugin/src/services/ecosystem/publishers.ts', permissions: ['publishers:manage'] },
    };
    for (const feature of ALL_FEATURE_FLAGS) {
      const listed = FEATURE_METADATA[feature].permissions;
      const gated = required.get(feature) ?? new Set<string>();
      if (listed.length === 0) expect({ feature, gatedRoutes: [...gated] }).toEqual({ feature, gatedRoutes: [] });
      const handlerOnly = listed.filter((p) => !gated.has(p));
      const entry = HANDLER_CHECKED[feature];
      expect({ feature, handlerOnly }).toEqual({ feature, handlerOnly: entry?.permissions ?? [] });
      if (entry) expect({ feature, handler: entry.handler, exists: existsSync(join(REPO, entry.handler)) }).toEqual({ feature, handler: entry.handler, exists: true });
    }
  });
});

describe('explain_capability: a plan', () => {
  const PREVIEW = {
    preview: {
      tier: 'enterprise',
      fromTier: 'pro',
      interval: 'monthly',
      listCents: 90000,
      discountCents: 9000,
      netPlanCents: 81000,
      survivingAddonCents: 1000,
      prunedAddons: ['sso-addon'],
      totalCents: 82000,
      discountName: 'internal-discount-id',
      currency: 'usd',
    },
  };
  const billingAdmin = () => memberProfile({ permissions: [...ROLE_PERMISSIONS.member, 'billing:read'] });
  const label = (f: string) => FEATURE_METADATA[f as FeatureFlag].label;

  it('answers a plan by name from the live catalogs: its features, its limits, and what changes from the caller\'s plan', async () => {
    const out = await run('explain_capability', { topic: 'Enterprise plan' });
    expect(out).toEqual(expect.objectContaining({ found: true, kind: 'plan', key: 'enterprise', label: PLAN_TIERS.enterprise.label, yourPlan: PLAN_TIERS.pro.label }));
    expect(out.features).toEqual(TIER_FEATURES.enterprise.map(label));
    const fig = (n: number) => (n === -1 ? 'unlimited' : n);
    const pipelines = QUOTA_CATALOG.pipelines.labelPlural;
    expect(out.limits).toEqual(expect.objectContaining({ [pipelines]: fig(getTierLimits('enterprise').pipelines) }));
    const vs = out.comparedToYourPlan as { featuresGained: string[]; featuresLost: string[]; limitsChanged: Array<{ limit: string; yours: unknown; theirs: unknown }> };
    expect(vs.featuresGained).toEqual(TIER_FEATURES.enterprise.filter((f) => !TIER_FEATURES.pro.includes(f)).map(label));
    expect(vs.featuresLost).toEqual(TIER_FEATURES.pro.filter((f) => !TIER_FEATURES.enterprise.includes(f)).map(label));
    expect(vs.limitsChanged).toEqual(expect.arrayContaining([{ limit: pipelines, yours: fig(getTierLimits('pro').pipelines), theirs: fig(getTierLimits('enterprise').pipelines) }]));
  });

  it('lists the add-ons the plan can buy, from the same table billing\'s bundles read', async () => {
    const out = await run('explain_capability', { topic: 'Team plan' });
    const expected = ALL_FEATURE_FLAGS
      .filter((f) => !TIER_FEATURES.team.includes(f) && FEATURE_ADDONS[f]?.availableForTiers.includes('team'))
      .map((f) => FEATURE_METADATA[f].label);
    expect(expected.length).toBeGreaterThan(0);
    expect(out.addOnsBuyable).toEqual(expected);
    const off = await run('explain_capability', { topic: 'Team plan' }, { profile: memberProfile({ tier: 'unlimited', billingEnabled: false, features: [...TIER_FEATURES.unlimited] }) });
    expect(off).not.toHaveProperty('addOnsBuyable');
  });

  it('takes a bare plan name over a feature that shares the word, and says when it IS the caller\'s plan', async () => {
    const team = await run('explain_capability', { topic: 'Team' });
    expect(team).toEqual(expect.objectContaining({ kind: 'plan', key: 'team' }));
    const pro = await run('explain_capability', { topic: 'pro' });
    expect(pro).toEqual(expect.objectContaining({ kind: 'plan', key: 'pro', isYourPlan: true }));
    expect(pro).not.toHaveProperty('comparedToYourPlan');
  });

  it('quotes what the move would cost from billing\'s plan preview, for a billing:read holder', async () => {
    const billing = { get: jest.fn(async (_path: string) => ({ data: PREVIEW })) };
    const out = await run('explain_capability', { topic: 'Enterprise plan' }, { profile: billingAdmin(), billing });
    expect(billing.get).toHaveBeenCalledWith('/billing/plan-preview?tier=enterprise');
    expect(out.price).toEqual({
      interval: 'monthly',
      listCents: 90000,
      discountCents: 9000,
      netPlanCents: 81000,
      survivingAddonCents: 1000,
      addOnsTheMoveEnds: ['sso-addon'],
      totalCents: 82000,
      currency: 'usd',
      link: '/dashboard/usage?tab=billing',
    });
  });

  it('says why there is no price instead of reading one it may not', async () => {
    const billing = noBilling();
    const noPerm = await run('explain_capability', { topic: 'Enterprise plan' }, { billing, profile: memberProfile({ permissions: ROLE_PERMISSIONS.member.filter((p) => p !== 'billing:read') }) });
    expect(noPerm.price).toEqual({ notQuoted: expect.stringContaining('billing:read') });
    const off = await run('explain_capability', { topic: 'Enterprise plan' }, { billing, profile: memberProfile({ ...billingAdmin(), billingEnabled: false }) });
    expect(off.price).toEqual({ notQuoted: expect.stringContaining('billing is off') });
    const unknown = await run('explain_capability', { topic: 'Enterprise plan' }, { billing, profile: memberProfile({ ...billingAdmin(), servicesKnown: false }) });
    expect(unknown.price).toEqual({ notQuoted: expect.stringContaining('could not be read') });
    expect(billing.get).not.toHaveBeenCalled();
  });

  it('reports a preview billing could not give: no subscription to price against, or a failed read', async () => {
    const none = await run('explain_capability', { topic: 'Enterprise plan' }, { profile: billingAdmin(), billing: { get: async () => ({ data: { preview: null } }) } });
    expect(none.price).toEqual({ notQuoted: expect.stringContaining('no subscription') });
    const failed = await run('explain_capability', { topic: 'Enterprise plan' }, {
      profile: billingAdmin(),
      billing: { get: async () => { throw Object.assign(new Error('GET /billing/plan-preview -> 503'), { status: 503 }); } },
    });
    expect(failed.price).toEqual({ unavailable: expect.objectContaining({ kind: expect.any(String) }) });
  });
});

describe('explain_error', () => {
  it.each(Object.values(ErrorCode).map((c) => [c]))('explains %s with its status and its docs/error-handling.md entry', async (code) => {
    const out = await run('explain_error', { code });
    const [entry] = out.codes as Array<{ code: string; status: number; meaning: string | null; section: { doc: string } | null }>;
    expect(entry).toEqual(expect.objectContaining({ code, status: getStatusForErrorCode(code as ErrorCode) }));
    expect(entry!.section?.doc).toBe('error-handling.md');
    expect(entry!.meaning).toEqual(expect.any(String));
  });

  it('reads the codes out of a pasted message, and the permission or feature a refusal names', async () => {
    const perm = await run('explain_error', { message: 'Request failed: 403 INSUFFICIENT_PERMISSIONS Missing required permission: compliance:write' });
    expect((perm.codes as Array<{ code: string }>).map((c) => c.code)).toEqual(['INSUFFICIENT_PERMISSIONS']);
    expect(perm.permissions).toEqual(['compliance:write']);
    const plan = await run('explain_error', { message: '{"code":"INSUFFICIENT_PERMISSIONS","message":"This feature requires a higher plan (advanced_reporting)"}' });
    expect(plan.feature).toBe('advanced_reporting');
  });

  it('reads every permission an all-of refusal names, and only real ones', async () => {
    const out = await run('explain_error', { message: 'Missing required permission: compliance:read and compliance:write and nope:read' });
    expect(out.permissions).toEqual(['compliance:read', 'compliance:write']);
  });

  it('explains a narrower documented code that is not an ErrorCode, with its docs row\'s status', async () => {
    const out = await run('explain_error', { code: 'RUNNER_BUSY' });
    const [entry] = out.codes as Array<{ code: string; status: number | null; known: boolean }>;
    expect(entry).toEqual(expect.objectContaining({ code: 'RUNNER_BUSY', known: true }));
    expect(typeof entry!.status).toBe('number');
  });

  it('names a runbook that covers the code to a superadmin; a tenant is never sent to an operator-only runbook', async () => {
    const runbookCodes = new Set<string>();
    for (const f of readdirSync(join(REPO, 'docs', 'runbooks'))) {
      for (const m of readFileSync(join(REPO, 'docs', 'runbooks', f), 'utf8').matchAll(/`([A-Z][A-Z0-9_]{3,})`/g)) {
        if ((Object.values(ErrorCode) as string[]).includes(m[1]!)) runbookCodes.add(m[1]!);
      }
    }
    expect(runbookCodes.size).toBeGreaterThan(0);
    const code = [...runbookCodes][0]!;
    const runbooksFor = async (profile: Profile) => {
      const [entry] = (await run('explain_error', { code }, { profile })).codes as Array<{ runbooks: Array<{ doc: string }> }>;
      return entry!.runbooks.map((r) => r.doc);
    };
    expect((await runbooksFor(memberProfile({ isSuperAdmin: true }))).some((d) => d.startsWith('runbooks/'))).toBe(true);
    expect((await runbooksFor(memberProfile())).filter((d) => OPERATOR_DOCS.has(d))).toEqual([]);
  });

  it('falls back to a docs search when the message names no platform code', async () => {
    const out = await run('explain_error', { message: 'AccessDenied: User is not authorized to perform cloudformation:CreateStack' });
    expect(out.codes).toEqual([]);
    expect((out.sources as unknown[]).length).toBeGreaterThan(0);
    expect(typeof out.context).toBe('string');
  });

  it('requires a code or a message, and a code-shaped code', () => {
    const schema = tools().explain_error!.inputSchema;
    expect(schema.safeParse({}).success).toBe(false);
    expect(schema.safeParse({ code: '../etc' }).success).toBe(false);
    expect(schema.safeParse({ code: 'QUOTA_EXCEEDED' }).success).toBe(true);
    expect(schema.safeParse({ message: 'x'.repeat(2001) }).success).toBe(false);
  });

  it('explains at most three codes from one message, and never calls a platform code unknown', async () => {
    const out = await run('explain_error', { message: 'NOT_FOUND CONFLICT QUOTA_EXCEEDED VALIDATION_ERROR TOKEN_EXPIRED' });
    expect((out.codes as Array<{ code: string }>).map((c) => c.code)).toEqual(['NOT_FOUND', 'CONFLICT', 'QUOTA_EXCEEDED']);
    expect(out.unknownCodes).toBeUndefined();
  });

  it('looks platform codes up before other code-shaped words, and a bounded number of them', async () => {
    const search = jest.fn(realIndex.search.bind(realIndex));
    const noise = Array.from({ length: 20 }, (_, i) => `SOME_FIELD_${i}`).join(' ');
    const out = await run('explain_error', { message: `${noise} QUOTA_EXCEEDED` }, { index: { size: realIndex.size, search } as GroundingIndex });
    expect((out.codes as Array<{ code: string }>).map((c) => c.code)).toEqual(['QUOTA_EXCEEDED']);
    expect(search.mock.calls.length).toBeLessThanOrEqual(6);
  });

  it('takes a code\'s plain docs row over a situational one that qualifies it', async () => {
    const chunk = (id: string, text: string, score: number) => ({ doc: { id: `error-handling.md#${id}`, doc: 'error-handling.md', title: id, text }, score });
    const hits = [
      chunk('ai', '| `code` | Status | When |\n|---|---|---|\n| `INTERNAL_ERROR` (provider 401/403) | 502 | The provider refused the credential |', 9),
      chunk('general', '| `code` | Status | When |\n|---|---|---|\n| `INTERNAL_ERROR` | 500 | An unexpected failure |', 5),
    ];
    const out = await run('explain_error', { code: 'INTERNAL_ERROR' }, { index: { size: 2, search: () => hits } as unknown as GroundingIndex });
    expect((out.codes as Array<{ meaning: string; section: { id: string } }>)[0]).toEqual(expect.objectContaining({ meaning: 'An unexpected failure', section: expect.objectContaining({ id: 'error-handling.md#general' }) }));
  });
});

describe('the real docs index', () => {
  it('is built from the repo docs (sanity: the corpus these tests read)', () => {
    expect(realIndex.size).toBeGreaterThan(500);
    expect(buildDocsIndexFromFiles([]).size).toBe(0);
  });
});
