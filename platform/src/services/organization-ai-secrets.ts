// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { AI_KEY_PROVIDER_IDS, AMAZON_BEDROCK_PROVIDER_ID, BEDROCK_BYOK_REGIONS, bedrockKeyProblem, isReasonableString } from '@pipeline-builder/api-core';
import {
  ORG_AI_BEDROCK_KEY_INVALID,
  ORG_AI_BEDROCK_KEY_SHORT_TERM,
  ORG_AI_BEDROCK_REGION_INVALID,
  ORG_AI_BEDROCK_REGION_REQUIRED,
  ORG_AI_BEDROCK_REGION_WITHOUT_KEY,
  ORG_AI_KEY_INVALID,
  ORG_AI_KEY_TOO_LONG,
  ORG_AI_REGIONS_INVALID,
} from './org-errors.js';
import { wrapEncrypted } from '../utils/secret-blob.js';

/**
 * The providers an org can hold its own key for — the catalog's BYOK providers
 * ({@link AI_KEY_PROVIDER_IDS}), never a hand-kept copy. Amazon Bedrock is one of
 * them: its slot holds a long-term Bedrock API key, used in the region stored
 * beside it ({@link AMAZON_BEDROCK_PROVIDER_ID}). The deployment's own Bedrock access
 * (the Platform model, provider `platform-bedrock`) is a different provider and
 * never reads an org key.
 */
const AI_PROVIDERS = AI_KEY_PROVIDER_IDS;

/** Providers whose key carries a region (`Organization.aiProviderRegions`): Amazon Bedrock only. */
const AI_REGION_PROVIDERS: readonly string[] = [AMAZON_BEDROCK_PROVIDER_ID];

/** Max accepted length of an AI provider key before encryption — a defense-in-depth
 *  bound so an over-long value can't be wrapped/persisted. */
const AI_PROVIDER_KEY_MAX_LEN = 1024;

/** The shortest key any BYOK provider issues is well above this; shorter is a paste error. */
const AI_PROVIDER_KEY_MIN_LEN = 20;

/** Any whitespace or control character: a pasted newline or space, or a blank value. */
// eslint-disable-next-line no-control-regex
const KEY_BAD_CHARACTER = /[\s\u0000-\u001f\u007f]/;

/**
 * Throw {@link ORG_AI_KEY_INVALID} for a key no provider would accept: one with
 * whitespace or a control character anywhere (a trailing newline from a paste, an
 * all-spaces value), or shorter than {@link AI_PROVIDER_KEY_MIN_LEN}. Stored as-is,
 * such a key reads "configured" and fails every call with a provider 401.
 */
function assertKeyShape(value: string): void {
  if (value.length < AI_PROVIDER_KEY_MIN_LEN || KEY_BAD_CHARACTER.test(value)) throw new Error(ORG_AI_KEY_INVALID);
}

/** A SHORT-TERM Bedrock API key (a presigned token valid for hours at most): refused with its own error. */
const BEDROCK_SHORT_TERM_KEY_PREFIX = 'bedrock-api-key-';

/** One provider row of `GET/PUT /organization/ai-config`. */
export interface OrgAIProviderView {
  configured: boolean;
  hint?: string;
  /** The region the key is used in — region-scoped providers (Amazon Bedrock) only. */
  region?: string;
  /** False when the stored key no longer decrypts (a revoked per-org KMS key, a corrupt blob): re-save it. */
  readable?: boolean;
  /** When the key was saved (ISO). */
  setAt?: string;
  /** The user id that saved it. */
  setBy?: string;
  /** When an AI service last read it (ISO; recorded at most once an hour). */
  lastReadAt?: string;
}

/** The stored set/used record of one key slot (`Organization.aiProviderKeyMeta`). */
export interface StoredKeyMeta {
  setAt?: Date | string;
  setBy?: string;
  lastReadAt?: Date | string;
}

const iso = (d: Date | string | undefined): string | undefined => (d ? new Date(d).toISOString() : undefined);

/** Build a `{ provider: { configured, hint?, region? } }` map from a keys object.
 * All on-disk values are encrypted blobs, so every configured slot
 * reports the generic `***encrypted` hint — operators only need
 * "set / not set", not a ciphertext suffix. A configured region-scoped
 * key also reports its (plaintext) region. */
