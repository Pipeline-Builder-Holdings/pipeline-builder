// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { SYSTEM_ACTOR_ID, createLogger, errorMessage, SYSTEM_ORG_ID, recordAudit } from '@pipeline-builder/api-core';
import { incCounter, setGauge } from '@pipeline-builder/api-server';
import { cosignCompanionSubject, cosignCompanionTags, isCosignCompanionTag } from './cosign-tags.js';
import { deleteManifestIfPresent } from './manifest-delete.js';
import { childDigests, INDEX_MEDIA_TYPES, isIndex } from './manifest.js';
import { inPublicNamespace, inQuarantineNamespace, inRegistryMetaNamespace, orgNamespace, QUARANTINE_PREFIX, repoOwnerOrgId, repoTenant } from './namespaces.js';
import { pluginImageReferences } from './plugin-image-references.js';
import { protectedTagNames } from './protected-tags.js';
import {
  listRepositoriesUnderPrefix,
  listTags,
  getManifest,
  getBlobJson,
  deleteManifest,
  headManifest,
  isNotFound,
} from './registry-client.js';
import { computeStorageUsage, invalidateOrgStorageCache, invalidateStorageCache } from './storage-usage.js';
import { tunables } from '../config/tunables.js';

const logger = createLogger('registry-gc');


interface ManifestBody {
  created?: string;
  annotations?: Record<string, string>;
  config?: { digest?: string };
  /** Present on a multi-arch index / manifest list — child references by digest. */
  manifests?: Array<{ digest?: string; mediaType?: string }>;
}

/**
 * Repositories the AGE-based sweep never touches, whatever prefix it is given
 * (a short prefix like `p` or `` would otherwise reach them):
 *
 *  - `public/*` — listed plugin versions. Deployed pipelines pull them BY
 *    DIGEST on every run, so build age means nothing; a public image is deleted
 *    only when it was yanked more than 180 days ago AND no step manifest
 *    references it — a decision only the plugin service (which owns the step
 *    manifests) can make. It hands such digests over one at a time through
 *    `POST /internal/plugin-publications/gc`.
 *  - `registry-meta/*` — the publication records (public-publications.ts).
 *  - `quarantine/*` — anonymous submissions awaiting moderation. They have
 *    their own fixed 30-day bound ({@link runQuarantineGc}); a manual sweep
 *    with a shorter `maxAgeDays` would otherwise delete a submission before
 *    it is decided.
 */
export function isAgeGcExempt(repo: string): boolean {
  return inPublicNamespace(repo) || inRegistryMetaNamespace(repo) || inQuarantineNamespace(repo);
}

/** Retention of a GC run that names no `maxAgeDays` (the manual route's default). */
export const DEFAULT_GC_MAX_AGE_DAYS = 30;

export interface GcOptions {
  /** Repo namespace prefix to GC (e.g. `org-acme/`). Required — full-registry GC is not exposed. */
  prefix: string;
  /** Manifests older than this many days are eligible. Default {@link DEFAULT_GC_MAX_AGE_DAYS}. */
  maxAgeDays?: number;
  /**
   * Dry-run mode: walks the repos + identifies candidates without issuing
   * DELETEs. Logs the count + sample so an operator can validate before
   * flipping to a real run.
   */
  dryRun?: boolean;
  /**
   * Audit attribution. The admin `POST /api/admin/gc` route passes the calling
   * sysadmin's id/email; the in-process scheduler sweep runs with no request
   * user, so `actorId` defaults to `'system'` on the emitted `registry.gc`
   * audit event.
   */
  actorId?: string;
  actorEmail?: string;
  /**
   * The ACTOR's org (the trail row's `orgId`). The admin route passes the
   * caller's org; the scheduler sweep is the system org acting on a tenant's
   * namespace, so it defaults to `SYSTEM_ORG_ID` — an event with no `orgId`
   * never lands in anyone's trail.
   */
  actorOrgId?: string;
  /**
   * The scheduler cycle's abort signal: fired when the cycle's leader lock is
   * lost (another pod may now be sweeping) or the pod is shutting down. Checked
   * between repositories, so a repository's deletes (an index and its children)
   * are never split by it.
   */
  signal?: AbortSignal;
}

/**
 * The earliest build time the age sweeps believe. ko, Nix dockerTools, Bazel
 * rules_oci / rules_docker and any build under `SOURCE_DATE_EPOCH=0` stamp
 * `created` as the Unix epoch (or a second after it), and cosign's companions
 * carry the zero time — "no build time recorded", not "built decades ago".
 * Read literally, such an image is past every cutoff the moment it is pushed,
 * so an age sweep deleted it on its first pass (a quarantined submission
 * within hours, before anyone moderated it). Anything before Docker existed is
 * treated as unresolvable: kept and counted under `gc_skipped_no_timestamp_total`.
 */
const MIN_BELIEVABLE_BUILD_TIME_MS = Date.UTC(2013, 0, 1);

/** A resolved `created` as epoch ms, or null when it is missing, unparseable or a sentinel. */
function believableBuildTime(created: string | undefined): number | null {
  if (!created) return null;
  const ts = Date.parse(created);
  return Number.isFinite(ts) && ts >= MIN_BELIEVABLE_BUILD_TIME_MS ? ts : null;
}

