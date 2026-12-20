// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Coverage guard for the generated OpenAPI document: assert the services that
 * were previously ABSENT from the spec (ask-agent, image-registry) are now registered,
 * and that the long-standing ones stay covered. Fails if a service's registration
 * is dropped or throws at generation time.
 */
import { describe, it, expect } from '@jest/globals';
import { generateOpenApiSpec } from '../src/openapi/registry.js';
import { DIRECTORY_SORTS } from '../src/types/wire-vocabulary.js';

describe('generated OpenAPI spec coverage', () => {
  const spec = generateOpenApiSpec();
  const paths = Object.keys(spec.paths ?? {});

  it('covers the Ask assistant service', () => {
    expect(paths).toContain('/ask-agent/availability');
    expect(paths).toContain('/ask-agent/agent/stream');
    // Every public route ask-agent serves, the two that call no model included.
    expect(paths).toContain('/ask-agent/feedback');
    expect(paths).toContain('/ask-agent/draft-outcome');
  });

  it('covers the image-registry service', () => {
    expect(paths).toContain('/token');
    expect(paths).toContain('/api/images');
    expect(paths).toContain('/api/images/{name}/tags');
  });

  it('still covers the original services (billing/pipeline/plugin/quota/message/templates)', () => {
    for (const p of ['/quotas', '/pipelines', '/plugins']) {
      expect(paths.some((x) => x === p || x.startsWith(`${p}/`) || x.startsWith(`${p}`))).toBe(true);
    }
  });
});

describe('generated OpenAPI spec matches the billing routes', () => {
  const spec = generateOpenApiSpec();
  const ops = (path: string): string[] => Object.keys((spec.paths ?? {})[path] ?? {});

  // Billing cancels with POST /billing/subscriptions/:id/cancel (at period end,
  // step-up gated); there is no DELETE on a subscription.
  it('documents cancel as POST …/subscriptions/{id}/cancel, not DELETE', () => {
    expect(ops('/billing/subscriptions/{id}')).not.toContain('delete');
    expect(ops('/billing/subscriptions/{id}/cancel')).toEqual(['post']);
  });

  // Billing serves the marketplace as resolve / claim / sns / entitlements;
  // a bare POST /billing/marketplace answers 404.
  it('documents the AWS Marketplace routes billing actually serves', () => {
    expect(ops('/billing/marketplace')).toEqual([]);
    expect(ops('/billing/marketplace/resolve')).toEqual(['post']);
    expect(ops('/billing/marketplace/claim')).toEqual(['post']);
    expect(ops('/billing/marketplace/sns')).toEqual(['post']);
    expect(ops('/billing/marketplace/entitlements')).toEqual(['get']);
  });
});

describe('generated OpenAPI spec is self-consistent', () => {
  const spec = generateOpenApiSpec();
  type Operation = { security?: Array<Record<string, unknown>>; parameters?: Array<{ name: string; in: string; required?: boolean }>; description?: string };
  const operations = Object.entries(spec.paths ?? {}).flatMap(([path, item]) =>
    Object.entries(item as Record<string, Operation>).map(([method, op]) => ({ path, method, op })));

  it('declares every security scheme an operation names (Swagger UI offers Authorize)', () => {
    const declared = Object.keys(spec.components?.securitySchemes ?? {});
    const used = new Set(operations.flatMap(({ op }) => (op.security ?? []).flatMap((s) => Object.keys(s))));
    expect([...used]).toEqual(['bearerAuth']);
    expect(declared).toEqual(['bearerAuth']);
  });

  it('declares every {placeholder} of a path as a required path parameter', () => {
    for (const { path, method, op } of operations) {
      const names = [...path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
      const declared = (op.parameters ?? []).filter((p) => p.in === 'path' && p.required).map((p) => p.name);
      expect({ op: `${method} ${path}`, declared }).toEqual({ op: `${method} ${path}`, declared: names });
    }
  });

  it('names the permission the gated admin-style routes really check', () => {
    const text = (method: string, path: string): string => JSON.stringify((spec.paths ?? {})[path]?.[method as 'get']);
    for (const path of ['/api/admin/gc', '/api/images/{name}', '/api/images/{name}/manifests/{reference}']) {
      expect(text(path.startsWith('/api/admin') ? 'post' : 'delete', path)).toContain('registry:purge');
    }
    expect(text('post', '/plugins/deploy-generated')).toContain('plugins:write');
    expect(text('get', '/quotas/all')).toContain('orgs:read');
    expect(text('put', '/quotas/{orgId}')).toContain('quotas:manage');
    expect(text('post', '/quotas/{orgId}/reset')).toContain('quotas:manage');
  });

  it('serves the image-registry routes from the site root, not under /api', () => {
    for (const { path, op } of operations.filter((o) => o.path === '/token' || o.path.startsWith('/api/'))) {
      expect({ path, servers: (op as { servers?: Array<{ url: string }> }).servers?.map((s) => s.url) }).toEqual({ path, servers: ['/'] });
    }
  });

  it('lists every directory sort the search accepts', () => {
    expect((spec.paths ?? {})['/public/plugins']?.get?.description).toContain(DIRECTORY_SORTS.join(' | '));
  });
});
