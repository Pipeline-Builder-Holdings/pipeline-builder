// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { AI_KEY_PROVIDER_IDS, BEDROCK_BYOK_REGIONS, bedrockKeyProblem, isReasonableString } from '@pipeline-builder/api-core';
import {
  ORG_AI_BEDROCK_KEY_INVALID,
  ORG_AI_BEDROCK_KEY_SHORT_TERM,
  ORG_AI_BEDROCK_REGION_INVALID,
  ORG_AI_BEDROCK_REGION_REQUIRED,
  ORG_AI_BEDROCK_REGION_WITHOUT_KEY,
  ORG_AI_KEY_TOO_LONG,
  ORG_AI_REGIONS_INVALID,
} from './org-errors.js';
import { wrapEncrypted } from '../utils/secret-blob.js';

/**
 * The providers an org can hold its own key for — the catalog's BYOK providers
 * ({@link AI_KEY_PROVIDER_IDS}), never a hand-kept copy. Amazon Bedrock is one of
 * them: its slot holds a long-term Bedrock API key, used in the region stored
 * beside it ({@link BEDROCK_PROVIDER_ID}). The deployment's own Bedrock access
 * (the Platform model, provider `platform-bedrock`) is a different provider and
 * never reads an org key.
 */
const AI_PROVIDERS = AI_KEY_PROVIDER_IDS;

/** The one BYOK provider whose key is used in a region the org chooses. */
export const BEDROCK_PROVIDER_ID = 'amazon-bedrock';

/** Providers whose key carries a region (`Organization.aiProviderRegions`). */
const AI_REGION_PROVIDERS: readonly string[] = [BEDROCK_PROVIDER_ID];

/** Max accepted length of an AI provider key before encryption — a defense-in-depth
 *  bound so an over-long value can't be wrapped/persisted. */
const AI_PROVIDER_KEY_MAX_LEN = 1024;

/** A SHORT-TERM Bedrock API key (a presigned token valid for hours at most): refused with its own error. */
const BEDROCK_SHORT_TERM_KEY_PREFIX = 'bedrock-api-key-';

/** One provider row of `GET/PUT /organization/ai-config`. */
export interface OrgAIProviderView {
  configured: boolean;
  hint?: string;
  /** The region the key is used in — region-scoped providers (Amazon Bedrock) only. */
  region?: string;
}

/** Build a `{ provider: { configured, hint?, region? } }` map from a keys object.
 * All on-disk values are encrypted blobs, so every configured slot
 * reports the generic `***encrypted` hint — operators only need
 * "set / not set", not a ciphertext suffix. A configured region-scoped
 * key also reports its (plaintext) region. */
export function buildProvidersMap(
  keys: Record<string, string | undefined>,
  regions: Record<string, string | undefined> = {},
): Record<string, OrgAIProviderView> {
  const providers: Record<string, OrgAIProviderView> = {};
  for (const p of AI_PROVIDERS) {
    const key = keys[p];
    const region = regions[p];
    providers[p] = key
      ? { configured: true, hint: '***encrypted', ...(region ? { region } : {}) }
      : { configured: false };
  }
  return providers;
}

/**
 * The AI-provider field NAMES present in an update body (value !== undefined) —
 * i.e. the provider slots this update would set or clear. Mirrors the skip logic
 * in {@link applyAIProviderKeyUpdates}. Used for audit `details`: it records
 * WHICH provider keys changed and never any key value (the values are secrets).
 */
export function changedAiProviderFields(body: Record<string, unknown>): string[] {
  return AI_PROVIDERS.filter((p) => body[p] !== undefined);
}

/** `null`/`''` — the update clears the field. */
const isClear = (v: unknown): boolean => v === null || v === '';

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * The region changes an (already validated) update body makes, for audit
 * `details`: `{ provider: region }` for a region set, `{ provider: null }` for one
 * cleared — explicitly, or because the provider's key was cleared. Regions are not
 * secrets; the key is never part of this.
 */
export function changedAiProviderRegions(body: Record<string, unknown>): Record<string, string | null> {
  const regions = isPlainObject(body.regions) ? body.regions : {};
  const out: Record<string, string | null> = {};
  for (const p of AI_REGION_PROVIDERS) {
    if (isClear(body[p])) out[p] = null;
    else if (typeof regions[p] === 'string' && regions[p] !== '') out[p] = regions[p] as string;
    else if (isClear(regions[p])) out[p] = null;
  }
  return out;
}

/**
 * Throw unless `value` is a long-term Amazon Bedrock API key, by api-core's
 * {@link bedrockKeyProblem} (`BEDROCK_LONG_TERM_KEY_PATTERN`): the one check the
 * request body and the model factory also run, so a key stored here is never
 * one they refuse. Whitespace anywhere (a blank value included) fails, so a key
 * that would make the Bedrock SDK fall back to another credential never gets stored.
 */
function assertBedrockKey(value: string): void {
  if (bedrockKeyProblem(value) === null) return;
  throw new Error(value.trim().startsWith(BEDROCK_SHORT_TERM_KEY_PREFIX) ? ORG_AI_BEDROCK_KEY_SHORT_TERM : ORG_AI_BEDROCK_KEY_INVALID);
}

