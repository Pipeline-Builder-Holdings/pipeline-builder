// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { BEARER_AUTH, registerPath } from '../operations.js';

const tags = ['Image Registry'];
/** Served at the site root, not under the document's `/api` base. */
const servers = [{ url: '/', description: 'Image registry' }];

/**
 * OpenAPI definitions for the image-registry service (api/image-registry): the
 * Docker-registry token endpoint (`/token`), the org-scoped image API
 * (`/api/images`), and the admin API (`/api/admin`). Reads need `registry:read`,
 * copies `registry:write` too, deletes and garbage collection `registry:purge`.
 */
export function registerImageRegistryRoutes(): void {
  registerPath({
    method: 'get',
    path: '/token',
    summary: 'Mint a Docker registry token',
    description: 'OAuth2-style token endpoint for `docker`/`crane`/`buildctl` clients. Verifies Basic-auth creds (a platform JWT or user login) and issues a scoped bearer token for pull/push.',
    tags,
    servers,
    responses: { 200: { description: 'Registry access token' }, 401: { description: 'Invalid credentials' } },
  });

  registerPath({
    method: 'get',
    path: '/api/images',
    summary: 'List images',
    description: "List the organization's container images in the registry.",
    tags,
    servers,
    security: BEARER_AUTH,
    responses: { 200: { description: 'Image list' }, 403: { description: 'registry:read required' } },
  });

  registerPath({
    method: 'get',
    path: '/api/images/{name}/tags',
    summary: 'List image tags',
    tags,
    servers,
    security: BEARER_AUTH,
    responses: { 200: { description: 'Tag list' }, 404: { description: 'Image not found' } },
  });

  registerPath({
    method: 'get',
    path: '/api/images/{name}/manifests/{reference}',
    summary: 'Get an image manifest',
    tags,
    servers,
    security: BEARER_AUTH,
    responses: { 200: { description: 'OCI manifest / index' }, 404: { description: 'Manifest not found' } },
  });

  registerPath({
    method: 'get',
    path: '/api/images/{name}/blobs/{digest}',
    summary: 'Get an image blob',
    tags,
    servers,
    security: BEARER_AUTH,
    responses: { 200: { description: 'Blob content' }, 404: { description: 'Blob not found' } },
  });

  registerPath({
    method: 'post',
    path: '/api/images/copy',
    summary: 'Copy an image',
    description: 'Server-side copy of an image between repositories. Requires both registry:read and registry:write.',
    tags,
    servers,
    security: BEARER_AUTH,
    responses: { 200: { description: 'Image copied' }, 403: { description: 'registry:read + registry:write required' } },
  });

  registerPath({
    method: 'delete',
    path: '/api/images/{name}',
    summary: 'Delete an image repository',
    tags,
    servers,
    security: BEARER_AUTH,
    responses: { 200: { description: 'Repository deleted' }, 401: { description: 'STEP_UP_REQUIRED: no step-up token' }, 403: { description: 'registry:purge required' } },
  });

  registerPath({
    method: 'delete',
    path: '/api/images/{name}/manifests/{reference}',
    summary: 'Delete an image manifest/tag',
    tags,
    servers,
    security: BEARER_AUTH,
    responses: { 200: { description: 'Manifest deleted' }, 403: { description: 'registry:purge required' } },
  });

  registerPath({
    method: 'get',
    path: '/api/admin/storage/{prefix}',
    summary: 'Registry storage rollup',
    description: 'Storage usage rollup under a prefix (registry:read).',
    tags,
    servers,
    security: BEARER_AUTH,
    responses: { 200: { description: 'Storage usage' }, 403: { description: 'registry:read required' } },
  });

  registerPath({
    method: 'post',
    path: '/api/admin/gc',
    summary: 'Run registry garbage collection',
    description: 'Trigger blob/manifest garbage collection (registry:purge).',
    tags,
    servers,
    security: BEARER_AUTH,
    responses: { 202: { description: 'GC started' }, 403: { description: 'registry:purge required' } },
  });
}
