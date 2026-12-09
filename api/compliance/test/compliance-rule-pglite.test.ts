// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Compliance rules against a REAL Postgres: rule CRUD + its history trail, and
 * the database half of `/validate` (the active-rule read feeding the engine).
 *
 * The mock-based suites pin which calls the service makes; this one runs
 * `complianceRuleService` unmodified through pipeline-data's real `withTenantTx`,
 * as the application role under the init script's RLS, FORCE flags and unique
 * indexes (`@pipeline-builder/pipeline-data/testing`).
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import { ConcurrencyConflictError, ConflictError } from '@pipeline-builder/api-core';
import { asTenantContext, bootTenantDb, type TenantTestDb } from '@pipeline-builder/pipeline-data/testing';

const { complianceRuleService, InvalidRuleRegexError, UnknownRulePolicyError, UnknownRuleDependencyError } = await import('../src/services/compliance-rule-service.js');
const { evaluateEntity } = await import('../src/helpers/evaluate-entity.js');
const { compliancePolicyService } = await import('../src/services/policy-service.js');
const { subscriptionService } = await import('../src/services/subscription-service.js');

let tdb: TenantTestDb;
// The raw PGlite handle's type, via the testing entry (PGlite is pipeline-data's dependency, not this service's).
type PGlite = TenantTestDb['pglite'];
const owner = <T>(fn: (q: PGlite) => Promise<T>) => tdb.asOwner(fn);

const ORG = 'org-comply';
const OTHER = 'org-other';
const USER = 'user-1';

const as = <T>(fn: () => Promise<T>, orgId = ORG) => asTenantContext({ orgId, userId: USER }, fn);

const ruleInput = (over: Record<string, unknown> = {}) => ({
  orgId: ORG,
  name: 'project-must-be-web',
  target: 'pipeline' as const,
  severity: 'error' as const,
  field: 'project',
  operator: 'eq' as const,
  value: 'web',
  createdBy: USER,
  updatedBy: USER,
  ...over,
});

/** History rows commit WITH the mutation (in-tx hooks): read them straight away, no polling. */
async function historyFor(ruleId: string): Promise<Array<{ change_type: string; previous_state: unknown }>> {
  const { rows } = await owner((q) => q.query<{ change_type: string; previous_state: unknown }>(
    'SELECT change_type, previous_state FROM compliance_rule_history WHERE rule_id = $1 ORDER BY changed_at, change_type',
    [ruleId],
  ));
  return rows;
}

beforeAll(async () => {
  tdb = await bootTenantDb();
}, 120_000);

afterAll(async () => {
  // Let the fire-and-forget side effects (cache invalidation, rule-change scan)
  // drain before PGlite closes under them.
  await new Promise((r) => setTimeout(r, 100));
  await tdb?.close();
});

beforeEach(async () => {
  await owner((q) => q.exec('DELETE FROM compliance_rule_history; DELETE FROM compliance_scans; DELETE FROM compliance_rules; DELETE FROM compliance_policies;'));
});

