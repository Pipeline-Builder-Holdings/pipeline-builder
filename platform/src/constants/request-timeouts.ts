// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Per-route request deadlines longer than the server-wide `REQUEST_TIMEOUT_MS`
 * (api-server's `requestTimeout()`, mounted in index.ts, default 25s).
 */

/**
 * The two data-portability exports (`GET /user/export`, `GET /organization/:id/export`)
 * gather a whole user's or org's records in one response: two minutes, kept
 * under the gateway's proxy read timeout.
 */
export const EXPORT_REQUEST_TIMEOUT_MS = 120_000;
