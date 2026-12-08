// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Restrict a route to a real, interactive browser/CLI session opened by the
 * person themselves.
 *
 * Registering or removing a passkey — or enrolling, disabling or re-keying an
 * authenticator app — mints (or destroys) PERSISTENT credential material, so it
 * must not be reachable by anything that merely inherited the user's authority:
 *   - an access key (`pb_pat_…` / `pb_sa_…`) exchanged for a token — no `sid`,
 *     `token_use: 'api_key'`;
 *   - a machine credential (`generate-token`) — scoped or NOT. An unscoped one
 *     carries a `sid` and no scope or subset, so its claims read exactly like a
 *     device's; only its refresh-session slot (`kind: 'machine'`) says what it
 *     is, so the slot is read. A stored, fixed-lifetime credential enrolling a
 *     passkey, rotating recovery codes or switching TOTP off would outlive (or
 *     strip) what the person actually signed in with;
 *   - a permission-restricted credential (`permissionsRestricted`) — minted for
 *     a subset of the holder's authority, so it must not mint credentials (or,
 *     via device approval, a full session) that escape that subset;
 *   - an impersonation token, read-only or not — an operator viewing an account
 *     must never be able to leave a credential behind in it. (The global
 *     read-only gate in `index.ts` already blocks the writes; this also covers
 *     a non-read-only impersonation session, should one ever exist.)
 *   - a service principal, which is not a person at all.
 *
 * Runs AFTER `requireAuth`, so `req.user` is verified. Fails closed: anything
 * that isn't recognisably a person's own session is refused.
 */

import { createLogger, ErrorCode, isServiceAccountPrincipal, isServicePrincipal, sendError } from '@pipeline-builder/api-core';
import type { Request, Response, NextFunction } from 'express';
import { findSlot } from '../services/session/session-store.js';
import type { AccessTokenPayload } from '../types/index.js';

const logger = createLogger('require-interactive-session');

const INTERACTIVE_SESSION_REQUIRED_CODE = 'INTERACTIVE_SESSION_REQUIRED';

export async function requireInteractiveSession(req: Request, res: Response, next: NextFunction): Promise<void> {
  const user = req.user as AccessTokenPayload | undefined;
  const isPersonalSession = !!user
    && !!user.sid
    && !user.scope
    && !user.permissionsRestricted
    && !user.impersonatorId
    && user.token_use !== 'api_key'
    && !isServicePrincipal(req)
    && !isServiceAccountPrincipal(req);

  if (!isPersonalSession) return refuse(res);

  // The claims cannot tell a device from an unscoped machine credential: ask
  // the slot. A missing slot is refused too (requireAuth just saw it, so it was
  // revoked in between).
  let kind: string | undefined;
  try {
    kind = (await findSlot(user!.sub, user!.sid!))?.kind;
  } catch (err) {
    logger.error('Session slot lookup failed', { error: String(err) });
    sendError(res, 503, 'Authentication temporarily unavailable', ErrorCode.SERVICE_UNAVAILABLE);
    return;
  }
  if (kind !== 'interactive') return refuse(res);
  next();
}

function refuse(res: Response): void {
  sendError(
    res, 403,
    'Sign in on this device to manage sign-in credentials — API keys, machine tokens and impersonated sessions can\'t.',
    INTERACTIVE_SESSION_REQUIRED_CODE,
  );
}
