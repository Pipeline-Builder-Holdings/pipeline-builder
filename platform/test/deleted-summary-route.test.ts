// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Wiring of GET /organization/deleted-summary on the REAL organization router:
 * it is authenticated, declares its per-resource (dynamic) authorization, and is
 * registered BEFORE `GET /:id` — otherwise the id matcher swallows it and the
 * literal path reads as an org lookup for id "deleted-summary".
 */

import { describe, it, expect, beforeAll } from '@jest/globals';
import { buildRouteTable, type RouteTableEntry } from '@pipeline-builder/api-core';
import express, { type Router } from 'express';

process.env.JWT_SECRET ||= 'route-coverage-test-secret';
process.env.SECRET_ENCRYPTION_KEY ||= '0'.repeat(64);
process.env.MONGODB_URI ||= 'mongodb://stub:27017/test';

let router: Router;
let row: RouteTableEntry | undefined;

beforeAll(async () => {
  router = (await import('../src/routes/organization.js')).default;
  const app = express();
  app.use('/organization', router);
  row = buildRouteTable(app).find((r) => r.method === 'GET' && r.path === '/organization/deleted-summary');
});

/* eslint-disable @typescript-eslint/no-explicit-any */
const getIndex = (path: string) => (router as any).stack.findIndex(
  (l: { route?: { path: string; methods: Record<string, boolean> } }) => l.route?.path === path && l.route.methods.get,
);

describe('GET /organization/deleted-summary wiring', () => {
  it('is registered before GET /:id so the id matcher cannot swallow it', () => {
    const summary = getIndex('/deleted-summary');
    expect(summary).toBeGreaterThanOrEqual(0);
    expect(summary).toBeLessThan(getIndex('/:id'));
  });

  it('requires authentication and declares the per-resource permissions it consults', () => {
    expect(row).toBeDefined();
    expect(row!.auth).toBe(true);
    expect(row!.stepUp).toBe(false);
    expect(row!.dynamicAuthz).toHaveLength(1);
    expect(row!.permissions).toEqual([]);
    expect(row!.dynamicReachableBy).toEqual(['superadmin', 'tenant-admin', 'tenant-member']);
    expect([...(row!.dynamicPermissions ?? [])].sort()).toEqual([
      'compliance:read', 'dashboards:read', 'messages:read', 'observability:read',
      'org_settings:write', 'pipelines:read', 'plugins:read', 'templates:read',
    ]);
  });
});