/** Counter: manifests the age GC deleted, by `kind` (`image` | `companion` | `index_child`). */
const GC_DELETED_COUNTER = 'registry_gc_manifests_deleted_total';
/**
 * Counter: a step of a registry sweep that FAILED, by `stage`. Alerted
 * (RegistryGcFailing) — a failed sweep step leaves bytes on disk and nobody
 * reads the warn log.
 */
export const GC_FAILED_COUNTER = 'registry_gc_failed_total';

/** Stages of {@link GC_FAILED_COUNTER}. */
export type GcFailureStage =
  | 'catalog' | 'tag_list' | 'manifest_fetch' | 'references' | 'reverify' | 'delete'
  | 'namespace' | 'quarantine_scan' | 'quarantine_delete';

function gcFailure(stage: GcFailureStage): void {
  incCounter(GC_FAILED_COUNTER, { stage });
}

interface ManifestInfo {
  digest: string;
  mediaType: string;
  body: ManifestBody;
  tags: string[];
}

/** A repository's state re-read right before its deletes. */
interface FreshRepoState {
  /** tag → digest it resolves to now. */
  tagDigest: Map<string, string>;
  /** digest → every non-companion tag on it now. */
  tagsByDigest: Map<string, string[]>;
  /** child digest → the digests of the indexes tagged now that list it. */
  indexParents: Map<string, string[]>;
  /** The owner org's in-use digests now (null = unreadable: delete nothing). */
  inUse: ReadonlySet<string> | null;
}

/** A digest the registry could hold (`sha256:<64 hex>` / `sha512:<128 hex>`); anything else is never probed. */
const STORABLE_DIGEST_RE = /^sha256:[0-9a-f]{64}$|^sha512:[0-9a-f]{128}$/;

/**
 * `inUse` plus the children of every in-use INDEX stored in `repo` by digest
 * only. A pipeline pins an image by digest, and once that image's tag has moved
 * on no tag walk reaches the index any more — so nothing else would say the
 * per-arch manifests it lists are still needed. `tagged` digests are skipped:
 * the tag walk already protects what a tagged index lists. Throws when a
 * manifest cannot be read (the caller then deletes nothing).
 */
async function withPinnedIndexChildren(repo: string, inUse: ReadonlySet<string>, tagged: { has(d: string): boolean }): Promise<ReadonlySet<string>> {
  const out = new Set(inUse);
  for (const d of inUse) {
    if (tagged.has(d) || !STORABLE_DIGEST_RE.test(d)) continue;
    let m;
    try {
      m = await getManifest(repo, d);
    } catch (err) {
      if (isNotFound(err)) continue;
      throw err;
    }
    for (const c of childDigests(m.body)) out.add(c);
  }
  return out;
}

async function reverifyRepo(repo: string): Promise<FreshRepoState> {
  const { tags } = await listTags(repo);
  const tagDigest = new Map<string, string>();
  const tagsByDigest = new Map<string, string[]>();
  const indexParents = new Map<string, string[]>();
  for (const tag of tags) {
    const head = await headManifest(repo, tag);
    if (!head) continue;
    tagDigest.set(tag, head.digest);
    if (isCosignCompanionTag(tag)) continue;
    const list = tagsByDigest.get(head.digest) ?? [];
    list.push(tag);
    tagsByDigest.set(head.digest, list);
  }
  // Children of every index tagged now (one GET per distinct tagged digest that
  // is an index; plain image manifests are small too).
  for (const digest of tagsByDigest.keys()) {
    const m = await getManifest(repo, digest);
    if (isIndex(m.mediaType, m.body as ManifestBody)) {
      for (const c of childDigests(m.body)) indexParents.set(c, [...(indexParents.get(c) ?? []), digest]);
    }
  }
  const owner = repoOwnerOrgId(repo);
  let inUse: ReadonlySet<string> | null = null;
  if (owner) {
    try {
      inUse = await pluginImageReferences(owner);
    } catch (err) {
      gcFailure('references');
      logger.warn('GC: in-use references unavailable at re-verification; deleting nothing in this repo', { repo, error: errorMessage(err) });
    }
  }
  if (inUse) inUse = await withPinnedIndexChildren(repo, inUse, tagsByDigest);
  return { tagDigest, tagsByDigest, indexParents, inUse };
}

export interface GcResult {
  /** Number of repos walked under `prefix`. */
  reposScanned: number;
  /** Number of manifests considered for pruning across all repos. */
  candidates: number;
  /**
   * Number of image manifests actually deleted (cosign companions and the
   * children of a deleted index are counted separately). Always 0 in dry-run
   * mode. This removes REFERENCES only: the bytes on disk drop when the
   * registry's own `garbage-collect` runs — the scheduled `registry-blob-gc`
   * job in every deploy tree (docs/deploy-operations.md). Distribution never
   * reclaims blobs by itself.
   */
  deleted: number;
  /**
   * cosign `.sig`/`.att` companions deleted — with their subject, or as
   * orphans whose subject is gone. In dry-run mode, the number a real run
   * would delete.
   */
  companionsDeleted: number;
  /** Repositories whose sweep failed (tag listing or the pre-delete re-check). */
  failedRepos: number;
  /** Per-repo breakdown for the operator's run log. */
  perRepo: Array<{ repo: string; scanned: number; deleted: number }>;
  /** True when {@link GcOptions.signal} stopped the sweep before every repository was walked. */
  aborted?: boolean;
}

