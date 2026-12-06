// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Passkeys (WebAuthn) — the HTTP surface. All ceremony logic lives in
 * `services/webauthn-service.ts`; this file validates, audits, meters and maps
 * errors.
 *
 *   POST   /auth/webauthn/register/options   (step-up gated)
 *   POST   /auth/webauthn/register/verify
 *   GET    /auth/webauthn/credentials
 *   PATCH  /auth/webauthn/credentials/:id
 *   DELETE /auth/webauthn/credentials/:id    (step-up gated)
 *   POST   /auth/webauthn/login/options      (public)
 *   POST   /auth/webauthn/login/verify       (public)
 *   POST   /auth/step-up/webauthn/options
 *   POST   /auth/step-up/webauthn/verify
 *
 * Enrolment and removal need a STEP-UP token, which is factor-agnostic: an
 * account with a password re-enters it, and an account without one (Google /
 * GitHub / SSO sign-up) earns the same token by re-authenticating with its own
 * provider — which is how a first passkey gets registered. Both paths are
 * already what `StepUpModal` offers.
 *
 * Passkey SIGN-IN follows the password path exactly: the SSO-enforcement gate
 * applies, the same `issueTokens` opens the session (so the refresh cookie,
 * session slot and claims are identical), and every failure returns the same
 * opaque 401.
 */

import { createLogger, ErrorCode, sendError, sendSuccess } from '@pipeline-builder/api-core';
import { audit } from '../helpers/audit.js';
import { closeBootstrapExceptionOnEnrolment } from '../helpers/bootstrap-admin.js';
import { withController } from '../helpers/controller-helper.js';
import { MFA_POLICY_ERROR_MAP } from '../helpers/mfa-policy.js';
import { completeInteractiveSignIn } from '../helpers/sign-in.js';
import { rejectIfSsoEnforced } from '../helpers/sso-enforcement.js';
import { User } from '../models/index.js';
import { incCounter } from '../observability/metrics.js';
import { authService } from '../services/index.js';
import { clearMfaNudgeOnEnrolment, clearResetGraceOnEnrolment } from '../services/mfa-enrolment.js';
import { issueRecoveryCodesIfAbsent, removeRecoveryCodesIfNoFactor } from '../services/recovery-codes-service.js';
import { issueStepUpToken, signInAuth } from '../services/session/access-tokens.js';
import {
  assertionOwner,
  WEBAUTHN_ATTESTATION_UNVERIFIABLE,
  WEBAUTHN_AUTHENTICATOR_NOT_ALLOWED,
  WEBAUTHN_COUNTER_REGRESSION,
  WEBAUTHN_ERROR_MAP,
} from '../services/webauthn-errors.js';
import * as webauthn from '../services/webauthn-service.js';
import { passkeyRenameSchema, validateBody, webauthnCeremonySchema, webauthnLoginOptionsSchema, webauthnRegisterVerifySchema } from '../utils/validation.js';

const logger = createLogger('webauthn');

/** Metric for every ceremony outcome, so enrolment and sign-in failures are
 *  visible without reading the audit log. */
function meter(type: 'register' | 'login' | 'stepup', outcome: 'success' | 'failure'): void {
  incCounter('platform_webauthn_ceremonies_total', { type, outcome });
}

/**
 * The passkey sentinel `err` carries, or `null` for anything else — an
 * infrastructure fault (Mongo / Redis down), which is not a refusal: it is not
 * audited as a failed attempt, and its raw message never lands in the trail.
 */
function refusalCode(err: unknown): string | null {
  return err instanceof Error && Object.hasOwn(WEBAUTHN_ERROR_MAP, err.message) ? err.message : null;
}

/**
 * Audit a refused assertion. A counter regression is its own action (a clone
 * signal an operator should see); everything else is an ordinary failed
 * verification recorded on the sign-in/step-up trail. `userId` is the caller on
 * step-up and, on sign-in, the credential's owner once the service resolved it.
 */
