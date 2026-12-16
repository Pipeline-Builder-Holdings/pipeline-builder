// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import {
  sendSuccess,
  sendBadRequest,
  sendEntityNotFound,
  sendError,
  errorMessage,
  ErrorCode,
  getParam,
  runConcurrent,
  logAuditEvent,
  audited,
  requirePermission,
  requireAssurance,
  requireStepUp,
} from '@pipeline-builder/api-core';
import { withRoute, incCounter } from '@pipeline-builder/api-server';
import { type Request, type Response, type Router, type RequestHandler } from 'express';
import { canWriteRepo } from './repo-access.js';
import { denyRepoNotOwned, invalidateRepoStorage, logger, recordRegistryAudit, RegistryMetrics } from './shared.js';
import { deleteCosignCompanions } from '../../services/cosign-tags.js';
import { COPY_PARALLEL_BLOBS } from '../../services/manifest-copy.js';
import { deleteManifestIfPresent, planManifestDelete } from '../../services/manifest-delete.js';
import { childDigests } from '../../services/manifest.js';
import { repoOwnerOrgId } from '../../services/namespaces.js';
import { pipelinesReferencingImages, type ImagePipelineReference } from '../../services/plugin-image-references.js';
import { listTags, getManifest, deleteManifest, isNotFound } from '../../services/registry-client.js';

/**
 * Refuse deleting any of `digests` while a pipeline references it — 409
 * PLUGIN_VERSION_IN_USE naming the pipelines, with NO override (no force flag,
 * no operator exception): the pipeline's next pull would fail, and a vulnerable
 * image is the worst one to take away. Update the pipelines first. The answer
 * comes from the plugin service (the one `findVersionReferences` rule every
 * removal path asks); when it cannot be read nothing is deleted (503).
 * Returns true when it answered (refused), false when the delete may proceed.
 */
async function refuseIfInUse(
  req: Request, res: Response, userId: string, name: string, digests: Iterable<string>,
): Promise<boolean> {
  let references;
  try {
    references = await pipelinesReferencingImages(digests);
  } catch (err) {
    logger.warn('Image delete refused: pipeline references unreadable', { name, error: errorMessage(err) });
    sendError(res, 503, 'Could not confirm that no pipeline references this image, so nothing was deleted. Try again shortly.', ErrorCode.SERVICE_UNAVAILABLE);
    return true;
  }
  if (references.length === 0) return false;

  const pipelines = new Map<string, ImagePipelineReference['pipelines'][number]>();
  for (const r of references) for (const p of r.pipelines) pipelines.set(p.id, p);
  const pipelineCount = Math.max(pipelines.size, ...references.map((r) => r.pipelineCount));
  const named = [...pipelines.values()].slice(0, 10).map((p) => p.name ?? p.id).join(', ');
  recordRegistryAudit(req, userId, {
    action: 'registry.image.delete',
    ownerOrgId: repoOwnerOrgId(name),
    targetId: name,
    outcome: 'failure',
    details: { repo: name, refusal: ErrorCode.PLUGIN_VERSION_IN_USE, digests: references.map((r) => r.digest), pipelineCount },
  });
  sendError(res, 409,
    `${name} is in use by ${pipelineCount} pipeline${pipelineCount === 1 ? '' : 's'} (${named}${pipelines.size > 10 ? ', …' : ''}). `
    + 'An image a pipeline references cannot be deleted — update those pipelines to another image first.',
    ErrorCode.PLUGIN_VERSION_IN_USE,
    { reason: 'in_use', pipelineCount, references, pipelines: [...pipelines.values()] });
  return true;
}

/**
 * How recent (seconds) the sign-in behind a one-manifest DELETE must be: 15 minutes.
 * Long enough for a bulk delete of many tags in one sitting, short enough that a
 * session lifted hours ago cannot delete anything.
 */
export const MANIFEST_DELETE_MAX_AUTH_AGE_S = 15 * 60;

/**
 * Register the destructive routes (each gated on `registry:purge`):
 *  - DELETE /:name/manifests/:reference (delete one manifest by ref)
 *  - DELETE /:name (prune a whole repo — deletes all tags)
 *
 * Registration order matters: `/:name/manifests/:reference` must be
 * registered before the `/:name` catch-all so the two never collide.
 *
 * `registry:purge`, not `registry:write`: these two and the GC prune are the
 * registry actions with no undo, and they keep the narrower permission (see
 * `SUPERADMIN_ONLY_PERMISSIONS`). Each also demands an MFA-grade session, for
 * the same reason the consoles do — a stolen password is not enough to delete
 * the image a tenant's running pipeline resolves. `requireAssurance` refuses a
 * machine principal outright, which is correct here: no service deletes through
 * this surface (the plugin service has its own internal yank/gc routes under
 * `/internal`, on the management identity).
 *
 * And each needs proof that a PERSON is at the keyboard NOW, not just an aal2 session of
 * any age — a hijacked superadmin session hours old must not be able to wipe a repo:
 *  - the whole-repo DELETE takes a step-up (`requireStepUp`, the same re-verify
 *    compliance's purge demands): it is one action with the widest blast radius;
 *  - the one-manifest DELETE takes a RECENT sign-in instead
 *    ({@link MANIFEST_DELETE_MAX_AUTH_AGE_S}). A step-up token is single-use, and the
 *    tag table's bulk delete issues one manifest DELETE per digest in parallel —
 *    a step-up there would mean one re-verify dialog per tag.
 *
 * Neither deletes an image any pipeline still references ({@link refuseIfInUse}):
 * a 409 naming the pipelines, whoever asks, with no force flag.
 */
