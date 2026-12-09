// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { isCosignCompanionTag } from './cosign-tags.js';
import { childDigests } from './manifest.js';
import { deleteManifest, getManifest, isNotFound, listTags, type FetchedManifest } from './registry-client.js';

/**
 * Walk `repo`'s tags (cosign companion tags left out — metadata, never a parent)
 * against `digest`: the tags that resolve to it (a by-digest delete takes them
 * with it), and every OTHER digest a tag still resolves to — directly, or as a
 * child of the tagged index it resolves to.
 */
async function tagsAround(repo: string, digest: string): Promise<{ tagsOnDigest: string[]; live: Set<string> }> {
  const live = new Set<string>();
  const tagsOnDigest: string[] = [];
  let tags: string[] = [];
  try {
    tags = (await listTags(repo)).tags.filter((t) => !isCosignCompanionTag(t));
  } catch (err) {
    if (!isNotFound(err)) throw err;
  }
  for (const tag of tags) {
    let m;
    try {
      m = await getManifest(repo, tag);
    } catch (err) {
      if (isNotFound(err)) continue;
      throw err;
    }
    if (m.digest === digest) {
      tagsOnDigest.push(tag);
      continue;
    }
    live.add(m.digest);
    for (const c of childDigests(m.body)) live.add(c);
  }
  return { tagsOnDigest, live };
}

/** What deleting one manifest by digest would break, and what it should take with it. */
export interface ManifestDeletePlan {
  /**
   * The manifest is a child a SURVIVING tagged index still lists (a per-arch
   * image of a multi-arch tag). Deleting it would leave that tag resolving to an
   * index with a hole in it — the delete must be refused.
   */
  listedByLiveIndex: boolean;
  /**
   * A multi-arch index's own children no surviving tag still resolves to. Left
   * behind they would be untagged manifests nothing ever collects (the blob GC
   * runs without --delete-untagged), holding their layers on disk forever.
   */
  children: string[];
  /** Every tag on the manifest — all of them go with a by-digest delete. */
  tagsOnDigest: string[];
}

/** Plan the by-digest delete of `target` in `repo` (see {@link ManifestDeletePlan}). */
export async function planManifestDelete(repo: string, target: FetchedManifest): Promise<ManifestDeletePlan> {
  const { tagsOnDigest, live } = await tagsAround(repo, target.digest);
  return {
    listedByLiveIndex: live.has(target.digest),
    children: [...new Set(childDigests(target.body))].filter((c) => c !== target.digest && !live.has(c)),
    tagsOnDigest,
  };
}

/** Delete one manifest by digest, 404-tolerant. True when this call deleted it. */
export async function deleteManifestIfPresent(repo: string, digest: string): Promise<boolean> {
  try {
    await deleteManifest(repo, digest);
    return true;
  } catch (err) {
    if (isNotFound(err)) return false;
    throw err;
  }
}
