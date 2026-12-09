// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { SYSTEM_ACTOR_ID, ConflictError, createLogger, logFields } from '@pipeline-builder/api-core';
import { CrudService, buildCompliancePolicyConditions, schema, withTenantTx, type CompliancePolicyFilter, type UpdateOptions } from '@pipeline-builder/pipeline-data';
import { SQL, and, eq, inArray, isNull } from 'drizzle-orm';
import type { AnyColumn } from 'drizzle-orm/column';
import type { PgTable } from 'drizzle-orm/pg-core';
import { complianceRuleService } from './compliance-rule-service.js';

const logger = createLogger('policy-service');

type CompliancePolicy = typeof schema.compliancePolicy.$inferSelect;
type CompliancePolicyInsert = typeof schema.compliancePolicy.$inferInsert;
type CompliancePolicyUpdate = Partial<Omit<CompliancePolicy, 'id' | 'createdAt' | 'createdBy'>>;

export class CompliancePolicyService extends CrudService<
  CompliancePolicy,
  CompliancePolicyFilter,
  CompliancePolicyInsert,
  CompliancePolicyUpdate
> {
  protected get schema(): PgTable {
    return schema.compliancePolicy as PgTable;
  }

  protected buildConditions(filter: Partial<CompliancePolicyFilter>, orgId?: string): SQL[] {
    return buildCompliancePolicyConditions(filter, orgId);
  }

  protected getSortColumn(sortBy: string): AnyColumn | null {
    const cols: Record<string, AnyColumn> = {
      name: schema.compliancePolicy.name,
      createdAt: schema.compliancePolicy.createdAt,
      updatedAt: schema.compliancePolicy.updatedAt,
    };
    // Own keys only: `sortBy` is client input, and a plain lookup walks the
    // prototype (`?sortBy=constructor` returned a function, not a column).
    return Object.hasOwn(cols, sortBy) ? cols[sortBy] : null;
  }

  protected getProjectColumn(): AnyColumn | null {
    return null; // Org-scoped
  }

  protected getOrgColumn(): AnyColumn {
    return schema.compliancePolicy.orgId;
  }

  protected get conflictTarget(): AnyColumn[] {
    return [schema.compliancePolicy.orgId, schema.compliancePolicy.name, schema.compliancePolicy.version];
  }

  /**
   * Update a policy. Flipping `isActive` switches its rules in or out of
   * enforcement (see `findActiveByOrgAndTarget`), so the cached rule sets are
   * dropped and a rule-change rescan queued, exactly as for a rule edit.
   */
  async update(
    id: string,
    data: Partial<CompliancePolicyUpdate>,
    orgId: string,
    userId: string,
    options: UpdateOptions = {},
  ): Promise<CompliancePolicy | null> {
    const before = data.isActive === undefined ? null : await this.findById(id, orgId);
    const updated = await super.update(id, data, orgId, userId, options);
    if (updated && before && before.isActive !== updated.isActive) {
      await this.applyActivationChange(updated, userId);
    }
    return updated;
  }

  /**
   * Soft-delete a policy. Deleting a grouping leaves its rules in force (a
   * tombstone is not a deactivated policy — see
   * `ComplianceRuleService.inactivePolicyIds`), so deleting a policy that was
   * DEACTIVATED puts its rules back into enforcement: dropped caches and a
   * rescan, exactly as reactivating it would.
   */
  async delete(id: string, orgId: string, userId: string): Promise<CompliancePolicy | null> {
    const before = await this.findById(id, orgId);
    const deleted = await super.delete(id, orgId, userId);
    if (deleted && before?.isActive === false) {
      await this.applyActivationChange(deleted, userId);
    }
    return deleted;
  }

  /** Re-derive enforcement for a policy whose rules entered or left the enforced set. Never throws. */
  private async applyActivationChange(policy: CompliancePolicy, userId: string): Promise<void> {
    await complianceRuleService.onPolicyActivationChanged(policy.id, policy.orgId, userId).catch((err) =>
      logger.warn('Failed to apply policy activation change', { policyId: policy.id, orgId: policy.orgId, ...logFields.failure(err) }));
  }

  /**
   * Create a policy and link the org's existing rules (by name) to it in ONE
   * transaction. `create` opens its OWN transaction (withTenantTx does not nest),
   * so wrapping it would commit the policy row independently and a failed
   * rule-link UPDATE would leave a policy with no rules; both statements run on
   * the same `tx` instead. Like `CrudService.create`, it never overwrites: a live or deleted
   * policy with the same org/name/version is a 409 (restore brings a deleted one
   * back), and the rollback means no rules are re-linked either.
   */
  async createWithRules(data: CompliancePolicyInsert, ruleNames: string[] | undefined, userId: string): Promise<CompliancePolicy> {
    const safeData = this.enforceOrgId(data, /* isCreate */ true);
    const actor = userId || SYSTEM_ACTOR_ID;
    let linkedAny = false;
    const policy = await withTenantTx(async (tx) => {
      const [created] = await tx
        .insert(schema.compliancePolicy)
        .values({ ...safeData, createdBy: actor, updatedBy: actor })
        .onConflictDoNothing({
          target: [schema.compliancePolicy.orgId, schema.compliancePolicy.name, schema.compliancePolicy.version],
        })
        .returning();
      if (!created) {
        throw new ConflictError(`A policy named "${safeData.name}" (version ${safeData.version ?? '1.0.0'}) already exists. If it was deleted, restore it instead.`);
      }

      // Link the org's LIVE rules by name on the same tx. Like every other rule
      // mutation, each re-parented rule gets an in-tx `updated` history row
      // carrying its prior state; a tombstone is never re-parented.
      if (ruleNames && ruleNames.length > 0) {
        const rule = schema.complianceRule;
        const prior = await tx.select().from(rule)
          .where(and(eq(rule.orgId, created.orgId), inArray(rule.name, ruleNames), isNull(rule.deletedAt)))
          .for('update');
        if (prior.length > 0) {
          await tx.update(rule)
            .set({ policyId: created.id, updatedBy: actor, updatedAt: new Date() })
            .where(inArray(rule.id, prior.map((r) => r.id)));
          await tx.insert(schema.complianceRuleHistory).values(prior.map((r) => ({
            ruleId: r.id,
            orgId: r.orgId,
            changeType: 'updated',
            previousState: r as unknown as Record<string, unknown>,
            changedBy: actor,
          })));
          linkedAny = true;
        }
      }
      return created as CompliancePolicy;
    });
    if (linkedAny && policy.isActive === false) {
      // Grouping rules under an INACTIVE policy switches them off: the same
      // dropped caches (subscribers' included) and rescan as deactivating it.
      await this.applyActivationChange(policy, userId);
    } else if (linkedAny) {
      // Cached rule sets carry `policyId` into violations: drop them so
      // enforcement reports the new policy at once, not at TTL.
      await complianceRuleService.invalidateRulesCache(policy.orgId).catch((err) =>
        logger.warn('Failed to invalidate rules cache after policy create', { orgId: policy.orgId, ...logFields.failure(err) }));
    }
    return policy;
  }
}

export const compliancePolicyService = new CompliancePolicyService();