describe('rule CRUD + history (real Postgres, RLS)', () => {
  it('create → update → delete records each change, with the PRIOR state', async () => {
    const created = await as(() => complianceRuleService.create(ruleInput() as never, USER));
    expect(created).toMatchObject({ orgId: ORG, name: 'project-must-be-web', scope: 'org', isActive: true });

    const updated = await as(() => complianceRuleService.update(created.id, { value: 'api' }, ORG, USER));
    expect(updated?.value).toBe('api');

    const deleted = await as(() => complianceRuleService.delete(created.id, ORG, USER));
    expect(deleted?.id).toBe(created.id);

    const history = await historyFor(created.id);
    expect(history).toHaveLength(3);
    expect(history.map((h) => h.change_type).sort()).toEqual(['created', 'deleted', 'updated']);
    const priorOfUpdate = history.find((h) => h.change_type === 'updated')?.previous_state as { value?: unknown };
    expect(priorOfUpdate?.value).toBe('web');

    const viaService = await as(() => complianceRuleService.findRuleHistory(created.id, ORG, { limit: 10, offset: 0 }));
    expect(viaService.total).toBe(3);
  });

  it('a rule change queues ONE coalesced rescan for the org/target', async () => {
    const a = await as(() => complianceRuleService.create(ruleInput() as never, USER));
    expect(await historyFor(a.id)).toHaveLength(1);
    await as(() => complianceRuleService.create(ruleInput({ name: 'second' }) as never, USER));
    await new Promise((r) => setTimeout(r, 100));
    const { rows } = await owner((q) => q.query<{ n: number }>(
      "SELECT COUNT(*)::int AS n FROM compliance_scans WHERE org_id = $1 AND target = 'pipeline' AND status = 'pending'", [ORG],
    ));
    expect(rows[0]?.n).toBe(1);
  });

  it('each mutation\'s history row is committed by the time the call resolves', async () => {
    const created = await as(() => complianceRuleService.create(ruleInput() as never, USER));
    expect((await historyFor(created.id)).map((h) => h.change_type)).toEqual(['created']);
    await as(() => complianceRuleService.update(created.id, { value: 'api' }, ORG, USER));
    expect(await historyFor(created.id)).toHaveLength(2);
  });

  it('a history insert that fails rolls the mutation back with it (atomic)', async () => {
    const created = await as(() => complianceRuleService.create(ruleInput() as never, USER));
    // Make every further history insert fail inside the mutation's transaction.
    await owner((q) => q.exec(`
      CREATE OR REPLACE FUNCTION test_reject_history() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'history write refused'; END $$;
      CREATE TRIGGER test_reject_history BEFORE INSERT ON compliance_rule_history FOR EACH ROW EXECUTE FUNCTION test_reject_history();
    `));
    try {
      await expect(as(() => complianceRuleService.update(created.id, { value: 'api' }, ORG, USER))).rejects.toThrow(/compliance_rule_history/);
      await expect(as(() => complianceRuleService.delete(created.id, ORG, USER))).rejects.toThrow(/compliance_rule_history/);
    } finally {
      await owner((q) => q.exec('DROP TRIGGER test_reject_history ON compliance_rule_history; DROP FUNCTION test_reject_history();'));
    }
    const { rows } = await owner((q) => q.query<{ value: unknown; is_active: boolean }>('SELECT value, is_active FROM compliance_rules WHERE id = $1', [created.id]));
    expect(rows[0]).toEqual({ value: 'web', is_active: true });
    expect((await historyFor(created.id)).map((h) => h.change_type)).toEqual(['created']);
  });

  it('a stale expectedUpdatedAt is a 412 that changes nothing and records no history', async () => {
    const created = await as(() => complianceRuleService.create(ruleInput() as never, USER));
    const loaded = new Date(created.updatedAt).toISOString();
    // Someone else edits first.
    await as(() => complianceRuleService.update(created.id, { value: 'api' }, ORG, USER, { expectedUpdatedAt: loaded }));
    await expect(as(() => complianceRuleService.update(created.id, { value: 'other' }, ORG, USER, { expectedUpdatedAt: loaded })))
      .rejects.toBeInstanceOf(ConcurrencyConflictError);
    const { rows } = await owner((q) => q.query<{ value: unknown }>('SELECT value FROM compliance_rules WHERE id = $1', [created.id]));
    expect(rows[0]?.value).toBe('api');
    expect((await historyFor(created.id)).map((h) => h.change_type).sort()).toEqual(['created', 'updated']);
  });

  it('a same-name rule in the same org is a 409 (the real unique index)', async () => {
    await as(() => complianceRuleService.create(ruleInput() as never, USER));
    await expect(as(() => complianceRuleService.create(ruleInput() as never, USER))).rejects.toBeInstanceOf(ConflictError);
  });

  it('the same name in ANOTHER org is fine', async () => {
    await as(() => complianceRuleService.create(ruleInput() as never, USER));
    await expect(as(() => complianceRuleService.create(ruleInput({ orgId: OTHER }) as never, USER), OTHER)).resolves.toMatchObject({ orgId: OTHER });
  });

  it('rejects an unsafe regex before touching the database', async () => {
    await expect(as(() => complianceRuleService.create(ruleInput({ operator: 'regex', value: '(a+)+$' }) as never, USER)))
      .rejects.toBeInstanceOf(InvalidRuleRegexError);
    const { rows } = await owner((q) => q.query('SELECT 1 FROM compliance_rules'));
    expect(rows).toEqual([]);
  });

  it('a value-only patch to a regex rule validates the NEW pattern', async () => {
    const created = await as(() => complianceRuleService.create(ruleInput({ operator: 'regex', value: '^web' }) as never, USER));
    await expect(as(() => complianceRuleService.update(created.id, { value: '(a+)+$' }, ORG, USER)))
      .rejects.toBeInstanceOf(InvalidRuleRegexError);
    const { rows } = await owner((q) => q.query<{ value: unknown }>('SELECT value FROM compliance_rules WHERE id = $1', [created.id]));
    expect(rows[0]?.value).toBe('^web');
  });

  it('an operator-only patch to regex validates the EXISTING value as a pattern', async () => {
    const created = await as(() => complianceRuleService.create(ruleInput({ value: '(a+)+$' }) as never, USER));
    await expect(as(() => complianceRuleService.update(created.id, { operator: 'regex' } as never, ORG, USER)))
      .rejects.toBeInstanceOf(InvalidRuleRegexError);
  });

  it('another org cannot update or delete the rule (RLS + org scope)', async () => {
    const created = await as(() => complianceRuleService.create(ruleInput() as never, USER));
    expect(await as(() => complianceRuleService.update(created.id, { value: 'x' }, OTHER, USER), OTHER)).toBeNull();
    expect(await as(() => complianceRuleService.delete(created.id, OTHER, USER), OTHER)).toBeNull();
    const { rows } = await owner((q) => q.query<{ value: unknown; is_active: boolean }>('SELECT value, is_active FROM compliance_rules WHERE id = $1', [created.id]));
    expect(rows[0]).toEqual({ value: 'web', is_active: true });
  });
});

