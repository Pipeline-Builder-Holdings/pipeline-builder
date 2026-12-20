// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import './extend-zod.js';
import { OpenAPIRegistry, type RouteConfig } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';

/** Shared OpenAPI registry for all schema and path registrations. */
export const registry = new OpenAPIRegistry();

const bearerAuth = registry.registerComponent('securitySchemes', 'bearerAuth', {
  type: 'http',
  scheme: 'bearer',
  bearerFormat: 'JWT',
  description: 'JWT access token or API key',
});

/** The `security` of every operation behind `requireAuth`. */
export const BEARER_AUTH = [{ [bearerAuth.name]: [] }];

/** Register one operation, declaring each `{placeholder}` of its path as a required path parameter. */
export function registerPath(operation: RouteConfig): void {
  const names = [...operation.path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);
  registry.registerPath(names.length === 0 ? operation : {
    ...operation,
    request: { ...operation.request, params: z.object(Object.fromEntries(names.map((name) => [name, z.string()]))) },
  });
}
