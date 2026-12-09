// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The npm registry checks shared by `pipeline-manager --upgrade`
 * (commands/upgrade.ts) and the account connector's self-upgrade job
 * (upgrade/job.ts): a tarball's `dist.integrity`, npm's signing keys, and the
 * registry's ECDSA signature over `<name>@<version>:<integrity>`.
 * Dependency-free (node:crypto, node:fs) so the job's bundle stays small.
 */

import { createHash, createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';

/** The package every check here is about. */
export const PACKAGE_NAME = '@pipeline-builder/pipeline-manager';

/**
 * npm's signing keys, ALWAYS from the public registry that issued them — never
 * from the configured registry. `dist.signatures` are npm's own, so a mirror
 * passes them through unchanged; fetching keys from the mirror would let a
 * malicious or compromised mirror sign its own tarball with its own key.
 */
export const NPM_KEYS_URL = 'https://registry.npmjs.org/-/npm/v1/keys';

/** What a signature check needs of a release (a packument version's `dist`). */
export interface SignedRelease {
  version: string;
  integrity?: string;
  signatures: Array<{ keyid: string; sig: string }>;
}

/**
 * npm's signing keys (the body of {@link NPM_KEYS_URL}), by keyid; null when the
 * body is not JSON. With `signedAt`, a key whose `expires` is before it is
 * dropped (npm rotates keys: one that had expired cannot have signed a release
 * published after).
 */
export function parseRegistryKeys(text: string, signedAt?: Date): Map<string, string> | null {
  try {
    const keys = (JSON.parse(text) as { keys?: Array<{ keyid?: unknown; key?: unknown; expires?: unknown }> }).keys ?? [];
    const live = (k: { expires?: unknown }) => {
      if (!signedAt || typeof k.expires !== 'string') return true;
      const t = Date.parse(k.expires);
      return Number.isNaN(t) ? false : t > signedAt.getTime();
    };
    return new Map(keys
      .filter((k) => typeof k.keyid === 'string' && typeof k.key === 'string' && live(k))
      .map((k) => [k.keyid as string, k.key as string]));
  } catch {
    return null;
  }
}

/** Does any registry signature verify `<name>@<version>:<integrity>`? */
export function signatureValid(release: SignedRelease, keys: Map<string, string>, packageName: string = PACKAGE_NAME): boolean {
  if (!release.integrity) return false;
  const message = Buffer.from(`${packageName}@${release.version}:${release.integrity}`);
  return release.signatures.some(({ keyid, sig }) => {
    const key = keys.get(keyid);
    if (!key) return false;
    try {
      return verify('sha256', message, createPublicKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'spki' }), Buffer.from(sig, 'base64'));
    } catch {
      return false;
    }
  });
}

/** `sha512-<base64>` of a buffer (the registry's `dist.integrity` form). */
export function integrityOfBuffer(data: Buffer): string {
  return `sha512-${createHash('sha512').update(data).digest('base64')}`;
}

/** `sha512-<base64>` of a file. */
export function integrityOf(file: string): string {
  return integrityOfBuffer(readFileSync(file));
}
