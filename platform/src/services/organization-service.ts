// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { AMAZON_BEDROCK_PROVIDER_ID, isSystemOrgId, DEFAULT_TIER, MAX_ORG_DEPTH, normalizeOrgId, PLAN_TIERS, SYSTEM_ORG_SLUG, pipelineOrganizationIdentity, tierAllowsTeams } from '@pipeline-builder/api-core';
import type { ClientSession, Types } from 'mongoose';
import { RESERVED_ORG_NAME } from './auth-errors.js';
import { discardDeletedOrgSnapshotsForOrg } from './deleted-org-snapshot-store.js';
import { ORG_AI_CONFIG_CONFLICT, ORG_NOT_FOUND, ORG_RESTORE_PLATFORM_DELETED, SYSTEM_ORG_DELETE_FORBIDDEN, ORG_SLUG_IMMUTABLE } from './org-errors.js';
import { orgHierarchyService } from './org-hierarchy-service.js';
import { applyAIProviderKeyUpdates, buildProvidersMap, planAIRegionUpdate, type OrgAIProviderView } from './organization-ai-secrets.js';
import {
  checkTierOvercap,
  setSeatLimit,
  setAccountSeats,
  setTier,
  type SeatLimitResult,
  type AccountSeatsResult,
} from './organization-quota.js';
import { seedDefaultRoles } from './roles-service.js';
import { getOrgName } from '../helpers/org-hierarchy.js';
import { toOrgId } from '../helpers/org-id.js';
import { activeKmsConfig } from '../helpers/org-kms-config.js';
import { publishUsersRevocation } from '../helpers/session-revocation.js';
import { orgFeatureOverridesPath } from '../helpers/user-response.js';
import { Role, RoleAssignment, Organization, OrgIdpConfig, User, UserOrganization } from '../models/index.js';
import type { PlanTier } from '../models/organization.js';
import { withMongoTransaction } from '../utils/mongo-tx.js';
import { escapeRegex } from '../utils/regex.js';
import { unwrapEncrypted } from '../utils/secret-blob.js';

/** Default / hard cap on the member roster returned by {@link OrganizationService.getById}
 *  so a large org doesn't return its full membership on this hot read. */
const MEMBER_ROSTER_DEFAULT_LIMIT = 100;
const MEMBER_ROSTER_MAX_LIMIT = 500;

interface OrgSummary {
  id: string;
  name: string;
  slug: string;
  description: string;
  memberCount: number;
  ownerId?: string;
  createdAt: Date;
  updatedAt: Date;
  /** Pricing tier — exposed so the orgs facet UI can filter by it. */
  tier?: PlanTier;
  /** True iff the org has an active per-org KMS config (`activeKmsConfig`). Lets the UI
   *  badge KMS-configured orgs and filter for "no per-org CMK yet". */
  kmsConfigured: boolean;
  /** True iff an OrgIdpConfig document exists for this org. */
  idpConfigured: boolean;
  /** Parent org id when this org is a team; null = root. */
  parentOrgId?: string | null;
  /** Parent org's display name, when resolvable — for hierarchy display in the
   *  admin list. Absent for root orgs or when the parent is missing. */
  parentOrgName?: string;
  /** True when the org is SOFT-DELETED (in its retention window, pending purge).
   *  Surfaced so sysadmins can see + restore it from the org list — soft-deleted
   *  orgs are deliberately NOT hidden from the sysadmin listing. */
  pendingDeletion: boolean;
  /** When the org was soft-deleted (present only while `pendingDeletion`). */
  deletedAt?: Date;
  /** When the purge sweep may hard-delete it (present only while `pendingDeletion`). */
  purgeAfter?: Date;
}

interface ListParams {
  search?: string;
  /** Filter by pricing tier. Cheap (single-doc field). */
  tier?: PlanTier;
  /** Only these orgs — lets a page resolve names for exactly the ids it shows
   *  instead of paging the whole fleet and missing the ones past the cap. */
  ids?: string[];
  offset: number;
  limit: number;
}

interface OrgMember extends Record<string, unknown> {
  role: string;
  joinedAt?: Date;
}

interface OrgWithMembers extends Omit<OrgSummary, 'memberCount'> {
  memberCount: number;
  members: OrgMember[];
  /** Org → team hierarchy. `isTeam` = this org is a child (has a parent).
   *  `rootOrgId` is the account boundary (self for a root; the parent for a
   *  team, since nesting is one level deep). Drives pooled-at-root UI/gating. */
  parentOrgId?: string | null;
  isTeam: boolean;
  rootOrgId: string;
  /** Sysadmin detail only (`includeHierarchy`): the LIVE direct teams. */
  teams?: Array<{ orgId: string; orgName: string }>;
}