export function buildProvidersMap(
  keys: Record<string, string | undefined>,
  regions: Record<string, string | undefined> = {},
  meta: Record<string, StoredKeyMeta | undefined> = {},
  readable: Record<string, boolean> = {},
): Record<string, OrgAIProviderView> {
  const providers: Record<string, OrgAIProviderView> = {};
  for (const p of AI_PROVIDERS) {
    const key = keys[p];
    const region = regions[p];
    const m = meta[p];
    const setAt = iso(m?.setAt);
    const lastReadAt = iso(m?.lastReadAt);
    providers[p] = key
      ? {
        configured: true,
        hint: '***encrypted',
        ...(region ? { region } : {}),
        ...(p in readable ? { readable: readable[p] } : {}),
        ...(setAt ? { setAt } : {}),
        ...(m?.setBy ? { setBy: m.setBy } : {}),
        ...(lastReadAt ? { lastReadAt } : {}),
      }
      : { configured: false };
  }
  return providers;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * An update body as an object: anything else (Express 5 leaves `req.body`
 * undefined for a request with no JSON body) is an update that changes nothing.
 */
const asBody = (body: unknown): Record<string, unknown> => (isPlainObject(body) ? body : {});

/** `null`/`''` — the update clears the field. */
const isClear = (v: unknown): boolean => v === null || v === '';

/** A key value {@link applyAIProviderKeyUpdates} writes: a string sets the slot, `null`/`''` clears it; any other type is ignored. */
const writesKey = (v: unknown): boolean => typeof v === 'string' || isClear(v);

/**
 * The AI-provider field NAMES this update body sets or clears — the same skip
 * logic as {@link applyAIProviderKeyUpdates} (a non-string value writes nothing,
 * so it is not listed). Used for audit `details`: it records WHICH provider keys
 * changed and never any key value (the values are secrets).
 */
export function changedAiProviderFields(body: unknown): string[] {
  const b = asBody(body);
  return AI_PROVIDERS.filter((p) => writesKey(b[p]));
}


/**
 * The region changes an (already validated) update body makes, for audit
 * `details`: `{ provider: region }` for a region set, `{ provider: null }` for one
 * cleared — explicitly, or because the provider's key was cleared. Regions are not
 * secrets; the key is never part of this.
 */
export function changedAiProviderRegions(body: unknown): Record<string, string | null> {
  const b = asBody(body);
  const regions = asBody(b.regions);
  const out: Record<string, string | null> = {};
  for (const p of AI_REGION_PROVIDERS) {
    if (isClear(b[p])) out[p] = null;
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
 * Throw unless `value` is a key `provider` could accept: within
 * {@link AI_PROVIDER_KEY_MAX_LEN} ({@link ORG_AI_KEY_TOO_LONG}); for Amazon
 * Bedrock a long-term `ABSK…` key; for every other provider no whitespace or
 * control character and at least 20 characters ({@link ORG_AI_KEY_INVALID}).
 * The save path and the key test (`POST /organization/ai-config/test`) share it.
 */
export function assertAIProviderKey(provider: string, value: string): void {
  if (!isReasonableString(value, AI_PROVIDER_KEY_MAX_LEN)) throw new Error(ORG_AI_KEY_TOO_LONG);
  if (provider === AMAZON_BEDROCK_PROVIDER_ID) assertBedrockKey(value);
  else assertKeyShape(value);
}

/**
 * Apply an AI-provider-key update onto `keys` in place. `null`/`''` clears a
 * key (set to `undefined`, so the slot is still listed as changed); an unset
 * field is left untouched. String values are bounded, format-checked (Amazon
 * Bedrock: long-term `ABSK…` keys only) then encrypted (JSON-stringified
 * `EncryptedBlob`). Throws {@link ORG_AI_KEY_TOO_LONG} when a value exceeds
 * {@link AI_PROVIDER_KEY_MAX_LEN}, {@link ORG_AI_BEDROCK_KEY_SHORT_TERM} /
 * {@link ORG_AI_BEDROCK_KEY_INVALID} for a Bedrock key of the wrong kind,
 * {@link ORG_AI_KEY_INVALID} for any other key with whitespace, a control
 * character, or fewer than 20 characters.
 *
 * `SECRET_ENCRYPTION_KEY` is a hard requirement at platform boot
 * (config/index.ts), so this path is encrypted-only — there is no clear-text
 * fallback.
 */
export async function applyAIProviderKeyUpdates(
  keys: Record<string, string | undefined>,
  body: unknown,
  orgIdStr: string,
): Promise<void> {
  const b = asBody(body);
  for (const p of AI_PROVIDERS) {
    const value = b[p];
    if (!writesKey(value)) continue;
    if (isClear(value)) {
      keys[p] = undefined;
    } else if (typeof value === 'string') {
      // Bound the key length before encrypting/persisting — a real provider key
      // is well under this cap; an over-long value is rejected rather than
      // wrapped into an unbounded ciphertext blob on the org doc.
      assertAIProviderKey(p, value);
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
 *  - Clearing the region while a key stays is {@link ORG_AI_BEDROCK_REGION_REQUIRED};
 *    with no key stored, the clear is guarded on there still being none, so a
 *    concurrent save of key + region cannot lose its region to it.
 */
export function planAIRegionUpdate(
  body: unknown,
  stored: Record<string, StoredRegionState>,
): AIRegionUpdate {
  const b = asBody(body);
  const plan: AIRegionUpdate = { $set: {}, $unset: {}, guard: {} };
  const regions = b.regions;
  if (regions !== undefined && regions !== null && !isPlainObject(regions)) throw new Error(ORG_AI_REGIONS_INVALID);
  const given = (regions ?? {}) as Record<string, unknown>;
  for (const name of Object.keys(given)) {
    if (!AI_REGION_PROVIDERS.includes(name)) throw new Error(ORG_AI_REGIONS_INVALID);
  }

  for (const p of AI_REGION_PROVIDERS) {
    const keyValue = b[p];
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
      plan.guard[keyPath] = { $exists: false };
    }
  }
  return plan;
}
