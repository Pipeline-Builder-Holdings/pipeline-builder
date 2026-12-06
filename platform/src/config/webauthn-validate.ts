// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Boot-time validation of the WebAuthn relying-party configuration.
 *
 * A passkey is bound to the RP ID it was created under, FOREVER: change the RP
 * ID and every credential already registered becomes unusable (the authenticator
 * simply won't offer it). There is no migration — which is exactly why the
 * values are derived from `PLATFORM_FRONTEND_URL` and never read from the
 * request. A `Host:`-derived RP ID would let anyone who can reach the service
 * mint challenges for a domain of their choosing.
 *
 * The rules below are the browser's own, asserted at boot rather than discovered
 * as an opaque `SecurityError` in the first user's ceremony:
 *   - the RP ID is a domain name, never an IP or a URL;
 *   - every accepted origin's host is the RP ID or a subdomain of it;
 *   - every origin is `https://`, with `http://localhost` (and `127.0.0.1`) the
 *     one carve-out browsers make for development.
 *
 * Deliberately dependency-free (no config import) so `config/index.ts` can call
 * it while it is still building `config`, and so tests can drive it directly.
 */

/** The RP settings a deployment signs and verifies passkey ceremonies with. */
export interface WebAuthnRpConfig {
  /** Effective relying-party id — the exact hostname, no port, no scheme. */
  rpID: string;
  /** User-visible name shown in the platform authenticator's prompt. */
  rpName: string;
  /** Origins a ceremony may come from (scheme + host + port). */
  origins: string[];
}

/** Hosts browsers treat as a secure context over plain http. */
const HTTP_ALLOWED_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** True for a bare IPv4 / bracketed-IPv6 literal — never a valid RP ID. */
function isIpLiteral(host: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith('[');
}

/** Whether `host` is the RP ID itself or a subdomain of it (the browser's rule). */
function isRegistrableUnder(host: string, rpID: string): boolean {
  return host === rpID || host.endsWith(`.${rpID}`);
}

/**
 * Throw when the relying-party configuration would break (or silently weaken)
 * passkey ceremonies. Called at config load, so a misconfigured deploy fails to
 * boot instead of orphaning credentials later.
 */
export function assertWebAuthnConfig(cfg: WebAuthnRpConfig): void {
  const fail = (why: string): never => {
    throw new Error(
      `Invalid WebAuthn configuration: ${why}. RP ID is derived from `
      + 'PLATFORM_FRONTEND_URL (override with WEBAUTHN_RP_ID / WEBAUTHN_ORIGINS). '
      + 'Note that changing the RP ID invalidates every passkey already registered.',
    );
  };

  if (!cfg.rpID) fail('the RP ID is empty');
  if (cfg.rpID.includes('/') || cfg.rpID.includes(':')) {
    fail(`the RP ID (${cfg.rpID}) must be a bare hostname — no scheme, path or port`);
  }
  if (isIpLiteral(cfg.rpID)) fail(`the RP ID (${cfg.rpID}) is an IP address, which browsers refuse`);
  if (!cfg.rpName) fail('the RP name is empty');
  if (cfg.origins.length === 0) fail('no origins are configured');

  for (const origin of cfg.origins) {
    let url: URL;
    try {
      url = new URL(origin);
    } catch {
      return fail(`origin "${origin}" is not a URL`);
    }
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && HTTP_ALLOWED_HOSTS.has(url.hostname))) {
      fail(`origin "${origin}" must be https (only http://localhost is exempt)`);
    }
    if (!isRegistrableUnder(url.hostname, cfg.rpID)) {
      fail(`origin "${origin}" is not the RP ID (${cfg.rpID}) or a subdomain of it`);
    }
  }
}

/**
 * `value` as the browser reports an origin — scheme + host + port, lowercase,
 * no path, no trailing slash — since verification compares it as an exact
 * string. Left as written when it does not parse, for
 * {@link assertWebAuthnConfig} to refuse by name.
 */
function bareOrigin(value: string): string {
  try {
    const { origin } = new URL(value);
    // An opaque origin (`foo:bar`) serializes as "null"; keep what was written
    // so the boot refusal names it.
    return origin === 'null' ? value : origin;
  } catch {
    return value;
  }
}

/**
 * Derive the RP configuration from the frontend URL, honoring the optional
 * `WEBAUTHN_*` overrides. Split out of `config/index.ts` so the derivation is
 * unit-testable without re-importing the whole config module per case.
 *
 * The RP ID is the frontend's EXACT hostname (not the registrable parent
 * domain): a narrower RP ID can always be widened later by re-enrolling, while a
 * too-wide one hands every subdomain the ability to assert the credential.
 * Origins keep the port — `https://localhost:8443` and `https://localhost` are
 * different origins to the browser even though they share an RP ID — and are
 * normalized to the browser's form ({@link bareOrigin}).
 */
export function resolveWebAuthnConfig(env: NodeJS.ProcessEnv, frontendUrl: string): WebAuthnRpConfig {
  let host = '';
  let defaultOrigin = frontendUrl;
  try {
    const url = new URL(frontendUrl);
    host = url.hostname;
    defaultOrigin = url.origin;
  } catch {
    // Leave both unset-ish; assertWebAuthnConfig turns it into a boot failure
    // naming PLATFORM_FRONTEND_URL rather than a cryptic URL parse error.
  }
  // Lowercase like the origin hosts (URL parsing lowercases those), or a
  // mixed-case override could never sit "under" them.
  const rpID = (env.WEBAUTHN_RP_ID || host).trim().toLowerCase();
  const origins = (env.WEBAUTHN_ORIGINS || defaultOrigin)
    .split(',')
    .map((o) => bareOrigin(o.trim()))
    .filter(Boolean);
  return {
    rpID,
    rpName: env.WEBAUTHN_RP_NAME || 'Pipeline Builder',
    origins,
  };
}

/**
 * Non-fatal checks, logged at boot: configurations the browser would accept but
 * that break passkeys for the app as it is actually served.
 *
 * The one that matters: `WEBAUTHN_ORIGINS` set without the origin of
 * `PLATFORM_FRONTEND_URL`. Every origin can still sit under the RP ID (so
 * {@link assertWebAuthnConfig} passes), yet every ceremony started from the app
 * itself is refused at verify with an origin mismatch — the user sees a
 * passkey prompt, picks a credential, and is told it failed. A warning rather
 * than a refusal because a deployment whose users genuinely browse to a
 * different origin (a CDN alias) is the reason the override exists.
 *
 * An unparseable frontend URL yields nothing: assertWebAuthnConfig already
 * refuses that config with a clearer message.
 */
export function webauthnOriginWarnings(cfg: WebAuthnRpConfig, frontendUrl: string): string[] {
  let appOrigin: string;
  try {
    appOrigin = new URL(frontendUrl).origin;
  } catch {
    return [];
  }
  const accepted = new Set(cfg.origins.map(bareOrigin));
  if (accepted.has(appOrigin)) return [];
  return [
    `WebAuthn origins (${cfg.origins.join(', ')}) do not include ${appOrigin}, the origin of `
    + 'PLATFORM_FRONTEND_URL: passkey sign-in from the app will fail verification with an origin '
    + 'mismatch. Add it to WEBAUTHN_ORIGINS (comma-separated), or unset WEBAUTHN_ORIGINS to use the default.',
  ];
}