/**
 * Resolve the effective creation timestamp for a manifest, following the
 * config blob and — for a multi-arch INDEX — descending into a child.
 *
 * An index manifest carries NO `created`/annotation and NO `config` of its
 * own (it's just a list of per-arch child manifests), so the naive lookup
 * always came up empty and every multi-arch image was skipped forever. Here
 * we descend into the first child image manifest and read ITS config
 * `created`, so index manifests become age-eligible for GC. `depth` guards
 * against a pathological index-of-index cycle.
 */
async function resolveCreated(
  repo: string,
  body: ManifestBody | undefined,
  mediaType: string | undefined,
  depth = 0,
): Promise<string | undefined> {
  if (isIndex(mediaType, body) && depth < 2) {
    const children = body?.manifests ?? [];
    // Prefer an image manifest child (skip nested attestation/index entries).
    const child = children.find((m) => m.digest && !INDEX_MEDIA_TYPES.has(m.mediaType ?? ''))
      ?? children.find((m) => m.digest);
    if (child?.digest) {
      try {
        const cm = await getManifest(repo, child.digest);
        return await resolveCreated(repo, cm.body as ManifestBody, cm.mediaType, depth + 1);
      } catch (err) {
        logger.debug('GC: index child manifest fetch for created failed', {
          repo, child: child.digest, error: errorMessage(err),
        });
        return undefined;
      }
    }
    return undefined;
  }

  let created = body?.created ?? body?.annotations?.['org.opencontainers.image.created'];
  if (!created && body?.config?.digest) {
    try {
      const cfg = await getBlobJson<{ created?: string }>(repo, body.config.digest);
      created = cfg?.created;
    } catch (err) {
      logger.debug('GC: config blob fetch for created failed', {
        repo, error: errorMessage(err),
      });
    }
  }
  return created;
}

/**
 * Application-level registry GC. Walks every repo under `prefix` and, for
 * each repo, lists tags; for each tag, fetches the manifest and resolves its
 * `created` timestamp (descending into a multi-arch index's child config when
 * the index itself carries no timestamp). Manifests older than `maxAgeDays`
 * are deleted by digest — SUBJECT TO the retention safeguards below.
 *
 * RETENTION SAFETY (why we don't just delete by embedded build time):
 * `created` is the image BUILD time, not when the tag was pushed / last moved.
 * Re-pointing a floating tag (`stable`, `latest`, …) at a known-good OLD build
 * would otherwise make GC delete a live, intentionally-pinned tag — data loss.
 * The registry v2 API exposes no tag push/mutation time, so we fail safe:
 *   - a digest carrying a floating/protected tag name
 *     (`tunables.gc.protectedTags`, override via `REGISTRY_GC_PROTECTED_TAGS`)
 *     is NEVER age-deleted;
 *   - a digest carrying MORE THAN ONE tag (a version tag co-located with a
 *     re-pointed pin) is NEVER age-deleted;
 *   - a child manifest referenced by a currently-tagged index is NEVER
 *     deleted (a live index still needs it).
 * A digest is deleted at most once even when several stale tags share it.
 * (Genuinely stale single immutable version tags past the cutoff are still
 * pruned; only mutation-prone / shared / index-referenced digests are spared.)
 *
 * IN USE: a digest the plugin service reports as still needed by the
 * repository's org (`pluginImageReferences` — any plugin row's digest, deleted
 * ones included, and any digest a pipeline of the org or its teams declares,
 * runs or has an open deployed exposure on) is never age-deleted, however old
 * and however vulnerable. When that set cannot be read the sweep FAILS SAFE:
 * nothing in the repository is deleted this pass.
 *
 * COSIGN COMPANIONS: `sha256-<d>.sig` / `.att` tags are never aged on their
 * own (a signature's config carries the zero time, so every one would look
 * ancient). They are deleted WITH their subject, or once their subject digest
 * is no longer tagged, a live index's child or in use (an orphan).
 *
 * CHECK-THEN-ACT: right before a repository's deletes, its tags are re-listed
 * and re-resolved and the in-use set is re-read for that repository; a
 * candidate whose tags changed since the scan is kept for the next pass.
 *
 * NOTE: This deletes the *manifest reference*. The registry's blob
 * garbage-collector (`registry garbage-collect`) is what frees the bytes on
 * disk; Distribution never runs it by itself. Every deploy tree schedules it
 * as the `registry-blob-gc` job (docs/deploy-operations.md).
 *
 * Used by both:
 *  - the in-process scheduler (`gc-scheduler.ts`, opt-in via
 *    `REGISTRY_GC_ENABLED=true`) that sweeps every `org-*` namespace
 *    (default every 24h), AND
 *  - the admin `POST /api/admin/gc` endpoint for manual one-off runs.
 */
