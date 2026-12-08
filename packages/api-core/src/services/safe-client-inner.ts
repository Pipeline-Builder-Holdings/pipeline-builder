// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Key under which a `createSafeClient` wrapper exposes the throwing client it
 * wraps, so `callInternal` can tell a transport failure from a peer that
 * answered with an unreadable body. Its own module (not http-client.ts) so a
 * test that mocks the HTTP client module does not have to re-export it.
 */
export const SAFE_CLIENT_INNER: unique symbol = Symbol('safeClientInner');