interface CreateOrgInput {
  name: string;
  description?: string;
  tier?: PlanTier;
  /** When set, create as a team nested under this (root) org. */
  parentOrgId?: string;
}

interface UpdateOrgInput {
  name?: string;
  description?: string;
  /** The org's slug. It is set once, at creation, so only the stored value
   *  (normalized) is accepted; any other is refused with ORG_SLUG_IMMUTABLE. */
  slug?: string;
}

/**
 * Refuse a tenant org named `system`, whatever it is called today.
 *
 * The reserved name was enforced at REGISTRATION only (auth-service: register,
 * OAuth/SSO JIT, onboarding), so `POST /organization` and
 * `PATCH /organization/:id/identity` could each put a tenant org on the
 * reserved name afterwards — and `org_settings:write` is an ordinary org-admin
 * permission.
 *
 * It matters less than it did now that nothing keys the system org off a NAME
 * (see `hasPlatformImpersonationAuthority`), but the invariant is the one the
 * registration path states, and a name the system org answers to should not be
 * claimable by a tenant at any point in its life.
 */
function assertNotReservedOrgName(name: string | undefined): void {
  if (name !== undefined && name.trim().toLowerCase() === SYSTEM_ORG_SLUG) {
    throw new Error(RESERVED_ORG_NAME);
  }
}

/** An org's editable identity, as `update` returns it (and its `before`). */
export interface OrgIdentity {
  id: string;
  name: string;
  slug: string;
  description: string;
}

/**
 * The owner's id from a row read with `.populate('owner', …).lean()`: the
 * populated owner is a plain `{ _id, username, email }` object (so
 * `owner.toString()` is "[object Object]"), `null` when the account is gone,
 * or the bare id when nothing was populated.
 */
function ownerIdOf(owner: unknown): string | undefined {
  if (owner == null) return undefined;
  const id = typeof owner === 'object' && '_id' in owner ? (owner as { _id: unknown })._id : owner;
  return String(id);
}

class OrganizationService {
  /** List organizations with optional name/slug search + pagination. System-admin only at the route layer. */
  async list({ search, tier, ids, offset, limit }: ListParams): Promise<{ organizations: OrgSummary[]; total: number }> {
    const filter: Record<string, unknown> = {};
    if (ids) filter._id = { $in: ids };
    if (search) {
      // Treat the search term as a literal substring (escape metachars).
      // See utils/regex.ts for rationale.
      const safe = escapeRegex(search);
      filter.$or = [
        { name: { $regex: safe, $options: 'i' } },
        { slug: { $regex: safe, $options: 'i' } },
      ];
    }
    if (tier) filter.tier = tier;

    const [organizations, total] = await Promise.all([
      Organization.find(filter)
        .populate('owner', 'username email')
        .sort({ createdAt: -1 })
        .skip(offset)
        .limit(limit)
        .lean(),
      Organization.countDocuments(filter),
    ]);

    // Member counts for the whole page in ONE aggregation (single $group over the
    // page's org ids) instead of a per-org countDocuments fan-out. Plus one extra
    // Mongo query for the set of orgs (in this page) that have an IdP config —
    // used to derive the `idpConfigured` facet without a per-row lookup.
    const orgIds = organizations.map((org) => org._id);
    const [memberCountRows, idpOrgIds] = await Promise.all([
      UserOrganization.aggregate<{ _id: unknown; count: number }>([
        { $match: { organizationId: { $in: orgIds }, isActive: true } },
        { $group: { _id: '$organizationId', count: { $sum: 1 } } },
      ]),
      OrgIdpConfig.find({ organizationId: { $in: orgIds } }).distinct('organizationId'),
    ]);
    const memberCountMap = new Map(memberCountRows.map((r) => [String(r._id), r.count]));
    const idpSet = new Set(idpOrgIds.map((id) => String(id)));

    // Resolve parent-org display names for any teams on this page (one batched
    // lookup; no query at all while orgs are flat, i.e. no parentOrgId set).
    const parentIds = [...new Set(
      organizations
        .map((org) => org.parentOrgId)
        .filter((p): p is string => !!p),
    )];
    const parentNames = parentIds.length
      ? new Map(
        (await Organization.find({ _id: { $in: parentIds.map(toOrgId) } }).select('name').lean())
          .map((p) => [p._id.toString(), p.name as string]),
      )
      : new Map<string, string>();

    return {
      organizations: organizations.map((org) => {
        const parentOrgId = org.parentOrgId ?? null;
        const parentOrgName = parentOrgId ? parentNames.get(parentOrgId) : undefined;
        return {
          id: org._id.toString(),
          name: org.name,
          slug: org.slug,
          description: org.description || '',
          memberCount: memberCountMap.get(org._id.toString()) ?? 0,
          ownerId: ownerIdOf(org.owner),
          createdAt: org.createdAt,
          updatedAt: org.updatedAt,
          tier: org.tier,
          kmsConfigured: activeKmsConfig(org.kmsConfig) !== null,
          idpConfigured: idpSet.has(org._id.toString()),
          parentOrgId,
          ...(parentOrgName && { parentOrgName }),
          // Surface the pending-deletion state so sysadmins can see + restore a
          // soft-deleted org from the list (they are NOT filtered out here).
          pendingDeletion: Boolean(org.deletedAt),
          ...(org.deletedAt ? { deletedAt: org.deletedAt } : {}),
          ...(org.purgeAfter ? { purgeAfter: org.purgeAfter } : {}),
        };
      }),
      total,
    };
  }