export async function runRegistryGc(opts: GcOptions): Promise<GcResult> {
  const { prefix, maxAgeDays = DEFAULT_GC_MAX_AGE_DAYS, dryRun = false, actorId, actorEmail, actorOrgId, signal } = opts;
  // defense-in-depth: prefix is required by callers (Zod-validated at the
  // route layer, but this function is also invoked directly by the
  // in-process scheduler).
  if (!prefix) throw new Error('prefix is required');

  const cutoffMs = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;
  const protectedTags = protectedTagNames();
  const perRepo: GcResult['perRepo'] = [];
  let candidates = 0;
  let deleted = 0;
  let companionsDeleted = 0;
  let companionCandidates = 0;
  let failedRepos = 0;
  let aborted = false;
  // What was deleted, for the audit row (capped at `REGISTRY_GC_AUDIT_DIGEST_CAP`).
  const deletedRefs: Array<{ repo: string; digest: string; tags: string[] }> = [];

  // Walk the catalog and collect repos under `prefix` — never the public
  // namespace or this service's bookkeeping (see isAgeGcExempt).
  const repos = (await listRepositoriesUnderPrefix(prefix)).filter((r) => !isAgeGcExempt(r));

  // The digests each owner org still needs, read once per org per pass; null =
  // unreadable (that org's repositories delete nothing this pass).
  const inUseByOrg = new Map<string, ReadonlySet<string> | null>();
  const inUseFor = async (repo: string): Promise<ReadonlySet<string> | null> => {
    const owner = repoOwnerOrgId(repo);
    if (!owner) return null;
    if (!inUseByOrg.has(owner)) {
      try {
        inUseByOrg.set(owner, await pluginImageReferences(owner));
      } catch (err) {
        gcFailure('references');
        logger.warn('GC: in-use image references unavailable; deleting nothing for this org this pass', { org: owner, error: errorMessage(err) });
        inUseByOrg.set(owner, null);
      }
    }
    return inUseByOrg.get(owner)!;
  };

  for (const repo of repos) {
    if (signal?.aborted) {
      aborted = true;
      logger.info('GC: sweep aborted (leader lock lost or shutting down); remaining repositories left for the next pass', {
        prefix, remaining: repos.length - perRepo.length,
      });
      break;
    }
    let scanned = 0;
    let repoDeleted = 0;
    let tags: string[];
    try {
      tags = (await listTags(repo)).tags;
    } catch (err) {
      failedRepos++;
      gcFailure('tag_list');
      logger.warn('GC: tag list failed', { repo, error: errorMessage(err) });
      perRepo.push({ repo, scanned, deleted: repoDeleted });
      continue;
    }
    const orgInUse = await inUseFor(repo);

    // PASS 1 — resolve every IMAGE tag to its manifest and build the reference
    // maps we need BEFORE deleting anything (deletes are by-digest and destroy
    // every tag on that digest, so the retention decision must see the whole
    // repo first). Dedup by digest so a manifest reached via several tags is
    // fetched/aged once.
    //
    // cosign COMPANION tags (`sha256-<d>.sig` / `.att`) are NOT images and are
    // never aged on their own: a signature's config carries the zero time
    // (`0001-01-01T00:00:00Z`), so aging it would delete every signature and
    // SBOM attestation on the first sweep — and every org plugin would then
    // fail signature verification. A companion goes only WITH its subject, or
    // when its subject digest is no longer tagged, indexed or in use (an orphan).
    const byDigest = new Map<string, ManifestInfo>();
    const referencedByLiveIndex = new Set<string>();
    const companionTags: string[] = [];

    for (const tag of tags) {
      scanned++;
      if (isCosignCompanionTag(tag)) {
        companionTags.push(tag);
        continue;
      }
      let mani;
      try {
        mani = await getManifest(repo, tag);
      } catch (err) {
        if (isNotFound(err)) continue;
        gcFailure('manifest_fetch');
        logger.warn('GC: manifest fetch failed', {
          repo, tag, error: errorMessage(err),
        });
        continue;
      }
      const body = mani.body as ManifestBody;
      const existing = byDigest.get(mani.digest);
      if (existing) {
        existing.tags.push(tag);
      } else {
        byDigest.set(mani.digest, {
          digest: mani.digest, mediaType: mani.mediaType, body, tags: [tag],
        });
      }
      // A live (tagged) index protects its child manifests from deletion.
      if (isIndex(mani.mediaType, body)) {
        for (const c of childDigests(body)) referencedByLiveIndex.add(c);
      }
    }

    // The org's in-use set plus what this repo's digest-pinned indexes list —
    // probed only once something here is otherwise deletable, since it costs a
    // manifest read per in-use digest. null = unreadable (delete nothing).
    let inUseHere: Promise<ReadonlySet<string> | null> | undefined;
    const readInUse = (): Promise<ReadonlySet<string> | null> => (inUseHere ??= orgInUse === null
      ? Promise.resolve(null)
      : withPinnedIndexChildren(repo, orgInUse, byDigest).catch((err: unknown) => {
        gcFailure('references');
        logger.warn('GC: a digest-pinned in-use manifest could not be read; deleting nothing in this repo this pass', { repo, error: errorMessage(err) });
        return null;
      }));

    // PASS 2 — decide, one decision per UNIQUE digest. Nothing is deleted
    // here: the deletes run after a re-verification (below).
    const doomed: ManifestInfo[] = [];
    for (const info of byDigest.values()) {
      // Determine creation time (descends into an index's child config).
      // Emit a counter when no age is resolvable so operators can spot the
      // manifests we silently skip.
      const created = await resolveCreated(repo, info.body, info.mediaType);
      const ts = believableBuildTime(created);
      if (ts === null) {
        incCounter('gc_skipped_no_timestamp_total', { reason: 'no_created' });
        continue;
      }
      if (ts > cutoffMs) continue;

      // RETENTION SAFEGUARDS (see runRegistryGc doc): never age-delete a
      // digest that is pinned by a floating tag, shared by multiple tags,
      // or referenced by a live index. Build time being old is NOT enough.
      const isIndexChild = referencedByLiveIndex.has(info.digest);
      let retained: string | null = info.tags.some((t) => protectedTags.has(t.toLowerCase())) ? 'floating_tag'
        : info.tags.length > 1 ? 'multi_tagged'
          : isIndexChild ? 'index_child' : null;
      if (retained === null) {
        // Referenced by a plugin row or a pipeline (or listed by an index one
        // pins) — or the references could not be read (fail safe).
        const inUse = await readInUse();
        if (inUse === null) retained = 'references_unavailable';
        else if (inUse.has(info.digest)) retained = 'in_use';
      }
      if (retained !== null) {
        incCounter('gc_skipped_protected_total', { reason: retained });
        logger.debug('GC: retained protected digest', {
          repo, digest: info.digest, tags: info.tags, isIndexChild,
        });
        continue;
      }

      candidates++;
      if (dryRun) logger.info('GC dry-run candidate', { repo, tags: info.tags, digest: info.digest, created });
      doomed.push(info);
    }

    // Orphaned companions: the subject digest is not tagged here, not a live
    // index's child and not in use. Skipped entirely while the in-use set is
    // unreadable (fail safe).
    const orphanCandidates = companionTags.filter((tag) => {
      const subject = cosignCompanionSubject(tag);
      return subject !== null && !byDigest.has(subject) && !referencedByLiveIndex.has(subject);
    });
    const inUseForOrphans = orphanCandidates.length > 0 ? await readInUse() : null;
    const orphanCompanions = inUseForOrphans === null ? [] : orphanCandidates.filter((tag) => !inUseForOrphans.has(cosignCompanionSubject(tag)!));
    if (dryRun) {
      // What a real run would remove with the candidates: their companions
      // (present now) plus the orphans. Nothing is deleted.
      const present = new Set(companionTags);
      const withSubject = doomed.flatMap((d) => cosignCompanionTags(d.digest)).filter((t) => present.has(t));
      companionCandidates += withSubject.length + orphanCompanions.length;
      if (withSubject.length + orphanCompanions.length > 0) {
        logger.info('GC dry-run cosign companions', { repo, withSubject, orphans: orphanCompanions });
      }
      perRepo.push({ repo, scanned, deleted: 0 });
      continue;
    }
    if (doomed.length === 0 && orphanCompanions.length === 0) {
      perRepo.push({ repo, scanned, deleted: 0 });
      continue;
    }

    // CHECK-THEN-ACT. Distribution has no conditional delete, and a by-digest
    // delete removes EVERY tag on the digest — so a tag that landed on an old
    // digest between pass 1 and now (a `POST /copy` into this repo, a re-push
    // of byte-identical content) would be destroyed with it. Re-list the
    // repo's tags, re-resolve each one, and re-read the in-use set for THIS
    // repo right before deleting; a candidate whose tag set changed in any way
    // is kept for the next pass. This narrows the window to the deletes
    // themselves; it cannot close it.
    let fresh: FreshRepoState;
    try {
      fresh = await reverifyRepo(repo);
    } catch (err) {
      failedRepos++;
      gcFailure('reverify');
      logger.warn('GC: re-verification before delete failed; deleting nothing in this repo this pass', { repo, error: errorMessage(err) });
      perRepo.push({ repo, scanned, deleted: 0 });
      continue;
    }

    // Digests deleted in this repo so far: an index being deleted no longer
    // protects its children.
    const gone = new Set<string>();
    const listedByLiveIndex = (d: string): boolean => (fresh.indexParents.get(d) ?? []).some((p) => !gone.has(p));
    const deleteOne = async (digest: string, kind: 'image' | 'companion' | 'index_child'): Promise<boolean> => {
      try {
        await deleteManifest(repo, digest);
        gone.add(digest);
        incCounter(GC_DELETED_COUNTER, { kind });
        return true;
      } catch (err) {
        if (isNotFound(err)) return false;
        gcFailure('delete');
        logger.warn('GC: delete failed', { repo, digest, kind, error: errorMessage(err) });
        return false;
      }
    };
    /** Delete a subject's `.sig`/`.att` (whichever exist NOW). */
    const deleteCompanionsOf = async (subject: string): Promise<void> => {
      for (const tag of cosignCompanionTags(subject)) {
        const companionDigest = fresh.tagDigest.get(tag);
        if (companionDigest && await deleteOne(companionDigest, 'companion')) companionsDeleted++;
      }
    };

    for (const info of doomed) {
      const tagsNow = fresh.tagsByDigest.get(info.digest) ?? [];
      const unchanged = tagsNow.length === info.tags.length && tagsNow.every((t) => info.tags.includes(t));
      const stillUnreferenced = fresh.inUse !== null && !fresh.inUse.has(info.digest) && !listedByLiveIndex(info.digest);
      if (!unchanged || !stillUnreferenced) {
        incCounter('gc_skipped_protected_total', { reason: 'changed_since_scan' });
        logger.info('GC: candidate changed since the scan; kept for the next pass', {
          repo, digest: info.digest, tagsThen: info.tags, tagsNow,
        });
        continue;
      }
      if (!await deleteOne(info.digest, 'image')) continue;
      repoDeleted++;
      deleted++;
      if (deletedRefs.length < tunables.gc.auditDigestCap) deletedRefs.push({ repo, digest: info.digest, tags: info.tags });
      await deleteCompanionsOf(info.digest);
      // A deleted INDEX leaves its per-arch children behind as untagged
      // manifests the blob GC will not reclaim (it runs without
      // --delete-untagged — see docs/deploy-operations.md). Delete each child
      // no surviving index, tag or reference still needs.
      if (isIndex(info.mediaType, info.body)) {
        for (const c of childDigests(info.body)) {
          if (listedByLiveIndex(c) || fresh.tagsByDigest.has(c) || fresh.inUse!.has(c)) continue;
          if (await deleteOne(c, 'index_child')) await deleteCompanionsOf(c);
        }
      }
    }

    for (const tag of orphanCompanions) {
      const subject = cosignCompanionSubject(tag)!;
      const companionDigest = fresh.tagDigest.get(tag);
      if (!companionDigest) continue;
      // Re-check against the fresh state: the subject may have been tagged,
      // indexed or referenced since pass 1.
      if (fresh.inUse === null || fresh.tagsByDigest.has(subject) || listedByLiveIndex(subject) || fresh.inUse.has(subject)) continue;
      if (await deleteOne(companionDigest, 'companion')) companionsDeleted++;
    }
    perRepo.push({ repo, scanned, deleted: repoDeleted });
  }

  if (deleted + companionsDeleted > 0) {
    // The namespace (and, under `org-<id>/`, its org). Outside an org
    // namespace (`system/`, `quarantine/`), also each owner it deleted from.
    invalidateStorageCache(prefix);
    if (repoTenant(prefix) === null) {
      const owners = new Set(perRepo.filter((r) => r.deleted > 0).map((r) => repoOwnerOrgId(r.repo)));
      for (const owner of owners) if (owner) invalidateOrgStorageCache(owner);
    }
  }

  // Audit the destructive sweep AFTER the deletes land. Only a real run that
  // actually pruned something is a data-loss event worth a durable trail — a
  // dry-run mutates nothing, and a 0-delete real run is a no-op. Fire-and-
  // forget; never blocks or fails the sweep. `actorId` is 'system' for the
  // scheduler path (no request user). Details carry counts + the org namespace
  // (no secrets / AWS account ids).
  if (!dryRun && deleted + companionsDeleted > 0) {
    const affectedOrgId = repoOwnerOrgId(prefix);
    recordAudit({
      action: 'registry.gc',
      actorId: actorId ?? SYSTEM_ACTOR_ID,
      ...(actorEmail && { actorEmail }),
      orgId: actorOrgId ?? SYSTEM_ORG_ID,
      // The org whose namespace was pruned (so its admins see the sweep).
      ...(affectedOrgId && { affectedOrgId }),
      outcome: 'success',
      targetType: 'registry-namespace',
      targetId: prefix,
      details: {
        prefix,
        reposScanned: repos.length,
        candidates,
        deleted,
        companionsDeleted,
        maxAgeDays,
        deletedDigests: deletedRefs,
        ...(deleted > deletedRefs.length && { deletedDigestsTruncated: true }),
      },
    });
  }

  return {
    reposScanned: repos.length,
    candidates,
    deleted,
    companionsDeleted: dryRun ? companionCandidates : companionsDeleted,
    failedRepos,
    perRepo,
    ...(aborted && { aborted }),
  };
}