function auditAssertionFailure(
  req: Parameters<typeof audit>[0],
  reason: string,
  ctx: { userId?: string; targetType: 'step-up' | 'user'; credentialId: string },
): void {
  const { userId, credentialId } = ctx;
  if (reason === WEBAUTHN_COUNTER_REGRESSION) {
    audit(req, 'user.passkey.clone_suspected', {
      targetType: 'user',
      ...(userId && { targetId: userId }),
      outcome: 'failure',
      details: { credentialId },
    });
    logger.warn('Passkey counter regression — possible cloned credential', { userId, credentialId });
    return;
  }
  audit(req, 'user.login.failed', {
    targetType: ctx.targetType,
    ...(userId && { targetId: userId }),
    outcome: 'failure',
    details: { method: 'webauthn', reason },
  });
}

// -- Registration -------------------------------------------------------------

/** POST /auth/webauthn/register/options — begin enrolling a passkey. */
export const registerOptions = withController('Passkey register options', async (req, res) => {
  const userId = req.user!.sub;
  const user = await User.findById(userId).select('email username');
  if (!user) return sendError(res, 401, 'Authentication required');

  const { ceremonyId, options } = await webauthn.registrationOptions({
    userId,
    email: user.email,
    username: user.username,
    // The ACTIVE org's authenticator policy governs the enrolment (direct
    // attestation + MDS check when it allowlists models).
    ...(req.user!.organizationId ? { orgId: req.user!.organizationId } : {}),
  });
  sendSuccess(res, 200, { ceremonyId, options });
}, WEBAUTHN_ERROR_MAP);

/** POST /auth/webauthn/register/verify — store the new passkey. */
export const registerVerify = withController('Passkey register verify', async (req, res) => {
  const userId = req.user!.sub;
  const body = validateBody(webauthnRegisterVerifySchema, req.body, res);
  if (!body) return;

  let passkey;
  try {
    passkey = await webauthn.verifyRegistration(
      userId,
      body.ceremonyId,
      body.response as unknown as Parameters<typeof webauthn.verifyRegistration>[2],
      body.name,
    );
  } catch (err) {
    meter('register', 'failure');
    const reason = err instanceof Error ? err.message : 'unknown';
    // A policy refusal is an ORG-policy event an admin will want to find
    // ("why can't Sam enrol?"), so it is audited, not just metered.
    if (reason === WEBAUTHN_AUTHENTICATOR_NOT_ALLOWED || reason === WEBAUTHN_ATTESTATION_UNVERIFIABLE) {
      audit(req, 'user.passkey.register', {
        targetType: 'user',
        targetId: userId,
        outcome: 'failure',
        ...(req.user!.organizationId ? { affectedOrgId: req.user!.organizationId } : {}),
        details: { reason },
      });
      incCounter('platform_authenticator_policy_refusals_total', { reason });
    }
    throw err;
  }

  audit(req, 'user.passkey.register', {
    targetType: 'user',
    targetId: userId,
    details: {
      passkeyId: passkey.id,
      name: passkey.name,
      backedUp: passkey.backedUp,
      ...(passkey.aaguid ? { aaguid: passkey.aaguid } : {}),
      attestationVerified: passkey.attestationVerified,
    },
  });
  // A factor now exists, so the bootstrap-admin MFA exception closes — for
  // good, even if this passkey is later removed.
  await closeBootstrapExceptionOnEnrolment(req, userId);
  // ...and so does any MFA-reset enrolment grace: they have enrolled.
  await clearResetGraceOnEnrolment(userId);
  // ...and so does any "not now" / "don't ask again" they gave the
  // password-only prompt: it was a decision about an account with no factor.
  await clearMfaNudgeOnEnrolment(userId);
  // The account's recovery codes are minted with its FIRST second factor,
  // whichever kind that is. Shown once; a later passkey keeps the same set.
  const recoveryCodes = await issueRecoveryCodesIfAbsent(userId);
  meter('register', 'success');
  sendSuccess(res, 201, { passkey, ...(recoveryCodes ? { recoveryCodes } : {}) });
}, WEBAUTHN_ERROR_MAP);