describe('validate — the active-rule read feeding the engine (real Postgres, RLS)', () => {
  const validate = async (attributes: Record<string, unknown>, orgId = ORG) => as(async () => {
    const rules = await complianceRuleService.findActiveByOrgAndTarget(orgId, 'pipeline');
    return (await evaluateEntity({ target: 'pipeline', rules, attributes, orgId })).result;
  }, orgId);

  it('blocks on an active error rule and passes a compliant entity', async () => {
    await as(() => complianceRuleService.create(ruleInput() as never, USER));
    const bad = await validate({ project: 'api' });
    expect(bad.blocked).toBe(true);
    expect(bad.violations.map((v) => v.ruleName)).toEqual(['project-must-be-web']);
    expect((await validate({ project: 'web' })).blocked).toBe(false);
  });

  it('a warning rule warns, it does not block', async () => {
    await as(() => complianceRuleService.create(ruleInput({ severity: 'warning' }) as never, USER));
    const r = await validate({ project: 'api' });
    expect(r.blocked).toBe(false);
    expect(r.warnings).toHaveLength(1);
  });

  it('a deleted rule stops enforcing (the rules cache is invalidated)', async () => {
    const created = await as(() => complianceRuleService.create(ruleInput() as never, USER));
    expect((await validate({ project: 'api' })).blocked).toBe(true);
    await as(() => complianceRuleService.delete(created.id, ORG, USER));
    await new Promise((r) => setTimeout(r, 50));
    expect((await validate({ project: 'api' })).blocked).toBe(false);
  });

  it('another org\'s rules do not apply', async () => {
    await as(() => complianceRuleService.create(ruleInput() as never, USER));
    expect((await validate({ project: 'api' }, OTHER)).blocked).toBe(false);
  });
});

