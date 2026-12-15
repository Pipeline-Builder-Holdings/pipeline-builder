// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { useAuth } from '@/hooks/useAuth';
import { useFetch } from '@/hooks/useFetch';
import { useMutation } from '@/hooks/useMutation';
import api from '@/lib/api';
import { storeSsoIntent } from '@/lib/sso-intent';
import { startOAuthLogin } from '@/lib/oauth-intent';
import { peekReturnPath } from '@/lib/return-to';
import { parseSignInReason } from '@/lib/sign-in-reason';
import { formatError, providerLabel } from '@/lib/constants';
import { rateLimitedMessage } from '@/lib/rate-limit-message';
import { useRequiredPasswordChange, signInError } from './useRequiredPasswordChange';
import {
  browserSupportsWebAuthn, browserSupportsWebAuthnAutofill, cancelPasskeyAutofill, cancelPasskeyCeremony,
  passkeyNeverStarted, passkeyOutcomeOf, prefetchPasskeySignIn,
} from '@/lib/passkeys';
import { SECURITY_KEY_PIN_MESSAGE, needsSecurityKeyPin, webauthnErrorMessage } from '@/lib/webauthn';
import { useFeatures } from '@/hooks/useFeatures';

/** The server refused a new ceremony because its pending-ceremony store is full (503 WEBAUTHN_BUSY). */
const PASSKEY_BUSY_MESSAGE = 'Passkey sign-in is busy — try again shortly.';

/** What a failed passkey ceremony says — nothing when the person cancelled. */
function passkeyError(err: unknown): string | null {
  if ((err as { code?: string } | null)?.code === 'WEBAUTHN_BUSY') return PASSKEY_BUSY_MESSAGE;
  return rateLimitedMessage(err) ?? webauthnErrorMessage(err, 'Passkey sign-in failed', 'authenticate');
}

/**
 * What the explicit button says when its request ends without a sign-in.
 *
 * Unlike autofill (which waits silently and is never the person's deliberate
 * act), a tap that leads nowhere must say so — the reported failure was a
 * button that "just waits, nothing happens". So a NotAllowedError is no longer
 * read as a cancel: one inside a second came before any sheet could have been
 * shown, and a later one means the sheet closed without a passkey. Only the
 * person's own Cancel (and the page replacing the request) stays silent.
 */
function passkeyButtonError(err: unknown): string | null {
  // A PIN-less security key, where the browser says so, outranks the timing
  // classification: the fix is the same however fast the refusal came.
  if (needsSecurityKeyPin(err)) return SECURITY_KEY_PIN_MESSAGE;
  switch (passkeyOutcomeOf(err)) {
    case 'cancelled_by_user':
    case 'aborted_superseded':
      return null;
    case 'not_allowed_fast':
      return 'Couldn\'t open the passkey prompt — tap again.';
    case 'not_allowed':
      return 'No passkey was used. Try again, or sign in with your password.';
    case 'timed_out':
      return 'Passkey sign-in timed out — try again.';
    default:
      return passkeyError(err);
  }
}

/** How long the identifier has to stop changing before we ask the backend about
 *  its domain. Long enough that typing an address is ONE request, short enough
 *  that the answer is there by the time the person reaches for the password. */
const SSO_DISCOVERY_DEBOUNCE_MS = 500;

/** The lowercased domain of an email-shaped identifier, else null (a username
 *  has no domain to discover, so it never costs a request). Mirrors the
 *  platform's `emailDomain` — deliberately permissive: the backend decides. */
function emailDomain(identifier: string): string | null {
  const value = identifier.trim().toLowerCase();
  const at = value.lastIndexOf('@');
  if (at <= 0 || at === value.length - 1) return null;
  const domain = value.slice(at + 1);
  return domain.includes('.') && !domain.includes(' ') ? domain : null;
}

/**
 * Everything the sign-in card does: the password leg, the second-factor and
 * required-password-change steps, SSO discovery and hand-off, passkeys (the
 * conditional-UI autofill ceremony armed on mount and the explicit button) and
 * social sign-in. The step components only render what this returns.
 */
