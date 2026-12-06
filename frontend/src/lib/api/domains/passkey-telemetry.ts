// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { anonymousBeacon } from '../anonymous';

/**
 * POST /api/observability/client-vitals/passkey — passkey ceremony outcomes
 * (src/lib/telemetry/passkey.ts builds the batch). Same origin: nginx proxies
 * `/api/observability` to ops-center. Anonymous, and for a reason of its own: a
 * failed sign-in has no session, and nothing should tie a sample to a person —
 * so no auth header and no cookies. Fire-and-forget.
 */
export function sendPasskeyOutcomes(samples: readonly unknown[]): void {
  anonymousBeacon('/api/observability/client-vitals/passkey', { samples });
}
