// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Persistence for scan-step exemptions (`pipeline_step_exemptions`; api-core
 * `types/step-exemptions.ts`). Every write is one tenant transaction, and every
 * state change is guarded on the state it expects, so a concurrent decision,
 * revoke or a lapse turns into "not found / not pending" instead of a lost write.
 */

import type { StepExemptionApproval, StepExemptionStatus } from '@pipeline-builder/api-core';
import { isUniqueViolation, schema, withTenantTx, type PipelineStepExemption } from '@pipeline-builder/pipeline-data';
import { and, desc, eq, gt, inArray, isNull, lte } from 'drizzle-orm';

const T = schema.pipelineStepExemption;

/** Thrown by {@link StepExemptionStore.create} when the step already has a live request. */
export class StepExemptionExistsError extends Error {
  constructor() {
    super('This step already has a pending or approved exemption.');
    this.name = 'StepExemptionExistsError';
  }
}

export interface StepExemptionCreate {
  orgId: string;
  pipelineId: string;
  stepKey: string;
  /** For display: `publisher/name` or `name`. */
  plugin: string;
  /** The resolved plugin synth must still see (api-core `StepExemptionPlugin`). */
  pluginName: string;
  pluginVersion: string;
  pluginDigest: string | null;
  reason: string;
  expiresAt: Date;
  requestedBy: string;
}

/** An org-wide exemption row with its pipeline's names (the approver queue). */
export interface OrgStepExemption extends PipelineStepExemption {
  pipelineName: string | null;
  project: string | null;
}

/** Which rows the org-wide list returns. */
export type OrgStepExemptionFilter = 'pending' | 'active' | 'all';

/** The org-wide list's page bound. */
export const ORG_STEP_EXEMPTION_LIST_MAX = 200;

export interface StepExemptionDecision {
  status: Extract<StepExemptionStatus, 'approved' | 'rejected'>;
  decidedBy: string;
  approval?: StepExemptionApproval;
  rejectionReason?: string | null;
}

export interface StepExemptionStore {
  /** Every request on the pipeline, newest first. */
  list(orgId: string, pipelineId: string): Promise<PipelineStepExemption[]>;
  /** Approved and unexpired at `now`: what synth applies. */
  active(orgId: string, pipelineId: string, now: Date): Promise<PipelineStepExemption[]>;
  get(orgId: string, pipelineId: string, id: string): Promise<PipelineStepExemption | null>;
  /**
   * The org's exemptions across its pipelines, newest first, at most
   * {@link ORG_STEP_EXEMPTION_LIST_MAX}: `pending` (unexpired, awaiting a
   * decision), `active` (approved, unexpired) or `all`.
   */
  listOrg(orgId: string, filter: OrgStepExemptionFilter, now: Date): Promise<OrgStepExemption[]>;
  /**
   * File a pending request. A lapsed request or approval on the same step is
   * marked `expired` first (it no longer applies, and the one-live index counts it);
   * a live one refuses with {@link StepExemptionExistsError}.
   */
  create(input: StepExemptionCreate, now: Date): Promise<PipelineStepExemption>;
  /** Decide a PENDING request; an approval only while it is still unexpired. Null when not pending. */
  decide(orgId: string, pipelineId: string, id: string, decision: StepExemptionDecision, now: Date): Promise<PipelineStepExemption | null>;
  /** Revoke a pending or approved request. Null when it is neither. */
  revoke(orgId: string, pipelineId: string, id: string, by: string, now: Date): Promise<PipelineStepExemption | null>;
  /**
   * Across EVERY org (the expiry sweep runs as the system): approved exemptions
   * lapsing at or before `horizon` and still unexpired at `now`, not yet warned.
   */
  dueForExpiryWarning(now: Date, horizon: Date): Promise<PipelineStepExemption[]>;
  /** Stamp the warning, only while it is still approved and unwarned (true when stamped). */
  markExpiryWarned(orgId: string, id: string, now: Date): Promise<boolean>;
}

const own = (orgId: string, pipelineId: string) => and(eq(T.orgId, orgId), eq(T.pipelineId, pipelineId));