export function useSignInFlow() {
  const { login, completeMfaLogin, loginWithPasskey, isSubmitting } = useAuth();
  const router = useRouter();
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Set when the password was right but the account has an authenticator app.
  // Its presence is what swaps the card over to the code step; clearing it goes
  // back to the password form with nothing else disturbed.
  const [mfaChallengeId, setMfaChallengeId] = useState<string | null>(null);
  const [mfaCode, setMfaCode] = useState('');
  // "I have no code and no recovery code left" — the operator-recovery panel.
  const [lostFactorOpen, setLostFactorOpen] = useState(false);
  // Set when the org's MFA requirement refused the sign-in itself (401
  // MFA_REQUIRED): the password was fine, the session simply cannot be minted
  // without a factor. A red error would be misleading — nothing was wrong with
  // what they typed — so it gets its own panel naming who can unblock them.
  const [mfaPolicyBlocked, setMfaPolicyBlocked] = useState<string | null>(null);
  // Set when the password was right but no longer meets the org's password
  // policy: no session was opened, and the card asks for a NEW password.
  // Shared with the OAuth callback page, which reaches the same step after MFA.
  const passwordChange = useRequiredPasswordChange({ setError });
  const { takeLoginResult } = passwordChange;
  // Enterprise SSO. `ssoDomain` is what DISCOVERY found (an org's IdP serves the
  // domain — and, per the cache below, whether the org REQUIRES it; we are told
  // nothing else); `ssoAccount` is what a refused password attempt named
  // (`SSO_REQUIRED` carries the org, so the flow can start against it directly
  // and the button can name the provider). A required domain or a refused
  // attempt means: no password path here — except the owner BREAK-GLASS below.
  const [ssoDomain, setSsoDomain] = useState<string | null>(null);
  // "Organization owner? Sign in with a password": owners are exempt from their
  // org's "SSO required" policy, but discovery can't say who is an owner (that
  // would tell an anonymous caller), so the page offers the password path on
  // request and the server decides — a non-owner gets SSO_REQUIRED back.
  const [breakGlass, setBreakGlass] = useState(false);
  const [ssoAccount, setSsoAccount] = useState<{ orgId: string; provider?: string } | null>(null);
  // Set once the browser is being handed to the IdP: the button stays busy
  // through the navigation (the URL fetch itself is `sso.pending`).
  const [leavingForSso, setLeavingForSso] = useState(false);
  // One answer per domain per page load — typing an address must not spend the
  // pre-auth rate-limit budget a keystroke at a time. A failed lookup caches
  // `'none'`: discovery is a hint, and the password path still refuses a covered
  // account with SSO_REQUIRED, which surfaces the same SSO action.
  const ssoByDomain = useRef(new Map<string, 'required' | 'offered' | 'none'>());
  // The lookup still out per domain: the blur and the debounce both fire for one
  // typed address, and the second must wait on the first, not ask again.
  const ssoLookups = useRef(new Map<string, Promise<'required' | 'offered' | 'none'>>());
  // Latest identifier, read by the in-flight lookup so an answer that arrives
  // after the person has typed on is discarded rather than applied.
  const identifierRef = useRef(identifier);
  identifierRef.current = identifier;
  // The social provider whose hand-off is under way (its button says
  // "Redirecting…" and the other sign-in buttons wait).
  const [oauthBusy, setOauthBusy] = useState<string | null>(null);
  // Passkeys. WebAuthn support gates the explicit button; CONDITIONAL-UI support
  // is a separate, narrower question (Safari and Firefox had WebAuthn for years
  // without it), asked inside the effect that arms autofill.
  const [passkeySupported, setPasskeySupported] = useState(false);
  // The deployment's WEBAUTHN_AUTOFILL_ENABLED (runtime `/config`; undefined
  // until it answers). Off means no autofill request is ever armed — the button
  // is unaffected.
  const { passkeyAutofill } = useFeatures();
  // The text of the error a PASSKEY attempt produced, so the card can offer
  // passkey troubleshooting next to it — and only next to it.
  const [passkeyErrorText, setPasskeyErrorText] = useState<string | null>(null);
  // Why they are here, when the app sent them: a session past its lifetime
  // (`reason=session-expired`), an org that needs a fresh sign-in
  // (`reason=org-reauth`), or the generic refresh rejection (`expired=1`).
  const signInReason = parseSignInReason(router.query.reason);
  // An inactivity sign-out's timeout (`&minutes=N`), parsed by the message.
  const signInReasonMinutes = router.query.minutes;
  const sessionExpired = router.query.expired === '1' && signInReason === null;

  // Enabled social providers. Fail-soft: an empty list (none configured, or the
  // endpoint 404s) renders no social buttons, never a broken sign-in form.
  const oauthProviders = useFetch<string[]>(
    async (signal) => (await api.listOAuthProviders({ signal })).data?.providers ?? [],
    [],
  );
  const providers = oauthProviders.data ?? [];

  /**
   * Ask whether this identifier's DOMAIN is federated, and remember the answer.
   *
   * The question is about the domain and nothing else — the endpoint answers the
   * same for an address with an account and one without — so asking it while
   * somebody types reveals nothing about who exists. What comes back is a bare
   * boolean: which org backs the domain, and which IdP it runs, stay on the
   * server (the flow is started by email through `startSsoByEmail`).
   */
  const discoverSso = useCallback(async (value: string) => {
    const domain = emailDomain(value);
    if (!domain) { setSsoDomain(null); return; }

    const known = ssoByDomain.current.get(domain);
    if (known !== undefined) { setSsoDomain(known !== 'none' ? domain : null); return; }

    let lookup = ssoLookups.current.get(domain);
    if (!lookup) {
      lookup = (async () => {
        let found: 'required' | 'offered' | 'none' = 'none';
        try {
          const res = await api.discoverSso(value.trim());
          if (res.data?.sso === true) found = res.data.required === true ? 'required' : 'offered';
        } catch {
          // Fail soft — never block a sign-in on a hint.
        }
        ssoByDomain.current.set(domain, found);
        ssoLookups.current.delete(domain);
        return found;
      })();
      ssoLookups.current.set(domain, lookup);
    }
    const mode = await lookup;
    const sso = mode !== 'none';
    // The person may have typed on: only apply an answer that still matches.
    setSsoDomain((current) => (emailDomain(identifierRef.current) === domain ? (sso ? domain : null) : current));
  }, []);

  /** Debounced discovery while typing. The blur handler runs the same lookup
   *  immediately, for anyone who tabs straight on to the next field. */
  useEffect(() => {
    const domain = emailDomain(identifier);
    if (!domain) { setSsoDomain(null); return; }
    const timer = window.setTimeout(() => { void discoverSso(identifier); }, SSO_DISCOVERY_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [identifier, discoverSso]);

  /**
   * Arm passkey sign-in.
   *
   * Where the browser supports conditional UI we start the ceremony on mount and
   * leave it waiting: it surfaces inside the identifier field's autofill
   * dropdown, so a returning user signs in by picking their account — no button,
   * no typing. lib/passkeys re-arms it on a new challenge before each one
   * expires. Anything that ends the ceremony (the person cancels, or another
   * sign-in path aborts it) simply stops it; a cancel stays silent, as does a
   * failure before the browser was even asked (nobody asked for this request),
   * and a genuine failure shows once.
   *
   * Every other path aborts it (one WebAuthn request per page), so after an
   * attempt that did NOT sign in — the button, or a password — it is armed
   * again ({@link rearmAutofill}), or passkeys would vanish from the dropdown
   * for the rest of the visit; likewise when the page is restored from the
   * back/forward cache. It is never re-armed from its OWN ending, which would
   * loop.
   *
   * The deployment can turn autofill off (`passkeyAutofill`, from `/config`);
   * nothing is armed until that answer is in, and an armed request is ended if
   * the answer changes to off.
   *
   * The explicit button's challenge is fetched once the person shows intent
   * ({@link warmPasskey}: the button hovered, focused or pressed — focus
   * returns to it after an attempt — or on screen once the page is idle), so a
   * tap still goes straight to the browser.
   *
   * The pending ceremony is aborted on unmount — a WebAuthn request outliving
   * the component would block the next one the page tries to start.
   */
  const mountedRef = useRef(false);
  const autofillRef = useRef(false);
  // Read through a ref: `useAuth` re-creates the callback when the router
  // changes, and that must not arm a second request.
  const loginWithPasskeyRef = useRef(loginWithPasskey);
  loginWithPasskeyRef.current = loginWithPasskey;
  const armAutofill = useCallback(async () => {
    if (!mountedRef.current || !autofillRef.current) return;
    try {
      await loginWithPasskeyRef.current({ autofill: true });
    } catch (err) {
      if (!mountedRef.current || passkeyNeverStarted(err)) return;
      const message = passkeyError(err);
      if (message) { setError(message); setPasskeyErrorText(message); }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    setPasskeySupported(browserSupportsWebAuthn());
    return () => {
      mountedRef.current = false;
      autofillRef.current = false;
      void cancelPasskeyCeremony();
    };
  }, []);

  useEffect(() => {
    if (passkeyAutofill !== true) return;
    let current = true;
    void (async () => {
      if (!browserSupportsWebAuthn() || !(await browserSupportsWebAuthnAutofill())) return;
      if (!current || !mountedRef.current) return;
      autofillRef.current = true;
      await armAutofill();
    })();
    return () => {
      current = false;
      if (autofillRef.current) {
        autofillRef.current = false;
        void cancelPasskeyAutofill();
      }
    };
  }, [passkeyAutofill, armAutofill]);

  /** The person is about to use the passkey button: fetch its challenge now (reused while fresh). */
  const warmPasskey = useCallback(() => {
    if (passkeySupported) void prefetchPasskeySignIn();
  }, [passkeySupported]);

  /**
   * An attempt ended without a session: put passkeys back in the dropdown. The
   * button's next challenge is left to {@link warmPasskey} — after a button
   * attempt focus returns to the button, which fetches it.
   */
  const rearmAutofill = useCallback(() => {
    if (!mountedRef.current) return;
    void armAutofill();
  }, [armAutofill]);

  // A page restored from the back/forward cache comes back with its autofill
  // request ended (and its challenge stale): arm a new one. It also comes back
  // with the SSO / social hand-off the person just pressed Back on still
  // "Redirecting…" — which disables every other sign-in button — so that
  // in-flight state is dropped.
  useEffect(() => {
    const onPageShow = (e: PageTransitionEvent) => {
      if (!e.persisted) return;
      setLeavingForSso(false);
      setOauthBusy(null);
      rearmAutofill();
    };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
  }, [rearmAutofill]);

  const handleSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMfaPolicyBlocked(null);
    if (!identifier || !password) { setError('Enter your email and password'); return; }
    // Only one WebAuthn ceremony may be in flight per page, and the autofill one
    // started on mount is still waiting — drop it before using a password.
    void cancelPasskeyCeremony();
    try {
      const result = await login(identifier, password);
      if (result.status === 'mfa_required') {
        // The password is proven and discarded; only the challenge handle is
        // kept, so nothing reusable sits in component state while the person
        // fishes their phone out.
        setPassword('');
        setMfaCode('');
        setLostFactorOpen(false);
        setMfaChallengeId(result.challengeId);
      } else if (takeLoginResult(result)) {
        setPassword('');
      }
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;

      // The account is federated (SSO discovery missed it, or they signed in by
      // username). The rejection names the org, so the SSO action can start the
      // flow against it directly and say which provider it goes to.
      if (code === 'SSO_REQUIRED') {
        const details = (err as { details?: { orgId?: string; provider?: string } } | null)?.details;
        setPassword('');
        setSsoAccount({ orgId: details?.orgId ?? '', provider: details?.provider });
        return;
      }

      // The org's MFA requirement refused the session, not the credentials.
      // A passkey satisfies it on its own, so offer it again.
      if (code === 'MFA_REQUIRED') {
        setPassword('');
        setMfaPolicyBlocked(formatError(err, 'Your organization requires two-factor authentication.'));
        rearmAutofill();
        return;
      }

      setError(signInError(err, 'Sign in failed'));
      rearmAutofill();
    }
  };

  /**
   * Hand the browser to the org's identity provider.
   *
   * Two ways in, one destination. When a refused password attempt named the org
   * we initiate against it (`getSsoUrl`); when domain discovery is all we have,
   * the backend resolves the org from the address (`startSsoByEmail`) so the
   * login page never has to be told which tenant owns the domain. Either way the
   * response is the IdP URL plus a single-use state, and the return leg —
   * `/auth/sso/[orgId]/callback` for OIDC, `/auth/sso/[orgId]/saml` for SAML —
   * is decided by what the backend registered with the IdP, not by us.
   */
  const sso = useMutation({
    fn: async () => {
      const res = ssoAccount?.orgId
        ? await api.getSsoUrl(ssoAccount.orgId)
        : await api.startSsoByEmail(identifier.trim());
      const url = res.data?.url;
      const state = res.data?.state;
      if (!url || !state) throw new Error('Your organization’s identity provider could not be reached.');
      return { url, state };
    },
    formatError: (err) => signInError(err, 'Could not start single sign-on'),
    onSuccess: ({ url, state }) => {
      // The landing page completes only a sign-in this tab started (login CSRF).
      storeSsoIntent(state);
      setLeavingForSso(true);
      window.location.href = url;
    },
    onError: (_err, message) => setError(message),
  });
  const ssoBusy = sso.pending || leavingForSso;

  // The passkey request is left alone: the redirect ends it with the page, and
  // a start that fails keeps passkeys on offer.
  const startSso = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    await sso.run();
  };

  /** Second leg: the code from the authenticator app, or a recovery code. */
  const mfa = useMutation({
    fn: (challengeId: string, code: string) => completeMfaLogin(challengeId, code),
    formatError: (err) => signInError(err, 'Verification failed'),
    onSuccess: (result) => {
      if (takeLoginResult(result)) {
        setMfaChallengeId(null);
        setMfaCode('');
      }
    },
    onError: (err, message) => {
      // A dead challenge is the one refusal that isn't opaque, and the one case
      // where retrying the code is pointless — drop back to the password form
      // rather than keep asking for codes nothing will accept.
      if ((err as { code?: string } | null)?.code === 'TOTP_INVALID_CHALLENGE') setMfaChallengeId(null);
      setError(message);
    },
  });
  const mfaBusy = mfa.pending;

  const handleMfaSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!mfaChallengeId || !mfaCode.trim()) { setError('Enter the code from your authenticator app'); return; }
    await mfa.run(mfaChallengeId, mfaCode.trim());
  };

  /** Abandon the code step and start over with the password. */
  const cancelMfa = () => {
    setMfaChallengeId(null);
    setMfaCode('');
    setLostFactorOpen(false);
    setError(null);
  };

  /** The explicit "Sign in with a passkey" path, for browsers without autofill
   *  (and for anyone who'd rather click than find the dropdown). */
  const passkey = useMutation({
    fn: () => loginWithPasskey(),
    onError: (err) => {
      const message = passkeyButtonError(err);
      if (message) { setError(message); setPasskeyErrorText(message); }
      rearmAutofill();
    },
  });
  const passkeyBusy = passkey.pending;

  const handlePasskeySignIn = async () => {
    setError(null);
    // signInWithPasskey replaces the waiting autofill request itself, starting
    // only once that request has ended.
    await passkey.run();
  };

  /** The waiting state's Cancel: ends the button's request now, silently. */
  const cancelPasskeySignIn = () => {
    void cancelPasskeyCeremony({ byUser: true });
  };

  // Either signal means the same thing to this card: this identifier signs in
  // at an identity provider, so there is no password to collect — unless the
  // person asked for the owner break-glass path on a REQUIRED domain.
  const ssoMode = ssoDomain ? ssoByDomain.current.get(ssoDomain) : undefined;
  const ssoRequired = ssoAccount !== null || (ssoMode === 'required' && !breakGlass);
  // SSO is available but not required (or an owner took the password path):
  // offer it next to the password form.
  const ssoOffered = !ssoRequired && ssoDomain !== null && ssoAccount === null;
  // A refused attempt names the provider ("Continue with Okta"); discovery
  // deliberately doesn't, and a SAML config has no provider name at all — both
  // fall back to the plain phrase rather than inventing one.
  const ssoProviderName = ssoAccount?.provider && !['saml', 'generic-oidc'].includes(ssoAccount.provider)
    ? providerLabel(ssoAccount.provider)
    : 'single sign-on';

  // Start the OAuth dance: fetch the provider authorize URL (backend mints the
  // CSRF state), stash a "login" intent under that state so the callback page
  // can complete it, then hand the browser to the provider.
  const startOAuth = async (provider: string) => {
    setError(null);
    setOauthBusy(provider);
    try {
      await startOAuthLogin(provider, peekReturnPath() ?? undefined);
    } catch (err) {
      setError(signInError(err, `Could not sign in with ${providerLabel(provider)}`));
      setOauthBusy(null);
    }
  };


  /** Typing a different identifier drops everything learned about the old one. */
  const changeIdentifier = (value: string) => {
    setIdentifier(value);
    // What a refused attempt told us belonged to the OLD address.
    if (ssoAccount) setSsoAccount(null);
    if (breakGlass) setBreakGlass(false);
    if (mfaPolicyBlocked) setMfaPolicyBlocked(null);
  };

  return {
    isSubmitting, sessionExpired, signInReason, signInReasonMinutes, error,
    identifier, changeIdentifier, password, setPassword, showPassword, setShowPassword, handleSignIn,
    mfaChallengeId, mfaCode, setMfaCode, mfaBusy, handleMfaSubmit, cancelMfa, lostFactorOpen, setLostFactorOpen,
    mfaPolicyBlocked,
    ...passwordChange,
    discoverSso, ssoDomain, ssoAccount, ssoRequired, ssoOffered, ssoProviderName, ssoBusy, startSso, setBreakGlass,
    passkeySupported, passkeyBusy, handlePasskeySignIn, cancelPasskeySignIn, warmPasskey,
    // Troubleshooting is offered while the error on show is one a passkey attempt produced.
    passkeyHelp: error !== null && error === passkeyErrorText,
    providers, oauthBusy, startOAuth,
  };
}

export type SignInFlow = ReturnType<typeof useSignInFlow>;