// -----------------------------------------------------------------------------
// Quarantine namespace (anonymous plugin submissions)
// -----------------------------------------------------------------------------

/**
 * Quarantined artifacts live 30 days — the same window
 * as the quarantine bucket's lifecycle expiry and a pending submission's
 * `expires_at`. A repo whose NEWEST image is older than this is deleted whole.
 */
const QUARANTINE_MAX_AGE_DAYS = 30;

/** Counter: quarantine repos deleted, by reason (`requested` = plugin hook, `expired` = age sweep). */
const QUARANTINE_DELETED_COUNTER = 'registry_quarantine_repositories_deleted_total';
/** Gauge: quarantine repos currently in the registry (refreshed by each sweep). */
const QUARANTINE_REPOS_GAUGE = 'registry_quarantine_repositories';
/** Gauge: unique blob bytes under `quarantine/*` (refreshed by each sweep; never tenant-billed). */
const QUARANTINE_STORAGE_GAUGE = 'registry_quarantine_storage_bytes';

export interface QuarantineDeleteResult {
  repository: string;
  /** Unique manifest digests deleted (image, index, cosign signature/attestation). */
  deleted: number;
}

/**
 * Delete EVERY manifest in `quarantine/<submissionId>` — the image, any
 * multi-arch children and the cosign signature/attestation manifests (they are
 * tags too). Idempotent: a repo that is already gone deletes nothing. The
 * registry's own `garbage-collect` frees the blob bytes afterwards (as for
 * every other app-level GC delete).
 *
 * The plugin service calls this (through `DELETE /internal/quarantine/:id`)
 * when a submission reaches a terminal state — rejected, gate_failed, expired
 * or approved (after the publish copied it to `public/community/<name>`) — and
 * the age sweep below is the backstop for a missed call.
 */
