// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The one way an EXISTING account's password is replaced outside an admin
 * transaction (self-service change, forgot-password reset, the org-policy
 * forced change): store the new password, then end every session.
 *
 * ORDER MATTERS. The new hash is written FIRST and `tokenVersion` bumped
 * AFTER. Bumping first left a window (the whole bcrypt hash in the save hook)
 * in which the OLD password still signed in and minted tokens at the NEW
 * version — tokens the "revocation" then never revoked, handed to exactly the
 * person a reset is meant to lock out.
 *
 * And the bump is a query-level `$inc`, never `doc.tokenVersion += 1`: a read
 * plus one written back with `$set` silently swallows a sign-out-everywhere (or
 * any other bump) that lands between the read and the save, so sessions opened
 * at the version that bump produced would survive the password change.
 *
 * An outstanding forgot-password link dies here too: it was minted to replace
 * the password that no longer exists, and a person who changes a password they
 * suspect someone else holds must not leave that someone a way to set another.
 */

import { deleteAllSlots } from './session/session-store.js';
import { accessTokenVersion } from '../helpers/access-version.js';
import { PasswordResetToken, User, type UserDocument } from '../models/index.js';

/**
 * Replace `user`'s password and revoke every session: hashed save, atomic
 * `tokenVersion` bump, every refresh slot and forgot-password link dropped. The
 * in-memory `user` carries the new version afterwards (unmarked, so a later
 * `save()` never writes it back). Returns the access-token version the bump
 * produced (`undefined` when the account vanished meanwhile) — the caller
 * publishes it as the revocation and revokes access keys.
 */
export async function replacePasswordAndEndSessions(user: UserDocument, newPassword: string): Promise<number | undefined> {
  user.password = newPassword;
  // `save()` writes only modified paths — the password, via the hashing hook.
  await user.save();
  const bumped = await User.findOneAndUpdate(
    { _id: user._id },
    { $inc: { tokenVersion: 1 } },
    { returnDocument: 'after', projection: { tokenVersion: 1, claimsVersion: 1 } },
  ).lean();
  if (bumped) {
    user.tokenVersion = bumped.tokenVersion;
    user.unmarkModified('tokenVersion');
  }
  await deleteAllSlots(user._id);
  await PasswordResetToken.deleteMany({ userId: user._id });
  return bumped ? accessTokenVersion(bumped) : undefined;
}
