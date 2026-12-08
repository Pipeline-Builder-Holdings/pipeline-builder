// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Bootstrap path for granting the first `isSuperAdmin` flag in a fresh
 * deployment.
 *
 * Background: sysadmin authority is the system-org Super Admin Role (which
 * sets `User.isSuperAdmin`). An existing sysadmin grants it to a peer through
 * `POST /api/admin/users/:id/grants`, but a brand-new install has nobody to do
 * that — it would have NO sysadmin until an operator shelled into Mongo. This
 * module closes that gap.
 *
 * How it works: at platform startup the operator sets
 * `BOOTSTRAP_SUPERADMIN_EMAILS=alice@example.com,bob@example.com`. On boot
 * we look up each email in the User collection and idempotently grant the
 * role. Already-promoted users are no-ops. Missing emails log a WARNING and
 * don't fail startup — the user might create the account later via the
 * OAuth/registration flow, and is promoted then (or on the next boot).
 *
 * WHO A LISTED EMAIL PROMOTES. Registration does not prove control of the
 * address, so an account carrying a listed email is promoted only while the
 * install has NO superadmin yet (the bootstrap window `init-platform.sh`
 * registers into, before any mail can be sent) or once its address is
 * VERIFIED. Without that, anyone who registered a listed-but-not-yet-used
 * address after the install was up — `bob@` while only `alice@` had signed up
 * — became a platform superadmin on the spot.
 *
 * Security note: this env should be set ONLY in environments the operator
 * controls (their own k8s cluster / docker-compose, NOT a shared SaaS
 * tenancy). A bad value here grants sysadmin to whoever owns the email
 * address, which is exactly the operator's intent in a self-hosted deploy.
 * For Pipeline Builder's hosted SaaS the env is unset in customer
 * environments — the platform-team's own production runs it pointed at
 * the on-call rotation's group inbox.
 */

import { createLogger, errorMessage } from '@pipeline-builder/api-core';
import { auditService } from './audit-service.js';
import { grantPlatformAdmin } from './platform-admin-roles.js';
import { bootstrapSuperAdminEmails, isBootstrapSuperAdminEmail } from '../helpers/bootstrap-admin.js';
import { User } from '../models/index.js';

const logger = createLogger('superadmin-bootstrap');

/**
 * Whether the install is still in its bootstrap window: no account holds the
 * superadmin flag yet. Only then may an UNVERIFIED listed address be promoted.
 */
async function bootstrapWindowOpen(): Promise<boolean> {
  return !(await User.exists({ isSuperAdmin: true }));
}

/**
 * Whether a listed account may be promoted: one already a superadmin (the grant
 * is a re-assert of the Role), one whose address is verified, or any listed
 * account while the bootstrap window is open.
 */
function mayPromote(
  user: { isSuperAdmin?: boolean; isEmailVerified?: boolean },
  windowOpen: boolean,
): boolean {
  return user.isSuperAdmin === true || user.isEmailVerified === true || windowOpen;
}

/**
 * Promote any user whose email is in `BOOTSTRAP_SUPERADMIN_EMAILS` to
 * super-admin. Idempotent; safe to call on every boot.
 *
 * Returns the count of users actually promoted on this run (zero on a
 * warm boot where every listed user is already a sysadmin).
 */