export async function deleteQuarantineRepository(repository: string, reason: 'requested' | 'expired'): Promise<QuarantineDeleteResult> {
  if (!inQuarantineNamespace(repository)) throw new Error(`Not a quarantine repository: ${repository}`);
  const result = await deleteRepositoryManifests(repository);
  if (result.deleted > 0) {
    incCounter(QUARANTINE_DELETED_COUNTER, { reason });
    invalidateStorageCache(QUARANTINE_PREFIX);
  }
  return result;
}

/**
 * Delete every manifest in ONE repository — the image, any multi-arch children
 * and the cosign signature/attestation manifests (they are tags too).
 * Idempotent: a repo that is already gone deletes nothing.
 *
 * Namespace-agnostic and therefore NOT exported: each caller is responsible for
 * proving the repository is one it may destroy. {@link deleteQuarantineRepository}
 * checks the quarantine namespace; {@link deleteOrgNamespace} checks the org's.
 */
async function deleteRepositoryManifests(repository: string): Promise<QuarantineDeleteResult> {
  let tags: string[];
  try {
    tags = (await listTags(repository)).tags ?? [];
  } catch (err) {
    if (isNotFound(err)) return { repository, deleted: 0 };
    throw err;
  }
  const digests = new Set<string>();
  const children = new Set<string>();
  for (const tag of tags) {
    try {
      const m = await getManifest(repository, tag);
      digests.add(m.digest);
      if (isIndex(m.mediaType, m.body as ManifestBody)) {
        for (const c of childDigests(m.body)) children.add(c);
      }
    } catch (err) {
      if (!isNotFound(err)) throw err;
    }
  }
  let deleted = 0;
  // Indexes first, then their children: a child is only unreferenced once its
  // index is gone (Distribution tolerates either order; this keeps it tidy).
  for (const digest of [...digests, ...[...children].filter((d) => !digests.has(d))]) {
    if (await deleteManifestIfPresent(repository, digest)) deleted++;
  }
  return { repository, deleted };
}

