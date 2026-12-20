// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/** The runner's side of the protocol, for tests: check a signed run request against the published keys. */

import { createPublicKey, verify as edVerify } from 'node:crypto';
import type { Ed25519Jwk, JwsHeader } from '../../src/runners/jws.js';

const fromB64url = (s: string): Buffer => Buffer.from(s, 'base64url');

/** Why a JWS did not verify (never carries the token or the signature). */
export class JwsVerifyError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'JwsVerifyError';
  }
}

/**
 * Verify a compact EdDSA JWS against a key set: the header must name a `kid`
 * the set publishes and `alg: EdDSA`. Returns the decoded header + payload.
 * Claim checks (iss/aud/exp) are the verifier's business, not this helper's.
 */
export function verifyEdDsaJws(token: string, keys: readonly Ed25519Jwk[]): { header: JwsHeader; payload: Record<string, unknown> } {
  const parts = token.split('.');
  if (parts.length !== 3) throw new JwsVerifyError('malformed');
  const [h, p, s] = parts as [string, string, string];
  const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  let header: unknown;
  let payload: unknown;
  try {
    header = JSON.parse(fromB64url(h).toString('utf8'));
    payload = JSON.parse(fromB64url(p).toString('utf8'));
  } catch {
    throw new JwsVerifyError('malformed');
  }
  if (!isObject(header) || !isObject(payload)) throw new JwsVerifyError('malformed');
  if (header.alg !== 'EdDSA') throw new JwsVerifyError('alg');
  const jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) throw new JwsVerifyError('unknown kid');
  const pub = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: jwk.x }, format: 'jwk' });
  if (!edVerify(null, Buffer.from(`${h}.${p}`), pub, fromB64url(s))) throw new JwsVerifyError('signature');
  return { header: header as unknown as JwsHeader, payload };
}
