// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The VERIFIED on-behalf user of a route that is otherwise anonymous.
 *
 * Some routes take no authentication (the public plugin directory), yet a
 * service reading them AS a signed-in user (the Ask agent's tools) still sends
 * the user's bearer and its signed on-behalf marker ({@link ON_BEHALF_HEADER}).
 * Such a route may want to know who that is — to give each org its own rate
 * limit bucket rather than one shared by every tenant behind the caller's pod
 * IP, or to leave a tool read out of an analytics log — without becoming an
 * authenticated route.
 *
 * {@link verifiedOnBehalfUser} answers "who is this user" with requireAuth's
 * own checks (signature, `type: 'access'`, a user principal with well-formed
 * identity claims, no bootstrap-enrolment session, the revocation stores) plus
 * a valid marker for that same user and org from an allowed caller. Anything
 * less is `null`: the request stays anonymous. {@link resolveOnBehalfUser}
 * runs it ONCE per request and keeps the answer in `res.locals`, where
 * {@link onBehalfUserOf} reads it (the rate limiter, the handler). Nothing is
 * set on `req.user`: the route stays anonymous to every other gate.
 */

import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { hasValidIdentityClaims, verifyBearerToken } from './jwt-verify.js';
import { ON_BEHALF_HEADER, onBehalfCaller } from './on-behalf.js';
import { checkRevocation, needsRevocationCheck } from './revocation.js';

/** A user a trusted service vouched for, on a request that carries no session of its own. */
export interface OnBehalfUser {
  /** The user (`sub`). */
  sub: string;
  /** Their active org (lowercased). */
  organizationId: string;
  /** The service whose marker vouched for them. */
  caller: string;
}

/** `res.locals` key {@link resolveOnBehalfUser} writes. */
const LOCALS_KEY = 'onBehalfUser';

/**
 * The user `req` is read for, when its bearer verifies as a live user access
 * token AND a marker from one of `callers` vouches for that same user and org;
 * else `null`. Never throws. Costs nothing without the marker header.
 */
export async function verifiedOnBehalfUser(req: Request, callers: readonly string[]): Promise<OnBehalfUser | null> {
  if (!req.headers?.[ON_BEHALF_HEADER]) return null;
  const [scheme, bearer, ...rest] = (req.headers.authorization ?? '').split(' ');
  if (scheme !== 'Bearer' || !bearer || rest.length > 0) return null;
  try {
    const user = await verifyBearerToken(bearer);
    if (user.type !== 'access' || user.principalType === 'service' || !user.sub || !user.role
      || !user.organizationId || !hasValidIdentityClaims(user) || user.mfaEnrollmentPending === true) return null;
    if (needsRevocationCheck(user) && await checkRevocation(user)) return null;
    const caller = onBehalfCaller({ headers: req.headers, user } as unknown as Request);
    if (!caller || !callers.includes(caller)) return null;
    return { sub: user.sub, organizationId: user.organizationId.toLowerCase(), caller };
  } catch {
    return null;
  }
}

/**
 * Middleware: verify the on-behalf user once ({@link verifiedOnBehalfUser}) and
 * keep it for {@link onBehalfUserOf}. Mount it before anything that reads it
 * (the rate limiter). Never refuses: an unverified request simply stays anonymous.
 */
export function resolveOnBehalfUser(opts: { callers: readonly string[] }): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    void verifiedOnBehalfUser(req, opts.callers).then((user) => {
      if (user) res.locals[LOCALS_KEY] = user;
      next();
    });
  };
}

/** The user {@link resolveOnBehalfUser} verified for this request, if any. */
export function onBehalfUserOf(res: Response | undefined): OnBehalfUser | undefined {
  const user = (res?.locals as Record<string, unknown> | undefined)?.[LOCALS_KEY] as OnBehalfUser | undefined;
  return user && typeof user.sub === 'string' && typeof user.organizationId === 'string' ? user : undefined;
}