/** What an org-namespace teardown removed, and what it deliberately kept. */
export interface OrgNamespaceDeleteResult {
  /** `org-<id>/*` repositories purged. */
  repositories: number;
  /** Unique manifest digests deleted across them. */
  deleted: number;
  /**
   * Repositories that could not be fully purged. Non-empty means bytes remain;
   * the caller should surface it rather than report a clean teardown.
   */
  failed: string[];
}

/**
 * Delete an organization's PRIVATE registry namespace (`org-<id>/*`) — used by
 * the platform's org-delete cascade, which otherwise left a deleted org's
 * images on disk forever: billed to nobody, with no tenant left to prune them
 * and scheduled GC off by default.
 *
 * WHAT IT DELIBERATELY DOES NOT TOUCH, and why each one matters:
 *
 * - **`public/<handle>/*` — the org's PUBLISHED copies.** Other organizations
 *   have installed those listings and their pipelines pin those digests, so
 *   deleting them would break consumers of a marketplace listing because its
 *   publisher's account went away. Once the org is gone they are platform
 *   content, to be withdrawn through the ecosystem's own unlist/withdraw flow
 *   if that is wanted — a decision with notices attached, not a side effect of
 *   a teardown.
 * - **`system/*` and `library/*`** — platform-owned base and sample images.
 * - **`quarantine/*`** — anonymous submissions, which belong to no tenant and
 *   have their own unconditional 30-day sweep.
 *
 * The blob BYTES come back when the registry's own `garbage-collect` runs
 * (the scheduled `registry-blob-gc` job), exactly as for the quarantine purge; what this frees
 * immediately is every reference, so nothing is served and nothing is counted.
 */
