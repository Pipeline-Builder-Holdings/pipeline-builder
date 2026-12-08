// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Fixtures for the self-upgrade suites (test/upgrade-*.test.ts): a ustar
 * writer (so a test can build exactly the archive it means, malformed ones
 * included), and a fake npm release — signed by a throwaway registry key,
 * with a DSSE provenance attestation — served by a fake `fetch`.
 */

import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { gzipSync } from 'node:zlib';

export interface TarEntrySpec {
  name: string;
  data?: Buffer | string;
  /** ustar typeflag: '0' file (default), '5' dir, '2' symlink, 'x' pax, 'L' GNU longname. */
  type?: string;
  linkname?: string;
  /** Overrides the header's size field (a lying header). */
  size?: number;
  /** Corrupts the checksum. */
  badChecksum?: boolean;
  /** The ustar prefix field (name = prefix/name). */
  prefix?: string;
}

const octal = (n: number, width: number) => n.toString(8).padStart(width - 1, '0') + '\0';

/** One header + data blocks. */
export function tarEntry(e: TarEntrySpec): Buffer {
  const data = typeof e.data === 'string' ? Buffer.from(e.data) : (e.data ?? Buffer.alloc(0));
  const h = Buffer.alloc(512);
  h.write(e.name, 0, 100, 'utf8');
  h.write(octal(0o644, 8), 100, 'ascii');
  h.write(octal(0, 8), 108, 'ascii');
  h.write(octal(0, 8), 116, 'ascii');
  h.write(octal(e.size ?? data.length, 12), 124, 'ascii');
  h.write(octal(0, 12), 136, 'ascii');
  h.write(' '.repeat(8), 148, 'ascii');
  h.write(e.type ?? '0', 156, 'ascii');
  if (e.linkname) h.write(e.linkname, 157, 100, 'utf8');
  h.write('ustar\0', 257, 'ascii');
  h.write('00', 263, 'ascii');
  if (e.prefix) h.write(e.prefix, 345, 155, 'utf8');
  let sum = 0;
  for (const b of h) sum += b;
  h.write(octal(e.badChecksum ? sum + 1 : sum, 7) + ' ', 148, 'ascii');
  const pad = Buffer.alloc((512 - (data.length % 512)) % 512);
  return Buffer.concat([h, data, pad]);
}

/** A pax extended header (`x`) record set. */
export function paxEntry(records: Record<string, string>, type = 'x'): Buffer {
  const body = Object.entries(records).map(([k, v]) => {
    const rest = ` ${k}=${v}\n`;
    let len = rest.length + 1;
    while (String(len).length + rest.length !== len) len = String(len).length + rest.length;
    return `${len}${rest}`;
  }).join('');
  return tarEntry({ name: 'PaxHeader', type, data: body });
}

/** A gzipped archive of these raw entries (built with tarEntry / paxEntry). */
export function tgz(...entries: Buffer[]): Buffer {
  return gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)]));
}

export const SELF = '@pipeline-builder/pipeline-manager';
export const REGISTRY = 'https://registry.npmjs.org';
export const PACKUMENT_URL = `${REGISTRY}/@pipeline-builder%2fpipeline-manager`;
export const KEYS_URL = `${REGISTRY}/-/npm/v1/keys`;
export const PROVENANCE_REPO = 'https://github.com/Pipeline-Builder-Holdings/pipeline-builder';
export const PROVENANCE_WORKFLOW = '.github/workflows/release.yml';

const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
export const KEYID = 'SHA256:test-registry-key';
export const KEYS_JSON = JSON.stringify({ keys: [{ keyid: KEYID, key: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'), expires: null }] });

export const integrity = (b: Buffer) => `sha512-${createHash('sha512').update(b).digest('base64')}`;
export const sha512hex = (b: Buffer) => createHash('sha512').update(b).digest('hex');

export interface ProvenanceOver {
  repository?: string;
  path?: string;
  digest?: string;
  subjectName?: string;
  predicateType?: string;
  payloadType?: string;
  buildType?: string;
  statementType?: string;
}

/** The SLSA v1 in-toto statement npm publishes for a GitHub Actions build. */
export function provenanceStatement(version: string, tarball: Buffer, over: ProvenanceOver = {}): Record<string, unknown> {
  return {
    _type: over.statementType ?? 'https://in-toto.io/Statement/v1',
    subject: [{ name: over.subjectName ?? `pkg:npm/%40pipeline-builder/pipeline-manager@${version}`, digest: { sha512: over.digest ?? sha512hex(tarball) } }],
    predicateType: over.predicateType ?? 'https://slsa.dev/provenance/v1',
    predicate: {
      buildDefinition: {
        buildType: over.buildType ?? 'https://slsa-framework.github.io/github-actions-buildtypes/workflow/v1',
        externalParameters: { workflow: { ref: 'refs/heads/main', repository: over.repository ?? PROVENANCE_REPO, path: over.path ?? PROVENANCE_WORKFLOW } },
      },
      runDetails: { builder: { id: 'https://github.com/actions/runner/github-hosted' } },
    },
  };
}

/** The registry's attestations document for one version. */
export function attestationsDoc(version: string, tarball: Buffer, over: ProvenanceOver = {}): Record<string, unknown> {
  const payload = Buffer.from(JSON.stringify(provenanceStatement(version, tarball, over))).toString('base64');
  return {
    attestations: [
      { predicateType: 'https://github.com/npm/attestation/tree/main/specs/publish/v0.1', bundle: { dsseEnvelope: { payloadType: 'application/vnd.in-toto+json', payload: Buffer.from('{}').toString('base64'), signatures: [] } } },
      { predicateType: over.predicateType ?? 'https://slsa.dev/provenance/v1', bundle: { dsseEnvelope: { payloadType: over.payloadType ?? 'application/vnd.in-toto+json', payload, signatures: [{ sig: 'x'.repeat(24), keyid: '' }] } } },
    ],
  };
}

export const attestationsUrl = (version: string) => `${REGISTRY}/-/npm/v1/attestations/@pipeline-builder%2fpipeline-manager@${version}`;
export const tarballUrl = (version: string) => `${REGISTRY}/@pipeline-builder/pipeline-manager/-/pipeline-manager-${version}.tgz`;

/** A packument version's `dist`, correctly signed by {@link KEYID}. */
export function distFor(version: string, tarball: Buffer, over: { attestations?: boolean; integrity?: string; sig?: string } = {}): Record<string, unknown> {
  const integ = over.integrity ?? integrity(tarball);
  const sig = over.sig ?? sign('sha256', Buffer.from(`${SELF}@${version}:${integ}`), privateKey).toString('base64');
  return {
    tarball: tarballUrl(version),
    integrity: integ,
    signatures: [{ keyid: KEYID, sig }],
    ...(over.attestations === false ? {} : { attestations: { url: attestationsUrl(version), provenance: { predicateType: 'https://slsa.dev/provenance/v1' } } }),
  };
}