  /**
   * Batch-resolve org id → display name for a set of ids. Internal helper for
   * peer services (the message service labels conversation rows with the
   * counterparty org's NAME instead of its raw id). Returns a plain map keyed by
   * the lowercased hex id; ids with no matching org are simply absent, so the
   * caller falls back to rendering the id. Soft-deleted orgs still resolve — a
   * historical conversation should keep showing the org's name.
   */
  async getNamesByIds(ids: string[]): Promise<Record<string, string>> {
    if (ids.length === 0) return {};
    const orgs = await Organization.find({ _id: { $in: ids.map(toOrgId) } })
      .select('_id name')
      .lean();
    const out: Record<string, string> = {};
    for (const o of orgs) out[o._id.toString().toLowerCase()] = o.name;
    return out;
  }

  /**
   * Create org + UserOrganization owner row + set user.lastActiveOrgId in a single
   * transaction. Quota limits seeded from tier config so subsequent quota lookups
   * have a baseline even before the quota service is ever called.
   */
  async create(userId: string, body: CreateOrgInput): Promise<{ id: string; name: string; slug: string; description: string; tier: PlanTier; parentOrgId?: string }> {
    // `parentOrgId` is a STRING column every hierarchy walk compares exactly,
    // while Mongo finds the parent by a re-cased id. Stored as sent, a re-cased
    // id made a team its account could not see: outside the pooled seat count
    // and the quota pool, with locally-unlimited quotas.
    const parentOrgId = normalizeOrgId(body.parentOrgId);
    return withMongoTransaction(async (session) => {
      // A team (child org) is a pooled sub-unit of the root: it inherits the
      // root's tier and gets locally-unlimited quotas (-1) so ONLY the root's
      // pooled cap binds (docs/billing-bundles.md "Pooling across teams"). A root org
      // seeds its own quotas from its tier preset (matches setTier).
      let tier: PlanTier;
      let quotas: Record<string, number>;
      // A team inherits the root's purchased feature entitlements (bundle grants)
      // so it isn't missing them until the next billing sync (mirrors how
      // setSeatLimit propagates featureEntitlements to existing descendants).
      let inheritedFeatures: string[] = [];
      if (parentOrgId) {
        const parent = await Organization.findById(toOrgId(parentOrgId))
          .select('tier featureEntitlements').session(session).lean();
        tier = parent?.tier ?? DEFAULT_TIER;
        inheritedFeatures = (parent?.featureEntitlements as string[] | undefined) ?? [];
        quotas = Object.fromEntries(
          Object.keys(PLAN_TIERS[tier].limits).map((k) => [k, -1]),
        );
      } else {
        tier = body.tier || DEFAULT_TIER;
        quotas = { ...PLAN_TIERS[tier].limits };
      }

      assertNotReservedOrgName(body.name);
      const orgData: Record<string, unknown> = {
        name: body.name,
        description: body.description || '',
        owner: userId,
        tier,
        quotas,
        ...(inheritedFeatures.length > 0 ? { featureEntitlements: inheritedFeatures } : {}),
      };

      // Org → team hierarchy: nest under the parent when requested. Stored as a
      // string id so the descendant-expansion helpers match on string ids.
      if (parentOrgId) orgData.parentOrgId = parentOrgId;

      const [org] = await Organization.create([orgData], { session });
      await UserOrganization.create([{ userId, organizationId: org._id, role: 'owner' }], { session });
      // Seed the default permission Roles (Admin/Member) and add
      // the creator to Admin. The creator's role stays 'owner'.
      await seedDefaultRoles(org._id, userId, {}, session);
      await User.updateOne({ _id: userId }, { $set: { lastActiveOrgId: String(org._id) } }, { session });

      return {
        id: org._id.toString(),
        name: org.name,
        slug: org.slug,
        description: org.description || '',
        tier,
        ...(parentOrgId && { parentOrgId }),
      };
    });
  }

