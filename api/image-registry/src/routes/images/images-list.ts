// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import {
  sendSuccess,
  sendBadRequest,
  sendEntityNotFound,
  ErrorCode,
  getParam,
  parsePaginationParams,
  runConcurrent,
  requireSystemOrgPermission,
} from '@pipeline-builder/api-core';
import { withRoute } from '@pipeline-builder/api-server';
import { type Router, type RequestHandler } from 'express';
import { canReadRepo } from './repo-access.js';
import { denyRepoNotOwned } from './shared.js';
import { isCosignCompanionTag } from '../../services/cosign-tags.js';
import { COPY_PARALLEL_BLOBS } from '../../services/manifest-copy.js';
import { isRepositoryName } from '../../services/namespaces.js';
import {
  listRepositories,
  listTags,
  getManifest,
  isNotFound,
} from '../../services/registry-client.js';

/**
 * The catalog page cursor handed to clients: OPAQUE. Distribution pages
 * `_catalog` by the last repository NAME of the previous page, and that name
 * is often one this caller may not read (the page is filtered per org after
 * the registry answers) — so passing it through verbatim named another
 * tenant's repository. The client sends `next` back as `?cursor=` untouched.
 */
const CURSOR_PREFIX = 'c1.';

export function encodeCatalogCursor(last: string): string {
  return CURSOR_PREFIX + Buffer.from(last, 'utf8').toString('base64url');
}

/** The registry `last` a cursor carries, or null when it is not one of ours. */
export function decodeCatalogCursor(cursor: string): string | null {
  if (!cursor.startsWith(CURSOR_PREFIX)) return null;
  const last = Buffer.from(cursor.slice(CURSOR_PREFIX.length), 'base64url').toString('utf8');
  // A repository name: what Distribution itself accepts (lowercase path components).
  return isRepositoryName(last) ? last : null;
}

/**
 * Upstream `_catalog` pages one listing request may read to fill a page of
 * `limit` visible repositories. Bounded so a caller who can read almost nothing in
 * a huge shared catalog cannot turn one request into a whole-catalog walk; past it
 * the response is short, with a `next` to keep going.
 */
export const CATALOG_FILL_MAX_PAGES = 5;

/** The repositories among `repos` with at least one real (non-cosign) tag. */
async function withVisibleTags(repos: string[]): Promise<Set<string>> {
  const withTags = new Set<string>();
  await runConcurrent(repos, COPY_PARALLEL_BLOBS, async (repo) => {
    try {
      const { tags } = await listTags(repo);
      if ((tags ?? []).some((tag) => !isCosignCompanionTag(tag))) withTags.add(repo);
    } catch (err) {
      // A repo that 404s on tags/list mid-list is treated as empty (skip).
      if (!isNotFound(err)) throw err;
    }
  });
  return withTags;
}

/**
 * Register the read-only listing/fetch routes (each gated on `registry:read`):
 *  - GET / (list repositories)
 *  - GET /:name/tags (list tags)
 *  - GET /:name/manifests/:reference (fetch manifest)
 */