describe('policy create links rules like any other rule mutation (real Postgres, RLS)', () => {
  const createPolicy = (rules: string[]) => as(() => compliancePolicyService.createWithRules(
    { orgId: ORG, name: 'baseline', version: '1.0.0', createdBy: USER } as never, rules, USER,
  ));

  it('records an "updated" history row (with the prior state) for each linked rule', async () => {
    const rule = await as(() => complianceRuleService.create(ruleInput() as never, USER));
    const policy = await createPolicy(['project-must-be-web']);
    const history = await historyFor(rule.id);
    expect(history.map((h) => h.change_type)).toEqual(['created', 'updated']);
    expect((history[1]!.previous_state as { policyId?: unknown }).policyId ?? null).toBeNull();
    const { rows } = await owner((q) => q.query<{ policy_id: string }>('SELECT policy_id FROM compliance_rules WHERE id = $1', [rule.id]));
    expect(rows[0]?.policy_id).toBe(policy.id);
  });

  it('never re-parents a soft-deleted rule', async () => {
    const rule = await as(() => complianceRuleService.create(ruleInput() as never, USER));
    await as(() => complianceRuleService.delete(rule.id, ORG, USER));
    await createPolicy(['project-must-be-web']);
    const { rows } = await owner((q) => q.query<{ policy_id: string | null }>('SELECT policy_id FROM compliance_rules WHERE id = $1', [rule.id]));
    expect(rows[0]?.policy_id).toBeNull();
  });

  it('enforcement sees the new policy at once (the rules cache is invalidated)', async () => {
    await as(() => complianceRuleService.create(ruleInput() as never, USER));
    const violation = async () => as(async () => {
      const rules = await complianceRuleService.findActiveByOrgAndTarget(ORG, 'pipeline');
      return (await evaluateEntity({ target: 'pipeline', rules, attributes: { project: 'api' }, orgId: ORG })).result.violations[0];
    });
    expect((await violation())?.policyId ?? null).toBeNull();
    const policy = await createPolicy(['project-must-be-web']);
    await new Promise((r) => setTimeout(r, 50));
    expect((await violation())?.policyId).toBe(policy.id);
  });
});

describe('a rule links only to a live policy of its own org (real Postgres, RLS)', () => {
  // `policyId` was only shape-checked: an id naming no policy tripped the
  // foreign key (a 500), and another tenant's policy id — the FK check ignores
  // RLS — linked this org's rule to it, so that tenant deleting its policy
  // rewrote this org's rule.
  const policyOf = async (orgId: string) => (await as(() => compliancePolicyService.createWithRules(
    { orgId, name: `p-${orgId}`, version: '1.0.0', createdBy: USER } as never, [], USER,
  ), orgId)).id;

  it('refuses a policy id that names no policy with a 400-class error, not an FK 500', async () => {
    await expect(as(() => complianceRuleService.create(ruleInput({ policyId: '00000000-0000-4000-8000-000000000000' }) as never, USER)))
      .rejects.toBeInstanceOf(UnknownRulePolicyError);
  });

  it('refuses another org\'s policy, on create and on update', async () => {
    const foreign = await policyOf(OTHER);
    await expect(as(() => complianceRuleService.create(ruleInput({ policyId: foreign }) as never, USER)))
      .rejects.toBeInstanceOf(UnknownRulePolicyError);
    const rule = await as(() => complianceRuleService.create(ruleInput() as never, USER));
    await expect(as(() => complianceRuleService.update(rule.id, { policyId: foreign }, ORG, USER)))
      .rejects.toBeInstanceOf(UnknownRulePolicyError);
    const { rows } = await owner((q) => q.query<{ policy_id: string | null }>('SELECT policy_id FROM compliance_rules WHERE id = $1', [rule.id]));
    expect(rows[0]?.policy_id).toBeNull();
  });

  it('accepts its own policy, and clearing the link', async () => {
    const own = await policyOf(ORG);
    const rule = await as(() => complianceRuleService.create(ruleInput({ policyId: own }) as never, USER));
    expect(rule.policyId).toBe(own);
    const cleared = await as(() => complianceRuleService.update(rule.id, { policyId: null }, ORG, USER));
    expect(cleared?.policyId).toBeNull();
  });
});

