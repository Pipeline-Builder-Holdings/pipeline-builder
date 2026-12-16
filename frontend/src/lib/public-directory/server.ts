// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `getServerSideProps` plumbing shared by the public directory pages.
 *
 * The HTML never depends on the viewer — the API is called without credentials
 * and the header renders its guest variant on the server — but it DOES carry
 * the per-request CSP nonce `proxy.ts` mints for every document (`_document`
 * stamps it on Next's scripts). A shared cache would hand that one nonce to
 * every visitor for up to eleven minutes, and a nonce anyone can read lets an
 * injected script run. So a nonce-stamped render is cached only in the
 * visitor's own browser (`private`); {@link PUBLIC_CACHE_CONTROL} (shared,
 * a minute fresh, ten stale while revalidating) is for a render with no nonce.
 *
 * Why not drop the nonce for these routes instead (`'self'` plus hashes): the
 * Turbopack build emits an inline bootstrap `<script>` per page whose content
 * is Next-internal and build-specific. Hashing it would mean re-deriving Next's
 * output in the proxy, and a Next upgrade that changed it would silently stop
 * every public page from hydrating.
 *
 * Failures are `no-store`: an outage page must not be cached for anyone.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { requestNonce } from '@/lib/csp';

export const PUBLIC_CACHE_CONTROL = 'public, s-maxage=60, stale-while-revalidate=600';

/** The same freshness, in the visitor's browser only: for HTML carrying a nonce. */
const PRIVATE_CACHE_CONTROL = 'private, max-age=60, stale-while-revalidate=600';

/**
 * Mark a successful directory response as cacheable: shared when its HTML
 * carries no per-request nonce, else private (see the module note).
 */
export function cachePublicly(res: ServerResponse, req: Pick<IncomingMessage, 'headers'> | undefined): void {
  res.setHeader('Cache-Control', requestNonce(req) ? PRIVATE_CACHE_CONTROL : PUBLIC_CACHE_CONTROL);
}

/**
 * The directory API failed (not a 404): answer 503 with `no-store` and let the
 * page render its "unavailable" state.
 */
export function markUnavailable(res: ServerResponse): void {
  res.statusCode = 503;
  res.setHeader('Cache-Control', 'no-store');
}