  /**
   * Validate a prospective team parent: it must exist and be live (not
   * soft-deleted), be a **root** org (one level of nesting), and be on a tier
   * that includes teams (`team`/`enterprise`).
   * Returns `'ok'`, `'not-found'`, `'not-root'`, or `'tier-forbidden'`.
   */
  async checkParentEligible(parentOrgId: string): Promise<'ok' | 'not-found' | 'not-root' | 'tier-forbidden'> {
    const parent = await Organization.findById(toOrgId(parentOrgId)).select('parentOrgId tier deletedAt').lean();
    // A tombstoned org is gone to every product surface (addMember refuses it
    // too): a team created under it would be a live org in a dead account.
    if (!parent || parent.deletedAt) return 'not-found';
    if (parent.parentOrgId) return 'not-root';
    if (!tierAllowsTeams(parent.tier)) return 'tier-forbidden';
    return 'ok';
  }

  /**
   * Set the account seat limit on the org's ROOT. Platform owns `seats` (it is
   * not a quota-service type), so billing syncs the effective seat entitlement
   * (tier base + bundles) here. Root-only: a team id throws
   * `ORG_SEAT_LIMIT_NOT_ROOT`. Returns the root id, or null if the org is missing.
   */
  async setSeatLimit(
    orgId: string,
    seats: number,
    features: string[],
    tier: PlanTier,
    supportContacts: number,
    supportPremiumContacts: number,
  ): Promise<SeatLimitResult | null> {
    return setSeatLimit(orgId, seats, features, tier, supportContacts, supportPremiumContacts);
  }

  /** A platform operator's seats-only override on the account root (see `setAccountSeats`). */
  async setAccountSeats(orgId: string, seats: number): Promise<AccountSeatsResult | null> {
    return setAccountSeats(orgId, seats);
  }

  /**
   * Get a single org with a (bounded) page of its member list. Returns null if
   * not found. The roster is capped/paginated (`membersLimit`/`membersOffset`,
   * default cap {@link MEMBER_ROSTER_DEFAULT_LIMIT}) so a large org doesn't ship
   * its entire membership on this hot read; `memberCount` is always the full
   * count so the UI can page.
   */
  async getById(
    id: string,
    opts: { membersLimit?: number; membersOffset?: number; includeHierarchy?: boolean } = {},
  ): Promise<OrgWithMembers | null> {
    const org = await Organization.findById(toOrgId(id))
      .populate('owner', 'username email')
      .lean();
    if (!org) return null;

    const membersLimit = Math.min(
      Math.max(1, opts.membersLimit ?? MEMBER_ROSTER_DEFAULT_LIMIT),
      MEMBER_ROSTER_MAX_LIMIT,
    );
    const membersOffset = Math.max(0, opts.membersOffset ?? 0);

    const parentOrgId = org.parentOrgId;
    const isTeam = !!parentOrgId;
    const rootOrgId = isTeam ? String(parentOrgId) : org._id.toString();

    const [memberships, memberCount, idpDoc] = await Promise.all([
      UserOrganization.find({ organizationId: org._id })
        .populate('userId', 'username email')
        .sort({ joinedAt: 1 })
        .skip(membersOffset)
        .limit(membersLimit)
        .lean(),
      UserOrganization.countDocuments({ organizationId: org._id }),
      OrgIdpConfig.exists({ organizationId: org._id }),
    ]);

    const members = memberships.map(m => ({
      ...m.userId,
      role: m.role,
      joinedAt: m.joinedAt,
    }));

    return {
      id: org._id.toString(),
      name: org.name,
      slug: org.slug,
      description: org.description || '',
      memberCount,
      ownerId: ownerIdOf(org.owner),
      members,
      createdAt: org.createdAt,
      updatedAt: org.updatedAt,
      tier: org.tier,
      kmsConfigured: activeKmsConfig(org.kmsConfig) !== null,
      idpConfigured: Boolean(idpDoc),
      // Org → team hierarchy. One-level nesting means a team's parent IS the
      // root, so rootOrgId needs no extra query.
      parentOrgId: parentOrgId ? String(parentOrgId) : null,
      isTeam,
      rootOrgId,
      pendingDeletion: Boolean(org.deletedAt),
      ...(org.deletedAt ? { deletedAt: org.deletedAt } : {}),
      ...(org.purgeAfter ? { purgeAfter: org.purgeAfter } : {}),
      ...(opts.includeHierarchy ? await this.hierarchyOf(org._id.toString(), parentOrgId ? String(parentOrgId) : null) : {}),
    };
  }

