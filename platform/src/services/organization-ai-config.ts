// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The org AI configuration — the AI switch and the BYOK provider keys — read and
 * written ACROSS THE ORG-TO-TEAM HIERARCHY.
 *
 * Teams are orgs (`parentOrgId`), and a member switched into a team acts on the
 * team's document. Every read here therefore walks the team and its ancestors
 * (`readOrgPolicyLineage`, nearest first), the same walk the other security
 * policies use:
 *
 *  - the switch is "strictest wins": AI is on only when NO org in the lineage
 *    turned it off, and a team cannot turn it on under an ancestor that has it off
 *    ({@link ORG_AI_DISABLED_BY_PARENT});
 *  - a provider key is the NEAREST holder's: a team's own key, else its parent's.
 *    It is decrypted with the holder's org id (the id it was encrypted under).
 *
 * Writes touch the org's own document only; the view reports what it inherits.
 */

import { AI_KEY_PROVIDER_IDS, AMAZON_BEDROCK_PROVIDER_ID, createLogger, errorMessage } from '@pipeline-builder/api-core';
import {
  ORG_AI_CONFIG_CONFLICT,
  ORG_AI_DISABLED_BY_PARENT,
  OrgAIKeyUnreadableError,
} from './org-errors.js';
import {
  applyAIProviderKeyUpdates,
  buildProvidersMap,
  planAIRegionUpdate,
  type OrgAIProviderView,
  type StoredKeyMeta,
} from './organization-ai-secrets.js';
import { toOrgId } from '../helpers/org-id.js';
import { readOrgPolicyLineage, type LineageDoc } from '../helpers/org-policy-lineage.js';
import { Organization } from '../models/index.js';
import { unwrapEncrypted } from '../utils/secret-blob.js';

const logger = createLogger('organization-ai-config');

/** `lastReadAt` is written at most this often per org and provider. */
const LAST_READ_WRITE_INTERVAL_MS = 60 * 60 * 1000;

/** The AI fields of one org document. */
interface AIDoc {
  aiEnabled?: boolean;
  aiProviderKeys?: Record<string, string | undefined>;
  aiProviderRegions?: Record<string, string | undefined>;
  aiProviderKeyMeta?: Record<string, StoredKeyMeta | undefined>;
  deletedAt?: Date | null;
}

const AI_FIELDS = 'aiEnabled aiProviderKeys aiProviderRegions aiProviderKeyMeta deletedAt';

const keysOf = (d: AIDoc): Record<string, string | undefined> => d.aiProviderKeys ?? {};
const regionsOf = (d: AIDoc): Record<string, string | undefined> => d.aiProviderRegions ?? {};

/** What a team receives from its ancestors, as `GET /organization/ai-config` reports it. */
export interface OrgAIInherited {
  /** The nearest ANCESTOR that switched AI off (the org's own switch is `aiEnabled`). */
  aiDisabledBy?: string;
  /** Providers the org holds no key for but an ancestor does: the nearest holder. */
  providers: Record<string, { fromOrgId: string; region?: string }>;
}

/** The org AI configuration as `GET/PUT /organization/ai-config` return it. */
export interface OrgAIConfigView {
  /** The org's OWN key slots: `{ configured, hint?, region?, readable?, setAt?, setBy?, lastReadAt? }`. */
  providers: Record<string, OrgAIProviderView>;
  /** The EFFECTIVE switch: false when the org or any ancestor turned AI off. */
  aiEnabled: boolean;
  inherited: OrgAIInherited;
}

/** The org and its ancestors with their AI fields; `[]` when the org does not exist. */
function aiLineage(orgId: string): Promise<Array<LineageDoc<AIDoc>>> {
  return readOrgPolicyLineage<AIDoc>(orgId, AI_FIELDS);
}

/**
 * Whether one stored blob decrypts for `orgId` (the same check as
 * `secretOpens` in secret-reencrypt.ts, kept local so this service does not
 * pull the re-encryption module's model graph into every importer).
 */
async function secretOpens(raw: string, orgId: string, field: string): Promise<boolean> {
  try {
    await unwrapEncrypted(raw, orgId, field);
    return true;
  } catch {
    return false;
  }
}