export async function deleteOrgNamespace(orgId: string): Promise<OrgNamespaceDeleteResult> {
  const prefix = orgNamespace(orgId.toLowerCase());
  const repositories = await listRepositoriesUnderPrefix(prefix);
  const result: OrgNamespaceDeleteResult = { repositories: 0, deleted: 0, failed: [] };
  for (const repository of repositories) {
    // Belt and braces: the prefix listing should never return anything else,
    // but this function deletes, so it re-checks rather than trusting a caller.
    if (!repository.toLowerCase().startsWith(prefix)) continue;
    try {
      const one = await deleteRepositoryManifests(repository);
      result.repositories += 1;
      result.deleted += one.deleted;
    } catch (err) {
      result.failed.push(repository);
      logger.warn('Org namespace repository could not be purged', { orgId, repository, error: errorMessage(err) });
    }
  }
  if (result.deleted > 0) invalidateOrgStorageCache(orgId);
  return result;
}

export interface QuarantineGcResult {
  reposScanned: number;
  deleted: number;
  /** Repos kept because no image in them carried a resolvable build time. */
  skippedNoTimestamp: number;
}

/**
 * Age sweep over `quarantine/*`: delete every repo whose NEWEST image was built
 * more than `maxAgeDays` ago. Unlike the org sweep there are no retention
 * safeguards to honour — nothing pins a quarantined image (it is pulled only by
 * the plugin service, for moderation and the approval copy) — so the unit of
 * deletion is the whole repo. A repo with no resolvable build time is kept and
 * counted; the plugin service's terminal-state hook still removes it.
 */
export async function runQuarantineGc(opts: { maxAgeDays?: number; dryRun?: boolean; signal?: AbortSignal } = {}): Promise<QuarantineGcResult> {
  const { maxAgeDays = QUARANTINE_MAX_AGE_DAYS, dryRun = false, signal } = opts;
  const cutoffMs = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;
  let repos: string[];
  try {
    repos = await listRepositoriesUnderPrefix(QUARANTINE_PREFIX);
  } catch (err) {
    gcFailure('catalog');
    throw err;
  }
  let deleted = 0;
  let skippedNoTimestamp = 0;
  let remaining = 0;

  for (const repo of repos) {
    // Lock lost or shutting down: stop between repositories (see GcOptions.signal).
    if (signal?.aborted) {
      logger.info('Quarantine GC: sweep aborted; remaining repositories left for the next pass', { deleted });
      // The gauges describe a whole sweep; a partial one would under-report them.
      return { reposScanned: repos.length, deleted, skippedNoTimestamp };
    }
    let newest: number | null = null;
    let tagged = 0;
    try {
      const { tags } = await listTags(repo);
      for (const tag of tags ?? []) {
        // cosign companions (`sha256-….sig/.att`) describe an image; its age is the image's.
        if (isCosignCompanionTag(tag)) continue;
        tagged++;
        try {
          const m = await getManifest(repo, tag);
          const ts = believableBuildTime(await resolveCreated(repo, m.body as ManifestBody, m.mediaType));
          if (ts !== null) newest = newest === null ? ts : Math.max(newest, ts);
        } catch (err) {
          if (!isNotFound(err)) throw err;
        }
      }
    } catch (err) {
      if (isNotFound(err)) continue;
      gcFailure('quarantine_scan');
      logger.warn('Quarantine GC: repo scan failed', { repo, error: errorMessage(err) });
      remaining++;
      continue;
    }
    if (tagged > 0 && newest === null) {
      skippedNoTimestamp++;
      incCounter('gc_skipped_no_timestamp_total', { reason: 'quarantine_no_created' });
      remaining++;
      continue;
    }
    // An EMPTY repo (every tag already deleted) is a hollow catalog entry the
    // registry can't remove over HTTP — nothing to delete, nothing to count.
    if (tagged === 0 || newest === null || newest > cutoffMs) {
      if (tagged > 0) remaining++;
      continue;
    }
    if (dryRun) {
      logger.info('Quarantine GC dry-run candidate', { repo, newest: new Date(newest).toISOString() });
      remaining++;
      continue;
    }
    try {
      const r = await deleteQuarantineRepository(repo, 'expired');
      if (r.deleted > 0) {
        deleted++;
        recordAudit({
          action: 'registry.gc',
          actorId: SYSTEM_ACTOR_ID,
          orgId: SYSTEM_ORG_ID,
          affectedOrgId: SYSTEM_ORG_ID,
          outcome: 'success',
          targetType: 'registry-namespace',
          targetId: repo,
          details: { prefix: QUARANTINE_PREFIX, repo, manifestsDeleted: r.deleted, maxAgeDays, reason: 'expired' },
        });
      }
    } catch (err) {
      gcFailure('quarantine_delete');
      logger.warn('Quarantine GC: delete failed', { repo, error: errorMessage(err) });
      remaining++;
    }
  }

  setGauge(QUARANTINE_REPOS_GAUGE, {}, remaining);
  try {
    const usage = await computeStorageUsage(QUARANTINE_PREFIX, { force: true });
    if (!usage.incomplete) setGauge(QUARANTINE_STORAGE_GAUGE, {}, usage.bytes);
  } catch (err) {
    logger.warn('Quarantine GC: storage rollup failed', { error: errorMessage(err) });
  }
  if (deleted > 0) logger.info('Quarantine GC: expired submissions removed', { deleted, reposScanned: repos.length });
  return { reposScanned: repos.length, deleted, skippedNoTimestamp };
}