  /** The parent's name and the LIVE direct teams, for the sysadmin org detail. */
  private async hierarchyOf(
    orgId: string,
    parentOrgId: string | null,
  ): Promise<{ parentOrgName?: string; teams: Array<{ orgId: string; orgName: string }> }> {
    const [parentOrgName, teamDocs] = await Promise.all([
      getOrgName(parentOrgId),
      Organization.find({ parentOrgId: orgId, deletedAt: null }).select('_id name').sort({ name: 1 }).lean(),
    ]);
    return {
      ...(parentOrgName ? { parentOrgName } : {}),
      teams: teamDocs.map((t) => ({ orgId: String(t._id), orgName: t.name })),
    };
  }

  /**
   * Whether changing `orgId`'s account to `newTier` would drop a COUNT quota's
   * cap below current pooled usage — see {@link checkTierOvercap} in
   * organization-quota.js. Delegates to keep the pooled-usage/tier logic in one
   * place; the public method signature is unchanged.
   */
  async checkTierOvercap(
    orgId: string,
    newTier: PlanTier,
  ): Promise<Array<{ quotaType: string; currentUsage: number; targetCap: number; overage: number }>> {
    return checkTierOvercap(orgId, newTier);
  }

  /**
   * Change an org's pricing tier and reseed quota limits from the new tier's
   * config — see {@link setTier} in organization-quota.js. Delegates; the public
   * method signature is unchanged.
   */
  async setTier(id: string, newTier: PlanTier): Promise<{ id: string; previousTier: PlanTier; tier: PlanTier; featuresRemoved?: string[] } | null> {
    return setTier(id, newTier);
  }

  /**
   * The organization IDENTITY an org's pipelines carry (api-core's
   * `pipelineOrganizationIdentity`): a top-level org's slug, a team's
   * `<root-slug>-<team-slug>` — the ROOT ancestor's slug, walked up
   * `parentOrgId`, so every pipeline of the account starts with `<root-slug>-`
   * and a runner the root shares admits it. Null for an unknown or
   * soft-deleted org (or one whose ancestry is broken). Slugs are immutable, so
   * the answer never changes for a live org.
   */
  async getPipelineOrganization(id: string): Promise<{ slug: string; rootSlug: string | null; organization: string } | null> {
    type Row = { slug?: string; parentOrgId?: unknown; deletedAt?: Date | null } | null;
    const read = (orgId: string) => Organization.findById(toOrgId(orgId)).select('slug parentOrgId deletedAt').lean() as Promise<Row>;
    const org = await read(id);
    if (!org || org.deletedAt || !org.slug) return null;
    let rootSlug: string | null = null;
    let parent = org.parentOrgId ? String(org.parentOrgId) : null;
    // Bounded by the fleet's hierarchy ceiling; the cap only guards a cycle.
    for (let depth = 0; parent && depth < MAX_ORG_DEPTH; depth++) {
      const ancestor = await read(parent);
      if (!ancestor?.slug) return null;
      rootSlug = ancestor.slug;
      parent = ancestor.parentOrgId ? String(ancestor.parentOrgId) : null;
    }
    if (parent) return null;
    return { slug: org.slug, rootSlug, organization: pipelineOrganizationIdentity(org.slug, rootSlug) };
  }