export async function bootstrapSuperAdmins(): Promise<number> {
  const emails = [...bootstrapSuperAdminEmails()];
  if (emails.length === 0) return 0;

  // Pull the state of every targeted user so we can drive the grant per-user and
  // audit-log each one actually flipped. `grantPlatformAdmin` doesn't return the
  // matched emails, so this read is what maps user id → email for the audit rows.
  const targetedBefore = await User.find({ email: { $in: emails } })
    .select('_id email isSuperAdmin isEmailVerified')
    .lean();
  // Read ONCE, before any grant: the window is whether the install had a
  // superadmin when this boot began, not whether this loop has made one yet.
  const windowOpen = await bootstrapWindowOpen();

  // Route the promotion through `grantPlatformAdmin` (platform-admin-roles) rather than a
  // bare `isSuperAdmin=true` write. That path assigns the system-org Super Admin
  // Role AND bumps `tokenVersion` — so (1) a later `recomputeUserOrgRole` re-derives
  // the flag from the persisted assignment instead of silently clearing it, and
  // (2) an existing session gains superadmin on its next refresh instead of only at
  // re-login.
  //
  // We run it for EVERY listed user, not just the not-yet-flagged ones, because
  // the RoleAssignment — not `User.isSuperAdmin` — is what authority derives from,
  // and this pre-read cannot see whether the assignment is present. The call is a
  // plain upsert + recompute, so re-asserting it on an already-granted user is a
  // no-op that returns `changed:false` and causes no session churn; only a genuine
  // flip is counted and audited. That also makes the boot sweep the authoritative
  // re-assert after the system-org Super Admin Role is (re-)seeded, which on a
  // brand-new install happens AFTER the first bootstrap attempt (see the catch).
  const newlyPromoted: Array<{ _id: { toString(): string }; email: string }> = [];
  for (const u of targetedBefore) {
    if (!mayPromote(u, windowOpen)) {
      logger.warn('Bootstrap super-admin email is not verified — not promoting it while a superadmin already exists', {
        email: u.email,
        hint: 'Verify the address (or have an existing superadmin grant platform-admin); the next boot promotes it.',
      });
      continue;
    }
    try {
      const { changed } = await grantPlatformAdmin(u._id.toString());
      if (changed) newlyPromoted.push(u);
    } catch (err) {
      // Non-fatal per user (e.g. the system-org Super Admin Role isn't seeded yet
      // on a brand-new install) — log and keep promoting the rest; the next boot
      // retries once the system org exists.
      logger.warn('Super-admin grant failed for bootstrap email', {
        email: u.email,
        error: errorMessage(err),
      });
    }
  }

  const promotedCount = newlyPromoted.length;
  if (promotedCount > 0) {
    logger.warn('Promoted users to super-admin via BOOTSTRAP_SUPERADMIN_EMAILS', {
      emails: newlyPromoted.map((u) => u.email),
      promotedCount,
    });

    // Audit-log each promotion. Fire-and-forget; the loud WARN above
    // already captured the change for log searches, and we'd rather start
    // HTTP than block on the audit collection. `actorId='bootstrap-env'`
    // distinguishes deploy-time promotions from a future interactive
    // sysadmin-grant flow.
    for (const u of newlyPromoted) {
      auditService.createEvent({
        action: 'admin.superadmin.grant',
        actorId: 'bootstrap-env',
        targetType: 'user',
        targetId: u._id.toString(),
        details: { email: u.email, source: 'BOOTSTRAP_SUPERADMIN_EMAILS' },
      }).catch((err) => {
        logger.warn('Audit log write failed for super-admin grant', {
          email: u.email,
          error: errorMessage(err),
        });
      });
    }
  }

  // Distinguish "promoted on this boot" from "would-be promoted if account
  // existed" — the difference is operationally meaningful. The operator
  // wants a loud heads-up when a listed email never showed up so they can
  // re-check the spelling / wait for the user to register.
  const foundEmails = new Set(
    (targetedBefore as Array<{ email: string }>).map((u) => u.email.toLowerCase()),
  );
  const missing = emails.filter((e) => !foundEmails.has(e));
  if (missing.length > 0) {
    logger.warn('Bootstrap super-admin email(s) have no matching user account yet', {
      missing,
      hint: 'These users will be auto-promoted on the next boot after they register.',
    });
  }

  return promotedCount;
}

/**
 * Check whether a just-registered user should be auto-promoted to
 * super-admin based on `BOOTSTRAP_SUPERADMIN_EMAILS` (and the verification
 * rule in the module header). Called from the
 * registration controller so the promotion happens on first login — not
 * on the next platform restart.
 *
 * Returns `true` if the user was promoted.
 */
export async function maybePromoteNewUser(userId: string, email: string): Promise<boolean> {
  if (!isBootstrapSuperAdminEmail(email)) return false;
  // A registration proves nothing about the address: outside the bootstrap
  // window only a verified one is promoted (see the module header).
  const user = await User.findById(userId).select('+isSuperAdmin isEmailVerified').lean();
  if (!user || !mayPromote(user, await bootstrapWindowOpen())) {
    logger.warn('Not auto-promoting a newly registered bootstrap email: unverified, and a superadmin already exists', { email, userId });
    return false;
  }

  // Route through `grantPlatformAdmin` (platform-admin-roles) instead of a bare
  // `isSuperAdmin=true` write: it assigns the system-org Super Admin Role AND
  // bumps `tokenVersion`, so the flag survives a later `recomputeUserOrgRole`
  // (no silent self-demotion) and takes effect on the next refresh. Idempotent —
  // `changed:false` means the user was already a superadmin (no-op).
  const { changed } = await grantPlatformAdmin(userId);
  if (!changed) return false;

  logger.warn('Auto-promoted newly registered user to super-admin', {
    email,
    userId,
    source: 'BOOTSTRAP_SUPERADMIN_EMAILS',
  });

  auditService.createEvent({
    action: 'admin.superadmin.grant',
    actorId: 'bootstrap-env',
    targetType: 'user',
    targetId: userId,
    details: { email, source: 'BOOTSTRAP_SUPERADMIN_EMAILS', trigger: 'registration' },
  }).catch((err) => {
    logger.warn('Audit log write failed for post-registration super-admin grant', {
      email,
      error: errorMessage(err),
    });
  });

  return true;
}