// -- Management ---------------------------------------------------------------

/** GET /auth/webauthn/credentials — the caller's own passkeys. */
export const listPasskeys = withController('List passkeys', async (req, res) => {
  sendSuccess(res, 200, { passkeys: await webauthn.listCredentials(req.user!.sub) });
}, WEBAUTHN_ERROR_MAP);

/** PATCH /auth/webauthn/credentials/:id — relabel one. */
export const renamePasskey = withController('Rename passkey', async (req, res) => {
  const userId = req.user!.sub;
  const body = validateBody(passkeyRenameSchema, req.body, res);
  if (!body) return;

  const passkey = await webauthn.renameCredential(userId, String(req.params.id), body.name);
  audit(req, 'user.passkey.rename', {
    targetType: 'user',
    targetId: userId,
    details: { passkeyId: passkey.id, name: passkey.name },
  });
  sendSuccess(res, 200, { passkey });
}, WEBAUTHN_ERROR_MAP);

/** DELETE /auth/webauthn/credentials/:id — revoke one (step-up gated). */
export const removePasskey = withController('Remove passkey', async (req, res) => {
  const userId = req.user!.sub;
  const passkey = await webauthn.removeCredential(userId, String(req.params.id));
  // The last factor took the recovery codes with it: nothing left to recover.
  const recoveryCodesRemoved = await removeRecoveryCodesIfNoFactor(userId);
  audit(req, 'user.passkey.remove', {
    targetType: 'user',
    targetId: userId,
    details: { passkeyId: passkey.id, name: passkey.name, ...(recoveryCodesRemoved ? { recoveryCodesRemoved: true } : {}) },
  });
  sendSuccess(res, 200, { removed: true, passkey });
}, WEBAUTHN_ERROR_MAP);

// -- Step-up ------------------------------------------------------------------

/** POST /auth/step-up/webauthn/options — begin a passkey step-up. */
export const stepUpOptions = withController('Passkey step-up options', async (req, res) => {
  // Offers only the passkeys the ACTIVE org's authenticator allowlist accepts.
  const { ceremonyId, options } = await webauthn.stepUpOptions(req.user!.sub, req.user!.organizationId);
  sendSuccess(res, 200, { ceremonyId, options });
}, WEBAUTHN_ERROR_MAP);

/** POST /auth/step-up/webauthn/verify — issue the standard step-up token. */
export const stepUpVerifyWebAuthn = withController('Passkey step-up verify', async (req, res) => {
  const userId = req.user!.sub;
  const body = validateBody(webauthnCeremonySchema, req.body, res);
  if (!body) return;

  let assertion;
  try {
    assertion = await webauthn.verifyStepUp(
      userId,
      body.ceremonyId,
      body.response as unknown as Parameters<typeof webauthn.verifyStepUp>[2],
      // The token this mints is used in the ACTIVE org, so that org's
      // authenticator allowlist decides whether the passkey counts.
      req.user!.organizationId,
    );
  } catch (err) {
    const reason = refusalCode(err);
    if (reason) {
      auditAssertionFailure(req, reason, { userId, targetType: 'step-up', credentialId: body.response.id });
      if (reason === WEBAUTHN_AUTHENTICATOR_NOT_ALLOWED) incCounter('platform_authenticator_policy_refusals_total', { reason });
    }
    incCounter('platform_step_up_total', { method: 'webauthn', outcome: 'failure' });
    meter('stepup', 'failure');
    throw err;
  }

  const { token, expiresAt } = await issueStepUpToken(userId, req.user!.organizationId, 'webauthn');
  audit(req, 'user.step-up', {
    targetType: 'user',
    targetId: userId,
    details: { method: 'webauthn', passkeyId: assertion.id, name: assertion.name },
  });
  incCounter('platform_step_up_total', { method: 'webauthn', outcome: 'success' });
  meter('stepup', 'success');
  // Same response shape as every other factor.
  sendSuccess(res, 200, { ok: true, stepUpToken: token, expiresAt, method: 'webauthn' });
}, WEBAUTHN_ERROR_MAP);