  /**
   * Update name and/or description. Returns null if not found; throws
   * {@link ORG_SLUG_IMMUTABLE} when the body names a slug other than the stored
   * one: a slug is set once, at creation (the model derives it from the first
   * name), because it is the org's pipeline organization identity — it names
   * every pipeline the org deploys and the prefixes its pipeline runners
   * admit, so a change would strand them. The stored slug sent back unchanged
   * is a no-op. A rename keeps the slug.
   */
  async update(id: string, body: UpdateOrgInput): Promise<{ organization: OrgIdentity; before: OrgIdentity } | null> {
    const org = await Organization.findById(toOrgId(id));
    // A soft-deleted org is being torn down — refuse mutations against it
    // (treat as not-found). The token chokepoint already cuts off its members;
    // this is defense-in-depth for the mutation lookups.
    if (!org || org.deletedAt) return null;
    // The identity being replaced — the audit row's `before`.
    const before: OrgIdentity = { id: org._id.toString(), name: org.name, slug: org.slug, description: org.description || '' };

    if (body.slug !== undefined && body.slug.trim().toLowerCase() !== org.slug) throw new Error(ORG_SLUG_IMMUTABLE);
    assertNotReservedOrgName(body.name);
    if (body.name !== undefined) org.name = body.name;
    if (body.description !== undefined) org.description = body.description;
    await org.save();

    return {
      organization: {
        id: org._id.toString(),
        name: org.name,
        slug: org.slug,
        description: org.description || '',
      },
      before,
    };
  }

  /**
   * Hard-delete an org and all related rows in a single transaction:
   *   - UserOrganization rows (memberships), Role assignments and Roles;
   *   - User.lastActiveOrgId references and per-org feature overrides;
   *   - the Organization itself.
   *
   * Throws ORG_NOT_FOUND or SYSTEM_ORG_DELETE_FORBIDDEN — the controller maps
   * these to HTTP status via withController's error map.
   */
  async delete(id: string, opts: { withinTx?: (session: ClientSession) => Promise<unknown> } = {}): Promise<void> {
    if (isSystemOrgId(id)) {
      throw new Error(SYSTEM_ORG_DELETE_FORBIDDEN);
    }

    await withMongoTransaction(async (session) => {
      const queryId = toOrgId(id);
      // Order: clear memberships + back-references first, then drop the org
      // doc — and use deleteOne's `deletedCount` as the existence probe so
      // we skip a redundant `findById` round-trip.
      await UserOrganization.deleteMany({ organizationId: queryId }).session(session);
      // Drop the Roles + role assignments seeded on org create
      // (`seedDefaultRoles`); otherwise they orphan and a future org reusing
      // this id could inherit stale Role state.
      await RoleAssignment.deleteMany({ organizationId: queryId }).session(session);
      await Role.deleteMany({ organizationId: queryId }).session(session);
      // `lastActiveOrgId` is stored as a string (with a validator that
      // accepts ObjectId-shape strings + the 'system' sentinel); the
      // filter must therefore compare against the stringified org id
      // for the BSON match to succeed.
      await User.updateMany({ lastActiveOrgId: String(queryId) }, { $unset: { lastActiveOrgId: '' } }).session(session);
      // Per-org feature overrides keyed on this org are dead references too;
      // drop them so a future org can never inherit them.
      const overridesPath = orgFeatureOverridesPath(String(queryId));
      await User.updateMany({ [overridesPath]: { $exists: true } }, { $unset: { [overridesPath]: '' } }).session(session);
      const res = await Organization.deleteOne({ _id: queryId }).session(session);
      if (!res.deletedCount) throw new Error(ORG_NOT_FOUND);
      // Anything the caller must commit WITH the hard delete — the purge's
      // cascade-outbox legs, so "the org is gone" and "every service that holds
      // its data has a pending leg" are one fact, not two.
      if (opts.withinTx) await opts.withinTx(session);
    });
  }