export function registerDeleteRoutes(router: Router): void {
  const manifestPurge: RequestHandler[] = [
    requirePermission('registry:purge') as RequestHandler,
    requireAssurance({ minAssurance: 2, maxAge: MANIFEST_DELETE_MAX_AUTH_AGE_S }) as RequestHandler,
  ];
  const repoPurge: RequestHandler[] = [
    requirePermission('registry:purge') as RequestHandler,
    requireAssurance({ minAssurance: 2 }) as RequestHandler,
    requireStepUp as RequestHandler,
  ];

  // DELETE /api/images/:name/manifests/:reference — resolve to digest, then delete.
  router.delete('/:name/manifests/:reference', ...manifestPurge, audited('registry.image.delete'), withRoute(async ({ req, res, ctx, userId }) => {
    const name = getParam(req.params, 'name');
    const reference = getParam(req.params, 'reference');
    if (!name || !reference) return sendBadRequest(res, 'name and reference are required', ErrorCode.MISSING_REQUIRED_FIELD);
    if (!canWriteRepo(req.user, name)) return denyRepoNotOwned(req, res, name, 'write');

    try {
      // Distribution requires DELETE by digest, not tag. Resolve first.
      const target = await getManifest(name, reference);
      const { digest } = target;
      // A multi-arch INDEX takes its per-arch children with it (except any a
      // surviving tag still resolves to); a per-arch child that a surviving
      // tagged index still lists is refused — deleting it would break that tag.
      const { listedByLiveIndex, children, tagsOnDigest } = await planManifestDelete(name, target);
      if (listedByLiveIndex) {
        return sendError(res, 409,
          `${name}@${digest} is a per-architecture image of a multi-arch tag that is still in place; delete that tag instead.`,
          ErrorCode.CONFLICT, { reason: 'listed-by-tagged-index', digest });
      }
      // Distribution deletes by DIGEST, taking every tag on it. Asked for one
      // tag, never remove others silently: the caller deletes by digest to mean
      // all of them.
      const otherTags = reference === digest ? [] : tagsOnDigest.filter((t) => t !== reference);
      if (otherTags.length > 0) {
        return sendError(res, 409,
          `${name}:${reference} shares its image with ${otherTags.join(', ')}; deleting it would remove those tags too. Delete ${digest} to remove them all.`,
          ErrorCode.CONFLICT, { reason: 'digest-shared-by-tags', digest, otherTags });
      }
      // A pipeline pinning a per-arch child blocks the delete as surely as one
      // pinning the index.
      if (await refuseIfInUse(req, res, userId, name, [digest, ...children])) return;
      await deleteManifest(name, digest);
      // The image is gone from here on, with no undo — so whatever the
      // companions do, its bytes stop counting and the delete is on the trail.
      let deletedCompanions: number;
      try {
        deletedCompanions = await deleteCosignCompanions(name, digest);
        for (const child of children) {
          await deleteManifestIfPresent(name, child);
          deletedCompanions += await deleteCosignCompanions(name, child);
        }
      } catch (err) {
        invalidateRepoStorage(name);
        recordRegistryAudit(req, userId, {
          action: 'registry.image.delete',
          ownerOrgId: repoOwnerOrgId(name),
          targetId: name,
          outcome: 'failure',
          details: { scope: 'tag', repo: name, ref: reference, digest, children, partial: true, reason: 'companions-delete-failed' },
        });
        throw err;
      }
      invalidateRepoStorage(name);
      ctx.log('COMPLETED', 'Deleted manifest', { name, reference, digest, children: children.length, deletedCompanions });
      // The operator-facing Loki line; `recordRegistryAudit` below is its durable
      // twin — see that helper for why both exist.
      logAuditEvent(logger, {
        event: 'registry.tag.delete',
        actor: req.user?.sub ?? 'unknown',
        repo: name,
        ref: reference,
        digest,
      });
      recordRegistryAudit(req, userId, {
        action: 'registry.image.delete',
        ownerOrgId: repoOwnerOrgId(name),
        targetId: name,
        details: { scope: 'tag', repo: name, ref: reference, digest, ...(children.length > 0 && { children }) },
      });
      incCounter(RegistryMetrics.TAG_DELETE);
      return sendSuccess(res, 200, { name, digest, deleted: true });
    } catch (err) {
      if (isNotFound(err)) return sendEntityNotFound(res, 'Manifest');
      throw err;
    }
  }));

  // DELETE /api/images/:name — prune an entire repository by deleting ALL its
  // tags. The registry's v2/v3 HTTP API can only delete manifests, not remove
  // the repo directory, so the repo goes to 0 tags but its now-hollow entry
  // lingers in `/v2/_catalog` until on-disk GC/rm removes the dir. Pair with
  // `GET /api/images?nonEmpty=true` so the UI stops showing the emptied repo.
  // (Registered after the `/:name/manifests/:reference` route; `:name` only
  // matches a single URL segment, so the two never collide.)
  router.delete('/:name', ...repoPurge, audited('registry.image.delete'), withRoute(async ({ req, res, ctx, userId }) => {
    const name = getParam(req.params, 'name');
    if (!name) return sendBadRequest(res, 'Image name is required', ErrorCode.MISSING_REQUIRED_FIELD);
    if (!canWriteRepo(req.user, name)) return denyRepoNotOwned(req, res, name, 'write');

    let tags: string[];
    try {
      const result = await listTags(name);
      tags = result.tags ?? [];
    } catch (err) {
      if (isNotFound(err)) return sendEntityNotFound(res, 'Image');
      throw err;
    }

    if (tags.length === 0) {
      ctx.log('COMPLETED', 'Repository already empty', { name });
      return sendSuccess(res, 200, { name, deletedManifests: 0, deletedTags: 0, alreadyEmpty: true });
    }

    // Resolve every tag to its manifest digest, deduped: multiple tags can point
    // at the same digest, and deleting a digest removes all tags referencing it.
    // A multi-arch index's per-arch children are collected too: every tag goes,
    // so nothing else needs them, and left behind they would be untagged
    // manifests nothing ever collects (holding their layers on disk forever).
    const digests = new Set<string>();
    const children = new Set<string>();
    await runConcurrent(tags, COPY_PARALLEL_BLOBS, async (tag) => {
      try {
        const m = await getManifest(name, tag);
        digests.add(m.digest);
        for (const c of childDigests(m.body)) children.add(c);
      } catch (err) {
        if (isNotFound(err)) return; // tag raced away between list and resolve
        throw err;
      }
    });
    const childOnly = [...children].filter((c) => !digests.has(c));

    // Nothing is deleted while ANY of the repo's images (a pinned per-arch
    // child included) is still referenced.
    if (await refuseIfInUse(req, res, userId, name, [...digests, ...childOnly])) return;

    let deletedManifests = 0;
    const deletedDigests: string[] = [];
    try {
      // Indexes (and every other tagged manifest) first, then the children.
      for (const batch of [[...digests], childOnly]) {
        await runConcurrent(batch, COPY_PARALLEL_BLOBS, async (digest) => {
          // 404 → already gone (idempotent); anything else propagates.
          if (await deleteManifestIfPresent(name, digest)) {
            deletedManifests++; // safe: no `await` between read and write (single-threaded)
            deletedDigests.push(digest);
          }
        });
      }
    } catch (err) {
      // Died part-way: some manifests are already gone and there is no undo, so
      // the prune goes on the trail as a failure naming exactly what was lost.
      if (deletedManifests > 0) {
        recordRegistryAudit(req, userId, {
          action: 'registry.image.delete',
          ownerOrgId: repoOwnerOrgId(name),
          targetId: name,
          outcome: 'failure',
          details: { scope: 'repo', repo: name, deletedManifests, deletedDigests, requestedManifests: digests.size + childOnly.length, deletedTags: null, partial: true },
        });
      }
      throw err;
    } finally {
      if (deletedManifests > 0) invalidateRepoStorage(name);
    }

    ctx.log('COMPLETED', 'Pruned repository', { name, deletedManifests, tags: tags.length });
    // The operator-facing Loki line; `recordRegistryAudit` below is its durable
    // twin — see that helper for why both exist.
    logAuditEvent(logger, {
      event: 'registry.repo.delete',
      actor: req.user?.sub ?? 'unknown',
      repo: name,
      deletedManifests,
      deletedTags: tags.length,
    });
    recordRegistryAudit(req, userId, {
      action: 'registry.image.delete',
      ownerOrgId: repoOwnerOrgId(name),
      targetId: name,
      details: { scope: 'repo', repo: name, deletedManifests, deletedTags: tags.length, deletedDigests },
    });
    incCounter(RegistryMetrics.REPO_DELETE);

    return sendSuccess(res, 200, { name, deletedManifests, deletedTags: tags.length });
  }));
}
