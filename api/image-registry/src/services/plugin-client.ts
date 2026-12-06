// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Shared plumbing for this service's reads of the plugin service's internal
 * routes: one HTTP client, the service credential they carry, and the mapping
 * from a failed call to the error the callers throw.
 */

import {
  getServiceAuthHeader,
  InternalHttpClient,
  serviceEndpoint,
  SYSTEM_ORG_ID,
  type InternalCallResult,
} from '@pipeline-builder/api-core';

/** This service's own credential as a system-org member (the internal plugin and platform routes are elevated reads). */
export function serviceAuthHeader(): string {
  return getServiceAuthHeader({ serviceName: 'image-registry', orgId: SYSTEM_ORG_ID, role: 'member' });
}

let client: InternalHttpClient | undefined;

/** The plugin service's internal client (created on first use). */
export function pluginServiceClient(): InternalHttpClient {
  client ??= new InternalHttpClient(serviceEndpoint('plugin'));
  return client;
}

/** The reply's data; otherwise an error naming what was missing or the HTTP failure. */
export function dataOr<T>(res: InternalCallResult<T>, what: string): T {
  if (res.ok) return res.data;
  if (res.reason === 'invalid-response') throw new Error(`plugin service answered without a ${what} list`);
  throw new Error(`plugin service answered HTTP ${res.reason === 'status' ? res.status : 'unreachable'}`);
}
