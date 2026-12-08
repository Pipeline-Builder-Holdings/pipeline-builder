// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { Request } from 'express';
import { config } from '../config.js';

/**
 * The request's `Origin` header when it is a plain http(s) origin
 * (`scheme://host[:port]`, nothing else), else null. An opaque origin (`null`,
 * sent from sandboxed frames and privacy redirects) or any other value would
 * otherwise become the prefix of a provider return URL the provider rejects.
 */
function requestOrigin(req: Pick<Request, 'headers'>): string | null {
  const raw = req.headers.origin;
  if (typeof raw !== 'string' || !raw) return null;
  try {
    const url = new URL(raw);
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.origin === raw ? raw : null;
  } catch {
    return null;
  }
}

/**
 * Where a hosted provider page (Checkout, the billing portal) sends the person
 * back: the Billing tab of Usage & billing. The request's Origin is preferred, so
 * every deploy host lands on itself; the configured frontend URL
 * (`PLATFORM_FRONTEND_URL`) is the fallback. Null when neither is usable.
 */
export function billingReturnUrl(req: Pick<Request, 'headers'>): string | null {
  const base = requestOrigin(req) ?? (config.frontendUrl ? config.frontendUrl.replace(/\/+$/, '') : null);
  return base ? `${base}/dashboard/usage?tab=billing` : null;
}