/** Whether each of the org's own stored keys still decrypts (field names only, never a value). */
async function readability(self: LineageDoc<AIDoc>): Promise<Record<string, boolean>> {
  const out: Record<string, boolean> = {};
  for (const p of AI_KEY_PROVIDER_IDS) {
    const raw = keysOf(self)[p];
    if (raw) out[p] = await secretOpens(raw, self._id, `aiProviderKeys.${p}`);
  }
  return out;
}

/** The view of `self` (its fresh document) under `ancestors` (nearest first). */
async function composeView(self: LineageDoc<AIDoc>, ancestors: Array<LineageDoc<AIDoc>>): Promise<OrgAIConfigView> {
  const own = keysOf(self);
  const inheritedProviders: OrgAIInherited['providers'] = {};
  for (const p of AI_KEY_PROVIDER_IDS) {
    if (own[p]) continue;
    const holder = ancestors.find((a) => !a.deletedAt && keysOf(a)[p]);
    if (!holder) continue;
    const region = regionsOf(holder)[p];
    inheritedProviders[p] = { fromOrgId: holder._id, ...(region ? { region } : {}) };
  }
  const disabledBy = ancestors.find((a) => a.aiEnabled === false);
  return {
    providers: buildProvidersMap(own, regionsOf(self), self.aiProviderKeyMeta ?? {}, await readability(self)),
    aiEnabled: self.aiEnabled !== false && !disabledBy,
    inherited: { ...(disabledBy ? { aiDisabledBy: disabledBy._id } : {}), providers: inheritedProviders },
  };
}

/** The org's AI configuration. Null if the org is not found. */
export async function getOrgAIConfig(orgId: string): Promise<OrgAIConfigView | null> {
  const [self, ...ancestors] = await aiLineage(orgId);
  if (!self) return null;
  return composeView(self, ancestors);
}

/** What {@link updateOrgAIConfig} returns: the new view and the org's OWN switch before and after the write. */
export interface OrgAIConfigUpdateResult {
  view: OrgAIConfigView;
  aiSwitch: { before: boolean; after: boolean };
}

/**
 * Update an org's own AI configuration. Provider keys: `null`/`''` clears a key;
 * an unset field is left untouched. `regions` (`{ 'amazon-bedrock': region | null }`)
 * sets the region a Bedrock key is used in (`planAIRegionUpdate`). `aiEnabled`
 * sets the org's switch; `true` is refused under an ancestor that has AI off.
 * Each key slot's set record (`aiProviderKeyMeta.<p>`: when, by `actorId`) is
 * written with the key and removed with it. Null if the org doesn't exist (or is
 * soft-deleted).
 *
 * Values are always encrypted at write time (`SECRET_ENCRYPTION_KEY` is required
 * at boot), so there is no clear-text fallback. The region is plaintext.
 */
export async function updateOrgAIConfig(orgId: string, body: unknown, actorId?: string): Promise<OrgAIConfigUpdateResult | null> {
  const id = toOrgId(orgId);
  // Refuse writes against a soft-deleted org (treat as not-found) — here and,
  // atomically, in the write's own filter.
  const live = { _id: id, deletedAt: null };
  const current = await Organization.findOne(live).select('aiProviderKeys aiProviderRegions aiEnabled').lean();
  if (!current) return null;
  const before = current.aiEnabled !== false;

  const aiEnabled = (body as { aiEnabled?: unknown } | null | undefined)?.aiEnabled;
  if (aiEnabled === true) {
    const ancestors = (await aiLineage(String(id))).slice(1);
    if (ancestors.some((a) => a.aiEnabled === false)) throw new Error(ORG_AI_DISABLED_BY_PARENT);
  }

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
  const now = new Date();
  for (const [provider, blob] of Object.entries(changed)) {
    if (blob === undefined) {
      $unset[`aiProviderKeys.${provider}`] = '';
      $unset[`aiProviderKeyMeta.${provider}`] = '';
    } else {
      $set[`aiProviderKeys.${provider}`] = blob;
      $set[`aiProviderKeyMeta.${provider}`] = { setAt: now, ...(actorId ? { setBy: actorId } : {}) };
    }
  }
  if (typeof aiEnabled === 'boolean') $set.aiEnabled = aiEnabled;

  if (Object.keys($set).length + Object.keys($unset).length > 0) {
    // The region decision relied on the stored key/region; the guard re-checks
    // them in the write's filter, so a concurrent change cannot leave a Bedrock
    // key without its region.
    const filter = { ...live, ...regionPlan.guard };
    const org = await Organization.findOneAndUpdate(
      filter,
      { ...(Object.keys($set).length ? { $set } : {}), ...(Object.keys($unset).length ? { $unset } : {}) },
      { returnDocument: 'after', projection: { _id: 1 } },
    ).lean();
    if (!org) {
      if (Object.keys(regionPlan.guard).length && await Organization.exists(live)) throw new Error(ORG_AI_CONFIG_CONFLICT);
      return null;
    }
  }

  const [self, ...ancestors] = await aiLineage(String(id));
  if (!self) return null;
  return { view: await composeView(self, ancestors), aiSwitch: { before, after: self.aiEnabled !== false } };
}