  /**
   * RESTORE a soft-deleted org within its retention window: clear the
   * `deletedAt`/`purgeAfter` tombstone and bump every active member's
   * `claimsVersion` so a re-issued token resolves the org as live again (the
   * token chokepoint keyed on `deletedAt`, so it needs the org un-tombstoned AND
   * fresh tokens). Idempotent-safe: returns null when there is no soft-deleted
   * org with this id (already purged, never deleted, or unknown) so the
   * controller can 404 — a purged org (or one past its purge deadline, whose
   * purge may be under way) is gone and cannot be restored.
   *
   * `byPlatform`: the caller is a platform operator. A platform delete (a
   * takedown, `deletedByPlatform`) refuses anyone else with
   * ORG_RESTORE_PLATFORM_DELETED.
   */
  async restore(id: string, excludeUserId: string | undefined, byPlatform: boolean): Promise<{ id: string; name: string; membersInvalidated: number } | null> {
    let bumpedMemberIds: Types.ObjectId[] = [];
    const result = await withMongoTransaction(async (session) => {
      // Only INSIDE the retention window: past `purgeAfter` the purge sweep may
      // already be running the destructive cascade (or have deferred it with
      // some legs torn down), and reviving the org then would bring back a
      // half-deleted tenant. Such an org reads as gone, like a purged one.
      const org = await Organization.findOne({ _id: toOrgId(id), deletedAt: { $ne: null }, purgeAfter: { $gt: new Date() } }).session(session);
      if (!org) return null;
      if (org.deletedByPlatform && !byPlatform) throw new Error(ORG_RESTORE_PLATFORM_DELETED);

      // A TEAM comes back into its parent's account: the parent must still be
      // able to hold it, its members re-enter the pooled seat count, and the
      // root's tier/entitlements (not propagated while it was deleted) re-sync.
      if (org.parentOrgId) {
        const resync = await orgHierarchyService.prepareTeamRestore(id, String(org.parentOrgId), session);
        org.set(resync);
      }

      org.deletedAt = null;
      org.purgeAfter = null;
      org.deletedByPlatform = undefined;
      await org.save({ session });
      // The recovery snapshot (an export of the org's members, roles and
      // settings) was kept only for the retention window; a live org has no
      // deleted state to recover, so it goes with the tombstone.
      await discardDeletedOrgSnapshotsForOrg(id, session);

      const memberships = await UserOrganization.find({ organizationId: toOrgId(id), isActive: true })
        .select('userId').session(session).lean();
      // Bump claimsVersion so members' next refresh picks up the restored org
      // (their sessions stay valid) — but not the actor performing the restore,
      // whose in-flight request would otherwise 401 mid-action; their session
      // resolves the now-live org on its next refresh.
      bumpedMemberIds = memberships
        .map((m) => m.userId)
        .filter((uid) => !excludeUserId || uid.toString() !== excludeUserId);
      if (bumpedMemberIds.length > 0) {
        await User.updateMany({ _id: { $in: bumpedMemberIds } }, { $inc: { claimsVersion: 1 } }).session(session);
      }

      return { id: org._id.toString(), name: org.name, membersInvalidated: bumpedMemberIds.length };
    });
    // Post-commit: publish the restored members' now-current access version so a
    // re-issued token resolves the org as live again on the stateless services.
    await publishUsersRevocation(bumpedMemberIds);
    return result;
  }

  /** The org's AI configuration: provider keys as a configured/hint(/region) map, plus the AI switch. Null if the org is not found. */
  async getAIConfig(orgId: string): Promise<OrgAIConfigView | null> {
    const org = await Organization.findById(toOrgId(orgId)).select('aiProviderKeys aiProviderRegions aiEnabled').lean();
    if (!org) return null;

    return aiConfigView(org);
  }