export function registerListRoutes(router: Router): void {
  // The composed chain, not a bare permission: `registry:read` is
  // system-org-only now, and `findSystemOrgGuardViolations` (which this service
  // already runs in its route-coverage test) requires requireSystemOrg + an
  // MFA-grade session alongside any such permission. Spread because it is three
  // middlewares.
  const read = requireSystemOrgPermission('registry:read') as RequestHandler[];
  // GET /api/images — list all repositories (cursor-paginated via _catalog;
  // `?cursor=` is the previous page's opaque `next`).
  //
  // `?nonEmpty=true` filters out repos with zero tags. The registry keeps a
  // repo's directory in `/v2/_catalog` even after ALL its tags are deleted
  // (v2/v3 don't remove empty repo dirs over HTTP), so pruned/empty repos keep
  // showing as hollow shells. This flag hides them. It costs one `tags/list`
  // call per repo on the page (bounded concurrency), so it's opt-in — the UI
  // requests it; the default listing stays a single `_catalog` call.
  router.get('/', ...read, withRoute(async ({ req, res, ctx }) => {
    const { limit } = parsePaginationParams(req.query as Record<string, unknown>);
    let last: string | undefined;
    if (typeof req.query.cursor === 'string' && req.query.cursor !== '') {
      const decoded = decodeCatalogCursor(req.query.cursor);
      if (!decoded) return sendBadRequest(res, 'cursor must be the `next` value of a previous page, sent back unchanged', ErrorCode.VALIDATION_ERROR);
      last = decoded;
    }
    const nonEmpty = req.query.nonEmpty === 'true' || req.query.nonEmpty === '1';

    // FILLED, not filtered after the fact: `_catalog` is paged by the registry over
    // EVERY tenant's repositories, and the per-org filter (plus `nonEmpty`) runs after.
    // Answering from one upstream page returned short — often EMPTY — pages with a
    // `next`, which the UI reads as "no images". So upstream pages are read until
    // `limit` visible repositories are collected or the catalog ends, bounded at
    // CATALOG_FILL_MAX_PAGES upstream reads per request.
    const repositories: string[] = [];
    let cursor = last;
    let next: string | undefined;
    for (let pages = 0; pages < CATALOG_FILL_MAX_PAGES; pages++) {
      const page = await listRepositories({ n: limit, last: cursor });
      // Per-repo org-ownership filter (independent of the registry:read perm):
      // a non-superadmin caller only sees repos its org owns plus the shared
      // system/library base namespaces — so the catalog can't leak another
      // tenant's repo names even if registry:read is later wired to an org role.
      const readable = page.repositories.filter((r) => canReadRepo(req.user, r));
      const visible = nonEmpty ? await withVisibleTags(readable) : new Set(readable);

      // The page in registry order; stop at `limit`, and resume AFTER the last
      // upstream entry used — the rest of this page is read again next time.
      let stoppedAt: string | undefined;
      for (const repo of page.repositories) {
        if (repositories.length >= limit) break;
        stoppedAt = repo;
        if (visible.has(repo)) repositories.push(repo);
      }
      const consumedPage = stoppedAt === page.repositories[page.repositories.length - 1];
      if (repositories.length >= limit) {
        // More exists when this page had entries left or the registry has another page.
        next = !consumedPage ? stoppedAt : page.next;
        break;
      }
      if (!page.next) { next = undefined; break; }
      cursor = page.next;
      next = page.next; // the cap may end the loop here
    }

    ctx.log('COMPLETED', 'Listed repositories', { count: repositories.length, nonEmpty });

    return sendSuccess(res, 200, {
      repositories,
      ...(next && { next: encodeCatalogCursor(next) }),
    });
  }));

  // GET /api/images/:name/tags — list tags for one repository.
  router.get('/:name/tags', ...read, withRoute(async ({ req, res, ctx }) => {
    const name = getParam(req.params, 'name');
    if (!name) return sendBadRequest(res, 'Image name is required', ErrorCode.MISSING_REQUIRED_FIELD);
    if (!canReadRepo(req.user, name)) return denyRepoNotOwned(req, res, name, 'read');

    // A missing repo makes the registry 404 on tags/list. Map it to a clean
    // 404 (like the sibling manifest route below) rather than letting the raw
    // axios error bubble up as a 500.
    try {
      const result = await listTags(name);
      // Hide cosign's signature/attestation tags — they describe an image, they
      // aren't one (see isCosignCompanionTag).
      const tags = (result.tags ?? []).filter((tag) => !isCosignCompanionTag(tag));
      ctx.log('COMPLETED', 'Listed tags', { name, count: tags.length });
      return sendSuccess(res, 200, { ...result, tags });
    } catch (err) {
      if (isNotFound(err)) return sendEntityNotFound(res, 'Image');
      throw err;
    }
  }));

  // GET /api/images/:name/manifests/:reference — fetch manifest.
  router.get('/:name/manifests/:reference', ...read, withRoute(async ({ req, res, ctx }) => {
    const name = getParam(req.params, 'name');
    const reference = getParam(req.params, 'reference');
    if (!name || !reference) return sendBadRequest(res, 'name and reference are required', ErrorCode.MISSING_REQUIRED_FIELD);
    if (!canReadRepo(req.user, name)) return denyRepoNotOwned(req, res, name, 'read');

    try {
      const { body, digest, mediaType } = await getManifest(name, reference);
      ctx.log('COMPLETED', 'Fetched manifest', { name, reference, digest });
      // `raw` (the manifest bytes) is internal to tag-copy — not part of the API shape.
      return sendSuccess(res, 200, { body, digest, mediaType });
    } catch (err) {
      if (isNotFound(err)) return sendEntityNotFound(res, 'Manifest');
      throw err;
    }
  }));
}