export const drizzleStepExemptionStore: StepExemptionStore = {
  list: (orgId, pipelineId) => withTenantTx((tx) => tx.select().from(T)
    .where(own(orgId, pipelineId))
    .orderBy(desc(T.requestedAt))),

  active: (orgId, pipelineId, now) => withTenantTx((tx) => tx.select().from(T)
    .where(and(own(orgId, pipelineId), eq(T.status, 'approved'), gt(T.expiresAt, now)))
    .orderBy(T.stepKey)),

  get: async (orgId, pipelineId, id) => {
    const [row] = await withTenantTx((tx) => tx.select().from(T).where(and(own(orgId, pipelineId), eq(T.id, id))));
    return row ?? null;
  },

  listOrg: (orgId, filter, now) => withTenantTx((tx) => tx
    .select({ row: T, pipelineName: schema.pipeline.pipelineName, project: schema.pipeline.project })
    .from(T)
    .leftJoin(schema.pipeline, eq(schema.pipeline.id, T.pipelineId))
    .where(and(
      eq(T.orgId, orgId),
      ...(filter === 'pending' ? [eq(T.status, 'pending'), gt(T.expiresAt, now)] : []),
      ...(filter === 'active' ? [eq(T.status, 'approved'), gt(T.expiresAt, now)] : []),
    ))
    .orderBy(desc(T.requestedAt))
    .limit(ORG_STEP_EXEMPTION_LIST_MAX))
    .then((rows) => rows.map((r) => ({ ...r.row, pipelineName: r.pipelineName ?? null, project: r.project ?? null }))),

  create: async (input, now) => {
    try {
      return await withTenantTx(async (tx) => {
        await tx.update(T).set({ status: 'expired', updatedAt: now })
          .where(and(own(input.orgId, input.pipelineId), eq(T.stepKey, input.stepKey), inArray(T.status, ['pending', 'approved']), lte(T.expiresAt, now)));
        const [row] = await tx.insert(T).values({ ...input, status: 'pending', requestedAt: now, updatedAt: now }).returning();
        return row!;
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new StepExemptionExistsError();
      throw err;
    }
  },

  decide: async (orgId, pipelineId, id, decision, now) => {
    const [row] = await withTenantTx((tx) => tx.update(T)
      .set({
        status: decision.status,
        decidedBy: decision.decidedBy,
        decidedAt: now,
        approval: decision.status === 'approved' ? (decision.approval ?? 'two_person') : null,
        rejectionReason: decision.status === 'rejected' ? (decision.rejectionReason ?? null) : null,
        updatedAt: now,
      })
      .where(and(
        own(orgId, pipelineId), eq(T.id, id), eq(T.status, 'pending'),
        // An approval must still have time left; a rejection may close a lapsed request.
        ...(decision.status === 'approved' ? [gt(T.expiresAt, now)] : []),
      ))
      .returning());
    return row ?? null;
  },

  revoke: async (orgId, pipelineId, id, by, now) => {
    const [row] = await withTenantTx((tx) => tx.update(T)
      .set({ status: 'revoked', revokedBy: by, revokedAt: now, updatedAt: now })
      .where(and(own(orgId, pipelineId), eq(T.id, id), inArray(T.status, ['pending', 'approved'])))
      .returning());
    return row ?? null;
  },

  dueForExpiryWarning: (now, horizon) => withTenantTx((tx) => tx.select().from(T)
    .where(and(eq(T.status, 'approved'), gt(T.expiresAt, now), lte(T.expiresAt, horizon), isNull(T.expiryWarnedAt)))),

  markExpiryWarned: async (orgId, id, now) => {
    const rows = await withTenantTx((tx) => tx.update(T)
      .set({ expiryWarnedAt: now })
      .where(and(eq(T.orgId, orgId), eq(T.id, id), eq(T.status, 'approved'), isNull(T.expiryWarnedAt)))
      .returning({ id: T.id }));
    return rows.length > 0;
  },
};

let store: StepExemptionStore = drizzleStepExemptionStore;

/** The store the routes use (tests replace it). */
export function stepExemptionStore(): StepExemptionStore {
  return store;
}

export function setStepExemptionStoreForTests(s: StepExemptionStore | null): void {
  store = s ?? drizzleStepExemptionStore;
}