/**
 * Apply an AI-provider-key update onto `keys` in place. `null`/`''` clears a
 * key (set to `undefined`, so the slot is still listed as changed); an unset
 * field is left untouched. String values are bounded, format-checked (Amazon
 * Bedrock: long-term `ABSK…` keys only) then encrypted (JSON-stringified
 * `EncryptedBlob`). Throws {@link ORG_AI_KEY_TOO_LONG} when a value exceeds
 * {@link AI_PROVIDER_KEY_MAX_LEN}, {@link ORG_AI_BEDROCK_KEY_SHORT_TERM} /
 * {@link ORG_AI_BEDROCK_KEY_INVALID} for a Bedrock key of the wrong kind.
 *
 * `SECRET_ENCRYPTION_KEY` is a hard requirement at platform boot
 * (config/index.ts), so this path is encrypted-only — there is no clear-text
 * fallback.
 */
export async function applyAIProviderKeyUpdates(
  keys: Record<string, string | undefined>,
  body: Record<string, unknown>,
  orgIdStr: string,
): Promise<void> {
  for (const p of AI_PROVIDERS) {
    const value = body[p];
    if (value === undefined) continue;
    if (isClear(value)) {
      keys[p] = undefined;
    } else if (typeof value === 'string') {
      // Bound the key length before encrypting/persisting — a real provider key
      // is well under this cap; an over-long value is rejected rather than
      // wrapped into an unbounded ciphertext blob on the org doc.
      if (!isReasonableString(value, AI_PROVIDER_KEY_MAX_LEN)) {
        throw new Error(ORG_AI_KEY_TOO_LONG);
      }
      if (p === BEDROCK_PROVIDER_ID) assertBedrockKey(value);
      keys[p] = await wrapEncrypted(value, orgIdStr);
    }
  }
}

/** What the org holds now for one region-scoped provider (read before the write). */
export interface StoredRegionState {
  hasKey: boolean;
  region?: string;
}

/**
 * The region half of an AI-config update, as Mongo paths, plus the GUARD the
 * write's filter must carry so the decision still holds at write time.
 */
export interface AIRegionUpdate {
  $set: Record<string, string>;
  $unset: Record<string, ''>;
  /** Extra filter conditions: the stored state this plan relied on. */
  guard: Record<string, unknown>;
}

/**
 * Validate an update's `regions` against its key changes and what is stored, and
 * plan the region writes. The invariant: a region-scoped key (Amazon Bedrock) is
 * stored exactly when a valid region is stored beside it.
 *
 *  - `regions` is absent or an object naming region-scoped providers only, each a
 *    region from {@link BEDROCK_BYOK_REGIONS} or `null`/`''` (clear); else
 *    {@link ORG_AI_REGIONS_INVALID} / {@link ORG_AI_BEDROCK_REGION_INVALID}.
 *  - Setting a key needs a region: this body's, or the one already stored (the
 *    write is then guarded on that region still being there). None →
 *    {@link ORG_AI_BEDROCK_REGION_REQUIRED}.
 *  - Clearing the key clears its region. Clearing the key while setting a region,
 *    or setting a region with no key stored or given, is
 *    {@link ORG_AI_BEDROCK_REGION_WITHOUT_KEY}.
 *  - Clearing the region while a key stays is {@link ORG_AI_BEDROCK_REGION_REQUIRED}.
 */
export function planAIRegionUpdate(
  body: Record<string, unknown>,
  stored: Record<string, StoredRegionState>,
): AIRegionUpdate {
  const plan: AIRegionUpdate = { $set: {}, $unset: {}, guard: {} };
  const regions = body.regions;
  if (regions !== undefined && regions !== null && !isPlainObject(regions)) throw new Error(ORG_AI_REGIONS_INVALID);
  const given = (regions ?? {}) as Record<string, unknown>;
  for (const name of Object.keys(given)) {
    if (!AI_REGION_PROVIDERS.includes(name)) throw new Error(ORG_AI_REGIONS_INVALID);
  }

  for (const p of AI_REGION_PROVIDERS) {
    const keyValue = body[p];
    const regionValue = given[p];
    const regionPath = `aiProviderRegions.${p}`;
    const keyPath = `aiProviderKeys.${p}`;
    const state = stored[p] ?? { hasKey: false };

    let regionSet: string | undefined;
    if (typeof regionValue === 'string' && regionValue !== '') {
      if (!BEDROCK_BYOK_REGIONS.includes(regionValue)) throw new Error(ORG_AI_BEDROCK_REGION_INVALID);
      regionSet = regionValue;
    } else if (regionValue !== undefined && !isClear(regionValue)) {
      throw new Error(ORG_AI_BEDROCK_REGION_INVALID);
    }
    const regionCleared = isClear(regionValue);

    if (isClear(keyValue)) {
      if (regionSet) throw new Error(ORG_AI_BEDROCK_REGION_WITHOUT_KEY);
      plan.$unset[regionPath] = '';
    } else if (typeof keyValue === 'string') {
      if (regionSet) {
        plan.$set[regionPath] = regionSet;
      } else if (regionCleared || !state.region || !BEDROCK_BYOK_REGIONS.includes(state.region)) {
        throw new Error(ORG_AI_BEDROCK_REGION_REQUIRED);
      } else {
        plan.guard[regionPath] = state.region;
      }
    } else if (regionSet) {
      if (!state.hasKey) throw new Error(ORG_AI_BEDROCK_REGION_WITHOUT_KEY);
      plan.$set[regionPath] = regionSet;
      plan.guard[keyPath] = { $exists: true };
    } else if (regionCleared) {
      if (state.hasKey) throw new Error(ORG_AI_BEDROCK_REGION_REQUIRED);
      plan.$unset[regionPath] = '';
    }
  }
  return plan;
}