  /**
   * Update an org's AI configuration. Provider keys: `null`/`''` clears a key; an
   * unset field is left untouched. `regions` (`{ 'amazon-bedrock': region | null }`)
   * sets the region a Bedrock key is used in — a Bedrock key is stored only with a
   * valid region, and clearing it clears the region (`planAIRegionUpdate`).
   * `aiEnabled` (boolean) sets the org's AI switch; any other type is ignored.
   * Returns the new view, or null if the org doesn't exist.
   *
   * Values are always encrypted at write time and stored as the JSON-
   * stringified `EncryptedBlob`. `SECRET_ENCRYPTION_KEY` is a hard
   * requirement at platform boot (config/index.ts), so this path is
   * encrypted-only — there is no clear-text fallback. The region is plaintext.
   */
  async updateAIConfig(orgId: string, body: unknown): Promise<OrgAIConfigView | null> {
    const id = toOrgId(orgId);
    // Refuse writes against a soft-deleted org (treat as not-found) — here and,
    // atomically, in the write's own filter.
    const live = { _id: id, deletedAt: null };
    const current = await Organization.findOne(live).select('aiProviderKeys aiProviderRegions aiEnabled').lean();
    if (!current) return null;

    // Validate BEFORE encrypting anything: the region rules read what is stored.
    const storedKeys = (current.aiProviderKeys ?? {}) as Record<string, string | undefined>;
    const storedRegions = (current.aiProviderRegions ?? {}) as Record<string, string | undefined>;
    const regionPlan = planAIRegionUpdate(body, {
      [AMAZON_BEDROCK_PROVIDER_ID]: { hasKey: !!storedKeys[AMAZON_BEDROCK_PROVIDER_ID], region: storedRegions[AMAZON_BEDROCK_PROVIDER_ID] },
    });

    // Only the provider slots this body names, each written as its OWN path: a
    // whole-object save let two admins saving different providers at once drop
    // one another's key.
    const changed: Record<string, string | undefined> = {};
    await applyAIProviderKeyUpdates(changed, body, String(id));
    const $set: Record<string, unknown> = { ...regionPlan.$set };
    const $unset: Record<string, ''> = { ...regionPlan.$unset };
    for (const [provider, blob] of Object.entries(changed)) {
      if (blob === undefined) $unset[`aiProviderKeys.${provider}`] = '';
      else $set[`aiProviderKeys.${provider}`] = blob;
    }
    const aiEnabled = (body as { aiEnabled?: unknown } | null | undefined)?.aiEnabled;
    if (typeof aiEnabled === 'boolean') $set.aiEnabled = aiEnabled;

    const projection = { aiProviderKeys: 1, aiProviderRegions: 1, aiEnabled: 1 };
    // The region decision relied on the stored key/region; the guard re-checks
    // them in the write's filter, so a concurrent change cannot leave a Bedrock
    // key without its region.
    const filter = { ...live, ...regionPlan.guard };
    // Nothing to write: the document read above is the answer.
    if (Object.keys($set).length + Object.keys($unset).length === 0) return aiConfigView(current);
    const org = await Organization.findOneAndUpdate(
      filter,
      { ...(Object.keys($set).length ? { $set } : {}), ...(Object.keys($unset).length ? { $unset } : {}) },
      { returnDocument: 'after', projection },
    ).lean();
    if (!org) {
      if (Object.keys(regionPlan.guard).length && await Organization.exists(live)) throw new Error(ORG_AI_CONFIG_CONFLICT);
      return null;
    }

    return aiConfigView(org);
  }

  /**
   * What an AI-calling service needs to know about an org (`GET /internal/ai/access`):
   * the AI switch and WHICH providers it holds its own key for — names only, never
   * a key. Null for an unknown or soft-deleted org.
   */
  async getAIAccess(orgId: string): Promise<{ aiEnabled: boolean; providers: string[] } | null> {
    const org = await Organization.findById(toOrgId(orgId)).select('aiProviderKeys aiEnabled deletedAt').lean();
    if (!org || org.deletedAt) return null;
    const keys = (org.aiProviderKeys ?? {}) as Record<string, string | undefined>;
    return { aiEnabled: org.aiEnabled !== false, providers: Object.keys(keys).filter((p) => !!keys[p]) };
  }

  /**
   * DECRYPT one org provider key for an internal AI caller (`GET /internal/ai/keys`),
   * with the region a region-scoped key (Amazon Bedrock) is used in. Null when the
   * org is unknown/soft-deleted or holds no key for the provider. The plaintext is
   * returned to the controller only — never logged here.
   */
  async readAIProviderKey(orgId: string, provider: string): Promise<{ apiKey: string; region?: string } | null> {
    const org = await Organization.findById(toOrgId(orgId)).select('aiProviderKeys aiProviderRegions deletedAt').lean();
    if (!org || org.deletedAt) return null;
    const raw = ((org.aiProviderKeys ?? {}) as Record<string, string | undefined>)[provider];
    if (!raw) return null;
    const apiKey = await unwrapEncrypted(raw, orgId, `aiProviderKeys.${provider}`);
    const region = ((org.aiProviderRegions ?? {}) as Record<string, string | undefined>)[provider];
    return region ? { apiKey, region } : { apiKey };
  }
}

/** The view of a lean org document holding the AI fields. */
function aiConfigView(org: { aiProviderKeys?: object; aiProviderRegions?: object; aiEnabled?: boolean }): OrgAIConfigView {
  return {
    providers: buildProvidersMap(
      (org.aiProviderKeys ?? {}) as Record<string, string | undefined>,
      (org.aiProviderRegions ?? {}) as Record<string, string | undefined>,
    ),
    aiEnabled: org.aiEnabled !== false,
  };
}

/** The org AI configuration as `GET/PUT /organization/ai-config` return it. */
export interface OrgAIConfigView {
  /** Per BYOK provider: `{ configured, hint?, region? }` (`region`: Amazon Bedrock, when configured). */
  providers: Record<string, OrgAIProviderView>;
  /** The org's AI switch (absent on the document = enabled). */
  aiEnabled: boolean;
}

export const organizationService = new OrganizationService();