// -- Sign-in ------------------------------------------------------------------

/**
 * POST /auth/webauthn/login/options — a challenge for a discoverable credential.
 *
 * PUBLIC and deliberately uninformative: it names no user and reveals nothing
 * about which accounts exist, because the browser's autofill UI requests one on
 * every sign-in page load before anyone has typed anything.
 *
 * `mode` says which request it is for: the autofill one, or the explicit
 * button's, whose challenge lives longer (`WEBAUTHN_LOGIN_BUTTON_TTL_MS`)
 * because the button is how a person reaches a passkey on another device.
 */
export const loginOptions = withController('Passkey login options', async (req, res) => {
  const body = validateBody(webauthnLoginOptionsSchema, req.body, res);
  if (!body) return;
  const { ceremonyId, options } = await webauthn.loginOptions(body.mode);
  sendSuccess(res, 200, { ceremonyId, options });
}, WEBAUTHN_ERROR_MAP);

/**
 * POST /auth/webauthn/login/verify — sign in with a passkey.
 *
 * Every refusal is the SAME opaque 401 the password path gives, with the reason
 * only in the audit trail: the caller must not learn whether a credential is
 * unknown or simply failed verification.
 *
 * The ONE exception is the SSO-enforcement refusal, which answers `403
 * SSO_REQUIRED` naming the org — exactly as password login does. By that point
 * the caller has produced a verified assertion for the account, so they ARE that
 * user, and the code is what routes the sign-in page into the right IdP.
 */
export const loginVerify = withController('Passkey login verify', async (req, res) => {
  const body = validateBody(webauthnCeremonySchema, req.body, res);
  if (!body) return;

  const deny = (reason: string, userId?: string): void => {
    auditAssertionFailure(req, reason, { ...(userId && { userId }), targetType: 'user', credentialId: body.response.id });
    incCounter('platform_logins_failed_total');
    meter('login', 'failure');
    sendError(res, 401, 'Invalid credentials', ErrorCode.INVALID_CREDENTIALS);
  };

  let assertion;
  try {
    assertion = await webauthn.verifyLogin(
      body.ceremonyId,
      body.response as unknown as Parameters<typeof webauthn.verifyLogin>[1],
    );
  } catch (err) {
    const reason = refusalCode(err);
    // A fault is a 500 (withController), not a wrong credential.
    if (!reason) {
      meter('login', 'failure');
      throw err;
    }
    return deny(reason, assertionOwner(err));
  }

  const user = await authService.findForTokenIssue(assertion.userId);
  if (!user) return deny('user-missing', assertion.userId);
  // Same rule as password and social sign-in: a domain whose org enforces SSO
  // can't be entered any other way. (Passkey STEP-UP is still allowed — the
  // person is already inside a session SSO admitted.)
  // The gate audits the refusal itself.
  if (await rejectIfSsoEnforced(req, res, user.email, { method: 'webauthn', targetId: assertion.userId })) {
    meter('login', 'failure');
    return;
  }

  // Identical to the password path: an INTERACTIVE session, `amr: ['webauthn']`
  // — and `aal: 2`. A passkey is verified with user verification REQUIRED (see
  // the WebAuthn service), so a single ceremony proves both the credential and
  // the person, which is what MFA-grade asks for.
  // The passkey's MODEL rides on the session so the active org's authenticator
  // allowlist is applied at issuance (and again at every refresh / switch-org):
  // a model the org does not allowlist still signs the person in, but counts as
  // `aal: 1` there — see helpers/authenticator-policy.ts.
  await completeInteractiveSignIn(req, res, user, {
    orgId: user.lastActiveOrgId?.toString(),
    auth: { ...signInAuth('webauthn'), ...(assertion.aaguid ? { aaguid: assertion.aaguid } : {}) },
    auditDetails: { method: 'webauthn', passkeyId: assertion.id },
  });
  meter('login', 'success');
}, { ...WEBAUTHN_ERROR_MAP, ...MFA_POLICY_ERROR_MAP });