/**
 * What an AI-calling service needs to know about an org (`GET /internal/ai/access`):
 * the EFFECTIVE switch (off when the org or an ancestor turned AI off) and WHICH
 * providers it can use a key for — its own or an ancestor's. Names only, never a
 * key. Null for an unknown or soft-deleted org.
 */
export async function getOrgAIAccess(orgId: string): Promise<{ aiEnabled: boolean; providers: string[] } | null> {
  const lineage = await aiLineage(orgId);
  const self = lineage[0];
  if (!self || self.deletedAt) return null;
  const holders = lineage.filter((d) => !d.deletedAt);
  return {
    aiEnabled: lineage.every((d) => d.aiEnabled !== false),
    providers: AI_KEY_PROVIDER_IDS.filter((p) => holders.some((d) => !!keysOf(d)[p])),
  };
}

/** A key read for an internal AI caller: the plaintext, its region, and the org whose key it is. */
export interface OrgAIProviderKeyRead {
  apiKey: string;
  region?: string;
  /** The org that holds the key: the org itself, or the ancestor it inherits from. */
  sourceOrgId: string;
}

/**
 * DECRYPT the nearest key for `provider` in the org's lineage, for an internal AI
 * caller (`GET /internal/ai/keys`), with its region (Amazon Bedrock). Null when
 * the org is unknown/soft-deleted or nobody in its lineage holds a key for the
 * provider. Throws {@link OrgAIKeyUnreadableError} when the stored key does not
 * decrypt. Records the holder's `lastReadAt` at most once an hour. The plaintext
 * is returned to the controller only — never logged here.
 */
export async function readOrgAIProviderKey(orgId: string, provider: string): Promise<OrgAIProviderKeyRead | null> {
  const lineage = await aiLineage(orgId);
  const self = lineage[0];
  if (!self || self.deletedAt) return null;
  const holder = lineage.find((d) => !d.deletedAt && keysOf(d)[provider]);
  if (!holder) return null;

  let apiKey: string;
  try {
    apiKey = await unwrapEncrypted(keysOf(holder)[provider]!, holder._id, `aiProviderKeys.${provider}`);
  } catch (err) {
    // Field and org only: the error text of a decrypt is never echoed.
    logger.warn('Saved AI provider key does not decrypt', { orgId, provider, sourceOrgId: holder._id, reason: (err as Error)?.name });
    throw new OrgAIKeyUnreadableError(holder._id);
  }

  const last = holder.aiProviderKeyMeta?.[provider]?.lastReadAt;
  if (!last || Date.now() - new Date(last).getTime() >= LAST_READ_WRITE_INTERVAL_MS) {
    try {
      await Organization.updateOne(
        { _id: toOrgId(holder._id), [`aiProviderKeyMeta.${provider}`]: { $exists: true } },
        { $max: { [`aiProviderKeyMeta.${provider}.lastReadAt`]: new Date() } },
      );
    } catch (err) {
      logger.warn('Could not record the AI key read time (best-effort)', { orgId: holder._id, provider, error: errorMessage(err) });
    }
  }

  const region = regionsOf(holder)[provider];
  return { apiKey, ...(region ? { region } : {}), sourceOrgId: holder._id };
}
