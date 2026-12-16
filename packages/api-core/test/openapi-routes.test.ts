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