describe('an inactive policy switches its rules off (real Postgres, RLS)', () => {
  // The UI's "Deactivate policy" toggle promised this, but enforcement never
  // read the policy: every rule of a deactivated policy kept blocking.
  const settle = () => new Promise((r) => setTimeout(r, 50));
  const verdict = () => as(async () => {
    const rules = await complianceRuleService.findActiveByOrgAndTarget(ORG, 'pipeline');
    return (await evaluateEntity({ target: 'pipeline', rules, attributes: { project: 'api' }, orgId: ORG })).result;
  });
  const ruleChangeScans = () => owner((q) => q.query<{ n: number }>(
    "SELECT COUNT(*)::int AS n FROM compliance_scans WHERE org_id = $1 AND triggered_by = 'rule-change'", [ORG],
  )).then((r) => r.rows[0]!.n);

  async function linkedRule() {
    const policy = await as(() => compliancePolicyService.createWithRules(
      { orgId: ORG, name: 'gated', version: '1.0.0', createdBy: USER } as never, [], USER,
    ));
    const rule = await as(() => complianceRuleService.create(ruleInput({ policyId: policy.id }) as never, USER));
    await settle();
    return { policy, rule };
  }

  it('deactivating the policy stops enforcement (validate, dry-run, scans and events all read this set); reactivating restores it', async () => {
    const { policy, rule } = await linkedRule();
    expect((await verdict()).blocked).toBe(true);

    await as(() => compliancePolicyService.update(policy.id, { isActive: false }, ORG, USER));
    await settle();
    expect((await verdict()).blocked).toBe(false);
    const enforced = await as(() => complianceRuleService.findAllEnforced(ORG));
    expect(enforced.map((r) => r.id)).not.toContain(rule.id);

    await as(() => compliancePolicyService.update(policy.id, { isActive: true }, ORG, USER));
    await settle();
    expect((await verdict()).blocked).toBe(true);
  });

  it('a toggle queues a rule-change scan, as a rule change does', async () => {
    const { policy } = await linkedRule();
    await owner((q) => q.exec('DELETE FROM compliance_scans'));
    await as(() => compliancePolicyService.update(policy.id, { isActive: false }, ORG, USER));
    await settle();
    expect(await ruleChangeScans()).toBe(1);
  });

  it('deleting a policy does not switch its rules off (the purge that follows only unlinks them)', async () => {
    const { policy, rule } = await linkedRule();
    await as(() => compliancePolicyService.delete(policy.id, ORG, USER));
    await settle();
    expect([...await as(() => complianceRuleService.inactivePolicyIds([policy.id]))]).toEqual([]);
    expect((await verdict()).blocked).toBe(true);
    expect((await as(() => complianceRuleService.findAllEnforced(ORG))).map((r) => r.id)).toContain(rule.id);
  });

  it('deleting a DEACTIVATED policy puts its rules back in force at once, with a rescan', async () => {
    const { policy } = await linkedRule();
    await as(() => compliancePolicyService.update(policy.id, { isActive: false }, ORG, USER));
    await settle();
    expect((await verdict()).blocked).toBe(false);
    await owner((q) => q.exec('DELETE FROM compliance_scans'));

    await as(() => compliancePolicyService.delete(policy.id, ORG, USER));
    await settle();
    expect((await verdict()).blocked).toBe(true);
    expect(await ruleChangeScans()).toBe(1);
  });

  it('creating an INACTIVE policy over existing rules switches them off, with a rescan', async () => {
    const rule = await as(() => complianceRuleService.create(ruleInput() as never, USER));
    await settle();
    expect((await verdict()).blocked).toBe(true);
    await owner((q) => q.exec('DELETE FROM compliance_scans'));

    await as(() => compliancePolicyService.createWithRules(
      { orgId: ORG, name: 'off', version: '1.0.0', isActive: false, createdBy: USER } as never, [rule.name], USER,
    ));
    await settle();
    expect((await verdict()).blocked).toBe(false);
    expect(await ruleChangeScans()).toBe(1);
  });

  it('marks the rules of an inactive policy so a rule list cannot read them as enforced', async () => {
    const { policy, rule } = await linkedRule();
    await as(() => compliancePolicyService.update(policy.id, { isActive: false }, ORG, USER));
    const inactive = await as(() => complianceRuleService.inactivePolicyIds([policy.id, null]));
    expect([...inactive]).toEqual([policy.id]);
    expect(rule.policyId).toBe(policy.id);
  });
});

