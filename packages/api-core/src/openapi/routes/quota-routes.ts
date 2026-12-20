// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { BEARER_AUTH, registerPath } from '../operations.js';

const tags = ['Quotas'];

export function registerQuotaRoutes(): void {
  registerPath({
    method: 'get',
    path: '/quotas',
    summary: 'Get own quotas',
    description: 'Get quota usage and limits for the current organization (from JWT).',
    tags,
    security: BEARER_AUTH,
    responses: { 200: { description: 'Organization quota details' } },
  });

  registerPath({
    method: 'get',
    path: '/quotas/all',
    summary: 'Get all org quotas',
    description: 'Get quotas for all organizations. System org only; requires `orgs:read`.',
    tags,
    security: BEARER_AUTH,
    responses: { 200: { description: 'All organization quotas' }, 403: { description: 'orgs:read required, in the system org' } },
  });

  registerPath({
    method: 'get',
    path: '/quotas/{orgId}',
    summary: 'Get org quotas',
    description: 'Get quota usage and limits for a specific organization.',
    tags,
    security: BEARER_AUTH,
    responses: { 200: { description: 'Organization quota details' }, 404: { description: 'Organization not found' } },
  });

  registerPath({
    method: 'get',
    path: '/quotas/{orgId}/{quotaType}',
    summary: 'Get specific quota',
    description: 'Get a specific quota type for an organization.',
    tags,
    security: BEARER_AUTH,
    responses: { 200: { description: 'Quota type details' } },
  });

  registerPath({
    method: 'put',
    path: '/quotas/{orgId}',
    summary: 'Update org quotas',
    description: 'Update quota limits for an organization. System org only; requires `quotas:manage`.',
    tags,
    security: BEARER_AUTH,
    responses: { 200: { description: 'Quotas updated' }, 403: { description: 'quotas:manage required, in the system org' } },
  });

  registerPath({
    method: 'post',
    path: '/quotas/{orgId}/reset',
    summary: 'Reset quota usage',
    description: 'Reset usage counters for an organization. System org only; requires `quotas:manage` and a step-up token.',
    tags,
    security: BEARER_AUTH,
    responses: { 200: { description: 'Quota usage reset' }, 401: { description: 'STEP_UP_REQUIRED: no step-up token' }, 403: { description: 'quotas:manage required, in the system org' } },
  });
}
