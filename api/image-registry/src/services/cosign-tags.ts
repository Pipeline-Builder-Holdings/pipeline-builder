// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { deleteManifest, headManifest, isNotFound } from './registry-client.js';

/**
 * cosign stores a plugin image's signature and SBOM attestation as TAGS beside
 * it — `sha256-<hex>.sig` / `sha256-<hex>.att` (see api/plugin supply-chain).
 * They are metadata about another manifest, not images: hidden from tag
 * listings, and deleted along with the manifest they describe so a delete
 * doesn't strand them (or leave a repo "non-empty" with nothing runnable in it).
 */
const COSIGN_COMPANION_TAG_RE = /^sha256-[0-9a-f]{64}\.(sig|att)$/;

export function isCosignCompanionTag(tag: string): boolean {
  return COSIGN_COMPANION_TAG_RE.test(tag);
}

/** The two companion kinds cosign writes: the signature and the SBOM attestation. */
export type CosignCompanionKind = 'sig' | 'att';
const ALL_KINDS: readonly CosignCompanionKind[] = ['sig', 'att'];

/** The companion tags cosign would have written for `digest` (`sha256:<hex>`). */
export function cosignCompanionTags(digest: string, kinds: readonly CosignCompanionKind[] = ALL_KINDS): string[] {
  const match = /^sha256:([0-9a-f]{64})$/.exec(digest);
  if (!match) return [];
  return kinds.map((kind) => `sha256-${match[1]}.${kind}`);
}

/** The subject digest (`sha256:<hex>`) a companion tag describes, or null for any other tag. */
export function cosignCompanionSubject(tag: string): string | null {
  const match = /^sha256-([0-9a-f]{64})\.(?:sig|att)$/.exec(tag);
  return match ? `sha256:${match[1]}` : null;
}

/**
 * Delete the companions cosign wrote for `digest` in `repository` (both kinds
 * unless `kinds` narrows it). A companion that is absent or already gone (404)
 * is skipped, so a retried delete converges; any other registry error
 * propagates. Returns how many companion manifests were deleted.
 */
export async function deleteCosignCompanions(
  repository: string,
  digest: string,
  kinds: readonly CosignCompanionKind[] = ALL_KINDS,
): Promise<number> {
  let deleted = 0;
  for (const tag of cosignCompanionTags(digest, kinds)) {
    const companion = await headManifest(repository, tag);
    if (!companion) continue;
    try {
      await deleteManifest(repository, companion.digest);
      deleted++;
    } catch (err) {
      if (!isNotFound(err)) throw err;
    }
  }
  return deleted;
}