describe('a published rule\'s subscribers are found across every org (real Postgres, RLS)', () => {
  // Subscriptions are own-org rows under RLS. The rule-change notifier and the
  // delete path read every subscriber of a SYSTEM rule from the system org's
  // request context, so an unelevated read found none and notified no one.
  const SYSTEM = '000000000000000000000001';

  it('finds other orgs\' subscriptions from a non-sysadmin system-org context', async () => {
    const published = await as(() => complianceRuleService.create(
      ruleInput({ orgId: SYSTEM, name: 'published-one', scope: 'published' }) as never, USER,
    ), SYSTEM);
    await owner((q) => q.query(
      `INSERT INTO compliance_rule_subscriptions (org_id, rule_id, subscribed_by, is_active)
       VALUES ($1, $3, 'u', true), ($2, $3, 'u', false)`,
      [ORG, OTHER, published.id],
    ));

    const subscribers = await as(() => subscriptionService.findSubscribers(published.id), SYSTEM);
    expect(subscribers.map((s) => s.orgId).sort()).toEqual([ORG, OTHER].sort());
  });
});

describe('a condition\'s dependsOnRule names a rule the org can see (real Postgres, RLS)', () => {
  // A dependent rule is evaluated only once its dependency has PASSED. A
  // dependency naming no rule (a typo, another tenant's private rule, the rule
  // itself) can never pass, so the rule was saved and silently never enforced.
  const dependent = (dependsOnRule: string) => ruleInput({
    name: 'dependent',
    field: undefined,
    operator: undefined,
    value: undefined,
    conditions: [{ field: 'project', operator: 'eq', value: 'web', dependsOnRule }],
  });

  it('refuses an id that names no rule', async () => {
    await expect(as(() => complianceRuleService.create(dependent('00000000-0000-4000-8000-000000000000') as never, USER)))
      .rejects.toBeInstanceOf(UnknownRuleDependencyError);
  });

  it('refuses another org\'s private rule', async () => {
    const foreign = await as(() => complianceRuleService.create(ruleInput({ orgId: OTHER }) as never, USER), OTHER);
    await expect(as(() => complianceRuleService.create(dependent(foreign.id) as never, USER)))
      .rejects.toBeInstanceOf(UnknownRuleDependencyError);
  });

  it('refuses a rule depending on itself', async () => {
    const rule = await as(() => complianceRuleService.create(ruleInput() as never, USER));
    await expect(as(() => complianceRuleService.update(rule.id, {
      conditions: [{ field: 'project', operator: 'eq', value: 'web', dependsOnRule: rule.id }],
    } as never, ORG, USER))).rejects.toBeInstanceOf(UnknownRuleDependencyError);
  });

  it('refuses a dependency cycle (A on B on A: neither could ever run)', async () => {
    const a = await as(() => complianceRuleService.create(ruleInput({ name: 'a' }) as never, USER));
    const b = await as(() => complianceRuleService.create(dependent(a.id) as never, USER));
    await expect(as(() => complianceRuleService.update(a.id, {
      conditions: [{ field: 'project', operator: 'eq', value: 'web', dependsOnRule: b.id }],
    } as never, ORG, USER))).rejects.toBeInstanceOf(UnknownRuleDependencyError);
  });

  it('accepts the org\'s own rule', async () => {
    const base = await as(() => complianceRuleService.create(ruleInput() as never, USER));
    const created = await as(() => complianceRuleService.create(dependent(base.id) as never, USER));
    expect(created.name).toBe('dependent');
  });
});
